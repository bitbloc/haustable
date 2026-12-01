import { describe, it, expect, vi } from 'vitest';

vi.mock('../../lib/supabaseClient', () => ({ supabase: {} }));

import {
    buildCostColumn,
    expensesByCategory,
    laborFromHr,
    monthsForView,
    stepMonth,
    sumColumns,
    summarizeBills,
    withInputs,
} from '../financialCosts';
import { isPaidBill } from '../monthlyOwnerReport';

// Dummy figures only.
const bill = (total, items = [], extra = {}) => ({ status: 'completed', total_amount: total, table_id: 1, order_items: items, ...extra });
const line = (price, qty, cost, status = 'served') => ({ price_at_time: price, quantity: qty, cost_at_sale: cost, status });

describe('monthsForView', () => {
    const today = '2026-12-01';
    it('day view covers the day\'s month', () => {
        expect(monthsForView('day', { selectedDate: '2026-11-15' }, { today })).toEqual(['2026-11']);
    });
    it('month view shows the month and the two before it, compact only the month', () => {
        expect(monthsForView('month', { selectedMonth: '2026-11' }, { today })).toEqual(['2026-09', '2026-10', '2026-11']);
        expect(monthsForView('month', { selectedMonth: '2026-01' }, { today })).toEqual(['2025-11', '2025-12', '2026-01']);
        expect(monthsForView('month', { selectedMonth: '2026-11' }, { today, compact: true })).toEqual(['2026-11']);
    });
    it('leaves out future months', () => {
        expect(monthsForView('month', { selectedMonth: '2027-01' }, { today })).toEqual([]);
        expect(monthsForView('year', { selectedYear: '2026' }, { today })).toHaveLength(12);
        expect(monthsForView('year', { selectedYear: '2026' }, { today: '2026-03-10' })).toEqual(['2026-01', '2026-02', '2026-03']);
    });
    it('steps across years', () => {
        expect(stepMonth('2026-01', -1)).toBe('2025-12');
        expect(stepMonth('2026-12', 1)).toBe('2027-01');
    });
});

describe('isPaidBill keeps LINE MAN out', () => {
    it('drops LINE MAN and unpaid bills', () => {
        expect(isPaidBill(bill(100))).toBe(true);
        expect(isPaidBill(bill(0, [line(0, 1, 20)], { source: 'lineman' }))).toBe(false);
        expect(isPaidBill(bill(0, [line(0, 1, 20)], { payment_method: 'lineman' }))).toBe(false);
        expect(isPaidBill(bill(100, [], { status: 'pending' }))).toBe(false);
    });
});

describe('summarizeBills', () => {
    it('sums net sales and recipe cost of costed lines only', () => {
        const s = summarizeBills([
            bill(300, [line(100, 2, 30), line(100, 1, 0)]),
            bill(200, [line(200, 1, 50), line(100, 1, 40, 'void')]),
        ]);
        expect(s.net).toBe(500);
        expect(s.bills).toBe(2);
        expect(s.recipeCost).toBe(110);
        expect(s.costedRevenue).toBe(400);
        expect(s.lineRevenue).toBe(500);
    });
});

describe('laborFromHr', () => {
    const hr = { gross: 3000, byDay: [{ date: '2026-12-01', labor: 100 }, { date: '2026-12-02', labor: 120 }, { date: '2026-12-03', labor: 90 }] };
    it('uses gross for a finished month', () => {
        expect(laborFromHr(hr, '2026-11', { today: '2026-12-02' })).toBe(3000);
    });
    it('sums days so far for the current month', () => {
        expect(laborFromHr(hr, '2026-12', { today: '2026-12-02' })).toBe(220);
    });
    it('gives one day\'s estimate', () => {
        expect(laborFromHr(hr, '2026-12', { day: '2026-12-03' })).toBe(90);
    });
    it('is null without HR', () => {
        expect(laborFromHr(null, '2026-11')).toBeNull();
    });
});

