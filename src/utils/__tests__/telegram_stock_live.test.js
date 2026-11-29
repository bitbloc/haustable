import { describe, it, expect } from 'vitest';
import {
    buildStockLiveSummaryMessage,
    decideStockLiveAlerts,
    buildStockLiveAlertMessage,
    abnormalCounted,
    bkkTime,
} from '../../../supabase/functions/telegram-report/stockLive.ts';

// Made-up data only.
const DAY = '2026-01-09'; // a Friday
const NOW = '2026-01-09T08:00:00.000Z'; // 15:00 Bangkok
const minsAgo = (m) => new Date(Date.parse(NOW) - m * 60_000).toISOString();

const item = (name, qty, extra = {}) => ({ stock_item_id: `id-${name}`, name, qty, unit: 'kg', ...extra });
const empty = (over = {}) => ({
    day: DAY,
    live_posting: true,
    live_items: 3,
    posted: { items: 0, value: 0, priced_items: 0, waste_items: 0, waste_value: 0, top: [] },
    negative: { count: 0, items: [] },
    pending: { rows: 0, oldest_sold_at: null, oldest_recorded_at: null },
    errors: { count: 0, last_at: null, last_message: null },
    no_recipe: { count: 0, items: [] },
    counted_live: { count: 0, items: [] },
    last_post_at: null,
    ...over,
});
const counted = (name, system, countedQty, cost = 10, extra = {}) => ({
    stock_item_id: `id-${name}`, name, kind: 'closing', system_qty: system, counted_qty: countedQty,
    diff: countedQty - system, unit_cost: cost, value_diff: (countedQty - system) * cost, unit: 'kg', ...extra,
});

describe('stock live digest', () => {
    it('normal day: title, totals, top 5 with "+N", system line, no attention block', () => {
        const top = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((n, i) => item(`Item ${n}`, 7 - i, { value: (7 - i) * 10 }));
        top[0] = { ...top[0], unit: 'crate', pack_unit: 'crate', usage_unit: 'bottle', conversion_factor: 12, qty: 1.25 };
        const text = buildStockLiveSummaryMessage({
            summary: empty({
                posted: { items: 9, value: 1234.5, priced_items: 9, waste_items: 0, top },
                last_post_at: '2026-01-09T07:55:00.000Z',
            }),
        });
        const lines = text.split('\n');
        expect(lines[0]).toBe('<b>ตัดสต๊อกจริง · ศ. 9 ม.ค.</b>');
        expect(lines[1]).toBe('ตัดตามยอดขาย 9 รายการ · มูลค่า ฿1,234.5');
        expect(text).toContain('<b>ใช้มากสุด</b>\nItem A  15 ขวด\nItem B  6 กก.');
        expect(text).not.toContain('Item F');
        expect(text).toContain('\n+4 รายการ');
        expect(text).not.toContain('ต้องดู');
        expect(lines.at(-1)).toBe('ตัดล่าสุด 14:55 · ค้าง 0 · ผิดพลาด 0');
    });

    it('unpriced: no value; waste shown', () => {
        const text = buildStockLiveSummaryMessage({
            summary: empty({ posted: { items: 1, value: 0, priced_items: 0, waste_items: 1, top: [item('Salt', 0.5)] } }),
        });
        expect(text.split('\n')[1]).toBe('ตัดตามยอดขาย 1 รายการ · ทำแล้วทิ้ง 1 รายการ');
        expect(text).not.toContain('฿');
    });

    it('empty day: one calm line, no empty sections', () => {
        const text = buildStockLiveSummaryMessage({ summary: empty() });
        expect(text).toBe([
            '<b>ตัดสต๊อกจริง · ศ. 9 ม.ค.</b>',
            'ยังไม่มียอดตัดตามการขาย ไม่มีรายการต้องดู',
            '',
            'ตัดล่าสุด - · ค้าง 0 · ผิดพลาด 0',
        ].join('\n'));
    });

    it('all three attention lines, capped at 3 names, escaped', () => {
        const text = buildStockLiveSummaryMessage({
            summary: empty({
                posted: { items: 1, value: 50, priced_items: 1, top: [item('Rice', 5, { value: 50 })] },
                negative: { count: 4, items: [item('Lime <big>', -2), item('Mint', -1), item('Ice & Co', -0.5), item('Basil', -0.1)] },
                no_recipe: { count: 5, items: [{ name: 'Service fee' }, { name: 'Gift <card>' }, { name: 'Corkage' }, { name: 'X' }, { name: 'Y' }] },
                counted_live: {
                    count: 5, items: [
                        counted('Lime', 10, 8),                   // -20% / -฿20: under ฿100 -> fine
                        counted('Beef', 10, 8, 100),              // -20% / -฿200 -> abnormal
                        counted('Pork', 10, 7, 100),              // abnormal
                        counted('Salt', 10, 9, 0),                // unpriced, -10% -> abnormal
                        counted('Egg', 10, 13, 50),               // +30% / +฿150 -> abnormal
                    ],
                },
                pending: { rows: 2, oldest_sold_at: minsAgo(3) },
                errors: { count: 1, last_at: minsAgo(30), last_message: 'x' },
            }),
        });
        expect(text).toContain('<b>ต้องดู</b>');
        expect(text).toContain('ติดลบ 4: Lime &lt;big&gt; −2 กก., Mint −1 กก., Ice &amp; Co −0.5 กก. +1');
        expect(text).toContain('<i>ลืมรับของเข้า หรือสูตรตัดเกิน</i>');
        expect(text).toContain('ขายแต่ไม่ได้ตัด 5 เมนู: Service fee, Gift &lt;card&gt;, Corkage +2');
        expect(text).toContain('นับแล้วไม่ตรง 4: Beef −2 กก. (−฿200), Pork −3 กก. (−฿300), Salt −1 กก. +1');
        expect(text).not.toContain('Lime −2 กก. (');
        expect(text.split('\n').at(-1)).toBe('ตัดล่าสุด - · ค้าง 2 · ผิดพลาด 1');
        expect(text.length).toBeLessThan(900);
    });

    it('uses the thresholds passed in', () => {
        const s = empty({ counted_live: { count: 1, items: [counted('Lime', 10, 8)] } });
        expect(abnormalCounted(s)).toHaveLength(0);
        expect(abnormalCounted(s, { percent: 5, baht: 10 })).toHaveLength(1);
        expect(buildStockLiveSummaryMessage({ summary: s, thresholds: { percent: 5, baht: 10 } })).toContain('นับแล้วไม่ตรง 1: Lime −2 กก. (−฿20)');
    });

    it('bkkTime', () => {
        expect(bkkTime('2026-01-09T17:05:00Z')).toBe('00:05');
        expect(bkkTime(null)).toBe('-');
    });
});

