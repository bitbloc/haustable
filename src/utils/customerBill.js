import { supabase } from '../lib/supabaseClient';

// What a customer's phone may read and do with a bill. Guests are not signed in, so the tables
// bookings / order_items / profiles are closed to them; these database functions return only the
// bill itself, never a name, phone number or staff remark.
// See supabase/migrations/20261227120000_customer_bill_functions.sql.

// Guests cannot listen to bookings either, so an open page asks again while it is on screen.
export const BILL_REFRESH_MS = 6000;

const call = async (name, params) => {
    const { data, error } = await supabase.rpc(name, params);
    if (error) throw error;
    return data;
};

/** The open bill on a table; `token` (kept on this phone) picks its own bill first. */
export const fetchTableBill = (tableId, { token = null, memberId = null } = {}) => (
    call('customer_table_bill', { p_table_id: tableId, p_tracking_token: token, p_member_id: memberId })
);

/** A bill this phone was following, whatever its status is now. */
export const fetchFollowedBill = ({ token = null, id = null, memberId = null }) => (
    call('customer_followed_bill', { p_tracking_token: token, p_booking_id: id, p_member_id: memberId })
);

/** kind: 'bill' | 'staff'. False when the bill is no longer open. */
export const callFromBill = (bookingId, kind) => (
    call('customer_call_from_bill', { p_booking_id: bookingId, p_kind: kind })
);

export const setBillPax = (bookingId, pax) => (
    call('customer_set_pax', { p_booking_id: bookingId, p_pax: pax })
);

/** Only ever claims an open bill that has no member; the database settles two phones racing. */
export const joinBill = async (bookingId, memberId) => {
    try {
        return (await call('customer_join_bill', { p_booking_id: bookingId, p_member_id: memberId })) === true;
    } catch (err) {
        console.warn('[Bill] Member not joined:', err?.message);
        return false;
    }
};

export const markBillUnverified = (token, note) => (
    call('customer_mark_unverified', { p_tracking_token: token, p_note: note })
);

/** Table times and states only, for the booking page. */
export const fetchOccupancy = async (from, to, tableId = null) => (
    (await call('table_occupancy', { p_from: from, p_to: to, p_table_id: tableId })) || []
);

/** Run `refresh` every few seconds while the page is on screen. Returns the stop function. */
export const pollWhileVisible = (refresh, everyMs = BILL_REFRESH_MS) => {
    const timer = setInterval(() => {
        if (document.visibilityState === 'visible') refresh();
    }, everyMs);
    return () => clearInterval(timer);
};
