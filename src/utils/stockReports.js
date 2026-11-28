/**
 * Back-office stock reports built from data that already exists:
 *   - variance ranking over several shop days (from stock_daily_reconciliation)
 *   - stock card of one item (ledger rows + daily usage computed from sales)
 */
import { isAbnormal, DEFAULT_THRESHOLDS, addDays, formatReconQty } from './stockCount';
import { hasSuspectQty } from './stockHealth';
import { isLiveDeducted } from './stockLiveDeduction';

/** Ledger rows written by the live-deduction poster (supabase: post_sale_stock_usage). */
export const SALE_POST_REF = 'sale_post';
export const isSalePost = (t) => t?.ref_type === SALE_POST_REF;

export const REASON_LABELS = Object.freeze({
    opening: 'ยอดตั้งต้น',
    purchase: 'รับเข้า',
    sale: 'ขายตามสูตร',
    sale_void: 'คืนจากรายการที่ยกเลิก',
    waste: 'ของเสีย',
    staff_meal: 'พนักงานกิน',
    production_in: 'ผลิตได้',
    production_out: 'ใช้ผลิต',
    transfer: 'โอน',
    count_adjust: 'ปรับตามนับ',
    adjust: 'ปรับ / เบิกอื่น'
});

export const reasonLabel = (row) =>
    (row?.reason === 'adjust' ? (Number(row.quantity_change) > 0 ? 'ปรับเพิ่ม' : 'เบิกอื่น') : null) ||
    REASON_LABELS[row?.reason] || (row?.transaction_type === 'in' ? 'รับเข้า' : row?.transaction_type === 'out' ? 'เบิกออก' : row?.transaction_type === 'set' ? 'ปรับตามนับ' : 'อื่น ๆ');

/** Shop days ending at `endDay`, oldest first. */
export const shopDayRange = (endDay, days) =>
    Array.from({ length: Math.max(1, days) }, (_, i) => addDays(endDay, i - (Math.max(1, days) - 1)));

/**
 * Rank items by accumulated variance across days.
 * dayResults: [{ day, rows }] where rows come from stock_daily_reconciliation.
 * Only days with a physical count contribute. Worst money loss first, then most abnormal days.
 */
export const rankVariance = (dayResults = [], thresholds = DEFAULT_THRESHOLDS) => {
    const byItem = new Map();
    for (const { day, rows } of dayResults) {
        for (const r of rows || []) {
            if (r.closing_qty === null || r.closing_qty === undefined || r.variance === null || r.variance === undefined) continue;
            const e = byItem.get(r.stock_item_id) || {
                stock_item_id: r.stock_item_id, name: r.name, category: r.category || '', unit: r.unit, priced: false,
                daysCounted: 0, abnormalDays: 0, variance: 0, value: 0, shortValue: 0, lastDay: null
            };
            const v = Number(r.variance) || 0;
            const val = Number(r.variance_value) || 0;
            e.daysCounted += 1;
            if (isAbnormal(r, thresholds)) e.abnormalDays += 1;
            e.variance += v;
            e.value += val;
            e.shortValue += Math.min(0, val);
            e.priced = e.priced || Number(r.unit_cost) > 0;
            if (!e.category && r.category) e.category = r.category;
            if (!e.lastDay || day > e.lastDay) e.lastDay = day;
            byItem.set(r.stock_item_id, e);
        }
    }
    const round = (n, d) => Math.round(n * 10 ** d) / 10 ** d;
    return [...byItem.values()]
        .map(e => ({ ...e, variance: round(e.variance, 4), value: round(e.value, 2), shortValue: round(e.shortValue, 2) }))
        .sort((a, b) =>
            a.shortValue - b.shortValue ||
            b.abnormalDays - a.abnormalDays ||
            Math.abs(b.variance) - Math.abs(a.variance) ||
            String(a.name).localeCompare(String(b.name), 'th'));
};

/** Totals for the ranking header. */
export const summarizeRanking = (ranked = []) => ({
    items: ranked.length,
    withAbnormal: ranked.filter(r => r.abnormalDays > 0).length,
    shortValue: Math.round(ranked.reduce((s, r) => s + r.shortValue, 0) * 100) / 100,
    netValue: Math.round(ranked.reduce((s, r) => s + r.value, 0) * 100) / 100
});

