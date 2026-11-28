import { describe, it, expect } from 'vitest';
import { rankVariance, summarizeRanking, shopDayRange, buildStockCard, reasonLabel, suggestSpotCount, rankByCounter, groupCountSessions, buildStockPriorityQueue } from '../stockReports';
import { shopDayOf } from '../stockCount';

const row = (id, name, variance, value, extra = {}) => ({
    stock_item_id: id, name, unit: 'kg', closing_qty: 1, variance, variance_value: value,
    expected_close: 10, unit_cost: 100, ...extra
});

describe('shopDayRange', () => {
    it('lists the days ending at the given day, oldest first', () => {
        expect(shopDayRange('2026-11-14', 3)).toEqual(['2026-11-12', '2026-11-13', '2026-11-14']);
        expect(shopDayRange('2026-03-01', 2)).toEqual(['2026-02-28', '2026-03-01']);
    });
});

describe('rankVariance', () => {
    const days = [
        { day: '2026-11-12', rows: [row('pork', 'หมู', -2, -360), row('milk', 'นม', 0.1, 5), row('ice', 'น้ำแข็ง', null, null, { closing_qty: null })] },
        { day: '2026-11-13', rows: [row('pork', 'หมู', -1, -180), row('milk', 'นม', -3, -150)] },
        { day: '2026-11-14', rows: [row('pork', 'หมู', 0.5, 90)] }
    ];
    const ranked = rankVariance(days);

    it('adds up counted days only and puts the biggest loss first', () => {
        expect(ranked.map(r => r.stock_item_id)).toEqual(['pork', 'milk']);
        expect(ranked[0]).toMatchObject({ daysCounted: 3, abnormalDays: 2, variance: -2.5, value: -450, shortValue: -540, lastDay: '2026-11-14' });
        expect(ranked[1]).toMatchObject({ daysCounted: 2, abnormalDays: 1, variance: -2.9, value: -145, shortValue: -150 });
    });

    it('summarizes the ranking', () => {
        expect(summarizeRanking(ranked)).toEqual({ items: 2, withAbnormal: 2, shortValue: -690, netValue: -595 });
    });
});

describe('buildStockCard', () => {
    const tx = [
        { created_at: '2026-11-13T03:00:00Z', reason: 'purchase', quantity_change: 5, balance_after: 12, performed_by: 'ก้อง' },
        { created_at: '2026-11-13T15:00:00Z', reason: 'count_adjust', quantity_change: -1.5, balance_after: 10.5, performed_by: 'ปุ้ย', note: 'นับปิด' },
        { created_at: '2026-11-12T22:30:00Z', reason: 'waste', quantity_change: -0.5, balance_after: 7, performed_by: 'ก้อง' }
    ];
    const card = buildStockCard(tx, [{ shop_day: '2026-11-13', quantity: 2.25, order_lines: 9 }],
        [{ sold_at: '2026-11-13T12:00:00Z', quantity: 0.25 }], shopDayOf);

    it('groups by shop day, newest first, with computed usage at the end of the day', () => {
        expect(card.map(d => d.day)).toEqual(['2026-11-13']);
        const d = card[0];
        // 22:30 UTC on the 12th is 05:30 Bangkok on the 13th, so it belongs to the 13th
        expect(d.ledger.map(r => r.label)).toEqual(['ปรับตามนับ', 'รับเข้า', 'ของเสีย']);
        expect(d.netLedger).toBe(3);
        expect(d.computed).toEqual([
            { kind: 'sales', day: '2026-11-13', label: 'ใช้ตามยอดขาย (คำนวณจากสูตร)', change: -2.25, total: 2.25, posted: 0, lines: 9 },
            { kind: 'removed_waste', day: '2026-11-13', label: 'ทำแล้วทิ้ง (จากบิล)', change: -0.25 }
        ]);
    });

    it('labels rows written before the ledger reasons existed', () => {
        expect(reasonLabel({ transaction_type: 'in' })).toBe('รับเข้า');
        expect(reasonLabel({ transaction_type: 'out' })).toBe('เบิกออก');
        expect(reasonLabel({ reason: 'staff_meal' })).toBe('พนักงานกิน');
        expect(reasonLabel({ reason: 'adjust', quantity_change: 1 })).toBe('ปรับเพิ่ม');
        expect(reasonLabel({ reason: 'adjust', quantity_change: -2 })).toBe('เบิกอื่น');
    });
});

