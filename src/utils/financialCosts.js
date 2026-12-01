// Profit and cost figures for /admin/financial (owner request 2026-12-01).
//
// Owner decisions (2026-12-01):
// - Food cost is what the shop BOUGHT: store_expenses category raw_material. Recipe cost
//   (order_items.cost_at_sale) is shown only as a comparison.
// - LINE MAN bills stay out of every money figure; their payouts are not recorded.
//
// Labour is the HR system's gross pay (edge function hr-labor-cost, see monthlyOwnerReport).
// When HR can't be read, the staff_wages expenses recorded in the back office stand in.
// staff_wages is never added on top of HR labour, and raw_material is never counted twice.
// All dates are Bangkok (UTC+7, no daylight saving).

import { supabase } from '../lib/supabaseClient';
import { fetchHrLabor, isPaidBill } from './monthlyOwnerReport';
import { getCleanCategoryLabel } from './expenseConstants';

const BKK_OFFSET_MS = 7 * 3600 * 1000;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const pct = (part, whole) => (whole > 0 && part !== null && part !== undefined ? Math.round((part / whole) * 1000) / 10 : null);

/** Categories that should appear every month; a month without one gets a "not recorded" note. */
export const EXPECTED_MONTHLY = ['rent', 'utilities'];
/** Categories that are not "other operating expenses". */
const FOOD = 'raw_material';
const WAGES = 'staff_wages';
const ADS = 'marketing';

export const bangkokToday = (now = Date.now()) => new Date(now + BKK_OFFSET_MS).toISOString().slice(0, 10);

export const stepMonth = (ym, delta) => {
    const [y, m] = ym.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
};