describe('stock live alerts', () => {
    const decide = (summary, state, now = NOW, extra = {}) => decideStockLiveAlerts({ summary, state, now, ...extra });

    it('nothing to say on a quiet tick; state starts for the day', () => {
        const r = decide(empty(), undefined);
        expect(r.alerts).toEqual([]);
        expect(r.nextState).toEqual({ day: DAY, negativeIds: [], stalled: false, errorsSeen: 0, errorsAlertedAt: null });
    });

    it('negative: one alert for all newly negative items, not repeated on the next tick', () => {
        const s = empty({ negative: { count: 2, items: [item('Lime', -2), item('Mint', -1)] } });
        const r1 = decide(s, null);
        expect(r1.alerts).toEqual([{ type: 'negative', items: s.negative.items }]);
        expect(r1.nextState.negativeIds).toEqual(['id-Lime', 'id-Mint']);
        const r2 = decide(s, r1.nextState);
        expect(r2.alerts).toEqual([]);
        const s3 = empty({ negative: { count: 3, items: [...s.negative.items, item('Ice', -4)] } });
        const r3 = decide(s3, r2.nextState);
        expect(r3.alerts).toEqual([{ type: 'negative', items: [item('Ice', -4)] }]);
    });

    it('day rollover resets the state: the same item alerts again on a new day', () => {
        const s = empty({ negative: { count: 1, items: [item('Lime', -2)] } });
        const r1 = decide(s, null);
        const r2 = decide({ ...s, day: '2026-01-10' }, r1.nextState);
        expect(r2.alerts.map((a) => a.type)).toEqual(['negative']);
        expect(r2.nextState.day).toBe('2026-01-10');
    });

    it('stalled: once, not again while stalled, again only after a recovery', () => {
        const stalled = empty({ pending: { rows: 4, oldest_sold_at: minsAgo(40), oldest_recorded_at: minsAgo(25) } });
        const r1 = decide(stalled, null);
        expect(r1.alerts).toEqual([{ type: 'stalled', rows: 4, oldestAt: minsAgo(25), stallMinutes: 20 }]);
        expect(r1.nextState.stalled).toBe(true);
        expect(decide(stalled, r1.nextState).alerts).toEqual([]);
        const recovered = decide(empty(), r1.nextState);
        expect(recovered.alerts).toEqual([]);
        expect(recovered.nextState.stalled).toBe(false);
        expect(decide(stalled, recovered.nextState).alerts.map((a) => a.type)).toEqual(['stalled']);
    });

    it('stalled: young rows and late offline sales (old sale time, just recorded) are not a stall', () => {
        expect(decide(empty({ pending: { rows: 3, oldest_sold_at: minsAgo(10) } }), null).alerts).toEqual([]);
        expect(decide(empty({ pending: { rows: 3, oldest_sold_at: minsAgo(300), oldest_recorded_at: minsAgo(2) } }), null).alerts).toEqual([]);
        expect(decide(empty({ pending: { rows: 3, oldest_sold_at: minsAgo(21) } }), null).alerts.map((a) => a.type)).toEqual(['stalled']);
        expect(decide(empty({ pending: { rows: 3, oldest_sold_at: minsAgo(21) } }), null, NOW, { stallMinutes: 30 }).alerts).toEqual([]);
    });

    it('errors: alert with the new count; nothing new -> nothing; more later -> only the increment', () => {
        const s = (count, msg = 'boom') => empty({ errors: { count, last_at: minsAgo(1), last_message: msg } });
        const r1 = decide(s(2), null);
        expect(r1.alerts).toEqual([{ type: 'errors', newCount: 2, total: 2, lastMessage: 'boom', lastAt: minsAgo(1) }]);
        expect(r1.nextState.errorsSeen).toBe(2);
        expect(decide(s(2), r1.nextState).alerts).toEqual([]);
        const later = new Date(Date.parse(NOW) + 61 * 60_000);
        const r3 = decide(s(5, 'again'), r1.nextState, later);
        expect(r3.alerts).toEqual([{ type: 'errors', newCount: 3, total: 5, lastMessage: 'again', lastAt: minsAgo(1) }]);
    });

    it('errors: a failure repeating every poster run reports at most once an hour', () => {
        const s = (count) => empty({ errors: { count, last_at: NOW, last_message: 'boom' } });
        const r1 = decide(s(1), null);
        const r2 = decide(s(3), r1.nextState, new Date(Date.parse(NOW) + 10 * 60_000));
        expect(r2.alerts).toEqual([]);
        expect(r2.nextState.errorsSeen).toBe(1);
        const r3 = decide(s(13), r2.nextState, new Date(Date.parse(NOW) + 60 * 60_000));
        expect(r3.alerts).toEqual([expect.objectContaining({ type: 'errors', newCount: 12, total: 13 })]);
    });

    it('switch off or no live item: no alerts at all; state follows silently', () => {
        const busy = empty({
            negative: { count: 1, items: [item('Lime', -2)] },
            pending: { rows: 9, oldest_sold_at: minsAgo(90) },
            errors: { count: 4, last_at: NOW, last_message: 'x' },
        });
        const off = decide({ ...busy, live_posting: false }, null);
        expect(off.alerts).toEqual([]);
        expect(off.nextState).toMatchObject({ negativeIds: ['id-Lime'], stalled: false, errorsSeen: 4 });
        expect(decide({ ...busy, live_items: 0 }, null).alerts).toEqual([]);
        // switched back on: what happened while off is not reported, a stall still is
        expect(decide(busy, off.nextState).alerts.map((a) => a.type)).toEqual(['stalled']);
    });
});

