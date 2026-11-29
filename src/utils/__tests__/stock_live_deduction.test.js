import { describe, it, expect } from 'vitest';
import {
    accuracyOf, liveReadiness, relativeCountTime, formatRatio, withReadiness, filterLiveRows,
    summarizeLiveRows, splitSelection, summarizeGoLive, describeSwitchResult, classifyLiveRpcError,
    isLiveDeducted, daysSince, START_OPTIONS, DEFAULT_START, afterGoLiveLine, postingConfirmLine,
    START_OPTION_NEEDS_UPDATE
} from '../stockLiveDeduction';

// Made-up rows. now = 2026-11-28 15:00 Bangkok.
const NOW = new Date('2026-11-28T08:00:00Z');
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3600000).toISOString();

const row = (over = {}) => ({
    stock_item_id: 'a',
    name: 'Item',
    category: 'bar',
    current_quantity: 10,
    unit_cost: 5,
    deduct_live_since: null,
    last_count_at: hoursAgo(20),
    pending_qty: 2,
    projected_qty: 8,
    prev_count_at: hoursAgo(80),
    latest_count_at: hoursAgo(20),
    actual_between_counts: 4,
    shadow_between_counts: 4,
    ...over
});

describe('accuracyOf', () => {
    it('returns recipe, real and ratio for a pair of counts', () => {
        expect(accuracyOf(row({ actual_between_counts: 5, shadow_between_counts: 4 })))
            .toEqual({ recipe: 4, actual: 5, ratio: 0.8 });
    });
    it('is null without a pair', () => {
        expect(accuracyOf(row({ prev_count_at: null }))).toBeNull();
        expect(accuracyOf(row({ latest_count_at: null, actual_between_counts: null }))).toBeNull();
    });
    it('has no ratio when real usage is 0 or less', () => {
        expect(accuracyOf(row({ actual_between_counts: 0 })).ratio).toBeNull();
        expect(accuracyOf(row({ actual_between_counts: -1 })).ratio).toBeNull();
    });
});

describe('liveReadiness', () => {
    const state = (over) => liveReadiness(row(over), NOW).state;

    it('live wins over everything else', () => {
        expect(state({ deduct_live_since: hoursAgo(20), last_count_at: null, unit_cost: 0 })).toBe('live');
    });
    it('ready: counted within 3 days, ratio in band, priced', () => {
        expect(state({})).toBe('ready');
        expect(state({ shadow_between_counts: 3, actual_between_counts: 4 })).toBe('ready');      // 0.75
        expect(state({ shadow_between_counts: 5.32, actual_between_counts: 4 })).toBe('ready');   // 1.33
    });
    it('count_first: never counted or last count older than 3 days', () => {
        expect(state({ last_count_at: null })).toBe('count_first');
        expect(state({ last_count_at: hoursAgo(72 + 1) })).toBe('count_first');
        expect(state({ last_count_at: hoursAgo(71) })).toBe('ready');
    });
    it('count_first comes before a bad ratio', () => {
        expect(state({ last_count_at: hoursAgo(100), shadow_between_counts: 1 })).toBe('count_first');
    });
    it('recipe_off: ratio outside the band', () => {
        expect(state({ shadow_between_counts: 2.9, actual_between_counts: 4 })).toBe('recipe_off');
        expect(state({ shadow_between_counts: 5.4, actual_between_counts: 4 })).toBe('recipe_off');
    });
    it('recipe_off: recipe usage while real usage is 0 or less', () => {
        expect(state({ shadow_between_counts: 2, actual_between_counts: 0 })).toBe('recipe_off');
        expect(state({ shadow_between_counts: 2, actual_between_counts: -1 })).toBe('recipe_off');
    });
    it('no_comparison: no pair, or nothing used on either side', () => {
        expect(state({ prev_count_at: null })).toBe('no_comparison');
        expect(state({ shadow_between_counts: 0, actual_between_counts: 0 })).toBe('no_comparison');
    });
    it('no_cost: otherwise ready but unit_cost is not above 0', () => {
        expect(state({ unit_cost: 0 })).toBe('no_cost');
        expect(state({ unit_cost: null })).toBe('no_cost');
    });
    it('flags will_go_negative from projected_qty, whatever the state', () => {
        expect(liveReadiness(row({ projected_qty: -0.5 }), NOW).willGoNegative).toBe(true);
        expect(liveReadiness(row({ projected_qty: 0 }), NOW).willGoNegative).toBe(false);
        expect(liveReadiness(row({ projected_qty: -1, deduct_live_since: hoursAgo(1) }), NOW).willGoNegative).toBe(true);
    });
});