/**
 * Stock card: ledger movements newest first, plus one line per day for the usage
 * computed from sales and for dishes thrown away, which do not move stock yet.
 * tx:            stock_transactions rows
 * salesDaily:    [{ shop_day, quantity, order_lines }] from sale_stock_shadow_daily
 * wasteRows:     sale_stock_shadow rows with source 'waste' ({ sold_at, quantity })
 * shadowDetails: optional per-order-line shadow rows ({ sold_at, menu_name, source, quantity, order_quantity })
 */
export const buildStockCard = (tx = [], salesDaily = [], wasteRows = [], shopDayOfFn, shadowDetails = []) => {
    const ledger = tx.map(t => ({
        kind: 'ledger',
        at: t.created_at,
        day: shopDayOfFn ? shopDayOfFn(new Date(t.created_at)) : null,
        label: reasonLabel(t),
        reason: t.reason || null,
        change: Number(t.quantity_change) || 0,
        balance: t.balance_after === null || t.balance_after === undefined ? null : Number(t.balance_after),
        by: t.performed_by || '',
        note: t.note || ''
    }));

    // Shadow waste already posted by the live poster is a ledger row (reason waste,
    // ref_type sale_post) above: only the part not posted yet is a computed line.
    const wasteByDay = new Map();
    for (const w of wasteRows) {
        if (w.ledger_state === 'posted') continue;
        const d = shopDayOfFn ? shopDayOfFn(new Date(w.sold_at)) : String(w.sold_at).slice(0, 10);
        wasteByDay.set(d, (wasteByDay.get(d) || 0) + (Number(w.quantity) || 0));
    }

    const breakdownByDay = new Map();
    const postedByDay = new Map();
    for (const row of shadowDetails || []) {
        if (!row || (row.source && row.source !== 'recipe' && row.source !== 'option')) continue;
        const q = Number(row.quantity) || 0;
        if (!q) continue;
        const d = row.shop_day || (shopDayOfFn && row.sold_at ? shopDayOfFn(new Date(row.sold_at)) : String(row.sold_at || '').slice(0, 10));
        if (!d) continue;
        if (row.ledger_state === 'posted') postedByDay.set(d, (postedByDay.get(d) || 0) + q);
        const name = row.menu_name || 'เมนูไม่ระบุชื่อ';
        const key = `${name}::${row.source || 'recipe'}`;
        if (!breakdownByDay.has(d)) breakdownByDay.set(d, new Map());
        const map = breakdownByDay.get(d);
        const cur = map.get(key) || { name, source: row.source || 'recipe', qty: 0, orders: 0 };
        cur.qty += q;
        cur.orders += Number(row.order_quantity) || 1;
        map.set(key, cur);
    }

    const round4 = (n) => Math.round(n * 10000) / 10000;
    const computed = [
        ...salesDaily.filter(s => Number(s.quantity)).map(s => {
            const itemsMap = breakdownByDay.get(s.shop_day);
            const breakdown = itemsMap
                ? [...itemsMap.values()]
                    .map(b => ({ ...b, qty: round4(b.qty) }))
                    .sort((a, b) => b.qty - a.qty || String(a.name).localeCompare(String(b.name), 'th'))
                : null;
            // Usage the poster already put into the ledger ("ขายตามสูตร" rows) is not a second
            // movement: change is only what is still not deducted.
            const total = Number(s.quantity);
            const posted = Math.min(Math.max(0, round4(postedByDay.get(s.shop_day) || 0)), Math.max(0, total));
            return {
                kind: 'sales', day: s.shop_day, label: 'ใช้ตามยอดขาย (คำนวณจากสูตร)',
                change: -round4(total - posted), total, posted, lines: Number(s.order_lines) || 0,
                ...(breakdown && breakdown.length > 0 ? { breakdown } : {})
            };
        }),
        ...[...wasteByDay.entries()].filter(([, q]) => q).map(([d, q]) => ({
            kind: 'removed_waste', day: d, label: 'ทำแล้วทิ้ง (จากบิล)', change: -q
        }))
    ];

    // Group by shop day, newest first; computed lines sit at the end of their day.
    const days = new Map();
    for (const row of [...ledger, ...computed]) {
        const d = row.day || '';
        if (!days.has(d)) days.set(d, { day: d, ledger: [], computed: [] });
        days.get(d)[row.kind === 'ledger' ? 'ledger' : 'computed'].push(row);
    }
    return [...days.values()]
        .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))
        .map(g => ({
            day: g.day,
            ledger: g.ledger.sort((a, b) => (a.at < b.at ? 1 : -1)),
            computed: g.computed,
            netLedger: Math.round(g.ledger.reduce((s, r) => s + r.change, 0) * 10000) / 10000
        }));
};

