import { supabase } from '../lib/supabaseClient';

// A reply can be lost after the database already saved what was sent. Each order and each new
// booking therefore gets one id before it is first sent and keeps it on every retry: a retry is
// recognised, while the same order keyed again gets an id of its own.

const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isUuid = (id) => UUID_PATTERN.test(id);

export function newRequestId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    // Older WebViews and pages opened over plain http only have getRandomValues
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

/**
 * Inserts a booking under the id this device gave it and returns the saved row.
 * If an earlier try already saved it, the database refuses the second one and the saved row is returned.
 */
export async function insertBookingOnce(booking, columns = '*') {
    const { data, error } = await supabase.from('bookings').insert(booking).select(columns).single();
    if (!error) return data;
    if (error.code !== '23505' || !booking.id) throw error;

    // The refused duplicate may be another unique column, so only a row with this id counts
    const { data: saved, error: findErr } = await supabase.from('bookings').select(columns).eq('id', booking.id).maybeSingle();
    if (findErr) throw findErr;
    if (!saved) throw error;
    return saved;
}