describe('display helpers', () => {
    it('relativeCountTime uses Bangkok calendar days', () => {
        expect(relativeCountTime('2026-11-28T01:30:00Z', NOW)).toEqual({ day: 'วันนี้', time: '08:30' });
        // 23:30 Bangkok yesterday
        expect(relativeCountTime('2026-11-27T16:30:00Z', NOW)).toEqual({ day: 'เมื่อวาน', time: '23:30' });
        expect(relativeCountTime('2026-11-25T02:00:00Z', NOW).day).toBe('3 วันก่อน');
        expect(relativeCountTime(null, NOW)).toBeNull();
    });
    it('formatRatio', () => {
        expect(formatRatio(0.8)).toBe('80%');
        expect(formatRatio(1.234)).toBe('123%');
        expect(formatRatio(null)).toBe('—');
    });
    it('daysSince', () => {
        expect(daysSince(hoursAgo(49), NOW)).toBe(2);
        expect(daysSince(null, NOW)).toBeNull();
    });
});

describe('filters, summary and selection', () => {
    const rows = withReadiness([
        row({ stock_item_id: 'r1', category: 'bar' }),
        row({ stock_item_id: 'r2', category: 'kitchen', projected_qty: -1 }),
        row({ stock_item_id: 'l1', category: 'bar', deduct_live_since: hoursAgo(20), pending_qty: 0 }),
        row({ stock_item_id: 'c1', category: 'bar', last_count_at: null, pending_qty: 0 })
    ], NOW);

    it('filters by readiness and category', () => {
        expect(filterLiveRows(rows, { filter: 'ready' }).map(r => r.stock_item_id)).toEqual(['r1', 'r2']);
        expect(filterLiveRows(rows, { filter: 'live' }).map(r => r.stock_item_id)).toEqual(['l1']);
        expect(filterLiveRows(rows, { filter: 'all', category: 'bar' }).map(r => r.stock_item_id)).toEqual(['r1', 'l1', 'c1']);
        expect(filterLiveRows(rows, { filter: 'unknown' })).toHaveLength(4);
    });
    it('summarizes counts; negative counts live items only', () => {
        expect(summarizeLiveRows(rows)).toEqual({ total: 4, live: 1, ready: 2, negative: 0, notReady: 1 });
        const withLiveNeg = withReadiness([...rows, row({ stock_item_id: 'l2', deduct_live_since: hoursAgo(2), projected_qty: -3 })], NOW);
        expect(summarizeLiveRows(withLiveNeg).negative).toBe(1);
    });
    it('splits a selection into go-live and back-to-shadow', () => {
        const { toLive, toShadow } = splitSelection(rows, new Set(['r2', 'l1', 'c1']));
        expect(toLive.map(r => r.stock_item_id)).toEqual(['r2', 'c1']);
        expect(toShadow.map(r => r.stock_item_id)).toEqual(['l1']);
    });
    it('summarizes the go-live confirm', () => {
        const { toLive } = splitSelection(rows, new Set(['r1', 'r2', 'c1']));
        expect(summarizeGoLive(toLive, { fromLastCount: true })).toEqual({ count: 3, notReady: 1, negative: 1, withPending: 2 });
    });
    it('from now (the default): nothing goes negative because of going live', () => {
        const { toLive } = splitSelection(rows, new Set(['r1', 'r2', 'c1']));
        expect(summarizeGoLive(toLive)).toEqual({ count: 3, notReady: 1, negative: 0, withPending: 0 });
        expect(summarizeGoLive(toLive, { fromLastCount: false })).toEqual(summarizeGoLive(toLive));
    });
});