/**
 * Aggregate raw stock_count_sessions (which can have 100+ single-item spot sessions per day)
 * into concise summary groups per (kind, performed_by) with total entries and time window.
 */
export const groupCountSessions = (sessions = []) => {
    const order = { closing: 0, opening: 1, spot: 2 };
    const map = new Map();
    for (const s of sessions || []) {
        const kind = s.kind || 'spot';
        const by = (s.performed_by || '').trim() || 'ไม่ระบุ';
        const key = `${kind}:${by}`;
        const cur = map.get(key) || {
            key, kind, performedBy: by, sessionsCount: 0, lineCount: 0,
            firstAt: s.created_at || null, lastAt: s.created_at || null, blind: false
        };
        cur.sessionsCount += 1;
        cur.lineCount += Number(s.line_count) || 0;
        if (s.blind) cur.blind = true;
        if (s.created_at && (!cur.firstAt || s.created_at < cur.firstAt)) cur.firstAt = s.created_at;
        if (s.created_at && (!cur.lastAt || s.created_at > cur.lastAt)) cur.lastAt = s.created_at;
        map.set(key, cur);
    }
    return [...map.values()].sort((a, b) =>
        (order[a.kind] ?? 9) - (order[b.kind] ?? 9)
        || b.lineCount - a.lineCount
        || String(a.performedBy).localeCompare(String(b.performedBy), 'th'));
};

/**
 * What to count in a mid-day spot check (3-5 items, not everything):
 *   1. items that came up short or abnormal at recent closing counts, biggest loss first
 *   2. then the most valuable stock on hand that nobody counted recently
 * ranked:      rankVariance(...) rows
 * items:       stock items on the count list
 * lastCounted: Map item id -> ISO time of its last count
 * unitCostOf:  item -> baht per counted unit
 * Returns [{ item, why }].
 */
export const suggestSpotCount = ({ ranked = [], items = [], lastCounted = new Map(), unitCostOf = () => 0, now = new Date(), limit = 5, freshHours = 72 }) => {
    const byId = new Map(items.map(i => [i.id, i]));
    const picked = [];
    const seen = new Set();
    const recent = (id) => {
        const t = lastCounted.get(id);
        return t && (now.getTime() - new Date(t).getTime()) < freshHours * 3600 * 1000;
    };

    for (const r of ranked) {
        if (picked.length >= limit) break;
        const item = byId.get(r.stock_item_id);
        if (!item || seen.has(item.id)) continue;
        if (!(r.abnormalDays > 0 || r.shortValue < 0)) continue;
        seen.add(item.id);
        picked.push({ item, why: r.shortValue < 0 ? `ขาดสะสม ฿${Math.round(Math.abs(r.shortValue)).toLocaleString('en-US')}` : `ผิดปกติ ${r.abnormalDays} วัน` });
    }

    const byValue = items
        .filter(i => !seen.has(i.id) && !recent(i.id))
        .map(i => ({ i, value: (Number(i.current_quantity) || 0) * (Number(unitCostOf(i)) || 0) }))
        .filter(x => x.value > 0)
        .sort((a, b) => b.value - a.value);
    for (const { i, value } of byValue) {
        if (picked.length >= limit) break;
        seen.add(i.id);
        picked.push({ item: i, why: `มูลค่าในระบบ ฿${Math.round(value).toLocaleString('en-US')} ยังไม่ได้นับ ${freshHours / 24} วัน` });
    }
    return picked;
};

/**
 * Variance per person who did the count, over several days.
 * dayResults:       [{ day, rows }] (stock_daily_reconciliation)
 * closingBy:        Map day -> [names] of the count sessions that day
 * counterByDayItem: optional Map `${day}:${stock_item_id}` -> performed_by (exact per-item attribution)
 * Returns rows sorted by money short: { name, days, items, abnormal, shortValue }.
 */