describe('stock live alert messages', () => {
    it('negative', () => {
        const items = ['A', 'B', 'C', 'D', 'E', 'F'].map((n) => item(`Item <${n}>`, -1));
        const text = buildStockLiveAlertMessage({ type: 'negative', items }, empty(), NOW);
        expect(text.split('\n')[0]).toBe('<b>สต๊อกติดลบ · 15:00</b>');
        expect(text).toContain('Item &lt;A&gt; −1 กก.');
        expect(text).not.toContain('Item &lt;F&gt;');
        expect(text).toContain('+1 รายการ');
        expect(text.split('\n').at(-1)).toBe('รับของเข้า หรือนับใหม่ เพื่อให้ยอดกลับมาตรง');
    });

    it('stalled', () => {
        expect(buildStockLiveAlertMessage({ type: 'stalled', rows: 4, oldestAt: minsAgo(25), stallMinutes: 20 }, empty(), NOW)).toBe([
            '<b>ระบบตัดสต๊อกค้าง · 15:00</b>',
            'มียอดขายรอตัด 4 รายการ นานเกิน 20 นาที',
            'การขายหน้าร้านไม่กระทบ ยอดสต๊อกจะตามทันเมื่อระบบกลับมา',
        ].join('\n'));
    });

    it('errors: escaped and truncated', () => {
        const text = buildStockLiveAlertMessage({ type: 'errors', newCount: 2, total: 5, lastMessage: `<bad> ${'y'.repeat(300)}`, lastAt: NOW }, empty(), NOW);
        const lines = text.split('\n');
        expect(lines[0]).toBe('<b>ตัดสต๊อกผิดพลาด · 15:00</b>');
        expect(lines[1]).toBe('ผิดพลาดใหม่ 2 ครั้ง (วันนี้ 5)');
        expect(lines[2].startsWith('<code>&lt;bad&gt; yyy')).toBe(true);
        expect(lines[2].endsWith('…</code>')).toBe(true);
        expect(lines[2].length).toBeLessThan(180);
    });
});