describe('suggestSpotCount', () => {
    const items = [
        { id: 'pork', current_quantity: 2, cost: 150 },
        { id: 'whisky', current_quantity: 3, cost: 900 },
        { id: 'milk', current_quantity: 10, cost: 50 },
        { id: 'salt', current_quantity: 5, cost: 10 },
        { id: 'gin', current_quantity: 1, cost: 1200 }
    ];
    const unitCostOf = (i) => i.cost;
    const now = new Date('2026-11-15T12:00:00Z');

    it('puts recent losses first, then valuable stock not counted lately', () => {
        const ranked = [
            { stock_item_id: 'pork', shortValue: -540, abnormalDays: 2 },
            { stock_item_id: 'milk', shortValue: 0, abnormalDays: 0 }
        ];
        const lastCounted = new Map([['whisky', '2026-11-15T08:00:00Z'], ['gin', '2026-11-10T08:00:00Z']]);
        const res = suggestSpotCount({ ranked, items, lastCounted, unitCostOf, now, limit: 3 });
        expect(res.map(r => r.item.id)).toEqual(['pork', 'gin', 'milk']);
        expect(res[0].why).toBe('ขาดสะสม ฿540');
        expect(res[1].why).toBe('มูลค่าในระบบ ฿1,200 ยังไม่ได้นับ 3 วัน');
    });
});

describe('rankByCounter', () => {
    it('adds up each closing counter\'s days', () => {
        const days = [
            { day: '2026-11-12', rows: [row('pork', 'หมู', -2, -360), row('milk', 'นม', 0.1, 5)] },
            { day: '2026-11-13', rows: [row('pork', 'หมู', -1, -180)] },
            { day: '2026-11-14', rows: [row('pork', 'หมู', 0.2, 36, { closing_qty: null })] }
        ];
        const by = new Map([['2026-11-12', ['ก้อง']], ['2026-11-13', ['ปุ้ย', 'ปุ้ย']]]);
        expect(rankByCounter(days, by)).toEqual([
            { name: 'ก้อง', days: 1, items: 2, abnormal: 1, shortValue: -360 },
            { name: 'ปุ้ย', days: 1, items: 1, abnormal: 1, shortValue: -180 }
        ]);
    });
});