export const rankByCounter = (dayResults = [], closingBy = new Map(), thresholds = DEFAULT_THRESHOLDS, counterByDayItem = null) => {
    const acc = new Map();
    if (counterByDayItem && counterByDayItem.size > 0) {
        for (const { day, rows } of dayResults) {
            const counted = (rows || []).filter(r => r.closing_qty !== null && r.closing_qty !== undefined && r.variance !== null && r.variance !== undefined);
            for (const r of counted) {
                const rawName = counterByDayItem.get(`${day}:${r.stock_item_id}`);
                const fallbackNames = [...new Set((closingBy.get(day) || []).filter(Boolean))];
                const name = rawName || (fallbackNames.length ? fallbackNames.join(', ') : 'ไม่ระบุ');
                const e = acc.get(name) || { name, daySet: new Set(), items: 0, abnormal: 0, shortValue: 0 };
                e.daySet.add(day);
                e.items += 1;
                if (isAbnormal(r, thresholds)) e.abnormal += 1;
                e.shortValue += Math.min(0, Number(r.variance_value) || 0);
                acc.set(name, e);
            }
        }
        return [...acc.values()]
            .map(e => ({ name: e.name, days: e.daySet.size, items: e.items, abnormal: e.abnormal, shortValue: Math.round(e.shortValue * 100) / 100 }))
            .sort((a, b) => a.shortValue - b.shortValue || b.abnormal - a.abnormal || String(a.name).localeCompare(String(b.name), 'th'));
    }

    for (const { day, rows } of dayResults) {
        const counted = (rows || []).filter(r => r.closing_qty !== null && r.closing_qty !== undefined && r.variance !== null && r.variance !== undefined);
        if (!counted.length) continue;
        const names = [...new Set((closingBy.get(day) || []).filter(Boolean))];
        const name = names.length ? names.join(', ') : 'ไม่ระบุ';
        const e = acc.get(name) || { name, days: 0, items: 0, abnormal: 0, shortValue: 0 };
        e.days += 1;
        e.items += counted.length;
        e.abnormal += counted.filter(r => isAbnormal(r, thresholds)).length;
        e.shortValue += counted.reduce((s, r) => s + Math.min(0, Number(r.variance_value) || 0), 0);
        acc.set(name, e);
    }
    return [...acc.values()]
        .map(e => ({ ...e, shortValue: Math.round(e.shortValue * 100) / 100 }))
        .sort((a, b) => a.shortValue - b.shortValue || b.abnormal - a.abnormal);
};

/** Columns of the withdrawal summary, in display order. */
export const WITHDRAW_BUCKETS = Object.freeze(['waste', 'staff_meal', 'production_out', 'other']);

/**
 * Stock taken out over a period, per item, split by reason.
 * Count corrections (count_adjust / set) are not usage: they are variance and live in Stock Recon.
 * tx: stock_transactions rows with stock_items(name, unit) joined.
 * Returns [{ stock_item_id, name, unit, waste, staff_meal, production_out, other, total, count }], biggest total first.
 */
export const summarizeWithdrawals = (tx = []) => {
    const byItem = new Map();
    for (const t of tx) {
        const change = Number(t.quantity_change) || 0;
        if (change >= 0) continue;
        if (t.reason === 'count_adjust' || t.transaction_type === 'set') continue;
        const id = t.stock_item_id || t.stock_items?.name;
        if (!id) continue;
        const e = byItem.get(id) || {
            stock_item_id: t.stock_item_id || null, name: t.stock_items?.name || 'ไม่ทราบชื่อ', unit: t.stock_items?.unit || '',
            waste: 0, staff_meal: 0, production_out: 0, other: 0, total: 0, count: 0
        };
        const bucket = WITHDRAW_BUCKETS.includes(t.reason) ? t.reason : 'other';
        e[bucket] += -change;
        e.total += -change;
        e.count += 1;
        byItem.set(id, e);
    }
    const r = (n) => Math.round(n * 10000) / 10000;
    return [...byItem.values()]
        .map(e => ({ ...e, waste: r(e.waste), staff_meal: r(e.staff_meal), production_out: r(e.production_out), other: r(e.other), total: r(e.total) }))
        .sort((a, b) => b.total - a.total || String(a.name).localeCompare(String(b.name), 'th'));
};

/**
 * Ledger filter used by the movement history list. Poster rows (one per live item every few
 * minutes) appear only under 'sale', so they do not push receipts and counts out of view.
 */
export const TX_FILTERS = Object.freeze({
    all: (t) => !isSalePost(t),
    in: (t) => !isSalePost(t) && Number(t.quantity_change) > 0 && t.reason !== 'count_adjust' && t.transaction_type !== 'set',
    out: (t) => !isSalePost(t) && Number(t.quantity_change) < 0 && t.reason !== 'count_adjust' && t.transaction_type !== 'set',
    count: (t) => !isSalePost(t) && (t.reason === 'count_adjust' || t.transaction_type === 'set'),
    sale: (t) => isSalePost(t)
});