export const daysInMonth = (ym) => {
    const [y, m] = ym.split('-').map(Number);
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

export const bangkokMonthOf = (iso) => new Date(new Date(iso).getTime() + BKK_OFFSET_MS).toISOString().slice(0, 7);

/**
 * The months a view covers. Day: the day's month. Month: the month and, unless `compact`,
 * the two before it (one month of purchases swings: stock bought in one month is used in the
 * next). Year: January up to the current month. Future months are left out.
 */
export function monthsForView(filterMode, { selectedDate, selectedMonth, selectedYear }, { compact = false, today = bangkokToday() } = {}) {
    const nowYm = today.slice(0, 7);
    if (filterMode === 'day') return selectedDate ? [selectedDate.slice(0, 7)] : [];
    if (filterMode === 'month') {
        if (!selectedMonth || selectedMonth > nowYm) return [];
        return compact ? [selectedMonth] : [stepMonth(selectedMonth, -2), stepMonth(selectedMonth, -1), selectedMonth];
    }
    const year = String(selectedYear || '');
    if (!/^\d{4}$/.test(year)) return [];
    const months = [];
    for (let m = 1; m <= 12; m += 1) {
        const ym = `${year}-${String(m).padStart(2, '0')}`;
        if (ym > nowYm) break;
        months.push(ym);
    }
    return months;
}

/** Sales of paid bills (already filtered by isPaidBill): net, bill count and recipe cost of costed lines. */
export function summarizeBills(bills = []) {
    let net = 0, recipeCost = 0, costedRevenue = 0, lineRevenue = 0;
    for (const b of bills) {
        net += Number.parseFloat(b.total_amount) || 0;
        for (const it of b.order_items || []) {
            const st = String(it.status || '').toLowerCase();
            if (st === 'void' || st === 'cancelled') continue;
            const qty = Number(it.quantity) || 0;
            const revenue = (Number(it.price_at_time) || 0) * qty;
            const unitCost = Number(it.cost_at_sale) || 0;
            lineRevenue += revenue;
            if (unitCost > 0) {
                recipeCost += unitCost * qty;
                costedRevenue += revenue;
            }
        }
    }
    return { net: round2(net), bills: bills.length, recipeCost: round2(recipeCost), costedRevenue: round2(costedRevenue), lineRevenue: round2(lineRevenue) };
}

/** store_expenses rows -> { [category]: amount }. */
export function expensesByCategory(rows = []) {
    const out = {};
    for (const e of rows) {
        const key = e.category || 'other';
        out[key] = round2((out[key] || 0) + (Number.parseFloat(e.amount) || 0));
    }
    return out;
}

/**
 * HR labour for one month as used here: the month's gross pay, or for the current month the
 * per-day estimate up to `today` (HR spreads fixed pay over every day of the month).
 * `day` (YYYY-MM-DD) asks for that one day's estimate. null when HR gave nothing.
 */
export function laborFromHr(hr, ym, { today = bangkokToday(), day = null } = {}) {
    if (!hr) return null;
    if (day) {
        const d = (hr.byDay || []).find((x) => x.date === day);
        return d ? round2(d.labor) : null;
    }
    if (ym === today.slice(0, 7) && Array.isArray(hr.byDay)) {
        return round2(hr.byDay.filter((d) => d.date <= today).reduce((s, d) => s + (Number(d.labor) || 0), 0));
    }
    return hr.gross === undefined || hr.gross === null ? null : round2(hr.gross);
}

/**
 * One column of the profit table. `labor` is HR labour (number) or null when HR could not
 * be read; then recorded staff_wages expenses stand in and `laborSource` says so.
 */
export function buildCostColumn({ key, label, sales, expenses = {}, labor = null, checkMissing = true }) {
    const net = sales?.net || 0;
    const rawMaterial = expenses[FOOD] || 0;
    const wagesRecorded = expenses[WAGES] || 0;
    const laborSource = labor !== null && labor !== undefined ? 'hr' : (wagesRecorded > 0 ? 'expense' : null);
    const laborAmount = laborSource === 'hr' ? labor : wagesRecorded;
    const ads = expenses[ADS] || 0;
    const other = Object.entries(expenses)
        .filter(([cat, amount]) => cat !== FOOD && cat !== WAGES && cat !== ADS && amount)
        .map(([id, amount]) => ({ id, label: getCleanCategoryLabel(id), amount: round2(amount) }))
        .sort((a, b) => b.amount - a.amount);
    const otherTotal = round2(other.reduce((s, o) => s + o.amount, 0));
    const prime = round2(rawMaterial + laborAmount);
    const result = round2(net - prime - otherTotal - ads);
    return {
        key,
        label,
        net,
        bills: sales?.bills || 0,
        rawMaterial: round2(rawMaterial),
        rawPct: pct(rawMaterial, net),
        labor: round2(laborAmount),
        laborSource,
        laborPct: laborSource ? pct(laborAmount, net) : null,
        prime,
        // Without any labour figure prime cost is only half there: no percentage.
        primePct: laborSource ? pct(prime, net) : null,
        other,
        otherTotal,
        ads: round2(ads),
        adsPct: pct(ads, net),
        result,
        resultPct: pct(result, net),
        recipeCost: sales?.recipeCost || 0,
        recipePct: pct(sales?.recipeCost || 0, sales?.costedRevenue || 0),
        recipeCoveragePct: pct(sales?.costedRevenue || 0, sales?.lineRevenue || 0),
        // Only a month that traded can be missing its rent or bills.
        missing: checkMissing && net > 0 ? EXPECTED_MONTHLY.filter((cat) => !(expenses[cat] > 0)) : [],
    };
}

/** Sum of several columns (the "total" row). */
export function sumColumns(columns, { key = 'total', label = 'รวม' } = {}) {
    const sales = { net: 0, bills: 0, recipeCost: 0, costedRevenue: 0, lineRevenue: 0 };
    const expenses = {};
    let labor = 0, allHr = columns.length > 0;
    for (const c of columns) {
        sales.net += c.net; sales.bills += c.bills;
        sales.recipeCost += c._sales?.recipeCost || 0;
        sales.costedRevenue += c._sales?.costedRevenue || 0;
        sales.lineRevenue += c._sales?.lineRevenue || 0;
        for (const [cat, amount] of Object.entries(c._expenses || {})) expenses[cat] = (expenses[cat] || 0) + amount;
        if (c.laborSource === 'hr') labor += c.labor; else allHr = false;
    }
    const col = buildCostColumn({ key, label, sales, expenses, labor: allHr ? labor : null, checkMissing: false });
    // Months without HR fall back to recorded wages one by one, so the total is the sum of columns.
    if (!allHr) {
        col.labor = round2(columns.reduce((s, c) => s + c.labor, 0));
        col.laborSource = columns.some((c) => c.laborSource) ? 'mixed' : null;
        col.laborPct = col.laborSource ? pct(col.labor, col.net) : null;
        col.prime = round2(col.rawMaterial + col.labor);
        col.primePct = col.laborSource ? pct(col.prime, col.net) : null;
        col.result = round2(col.net - col.prime - col.otherTotal - col.ads);
        col.resultPct = pct(col.result, col.net);
    }
    return col;
}

/** Keeps the inputs on a column so totals can be rebuilt from them. */
export const withInputs = (column, sales, expenses) => ({ ...column, _sales: sales, _expenses: expenses });

// ---------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------

const BILL_SELECT = `id, table_id, booking_time, total_amount, status, pax, source, booking_type, order_type,
    payment_method, staff_remark, customer_note, order_items(quantity, price_at_time, cost_at_sale, status)`;

async function fetchPaidBills(startIso, endIso) {
    const rows = [];
    // Page through: a year of bills passes PostgREST's default row cap.
    for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase.from('bookings').select(BILL_SELECT)
            .gte('booking_time', startIso).lte('booking_time', endIso)
            .order('booking_time', { ascending: true }).range(from, from + 999);
        if (error) throw error;
        rows.push(...(data || []));
        if (!data || data.length < 1000) break;
    }
    return rows.filter(isPaidBill);
}