describe('summarizeWithdrawals', () => {
    it('splits withdrawals by reason and skips count corrections and stock in', async () => {
        const { summarizeWithdrawals } = await import('../stockReports');
        const rows = summarizeWithdrawals([
            { stock_item_id: 'a', quantity_change: -2, reason: 'waste', stock_items: { name: 'นม', unit: 'ขวด' } },
            { stock_item_id: 'a', quantity_change: -1, reason: 'staff_meal', stock_items: { name: 'นม', unit: 'ขวด' } },
            { stock_item_id: 'a', quantity_change: -0.5, reason: null, transaction_type: 'out', stock_items: { name: 'นม', unit: 'ขวด' } },
            { stock_item_id: 'a', quantity_change: -3, reason: 'count_adjust', stock_items: { name: 'นม', unit: 'ขวด' } },
            { stock_item_id: 'a', quantity_change: 5, reason: 'purchase', stock_items: { name: 'นม', unit: 'ขวด' } },
            { stock_item_id: 'b', quantity_change: -10, reason: 'production_out', stock_items: { name: 'ชา', unit: 'g' } }
        ]);
        expect(rows.map(r => r.stock_item_id)).toEqual(['b', 'a']);
        expect(rows[1]).toMatchObject({ waste: 2, staff_meal: 1, other: 0.5, production_out: 0, total: 3.5, count: 3 });
        expect(rows[0]).toMatchObject({ production_out: 10, total: 10 });
    });

    it('filters ledger rows for the history list', async () => {
        const { TX_FILTERS } = await import('../stockReports');
        const tx = [
            { quantity_change: 4, reason: 'purchase' },
            { quantity_change: -1, reason: 'waste' },
            { quantity_change: -2, reason: 'count_adjust' },
            { quantity_change: 3, transaction_type: 'set' }
        ];
        expect(tx.filter(TX_FILTERS.in)).toHaveLength(1);
        expect(tx.filter(TX_FILTERS.out)).toHaveLength(1);
        expect(tx.filter(TX_FILTERS.count)).toHaveLength(2);
        expect(tx.filter(TX_FILTERS.all)).toHaveLength(4);
    });

    it('keeps live-poster rows out of every view except "sale"', async () => {
        const { TX_FILTERS, reasonLabel: label } = await import('../stockReports');
        const tx = [
            { quantity_change: 4, reason: 'purchase' },
            { quantity_change: -2, reason: 'sale', ref_type: 'sale_post' },
            { quantity_change: 1, reason: 'sale_void', ref_type: 'sale_post' },
            { quantity_change: -1, reason: 'waste', ref_type: 'sale_post' },
            { quantity_change: -1, reason: 'waste' }
        ];
        expect(tx.filter(TX_FILTERS.all)).toHaveLength(2);
        expect(tx.filter(TX_FILTERS.in)).toHaveLength(1);
        expect(tx.filter(TX_FILTERS.out)).toHaveLength(1);
        expect(tx.filter(TX_FILTERS.sale)).toHaveLength(3);
        expect(label(tx[1])).toBe('ขายตามสูตร');
        expect(label(tx[2])).toBe('คืนจากรายการที่ยกเลิก');
    });
});

describe('buildStockCard with live-deduction rows', () => {
    it('does not show posted shadow usage or waste a second time next to the poster rows', () => {
        const tx = [
            { created_at: '2026-11-23T08:05:00Z', reason: 'sale', ref_type: 'sale_post', quantity_change: -0.2, balance_after: 4.8, performed_by: 'System' },
            { created_at: '2026-11-23T08:05:00Z', reason: 'waste', ref_type: 'sale_post', quantity_change: -0.1, balance_after: 4.7, performed_by: 'System' }
        ];
        const card = buildStockCard(
            tx,
            [{ shop_day: '2026-11-23', quantity: 0.3, order_lines: 3 }],
            [
                { sold_at: '2026-11-23T08:00:00Z', quantity: 0.1, ledger_state: 'posted' },
                { sold_at: '2026-11-23T09:00:00Z', quantity: 0.05, ledger_state: null }
            ],
            shopDayOf,
            [
                { sold_at: '2026-11-23T08:00:00Z', menu_name: 'เมนู ก', source: 'recipe', quantity: 0.2, order_quantity: 2, ledger_state: 'posted' },
                { sold_at: '2026-11-23T09:00:00Z', menu_name: 'เมนู ข', source: 'recipe', quantity: 0.1, order_quantity: 1, ledger_state: null }
            ]
        );
        const d = card[0];
        expect(d.ledger.map(r => r.label).sort()).toEqual(['ของเสีย', 'ขายตามสูตร'].sort());
        const sales = d.computed.find(c => c.kind === 'sales');
        expect([sales.total, sales.posted, sales.change]).toEqual([0.3, 0.2, -0.1]);
        expect(d.computed.find(c => c.kind === 'removed_waste').change).toBe(-0.05);
    });

    it('drops the waste line when every waste row is posted', () => {
        const card = buildStockCard([], [], [{ sold_at: '2026-11-23T08:00:00Z', quantity: 0.1, ledger_state: 'posted' }], shopDayOf);
        expect(card).toEqual([]);
    });
});

