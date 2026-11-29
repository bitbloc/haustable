// LINE MAN delivery orders keyed at the POS.
//
// Owner decision: staff key a LINE MAN order only so that stock is deducted and the kitchen
// and bar get their slips. LINE MAN money is never counted in the shop's figures (the
// platform GP makes the amounts unreliable). So a LINE MAN bill is a pick-up bill
// (booking_type 'pickup', source 'lineman') whose lines are saved at price 0, closed with
// payment_method 'lineman' and total 0, and left out of every bill count / cost figure.
import { shopDayOf } from './stockCount';

export const LINEMAN_SOURCE = 'lineman';
export const LINEMAN_PAYMENT_METHOD = 'lineman';
// The channel take-away lines get (the order_items trigger copies booking_type 'pickup').
// LINE MAN lines carry it explicitly so the takeaway recipe lines never depend on a
// booking lookup alone.
export const LINEMAN_ITEM_CHANNEL = 'pickup';
// Marks a bill keyed by staff at the POS (not an incoming platform order), so the
// "new online order" alerts stay quiet for it.
export const LINEMAN_POS_TAG = '[LINEMAN_POS]';
export const LINEMAN_LABEL = 'LINE MAN';
export const LINEMAN_NOTE_TH = 'ไม่นับยอดร้าน ตัดสต๊อกเท่านั้น';
export const LINEMAN_CODE_MAX = 16;

const lower = (v) => String(v || '').toLowerCase();

/**
 * True for a LINE MAN bill, by the explicit markers this feature writes only: source
 * 'lineman', payment_method 'lineman', or the [LINEMAN_POS] tag in staff_remark.
 *
 * Deliberately stricter than getOrderOrigin (AdminBookings.jsx), which also matches any note
 * or name that mentions "lineman": this predicate decides whether a bill's lines are saved at
 * ฿0 and whether it leaves the shop's figures and tax numbering, so a normal bill whose note
 * happens to say "lineman" must never match.
 */
export function isLinemanBooking(b) {
    if (!b || typeof b !== 'object') return false;
    return lower(b.source) === LINEMAN_SOURCE
        || lower(b.payment_method) === LINEMAN_PAYMENT_METHOD
        || lower(b.staff_remark).includes(LINEMAN_POS_TAG.toLowerCase());
}

/** Bills that belong in the shop's own figures (bill counts, average ticket, cost %, visits). */
export const isShopSalesBooking = (b) => !isLinemanBooking(b);

/** Drop LINE MAN bills from a list before counting or summing it. */
export const excludeLinemanBookings = (list) => (Array.isArray(list) ? list.filter(isShopSalesBooking) : []);

/**
 * The one decision "does this bill print a kitchen, bar or customer slip?". Owner decision:
 * LINE MAN bills print nothing (the kitchen gets the order on LINE MAN's own device).
 * Deliberately narrower than isLinemanBooking: only the explicit markers this feature
 * writes, so a normal order whose note happens to say "lineman" still reaches the kitchen.
 */
export function needsPrintedSlip(b) {
    if (!b || typeof b !== 'object') return true;
    if (lower(b.source) === LINEMAN_SOURCE) return false;
    if (lower(b.payment_method) === LINEMAN_PAYMENT_METHOD) return false;
    if (lower(b.staff_remark).includes(LINEMAN_POS_TAG.toLowerCase())) return false;
    return true;
}

/** A LINE MAN bill keyed by staff at this POS (it opens already seated, with the POS tag). */
export function isStaffKeyedLinemanBooking(b) {
    if (!b) return false;
    return lower(b.source) === LINEMAN_SOURCE && lower(b.staff_remark).includes(LINEMAN_POS_TAG.toLowerCase());
}