async function fetchExpenses(firstDay, lastDay) {
    const { data, error } = await supabase.from('store_expenses')
        .select('amount, category, expense_date')
        .gte('expense_date', firstDay).lte('expense_date', lastDay);
    if (error) throw error;
    return data || [];
}

/**
 * Everything the profit panel shows for a view. Resolves to
 * { columns, total, period, hrAvailable, isDay, partialMonth }.
 * `period` is the column of the selected day / month / whole year.
 */
export async function loadProfitCost(filterMode, selection, { compact = false, today = bangkokToday() } = {}) {
    const months = monthsForView(filterMode, selection, { compact, today });
    if (!months.length) return { columns: [], total: null, period: null, hrAvailable: false, isDay: filterMode === 'day', partialMonth: false };

    const isDay = filterMode === 'day';
    const first = months[0];
    const last = months[months.length - 1];
    const startIso = isDay ? `${selection.selectedDate}T00:00:00+07:00` : `${first}-01T00:00:00+07:00`;
    const endIso = isDay ? `${selection.selectedDate}T23:59:59+07:00` : `${last}-${String(daysInMonth(last)).padStart(2, '0')}T23:59:59+07:00`;
    const firstDay = isDay ? selection.selectedDate : `${first}-01`;
    const lastDay = isDay ? selection.selectedDate : `${last}-${String(daysInMonth(last)).padStart(2, '0')}`;

    const [bills, expenseRows, hrList] = await Promise.all([
        fetchPaidBills(startIso, endIso),
        fetchExpenses(firstDay, lastDay),
        Promise.all(months.map((ym) => fetchHrLabor(ym))),
    ]);
    const hrOf = new Map(months.map((ym, i) => [ym, hrList[i]]));
    const hrAvailable = hrList.some(Boolean);

    if (isDay) {
        const ym = months[0];
        const sales = summarizeBills(bills);
        const expenses = expensesByCategory(expenseRows);
        const column = withInputs(buildCostColumn({
            key: selection.selectedDate, label: selection.selectedDate, sales, expenses,
            labor: laborFromHr(hrOf.get(ym), ym, { today, day: selection.selectedDate }), checkMissing: false,
        }), sales, expenses);
        return { columns: [column], total: null, period: column, hrAvailable, isDay, partialMonth: false };
    }

    const billsOf = new Map(months.map((ym) => [ym, []]));
    for (const b of bills) billsOf.get(bangkokMonthOf(b.booking_time))?.push(b);
    const expOf = new Map(months.map((ym) => [ym, []]));
    for (const e of expenseRows) expOf.get(String(e.expense_date).slice(0, 7))?.push(e);

    const nowYm = today.slice(0, 7);
    // A month with no sales and no expenses is before the shop used the system: left out,
    // except the month the view is about.
    const used = months.filter((ym) => ym === selection.selectedMonth || billsOf.get(ym).length || expOf.get(ym).length);
    if (!used.length) return { columns: [], total: null, period: null, hrAvailable, isDay, partialMonth: false };
    const columns = used.map((ym) => {
        const sales = summarizeBills(billsOf.get(ym));
        const expenses = expensesByCategory(expOf.get(ym));
        return withInputs(buildCostColumn({
            key: ym, label: ym, sales, expenses,
            labor: laborFromHr(hrOf.get(ym), ym, { today }),
            // The current month's rent or bills may simply not be due yet.
            checkMissing: ym < nowYm,
        }), sales, expenses);
    });
    const total = columns.length > 1 ? sumColumns(columns) : null;
    const period = filterMode === 'month' ? columns[columns.length - 1] : (total || columns[0]);
    return { columns, total, period, hrAvailable, isDay, partialMonth: used.includes(nowYm) };
}