describe('buildStockPriorityQueue and live items', () => {
    const items = [
        { id: 'gin', name: 'จิน', unit: 'bottle', current_quantity: 1, reorder_point: 0.8, deduct_live_since: '2026-11-22T12:00:00Z' }
    ];
    const shadowByItem = { gin: { qty7d: 0.5, sinceCount: 0.5, activeDays: 4 } };
    const args = { items, shadowByItem, lastCountByItem: { gin: '2026-11-22T12:00:00Z' }, now: new Date('2026-11-23T12:00:00Z') };

    it('subtracts shadow usage while the switch is off (nothing posted yet)', () => {
        const q = buildStockPriorityQueue({ ...args, livePosting: false });
        expect(q.map(x => x.kind)).toEqual(['projected_low']);
    });
    it('does not subtract it again once the balance moves with sales', () => {
        const q = buildStockPriorityQueue({ ...args, livePosting: true });
        expect(q).toEqual([]);
    });
});

import { formatPackQty } from '../stockCount';

describe('formatPackQty: packs plus loose pieces instead of pack decimals', () => {
    const cups = { factor: 50, packUnit: 'แพ็ค', usageUnit: 'glass' };
    it('writes whole packs and the loose remainder', () => {
        expect(formatPackQty(14.98, cups)).toBe('14 แพ็ค 49 แก้ว');
        expect(formatPackQty(15, cups)).toBe('15 แพ็ค');
        expect(formatPackQty(0.02, cups)).toBe('1 แก้ว');
        expect(formatPackQty(0, cups)).toBe('0');
    });
    it('keeps the sign for shortfalls', () => {
        expect(formatPackQty(-0.02, { factor: 1000, packUnit: 'pack', usageUnit: 'g' })).toBe('-20 ก.');
        expect(formatPackQty(-1.2, cups)).toBe('-1 แพ็ค 10 แก้ว');
    });
    it('handles float noise without showing 50 of 50', () => {
        expect(formatPackQty(1.29, { factor: 110, packUnit: 'แพ็ค', usageUnit: 'pcs' })).toBe('1 แพ็ค 31.9 ชิ้น');
        expect(formatPackQty(2.9999999, cups)).toBe('3 แพ็ค');
    });
    it('writes liquids and weights as whole ml / g with short units', () => {
        expect(formatPackQty(5.9667, { factor: 1000, packUnit: 'แกลอน', usageUnit: 'ml' })).toBe('5 แกลอน 967 มล.');
        expect(formatPackQty(-2.5, { factor: 1000, packUnit: 'kg', usageUnit: 'g' })).toBe('-2 กก. 500 ก.');
        expect(formatPackQty(0.0002, { factor: 1000, packUnit: 'bottle', usageUnit: 'ml' })).toBe('<1 มล.');
    });
    it('returns null when there is no conversion, so the plain number is shown', () => {
        expect(formatPackQty(2.5, { factor: 1, packUnit: 'kg', usageUnit: 'kg' })).toBeNull();
        expect(formatPackQty(null, cups)).toBeNull();
    });
});

