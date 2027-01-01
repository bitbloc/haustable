import { supabase } from '../lib/supabaseClient';

// Writes a POS shift to the database, both right away (shiftHelper) and from the offline queue
// (offlineHelper). The device keeps its own copy of the shift, so after a lost connection that copy can
// still say "open" when the shift was closed in the meantime. A closed shift is never opened again.

export const CURRENT_SHIFT_KEY = 'pos_current_shift';
const CLOSED_SHIFT_IDS_KEY = 'pos_closed_shift_ids';

const readStored = (key) => {
    try {
        return JSON.parse(localStorage.getItem(key));
    } catch {
        return null;
    }
};

// Shifts this device is done with. The database can still show one as open while the close is waiting
// in the offline queue, and an older open copy can still be on its way.
export const isShiftClosedHere = (shiftId) => (readStored(CLOSED_SHIFT_IDS_KEY) || []).includes(String(shiftId));

export function rememberClosedShift(shiftId) {
    const ids = [String(shiftId), ...(readStored(CLOSED_SHIFT_IDS_KEY) || [])];
    try {
        localStorage.setItem(CLOSED_SHIFT_IDS_KEY, JSON.stringify([...new Set(ids)].slice(0, 20)));
    } catch (e) {
        console.warn('[Shift Sync] Could not remember the closed shift on this device:', e);
    }
}

function toShiftRow(shift) {
    return {
        id: String(shift.id),
        staff_name: String(shift.staffName || 'Staff'),
        opened_at: shift.openedAt ? new Date(shift.openedAt).toISOString() : new Date().toISOString(),
        closed_at: shift.closedAt ? new Date(shift.closedAt).toISOString() : null,
        opening_float: Number(shift.openingFloat) || 0,
        closed_cash: Number(shift.closedCash) || 0,
        expected_cash: Number(shift.expectedCash) || 0,
        difference: Number(shift.difference) || 0,
        status: String(shift.status || 'open'),
        transactions: Array.isArray(shift.transactions) ? shift.transactions : [],
        adjustments: Array.isArray(shift.adjustments) ? shift.adjustments : [],
        cash_sales: Number(shift.cashSales) || 0,
        qr_sales: Number(shift.qrSales) || 0,
        credit_sales: Number(shift.creditSales) || 0,
        total_sales: Number(shift.totalSales) || 0,
        total_in: Number(shift.totalIn) || 0,
        total_out: Number(shift.totalOut) || 0
    };
}

const sumAmounts = (rows) => rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);

/**
 * The figures a closed shift gets when the device still holds sales or drawer movements the database
 * has never seen (sold while offline). Null when nothing is missing. The counted cash stays as it is.
 */
export function addLateFigures(closedRow, shift) {
    // One bill can be paid in several rounds, so the time is part of what makes a sale the same sale
    const saleKey = (tx) => `${tx.bookingId}|${tx.timestamp}`;
    const savedSales = closedRow.transactions || [];
    const savedMoves = closedRow.adjustments || [];
    const knownSales = new Set(savedSales.map(saleKey));
    const knownMoves = new Set(savedMoves.map(move => move.id));
    const lateSales = (shift.transactions || []).filter(tx => !knownSales.has(saleKey(tx)));
    const lateMoves = (shift.adjustments || []).filter(move => !knownMoves.has(move.id));
    if (lateSales.length === 0 && lateMoves.length === 0) return null;

    const paidBy = (method) => sumAmounts(lateSales.filter(tx => tx.paymentMethod === method));
    const [cash, qr, credit] = [paidBy('cash'), paidBy('qr'), paidBy('credit')];
    const movedIn = sumAmounts(lateMoves.filter(move => move.type === 'in'));
    const movedOut = sumAmounts(lateMoves.filter(move => move.type === 'out'));
    const plus = (column, amount) => (Number(closedRow[column]) || 0) + amount;

    const expectedCash = plus('expected_cash', cash + movedIn - movedOut);
    const closedCash = Number(closedRow.closed_cash) || 0;
    return {
        transactions: [...savedSales, ...lateSales],
        adjustments: [...savedMoves, ...lateMoves],
        cash_sales: plus('cash_sales', cash),
        qr_sales: plus('qr_sales', qr),
        credit_sales: plus('credit_sales', credit),
        total_sales: plus('total_sales', cash + qr + credit),
        total_in: plus('total_in', movedIn),
        total_out: plus('total_out', movedOut),
        expected_cash: expectedCash,
        // A shift the system closed by itself has no counted cash to compare with
        difference: closedCash > 0 ? closedCash - expectedCash : Number(closedRow.difference) || 0
    };
}

// The database says this shift is closed. Hand over what only this device knows, then let go of it.
async function settleClosedShift(closedRow, shift) {
    if (isShiftClosedHere(closedRow.id)) return null;

    const currentCopy = () => {
        const current = readStored(CURRENT_SHIFT_KEY);
        return current && String(current.id) === closedRow.id ? current : null;
    };
    let saved = closedRow;
    let figures;
    // Read again after every save: a bill can be paid while the previous one is being sent
    while ((figures = addLateFigures(saved, currentCopy() || shift))) {
        const { error } = await supabase.from('pos_shifts').update(figures).eq('id', saved.id);
        if (error) return error;
        saved = { ...saved, ...figures };
    }

    if (currentCopy()) {
        rememberClosedShift(saved.id);
        localStorage.removeItem(CURRENT_SHIFT_KEY);
        window.dispatchEvent(new Event('pos-shift-changed'));
        window.dispatchEvent(new CustomEvent('pos-shift-closed-elsewhere', { detail: { staffName: saved.staff_name } }));
    }
    return null;
}

/**
 * Saves this device's copy of a shift. `closedInCloud` is true when the copy was open but the database
 * had already closed the shift: the shift stays closed and this device no longer has it.
 */
export async function saveShift(shift) {
    const row = toShiftRow(shift);
    if (row.status === 'closed') {
        const { error } = await supabase.from('pos_shifts').upsert(row);
        return { error, closedInCloud: false };
    }

    const updateWhileOpen = () => supabase
        .from('pos_shifts')
        .update(row)
        .eq('id', row.id)
        .eq('status', 'open')
        .select('id');

    const updated = await updateWhileOpen();
    if (updated.error || updated.data?.length) return { error: updated.error, closedInCloud: false };

    // No open row: the shift is new, or it is closed
    const added = await supabase
        .from('pos_shifts')
        .upsert(row, { onConflict: 'id', ignoreDuplicates: true })
        .select('id');
    if (added.error || added.data?.length) return { error: added.error, closedInCloud: false };

    const { data: saved, error } = await supabase.from('pos_shifts').select('*').eq('id', row.id).maybeSingle();
    if (error) return { error, closedInCloud: false };
    if (saved?.status !== 'closed') {
        // Another save of this same new shift got there first
        const retried = await updateWhileOpen();
        return { error: retried.error, closedInCloud: false };
    }
    return { error: await settleClosedShift(saved, shift), closedInCloud: true };
}
