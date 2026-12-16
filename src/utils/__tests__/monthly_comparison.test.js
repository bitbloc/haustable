import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const tables = vi.hoisted(() => ({ bookings: [], store_expenses: [] }));
vi.mock('../../lib/supabaseClient', () => {
    // Enough of the query builder for the report: date-range filters, then rows.
    const from = (table) => {
        const tests = [];
        const at = (v) => (String(v).length === 10 ? v : new Date(v).getTime());
        const q = {
            select: () => q,
            order: () => q,
            gte: (col, v) => { tests.push((r) => at(r[col]) >= at(v)); return q; },
            lte: (col, v) => { tests.push((r) => at(r[col]) <= at(v)); return q; },
            range: () => q,
            then: (ok, fail) => Promise.resolve({ data: tables[table].filter((r) => tests.every((t) => t(r))), error: null }).then(ok, fail),
        };
        return q;
    };
    return { supabase: { from } };
});

import { buildComparison, comparisonWindow, delta, isOldPosSummary, laborUpTo, menuMovers, withLabor } from '../monthlyComparison';
import { buildMonthlyOwnerReport, buildReportPrompt } from '../monthlyOwnerReport';

// Dummy figures only.
const item = (name, qty, price) => ({ quantity: qty, price_at_time: price, cost_at_sale: 10, status: 'served', custom_name: name });
const bill = (date, total, items = [], extra = {}) => ({
    status: 'completed', booking_time: `${date}T19:00:00+07:00`, total_amount: total, pax: 2, table_id: 1, booking_type: 'dine_in', order_items: items, ...extra,
});
const expense = (date, category, amount) => ({ expense_date: date, category, amount });
const hr = (ym, perDay, days, gross) => ({
    gross, byDay: Array.from({ length: days }, (_, i) => ({ date: `${ym}-${String(i + 1).padStart(2, '0')}`, labor: perDay })),
});

describe('comparisonWindow', () => {
    it('a finished month is compared whole', () => {
        expect(comparisonWindow('2026-11', '2026-12-16')).toEqual({ month: '2026-11', prevMonth: '2026-10', days: 30, prevDays: 31, partial: false });
    });
    it('a running month stops at yesterday, on both sides', () => {
        expect(comparisonWindow('2026-12', '2026-12-16')).toEqual({ month: '2026-12', prevMonth: '2026-11', days: 15, prevDays: 15, partial: true });
    });
    it('never asks a short month for dates it does not have', () => {
        expect(comparisonWindow('2027-03', '2027-03-31')).toMatchObject({ prevMonth: '2027-02', days: 30, prevDays: 28 });
    });
    it('crosses the year, and gives nothing on the 1st or for a future month', () => {
        expect(comparisonWindow('2027-01', '2027-01-10')).toMatchObject({ prevMonth: '2026-12', days: 9, prevDays: 9 });
        expect(comparisonWindow('2026-12', '2026-12-01')).toBeNull();
        expect(comparisonWindow('2027-01', '2026-12-16')).toBeNull();
    });
});

describe('delta', () => {
    it('gives baht and percent, and no percent from zero', () => {
        expect(delta(90, 100)).toEqual({ diff: -10, pct: -10 });
        expect(delta(50, 0)).toEqual({ diff: 50, pct: null });
        expect(delta(null, 100)).toBeNull();
    });
});

describe('laborUpTo', () => {
    it('uses gross for a whole month and daily estimates for part of one', () => {
        const h = hr('2026-11', 100, 30, 3100);
        expect(laborUpTo(h, '2026-11', 30)).toBe(3100);
        expect(laborUpTo(h, '2026-11', 15)).toBe(1500);
    });
    it('is null when HR has nothing', () => {
        expect(laborUpTo(null, '2026-11', 15)).toBeNull();
        expect(laborUpTo({ gross: 0, byDay: [] }, '2026-11', 30)).toBeNull();
    });
});

describe('menuMovers', () => {
    it('ranks rises and falls, including new and dropped items', () => {
        const m = menuMovers(
            [{ name: 'A', units: 5, revenue: 500 }, { name: 'New', units: 1, revenue: 80 }, { name: 'Same', units: 1, revenue: 10 }],
            [{ name: 'A', units: 2, revenue: 200 }, { name: 'Gone', units: 3, revenue: 300 }, { name: 'Same', units: 1, revenue: 10 }],
        );
        expect(m.up).toEqual([{ name: 'A', units: 5, prevUnits: 2, diff: 300 }, { name: 'New', units: 1, prevUnits: 0, diff: 80 }]);
        expect(m.down).toEqual([{ name: 'Gone', units: 0, prevUnits: 3, diff: -300 }]);
    });
});

describe('isOldPosSummary', () => {
    it('reads the old POS import mark', () => {
        expect(isOldPosSummary({ staff_remark: 'POS เก่า (POS ID: H1, บิล: 1)' })).toBe(true);
        expect(isOldPosSummary({ staff_remark: 'Paid by cash' })).toBe(false);
        expect(isOldPosSummary({})).toBe(false);
    });
});