/** Clean up what staff typed: one line, upper case, no brackets, no leading "LINE MAN". */
export function normalizeLinemanCode(raw) {
    return String(raw || '')
        .replace(/[[\]|]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^line\s*man\b[\s:#-]*/i, '')
        .trim()
        .toUpperCase()
        .slice(0, LINEMAN_CODE_MAX)
        .trim();
}

/** Comparison key: "LM-1234", "lm 1234" and "LM1234" are the same order. */
export const linemanCodeKey = (code) => normalizeLinemanCode(code).replace(/[^0-9A-Z฀-๿]/g, '');

export const linemanContactName = (code) => {
    const c = normalizeLinemanCode(code);
    return c ? `${LINEMAN_LABEL} ${c}` : LINEMAN_LABEL;
};

export const linemanStaffRemark = (code) => `${linemanContactName(code)} ${LINEMAN_POS_TAG}`;

/** staff_remark of a closed LINE MAN bill; keeps the code, the POS tag and any carry-over tags. */
export const linemanCloseRemark = (b, carryOverTags = '') =>
    `Paid by LINEMAN | ${linemanStaffRemark(getLinemanCode(b))} ${carryOverTags || ''}`.trim();

/** The LINE MAN order code saved on a bill ('' when staff left it empty). */
export function getLinemanCode(b) {
    if (!b) return '';
    for (const field of [b.pickup_contact_name, b.customer_note]) {
        const m = String(field || '').match(/^\s*line\s*man\b\s*(.*)$/i);
        if (m) return normalizeLinemanCode(m[1]);
    }
    const r = String(b.staff_remark || '').match(/line\s*man\s+([^[\]|]+)/i);
    return r ? normalizeLinemanCode(r[1]) : '';
}

/** Bill title used on screen and on the slips: "LINE MAN LM-1234" or "LINE MAN". */
export const linemanBillTitle = (b) => linemanContactName(getLinemanCode(b));

const OPTION_PRICE_KEYS = ['price', 'extra_price', 'price_modifier', 'price_adjustment', 'price_add', 'additional_price'];

/** The same option, chosen and kept (so its ingredients are deducted), with no money on it. */
export function zeroOptionPrice(o) {
    if (!o || typeof o !== 'object') return o;
    const copy = { ...o };
    for (const k of OPTION_PRICE_KEYS) {
        if (k in copy) copy[k] = 0;
    }
    return copy;
}

/**
 * One LINE MAN line: menu, quantity and options stay as they are (stock needs them),
 * every price becomes 0 and the line carries the take-away channel.
 */
export function priceLinemanLine(item) {
    if (!item || typeof item !== 'object') return item;
    const out = { ...item, price: 0, channel: LINEMAN_ITEM_CHANNEL };
    if ('price_at_time' in out) out.price_at_time = 0;
    if ('original_price' in out) out.original_price = 0;
    if (Array.isArray(out.selected_options)) out.selected_options = out.selected_options.map(zeroOptionPrice);
    if (Array.isArray(out.optionsSummary)) out.optionsSummary = out.optionsSummary.map(zeroOptionPrice);
    return out;
}

export const priceLinemanLines = (items) => (Array.isArray(items) ? items.map(priceLinemanLine) : []);

/** Lines as they are saved: forced to price 0 only for a LINE MAN bill. */
export const priceLinesForBill = (items, isLineman) => (isLineman ? priceLinemanLines(items) : (items || []));

const ACTIVE_FOR_DUPLICATE = (b) => !['void', 'cancelled', 'no_show'].includes(lower(b.status));

/**
 * An open or closed LINE MAN bill with the same code in the same shop day (05:00 cut,
 * Bangkok), or null. Empty codes are never compared.
 */
export function findLinemanDuplicate(bookings, code, now = new Date()) {
    const key = linemanCodeKey(code);
    if (!key || !Array.isArray(bookings)) return null;
    const today = shopDayOf(now);
    return bookings.find(b => {
        if (!isLinemanBooking(b) || !ACTIVE_FOR_DUPLICATE(b)) return false;
        if (linemanCodeKey(getLinemanCode(b)) !== key) return false;
        const at = new Date(b.booking_time || b.created_at || 0);
        if (Number.isNaN(at.getTime())) return false;
        return shopDayOf(at) === today;
    }) || null;
}

/** Where a LINE MAN bill stands, for the "keyed today" list: open | closed | void. */
export function linemanBillState(b) {
    const s = lower(b?.status);
    if (['void', 'cancelled', 'no_show'].includes(s)) return 'void';
    if (['completed', 'paid'].includes(s) || lower(b?.payment_method) === LINEMAN_PAYMENT_METHOD) return 'closed';
    return 'open';
}

export const LINEMAN_STATE_LABEL = Object.freeze({ open: 'ยังเปิดอยู่', closed: 'ปิดบิลแล้ว', void: 'ยกเลิก' });

/**
 * LINE MAN bills of the shop day `now` belongs to (05:00 cut), newest first, one row per bill:
 * { id, code, at, state }. `bookings` may hold the same bill twice (POS cache, then the
 * database): the later copy wins, so pass the fresher source last.
 */
export function linemanBillsToday(bookings, now = new Date()) {
    if (!Array.isArray(bookings)) return [];
    const today = shopDayOf(now);
    const byId = new Map();
    for (const b of bookings) {
        if (!b || !isLinemanBooking(b)) continue;
        const at = new Date(b.booking_time || b.created_at || 0);
        if (Number.isNaN(at.getTime()) || shopDayOf(at) !== today) continue;
        byId.set(String(b.id), b);
    }
    return [...byId.values()]
        .map(b => ({ id: b.id, code: getLinemanCode(b), at: b.booking_time || b.created_at, state: linemanBillState(b) }))
        .sort((x, y) => new Date(y.at) - new Date(x.at));
}

/** Start of the shop day that `now` belongs to, minus a margin, for a database query. */
export function linemanDuplicateQueryFrom(now = new Date()) {
    return new Date(now.getTime() - 30 * 60 * 60 * 1000).toISOString();
}
