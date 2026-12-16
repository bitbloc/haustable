// Month against the month before, for /admin/monthly-report (owner request 2026-12-16).
//
// Like is compared with like:
// - a month still running counts up to YESTERDAY (today is not a whole day yet) and is set
//   against the same dates of the month before; a finished month is compared whole
// - the average per open day sits next to the totals, because months differ in open days
//   (the shop closes on Mondays from December 2026)
// - labour is counted up to the same date as sales
// - months imported from the old POS hold daily totals, not bills: only their sales compare
//
// Pure functions, no queries: monthlyOwnerReport loads the rows.

import { getCleanCategoryLabel } from './expenseConstants';

const FOOD = 'raw_material';
const WAGES = 'staff_wages';
/** Paid every month: zero in one month almost always means "not recorded", not "no cost". */
const FIXED = ['rent', 'utilities'];

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const round1 = (n) => Math.round(n * 10) / 10;
const share = (part, whole) => (whole > 0 ? round1((part / whole) * 100) : null);

const monthDays = (ym) => {
    const [y, m] = ym.split('-').map(Number);
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

const monthBefore = (ym) => {
    const [y, m] = ym.split('-').map(Number);
    return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
};

/**
 * The dates to compare: day 1 to `days` of the month, day 1 to `prevDays` of the month before.
 * null when there is nothing to compare yet (a future month, or the first day of this month).
 */
export function comparisonWindow(ym, today) {
    const nowYm = today.slice(0, 7);
    if (ym > nowYm) return null;
    const prevMonth = monthBefore(ym);
    if (ym < nowYm) return { month: ym, prevMonth, days: monthDays(ym), prevDays: monthDays(prevMonth), partial: false };
    const days = Number(today.slice(8, 10)) - 1;
    if (days < 1) return null;
    return { month: ym, prevMonth, days, prevDays: Math.min(days, monthDays(prevMonth)), partial: true };
}

/** A day's takings brought over from the old POS as one row: no items, no real bill or guest count. */
export const isOldPosSummary = (b) => String(b?.staff_remark || '').startsWith('POS เก่า');

/** Change from `prev` to `cur`; no percentage when there was nothing before. */
export function delta(cur, prev) {
    if (cur === null || cur === undefined || prev === null || prev === undefined) return null;
    return { diff: round2(cur - prev), pct: prev > 0 ? round1(((cur - prev) / prev) * 100) : null };
}

/**
 * HR labour from day 1 to `days`. HR's gross for a running month already holds the whole
 * month's fixed pay, so anything short of a full month is the sum of its daily estimates.
 */
export function laborUpTo(hr, ym, days) {
    if (!hr) return null;
    const gross = Number(hr.gross) || 0;
    if (days >= monthDays(ym)) return gross > 0 ? round2(gross) : null;
    if (!Array.isArray(hr.byDay)) return null;
    const last = `${ym}-${String(days).padStart(2, '0')}`;
    const sum = hr.byDay.filter((d) => d.date <= last).reduce((s, d) => s + (Number(d.labor) || 0), 0);
    return sum > 0 ? round2(sum) : null;
}

const categoryTotals = (rows) => {
    const out = {};
    for (const e of rows) {
        const key = e.category || 'other';
        out[key] = round2((out[key] || 0) + (Number.parseFloat(e.amount) || 0));
    }
    return out;
};

const dayOf = (date) => Number(String(date).slice(8, 10));

function buildSide(sales, categories, billDetail) {
    const rawMaterial = categories[FOOD] || 0;
    const other = round2(Object.entries(categories)
        .filter(([id]) => id !== FOOD && id !== WAGES)
        .reduce((s, [, amount]) => s + amount, 0));
    return {
        net: sales.net,
        openDays: sales.openDays,
        perOpenDay: sales.perOpenDay,
        bills: billDetail ? sales.bills : null,
        pax: billDetail ? sales.pax : null,
        perBill: billDetail ? sales.perBill : null,
        rawMaterial,
        rawPct: share(rawMaterial, sales.net),
        wagesRecorded: categories[WAGES] || 0,
        otherExpenses: other,
    };
}

function compareCategories(cur, prev, curNet, prevNet, partial) {
    const ids = new Set([...Object.keys(cur), ...Object.keys(prev), ...(partial ? [] : FIXED)]);
    ids.delete(WAGES); // labour has its own row, from HR
    const notRecorded = (id, mine, theirs, net) => FIXED.includes(id) && !(mine > 0) && net > 0 && (!partial || theirs > 0);
    return [...ids].map((id) => {
        const a = cur[id] || 0, b = prev[id] || 0;
        const missingCur = notRecorded(id, a, b, curNet);
        const missingPrev = notRecorded(id, b, a, prevNet);
        return { id, label: getCleanCategoryLabel(id), cur: a, prev: b, missingCur, missingPrev, change: missingCur || missingPrev ? null : delta(a, b) };
    }).sort((x, y) => Math.max(y.cur, y.prev) - Math.max(x.cur, x.prev));
}

/** Menu items whose sales rose and fell the most, in baht. */
export function menuMovers(curItems = [], prevItems = [], limit = 5) {
    const prevOf = new Map(prevItems.map((i) => [i.name, i]));
    const curOf = new Map(curItems.map((i) => [i.name, i]));
    const rows = [...new Set([...curOf.keys(), ...prevOf.keys()])].map((name) => {
        const c = curOf.get(name), p = prevOf.get(name);
        return { name, units: c?.units || 0, prevUnits: p?.units || 0, diff: round2((c?.revenue || 0) - (p?.revenue || 0)) };
    });
    return {
        up: rows.filter((r) => r.diff > 0).sort((a, b) => b.diff - a.diff).slice(0, limit),
        down: rows.filter((r) => r.diff < 0).sort((a, b) => a.diff - b.diff).slice(0, limit),
    };
}

/**
 * The comparison without labour (HR answers later, see withLabor).
 * `cur` / `prev`: { sales, items, expenseRows, oldPos } where sales and items already cover
 * only the window's dates and expenseRows hold the whole month.
 */
export function buildComparison(window, cur, prev) {
    if (!window) return null;
    const inDays = (rows, days) => rows.filter((e) => dayOf(e.expense_date) <= days);
    const curCats = categoryTotals(inDays(cur.expenseRows, window.days));
    const prevCats = categoryTotals(inDays(prev.expenseRows, window.prevDays));
    const billDetail = !cur.oldPos && !prev.oldPos;
    const a = buildSide(cur.sales, curCats, billDetail);
    const b = buildSide(prev.sales, prevCats, billDetail);

    // Rent and the monthly bills land near the end of the month: say how much is still to come.
    const lateCats = window.partial
        ? Object.entries(categoryTotals(prev.expenseRows.filter((e) => dayOf(e.expense_date) > window.prevDays)))
            .filter(([id, amount]) => id !== FOOD && id !== WAGES && amount > 0)
            .sort((x, y) => y[1] - x[1])
        : [];

    const prevDay = new Map(prev.sales.weekday.map((w) => [w.label, w]));
    return {
        window,
        hasPrev: prev.sales.net > 0,
        billDetail,
        cur: a,
        prev: b,
        change: {
            net: delta(a.net, b.net),
            perOpenDay: delta(a.perOpenDay, b.perOpenDay),
            bills: delta(a.bills, b.bills),
            pax: delta(a.pax, b.pax),
            perBill: delta(a.perBill, b.perBill),
            rawMaterial: delta(a.rawMaterial, b.rawMaterial),
            otherExpenses: delta(a.otherExpenses, b.otherExpenses),
        },
        categories: compareCategories(curCats, prevCats, a.net, b.net, window.partial),
        weekday: cur.sales.weekday
            .map((w) => ({ label: w.label, cur: w.avg, curDays: w.days, prev: prevDay.get(w.label)?.avg || 0, prevDays: prevDay.get(w.label)?.days || 0 }))
            .filter((w) => w.curDays || w.prevDays)
            .map((w) => ({ ...w, change: w.curDays && w.prevDays ? delta(w.cur, w.prev) : null })),
        movers: billDetail ? menuMovers(cur.items, prev.items) : null,
        lateExpenses: lateCats.length
            ? { amount: round2(lateCats.reduce((s, [, amount]) => s + amount, 0)), labels: lateCats.map(([id]) => getCleanCategoryLabel(id)) }
            : null,
    };
}

/**
 * Adds labour and what is left. Both months must come from the same source: HR, or, when HR
 * has neither, the wages recorded as expenses of two finished months. Otherwise labour stays
 * null and `left` is before labour in both columns.
 */
export function withLabor(comparison, hr, prevHr) {
    if (!comparison) return null;
    const { window, cur, prev } = comparison;
    let labor = laborUpTo(hr, window.month, window.days);
    let prevLabor = laborUpTo(prevHr, window.prevMonth, window.prevDays);
    let source = labor !== null && prevLabor !== null ? 'hr' : null;
    if (!source && labor === null && prevLabor === null && !window.partial && cur.wagesRecorded > 0 && prev.wagesRecorded > 0) {
        labor = cur.wagesRecorded;
        prevLabor = prev.wagesRecorded;
        source = 'expense';
    }
    const finish = (side, amount) => {
        const left = round2(side.net - side.rawMaterial - side.otherExpenses - (source ? amount : 0));
        return { ...side, labor: source ? amount : null, laborPct: source ? share(amount, side.net) : null, left };
    };
    const a = finish(cur, labor), b = finish(prev, prevLabor);
    return {
        ...comparison,
        laborSource: source,
        cur: a,
        prev: b,
        change: { ...comparison.change, labor: delta(a.labor, b.labor), left: { diff: round2(a.left - b.left), pct: b.left > 0 ? round1(((a.left - b.left) / b.left) * 100) : null } },
    };
}