/**
 * Shop-floor priority queue for /staff/stock during shadow mode:
 * surfaces items that actually matter today without forcing staff to count all 330 items.
 *   1. Suspect balances (likely unit/typo errors like 943 kg or 1,000,000 L)
 *   2. Actively selling items whose projected stock (after shadow sales) is 0 or <= reorder
 *   3. Fast-moving items (>= 3 active sale days in 7d) never counted or stale >= 5 days
 *
 * shadowByItem: { [id]: { qty7d, sinceCount, activeDays } }
 * lastCountByItem: { [id]: ISO string }
 * livePosting: the global live-deduction switch. An item deducted live (flag + switch) already
 *   has its sales inside current_quantity (the poster runs every 5 minutes), so shadow usage
 *   is not subtracted from it again.
 */
export const buildStockPriorityQueue = ({
    items = [],
    shadowByItem = {},
    lastCountByItem = {},
    livePosting = false,
    now = new Date(),
    limit = 6
} = {}) => {
    const out = [];
    const nowMs = now.getTime();
    const fmt = (val, it) => formatReconQty(val, {
        unit: it.unit || it.pack_unit,
        factor: Number(it.conversion_factor) || 1,
        usageUnit: it.usage_unit || ''
    }, 2);

    for (const item of items) {
        const qty = Number(item.current_quantity) || 0;
        const reorder = Number(item.reorder_point) || 0;
        const minTh = Number(item.min_stock_threshold) || 0;
        const sh = shadowByItem[item.id] || { qty7d: 0, sinceCount: 0, activeDays: 0 };
        const lastIso = lastCountByItem[item.id] || null;
        const daysAgo = lastIso ? Math.floor((nowMs - new Date(lastIso).getTime()) / 86400000) : null;

        if (hasSuspectQty(item)) {
            out.push({
                item,
                kind: 'suspect_qty',
                score: 1000 + Math.min(qty, 100000),
                badge: 'ยอดผิดปกติ',
                tone: 'plum',
                reason: `ในระบบมี ${fmt(qty, item)} ตรวจหน่วยหรือนับใหม่`
            });
            continue;
        }

        if (sh.qty7d > 0) {
            const live = isLiveDeducted(item, livePosting);
            const deducted = live ? 0 : (sh.sinceCount > 0 ? sh.sinceCount : sh.qty7d);
            const projected = Math.max(0, qty - deducted);
            const triggerPoint = Math.max(reorder, minTh);

            if (qty <= 0.0001) {
                out.push({
                    item,
                    kind: 'selling_zero',
                    score: 600 + sh.activeDays * 20 + Math.min(sh.qty7d * 10, 100),
                    badge: 'ขายอยู่แต่ยอด 0',
                    tone: 'plum',
                    reason: `7 วันใช้ไป ${fmt(sh.qty7d, item)} ยังไม่มียอดในคลัง`
                });
                continue;
            }

            if (triggerPoint > 0 && projected <= triggerPoint + 0.0001) {
                out.push({
                    item,
                    kind: 'projected_low',
                    score: 500 + sh.activeDays * 15,
                    badge: 'ใกล้ถึงจุดสั่ง',
                    tone: 'plum',
                    reason: live
                        ? `7 วันใช้ ${fmt(sh.qty7d, item)} เหลือ ${fmt(projected, item)}`
                        : `7 วันใช้ ${fmt(sh.qty7d, item)} คาดว่าเหลือ ${fmt(projected, item)}`
                });
                continue;
            }

            if (sh.activeDays >= 3 && (daysAgo === null || daysAgo >= 5)) {
                out.push({
                    item,
                    kind: 'stale_active',
                    score: 200 + sh.activeDays * 15 + (daysAgo === null ? 30 : Math.min(daysAgo, 30)),
                    badge: 'ควรนับเช็ก',
                    tone: 'muted',
                    reason: daysAgo === null
                        ? `ขาย ${sh.activeDays} วันติด ยังไม่เคยนับ (ใช้ ${fmt(sh.qty7d, item)})`
                        : `ขาย ${sh.activeDays} วันติด ไม่ได้นับ ${daysAgo} วัน`
                });
            }
        }
    }

    return out
        .sort((a, b) => b.score - a.score || String(a.item.name || '').localeCompare(String(b.item.name), 'th'))
        .slice(0, limit);
};