describe('buildCostColumn', () => {
    const sales = { net: 10000, bills: 20, recipeCost: 2400, costedRevenue: 8000, lineRevenue: 10000 };
    const expenses = expensesByCategory([
        { category: 'raw_material', amount: 2000 },
        { category: 'raw_material', amount: '1000' },
        { category: 'staff_wages', amount: 2500 },
        { category: 'utilities', amount: 800 },
        { category: 'marketing', amount: 300 },
        { category: 'other', amount: 200 },
    ]);

    it('takes food cost from purchases and labour from HR without counting wages twice', () => {
        const c = buildCostColumn({ key: 'm', label: 'm', sales, expenses, labor: 2800 });
        expect(c.rawMaterial).toBe(3000);
        expect(c.rawPct).toBe(30);
        expect(c.labor).toBe(2800);
        expect(c.laborSource).toBe('hr');
        expect(c.prime).toBe(5800);
        expect(c.primePct).toBe(58);
        expect(c.otherTotal).toBe(1000); // utilities + other; not raw material, wages or ads
        expect(c.ads).toBe(300);
        expect(c.result).toBe(10000 - 5800 - 1000 - 300);
        expect(c.recipePct).toBe(30); // 2400 / 8000 costed revenue
        expect(c.recipeCoveragePct).toBe(80);
    });

    it('falls back to recorded wages when HR is unavailable', () => {
        const c = buildCostColumn({ key: 'm', label: 'm', sales, expenses, labor: null });
        expect(c.labor).toBe(2500);
        expect(c.laborSource).toBe('expense');
    });

    it('flags rent and utilities not recorded for the month', () => {
        expect(buildCostColumn({ key: 'm', label: 'm', sales, expenses }).missing).toEqual(['rent']);
        expect(buildCostColumn({ key: 'm', label: 'm', sales, expenses, checkMissing: false }).missing).toEqual([]);
    });

    it('gives no prime cost percentage without any labour figure', () => {
        const c = buildCostColumn({ key: 'm', label: 'm', sales, expenses: { raw_material: 1000 }, labor: null });
        expect(c.laborSource).toBeNull();
        expect(c.primePct).toBeNull();
    });

    it('does not flag rent for a month without sales', () => {
        expect(buildCostColumn({ key: 'm', label: 'm', sales: { net: 0 }, expenses: {} }).missing).toEqual([]);
    });

    it('gives no percentages without sales', () => {
        const c = buildCostColumn({ key: 'm', label: 'm', sales: { net: 0 }, expenses, labor: 100 });
        expect(c.rawPct).toBeNull();
        expect(c.result).toBe(-(3000 + 100 + 1000 + 300));
    });
});

describe('sumColumns', () => {
    const s1 = { net: 1000, bills: 2, recipeCost: 0, costedRevenue: 0, lineRevenue: 1000 };
    const s2 = { net: 3000, bills: 5, recipeCost: 600, costedRevenue: 2000, lineRevenue: 3000 };
    const e1 = { raw_material: 500, rent: 100 };
    const e2 = { raw_material: 700, staff_wages: 900 };

    it('adds months up, HR labour included', () => {
        const cols = [
            withInputs(buildCostColumn({ key: 'a', label: 'a', sales: s1, expenses: e1, labor: 400 }), s1, e1),
            withInputs(buildCostColumn({ key: 'b', label: 'b', sales: s2, expenses: e2, labor: 600 }), s2, e2),
        ];
        const t = sumColumns(cols);
        expect(t.net).toBe(4000);
        expect(t.rawMaterial).toBe(1200);
        expect(t.rawPct).toBe(30);
        expect(t.labor).toBe(1000);
        expect(t.laborSource).toBe('hr');
        expect(t.result).toBe(4000 - 1200 - 1000 - 100);
        expect(t.recipePct).toBe(30);
    });

    it('mixes HR and recorded wages month by month', () => {
        const cols = [
            withInputs(buildCostColumn({ key: 'a', label: 'a', sales: s1, expenses: e1, labor: 400 }), s1, e1),
            withInputs(buildCostColumn({ key: 'b', label: 'b', sales: s2, expenses: e2, labor: null }), s2, e2),
        ];
        const t = sumColumns(cols);
        expect(t.labor).toBe(1300);
        expect(t.laborSource).toBe('mixed');
        expect(t.result).toBe(4000 - 1200 - 1300 - 100);
    });
});
