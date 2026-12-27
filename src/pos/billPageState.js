// Rules for the customer bill page (/table/:id/status from "ask for the bill" onwards).
// Pure functions plus one localStorage note, so they can be tested without a browser page.

const PAID_BILL_KEY = 'haus_paid_bill';
const HOUR_MS = 60 * 60 * 1000;
const PAID_VISIBLE_MS = 3 * HOUR_MS;     // the thank-you screen stays reachable this long
const MAX_SESSION_AGE_MS = 16 * HOUR_MS; // a bill older than this is from another day

const ACTIVE_STATUSES = ['pending', 'confirmed', 'seated', 'preparing', 'ready'];
const VOID_ITEM_STATUSES = ['cancelled', 'canceled', 'void', 'voided'];

export const isBookingActiveAndFresh = (booking, now = Date.now()) => {
    if (!booking || !ACTIVE_STATUSES.includes(booking.status)) return false;
    return !booking.booking_time || now - new Date(booking.booking_time).getTime() <= MAX_SESSION_AGE_MS;
};

/** Remember a closed bill under its own key: the table token must go, or the next order would reuse it. */
export const savePaidBill = (booking) => {
    if (!booking?.id || readPaidBill()?.id === booking.id) return; // keep the closing time first noted
    localStorage.setItem(PAID_BILL_KEY, JSON.stringify({
        id: booking.id,
        tableId: booking.table_id ?? null,
        at: billClosedAt(booking) ?? Date.now()
    }));
};

export const readPaidBill = () => {
    try {
        const saved = JSON.parse(localStorage.getItem(PAID_BILL_KEY) || 'null');
        return saved?.id && Number.isFinite(saved.at) ? saved : null;
    } catch {
        return null;
    }
};

export const clearPaidBill = () => localStorage.removeItem(PAID_BILL_KEY);

/** The bill's last change when this phone first found it closed (later edits do not move it). */
export const billClosedAt = (booking, saved = readPaidBill()) => {
    if (!booking) return null;
    if (saved?.id === booking.id) return saved.at;
    const changed = new Date(booking.updated_at || booking.booking_time || NaN).getTime();
    return Number.isFinite(changed) ? changed : null;
};

export const isPaidBillVisible = (booking, closedAt, now = Date.now()) => {
    if (booking?.status !== 'completed' || !closedAt) return false;
    if (booking.booking_time && now - new Date(booking.booking_time).getTime() > MAX_SESSION_AGE_MS) return false;
    return now - closedAt < PAID_VISIBLE_MS;
};

/**
 * 'paid'       the bill is closed
 * 'requested'  the guest asked for the bill. Staff opening the table removes the tag from the bill,
 *              so a request made or seen on this phone keeps counting (`askedHere`).
 * 'order'      everything before that
 */
export const billStage = (booking, { askedHere = false, showOrder = false } = {}) => {
    if (booking?.status === 'completed') return 'paid';
    if (showOrder) return 'order';
    return askedHere || booking?.staff_remark?.includes('[CALL_BILL]') ? 'requested' : 'order';
};

export const billSummary = (booking, items = []) => {
    const lines = items.filter(it => !VOID_ITEM_STATUSES.includes(String(it.status || '').toLowerCase()));
    const count = lines.reduce((sum, it) => sum + (Number(it.quantity) || 1), 0);
    const itemsTotal = lines.reduce((sum, it) => sum + Number(it.price_at_time || 0) * (Number(it.quantity) || 1), 0);
    const deposit = booking?.deposit_amount ? Math.ceil(parseFloat(booking.deposit_amount)) : 0;
    const total = booking?.status === 'completed'
        ? Number(booking.total_amount || 0)          // what was charged, discounts included
        : Math.max(0, itemsTotal - deposit);
    return { lines, count, total };
};

/** Ten cells and how many drinks are left; the count wraps to 0 when a free drink is earned. */
export const stampProgress = (member) => {
    const have = Math.min(10, Math.max(0, Number(member?.drink_stamp_count) || 0));
    return { have, left: 10 - have, free: Math.max(0, Number(member?.free_drink_quota) || 0) };
};

export const formatCoins = (value) => Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