describe('start option and the lines around switching', () => {
    it('two options, from now is the default', () => {
        expect(DEFAULT_START).toBe('now');
        expect(START_OPTIONS.now).toMatchObject({ fromLastCount: false, label: 'เริ่มตัดจากตอนนี้', note: 'ยอดคงเหลือไม่เปลี่ยน ตัดเฉพาะยอดขายหลังจากนี้' });
        expect(START_OPTIONS.last_count).toMatchObject({ fromLastCount: true, label: 'หักย้อนถึงการนับครั้งล่าสุด' });
    });
    it('switch off, from now: selected, start set to now, nothing deducted yet', () => {
        const line = afterGoLiveLine({ posting: false, fromLastCount: false });
        expect(line).toContain('ระบบตัดจริงยังปิดอยู่');
        expect(line).toContain('ยังไม่มีการตัดสต๊อกจนกว่าจะเปิดระบบ');
        expect(line).toContain('ตั้งจุดเริ่มเป็นตอนนี้แล้ว');
        expect(line).not.toContain('ภายใน 5 นาที');
    });
    it('switch off, from last count: nothing deducted until on', () => {
        const line = afterGoLiveLine({ posting: false, fromLastCount: true });
        expect(line).toContain('ยังไม่มีการตัดสต๊อกจนกว่าจะเปิดระบบ');
        expect(line).toContain('ตั้งแต่นับครั้งล่าสุด');
        expect(line).not.toContain('ภายใน 5 นาที');
    });
    it('switch on, from now: later sales only, within 5 minutes', () => {
        expect(afterGoLiveLine({ posting: true, fromLastCount: false }))
            .toBe('ยอดคงเหลือไม่เปลี่ยน ตัดเฉพาะยอดขายหลังจากนี้ ยอดขายใหม่จะถูกตัดจากสต๊อกภายใน 5 นาที');
    });
    it('switch on, from last count: balances drop by sales since the count', () => {
        expect(afterGoLiveLine({ posting: true, fromLastCount: true }))
            .toBe('ยอดคงเหลือจะลดตามยอดขายตั้งแต่นับครั้งล่าสุด ภายใน 5 นาที จากนั้นขยับตามยอดขาย');
    });
    it('global switch confirm never claims a back-post or that it is already on', () => {
        const on = postingConfirmLine(true, 191);
        expect(on).toContain('191');
        expect(on).not.toContain('นับครั้งล่าสุด');
        expect(on.startsWith('เปิดแล้ว')).toBe(false);
        expect(postingConfirmLine(true, 0)).toContain('ยังไม่มีรายการที่เลือกไว้');
        expect(postingConfirmLine(false, 3)).toContain('ปิดแล้วหยุดตัดทุกรายการ');
    });
    it('a missing three-argument function reads as missing (no fallback is made)', () => {
        expect(classifyLiveRpcError({ code: 'PGRST202', message: 'Could not find the function public.set_stock_live_deduction(p_from_last_count, p_item_ids, p_live) in the schema cache' })).toBe('missing');
        expect(START_OPTION_NEEDS_UPDATE).toContain('ฐานข้อมูลต้องอัปเดตก่อน');
    });
});

describe('RPC results and errors', () => {
    it('groups per-item results in a stable order with names', () => {
        const out = describeSwitchResult({
            success: true, live: true, changed: 1,
            items: [
                { stock_item_id: 'x', name: null, status: 'not_stocked' },
                { stock_item_id: 'y', name: 'Item Y', status: 'live' },
                { stock_item_id: 'z', name: null, status: 'not_found' },
                { stock_item_id: 'w', name: 'Item W', status: 'already_live' }
            ]
        }, { x: 'Item X' });
        expect(out.changed).toBe(1);
        expect(out.groups.map(g => [g.status, g.ok, g.items.map(i => i.name)])).toEqual([
            ['live', true, ['Item Y']],
            ['already_live', true, ['Item W']],
            ['not_stocked', false, ['Item X']],
            ['not_found', false, ['ไม่ทราบชื่อ']]
        ]);
    });
    it('handles an empty result', () => {
        expect(describeSwitchResult(null)).toEqual({ changed: 0, groups: [] });
    });
    it('classifies errors', () => {
        expect(classifyLiveRpcError({ code: 'PGRST202', message: 'Could not find the function' })).toBe('missing');
        expect(classifyLiveRpcError({ code: '42501', message: 'Not authorized: owner/admin login required' })).toBe('not_admin');
        expect(classifyLiveRpcError({ code: 'P0001', message: 'Not authorized: owner/admin login required' })).toBe('not_admin');
        expect(classifyLiveRpcError({ code: '57014', message: 'timeout' })).toBe('other');
        expect(classifyLiveRpcError(null)).toBeNull();
    });
    it('isLiveDeducted needs the item flag and the global switch', () => {
        expect(isLiveDeducted({ deduct_live_since: hoursAgo(1) }, true)).toBe(true);
        expect(isLiveDeducted({ deduct_live_since: hoursAgo(1) }, false)).toBe(false);
        expect(isLiveDeducted({ deduct_live_since: null }, true)).toBe(false);
    });
});