describe('buildMonthlyOwnerReport comparison', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-16T15:00:00+07:00'));
    });
    afterEach(() => { vi.useRealTimers(); });

    it('counts the same dates in both months and leaves today and LINE MAN out', async () => {
        tables.bookings = [
            bill('2026-11-01', 1000, [item('Soup', 10, 100)]),
            bill('2026-11-15', 1000, [item('Rice', 10, 100)]),
            bill('2026-11-16', 5000), // after the window
            bill('2026-12-02', 1500, [item('Soup', 15, 100)]),
            bill('2026-12-03', 0, [item('Soup', 9, 0)], { source: 'lineman' }),
            bill('2026-12-16', 700), // today
        ];
        tables.store_expenses = [
            expense('2026-11-05', 'raw_material', 400), expense('2026-11-27', 'rent', 900), expense('2026-11-28', 'utilities', 100),
            expense('2026-12-05', 'raw_material', 600), expense('2026-12-16', 'raw_material', 50),
        ];
        const report = await buildMonthlyOwnerReport('2026-12');
        const c = report.comparison;
        expect(report.sales.net).toBe(2200); // the page's own total still runs to today
        expect(c.cur).toMatchObject({ net: 1500, bills: 1, openDays: 1, perOpenDay: 1500, rawMaterial: 600, rawPct: 40 });
        expect(c.prev).toMatchObject({ net: 2000, bills: 2, openDays: 2, perOpenDay: 1000, rawMaterial: 400, rawPct: 20 });
        expect(c.change.net).toEqual({ diff: -500, pct: -25 });
        expect(c.change.perOpenDay).toEqual({ diff: 500, pct: 50 });
        expect(c.lateExpenses).toMatchObject({ amount: 1000 });
        expect(c.movers.up[0]).toMatchObject({ name: 'Soup', units: 15, prevUnits: 10, diff: 500 });
        expect(c.movers.down[0]).toMatchObject({ name: 'Rice', diff: -1000 });
        expect(report.sales.allItems).toBeUndefined();
        expect(buildReportPrompt(report)).toContain('"comparison"');
    });

    it('a finished month: whole months, and a missing rent is "not recorded", not a rise', async () => {
        tables.bookings = [bill('2026-10-31', 1000), bill('2026-11-30', 1000)];
        tables.store_expenses = [expense('2026-11-27', 'rent', 900), expense('2026-11-27', 'utilities', 90), expense('2026-10-29', 'utilities', 100)];
        const c = (await buildMonthlyOwnerReport('2026-11')).comparison;
        expect(c.change.net).toEqual({ diff: 0, pct: 0 });
        expect(c.lateExpenses).toBeNull();
        expect(c.categories.find((x) => x.id === 'rent')).toMatchObject({ missingPrev: true, missingCur: false, change: null });
        expect(c.categories.find((x) => x.id === 'utilities')).toMatchObject({ missingPrev: false, change: { diff: -10, pct: -10 } });
    });

    it('old POS daily totals compare sales only', async () => {
        tables.bookings = [bill('2026-07-10', 5000, [], { staff_remark: 'POS เก่า (POS ID: H1, บิล: 9)' }), bill('2026-08-20', 400, [item('Soup', 4, 100)])];
        tables.store_expenses = [];
        const c = (await buildMonthlyOwnerReport('2026-08')).comparison;
        expect(c.billDetail).toBe(false);
        expect(c.movers).toBeNull();
        expect(c.change.bills).toBeNull();
        expect(c.change.net.pct).toBe(-92);
    });
});

describe('withLabor', () => {
    const sales = (net) => ({ net, openDays: 1, perOpenDay: net, bills: 1, pax: 2, perBill: net, weekday: [] });
    const base = (span, curRows = [], prevRows = []) => buildComparison(span,
        { sales: sales(1000), items: [], expenseRows: curRows, oldPos: false },
        { sales: sales(2000), items: [], expenseRows: prevRows, oldPos: false });
    const partial = comparisonWindow('2026-12', '2026-12-11');
    const full = comparisonWindow('2026-11', '2026-12-11');

    it('takes HR labour for the same dates off both months', () => {
        const c = withLabor(base(partial), hr('2026-12', 20, 31, 900), hr('2026-11', 30, 30, 1200));
        expect(c.laborSource).toBe('hr');
        expect(c.cur).toMatchObject({ labor: 200, laborPct: 20, left: 800 });
        expect(c.prev).toMatchObject({ labor: 300, laborPct: 15, left: 1700 });
        expect(c.change.left.diff).toBe(-900);
    });
    it('never counts recorded wages on top of HR', () => {
        const c = withLabor(base(full, [expense('2026-11-30', 'staff_wages', 500)]), hr('2026-11', 10, 30, 400), hr('2026-10', 10, 31, 400));
        expect(c.cur.left).toBe(600);
        expect(c.categories.some((x) => x.id === 'staff_wages')).toBe(false);
    });
    it('shows no labour when only one month has it', () => {
        const c = withLabor(base(full), hr('2026-11', 10, 30, 400), null);
        expect(c.laborSource).toBeNull();
        expect(c.cur).toMatchObject({ labor: null, left: 1000 });
        expect(c.prev).toMatchObject({ labor: null, left: 2000 });
        expect(c.change.labor).toBeNull();
    });
    it('without HR, uses recorded wages when both finished months have them', () => {
        const c = withLabor(base(full, [expense('2026-11-30', 'staff_wages', 500)], [expense('2026-10-31', 'staff_wages', 600)]), null, null);
        expect(c.laborSource).toBe('expense');
        expect(c.change.labor.diff).toBe(-100);
    });
    it('a month that lost money before has no percentage', () => {
        const c = withLabor(base(full, [], [expense('2026-10-31', 'other', 2500)]), null, null);
        expect(c.prev.left).toBe(-500);
        expect(c.change.left).toEqual({ diff: 1500, pct: null });
        expect(withLabor(null, null, null)).toBeNull();
    });
});