describe('groupCountSessions, per-item counter ranking, and shadow menu breakdown', () => {
    it('collapses dozens of single-item spot sessions into one group per staff and kind', () => {
        const grouped = groupCountSessions([
            { id: '1', kind: 'spot', performed_by: 'casper', line_count: 1, created_at: '2026-11-21T05:05:00Z' },
            { id: '2', kind: 'spot', performed_by: 'casper', line_count: 1, created_at: '2026-11-21T13:10:00Z' },
            { id: '3', kind: 'spot', performed_by: 'Kanchanit', line_count: 1, created_at: '2026-11-21T13:42:00Z' },
            { id: '4', kind: 'closing', performed_by: 'ก้อง', line_count: 15, blind: true, created_at: '2026-11-21T15:00:00Z' }
        ]);
        expect(grouped.map(g => `${g.kind}:${g.performedBy}:${g.lineCount}`)).toEqual([
            'closing:ก้อง:15',
            'spot:casper:2',
            'spot:Kanchanit:1'
        ]);
        expect(grouped[1]).toMatchObject({ sessionsCount: 2, firstAt: '2026-11-21T05:05:00Z', lastAt: '2026-11-21T13:10:00Z' });
    });

    it('attributes items to exact counters when counterByDayItem is supplied', () => {
        const days = [
            { day: '2026-11-21', rows: [row('pork', 'หมู', -2, -360), row('milk', 'นม', -1, -120)] }
        ];
        const byItem = new Map([['2026-11-21:pork', 'casper'], ['2026-11-21:milk', 'Kanchanit']]);
        expect(rankByCounter(days, new Map(), undefined, byItem)).toEqual([
            { name: 'casper', days: 1, items: 1, abnormal: 1, shortValue: -360 },
            { name: 'Kanchanit', days: 1, items: 1, abnormal: 1, shortValue: -120 }
        ]);
    });

    it('attaches per-menu breakdown to shadow sales lines in buildStockCard when shadowDetails provided', () => {
        const card = buildStockCard(
            [],
            [{ shop_day: '2026-11-23', quantity: 0.3, order_lines: 3 }],
            [],
            shopDayOf,
            [
                { sold_at: '2026-11-23T06:00:00Z', menu_name: 'แกงส้มชะอมกุ้ง', source: 'recipe', quantity: 0.2, order_quantity: 2 },
                { sold_at: '2026-11-23T07:00:00Z', menu_name: 'แกงส้มปลาทอด', source: 'option', quantity: 0.1, order_quantity: 1 }
            ]
        );
        expect(card[0].computed[0].breakdown).toEqual([
            { name: 'แกงส้มชะอมกุ้ง', source: 'recipe', qty: 0.2, orders: 2 },
            { name: 'แกงส้มปลาทอด', source: 'option', qty: 0.1, orders: 1 }
        ]);
    });

    it('builds a shop-floor priority queue: suspect balances first, then selling-low/zero, then stale active', () => {
        const items = [
            { id: 'leaf', name: 'ใบเหลียง', unit: 'kg', usage_unit: 'g', conversion_factor: 1000, current_quantity: 943.5 },
            { id: 'tea', name: 'เบสชาไทย', unit: 'portion', usage_unit: 'ml', conversion_factor: 1300, current_quantity: 0 },
            { id: 'cup', name: 'แก้วสกรีน 16 ออนซ์', unit: 'pack', usage_unit: 'glass', conversion_factor: 50, current_quantity: 14, reorder_point: 2 },
            { id: 'beer', name: 'เบียร์สิงห์', unit: 'crate', usage_unit: 'bottle', conversion_factor: 12, current_quantity: 2, reorder_point: 1.5 },
            { id: 'idle', name: 'ธูปไหว้พระ', unit: 'unit', current_quantity: 0 }
        ];
        const queue = buildStockPriorityQueue({
            items,
            shadowByItem: {
                tea: { qty7d: 1.66, sinceCount: 1.66, activeDays: 5 },
                cup: { qty7d: 0.68, sinceCount: 0.68, activeDays: 6 },
                beer: { qty7d: 1.0, sinceCount: 0.8, activeDays: 4 }
            },
            lastCountByItem: { beer: '2026-11-22T12:00:00Z' },
            now: new Date('2026-11-23T12:00:00Z'),
            limit: 6
        });
        expect(queue.map(q => q.item.id)).toEqual(['leaf', 'tea', 'beer', 'cup']);
        expect(queue[0].badge).toBe('ยอดผิดปกติ');
        expect(queue[1].reason).toContain('สูตร');
        expect(queue[2].badge).toBe('ใกล้ถึงจุดสั่ง');
        expect(queue[3].badge).toBe('ควรนับเช็ก');
    });
});
