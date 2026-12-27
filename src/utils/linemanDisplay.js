// How a LINE MAN bill reads in the back office.
//
// A LINE MAN bill is keyed at the POS only so stock is deducted (owner decision): its lines
// are saved at ฿0 and it never counts in the shop's figures. In the back office it must read
// as "a keyed LINE MAN order", never as a strange ฿0 take-away. So wherever a bill shows an
// amount, a LINE MAN bill shows "ตัดสต๊อก" instead, and each line's price shows "—".
//
// Uses the strict predicate (isLinemanBooking): a normal bill whose note mentions "lineman"
// keeps its money on screen.
import {
    isLinemanBooking,
    getLinemanCode,
    linemanBillTitle,
    linemanBillState,
    LINEMAN_LABEL,
    LINEMAN_NOTE_TH,
    LINEMAN_STATE_LABEL,
} from './linemanHelper';

/** Shown where a bill's amount would be. */
export const LINEMAN_AMOUNT_TH = 'ตัดสต๊อก';
/** Shown where a payment status would be (the bill takes no shop payment). */
export const LINEMAN_NOT_COUNTED_TH = 'ไม่นับยอดร้าน';
/** Shown where a line's price would be. */
export const LINEMAN_LINE_PRICE = '—';

/**
 * Display facts for a LINE MAN bill, or null for any other bill:
 * { label, code, title, amountLabel, paymentLabel, note, state, stateLabel }.
 */
export function linemanDisplay(b) {
    if (!isLinemanBooking(b)) return null;
    const state = linemanBillState(b);
    return {
        label: LINEMAN_LABEL,
        code: getLinemanCode(b),
        title: linemanBillTitle(b),
        amountLabel: LINEMAN_AMOUNT_TH,
        paymentLabel: LINEMAN_NOT_COUNTED_TH,
        note: LINEMAN_NOTE_TH,
        state,
        stateLabel: LINEMAN_STATE_LABEL[state],
    };
}

/**
 * Text for a bill's amount: "ตัดสต๊อก" for a LINE MAN bill, otherwise `format(amount)`
 * (default "฿1,234").
 */
export function billAmountText(b, amount, format = (n) => `฿${Number(n || 0).toLocaleString()}`) {
    return isLinemanBooking(b) ? LINEMAN_AMOUNT_TH : format(amount);
}

/**
 * A staff remark with the LINE MAN bookkeeping taken out ("Paid by LINEMAN", "LINE MAN <code>",
 * "[LINEMAN_POS]"), so only what a person wrote is left. '' when nothing is left. The tag
 * already shows the code, so the markers would only repeat it as noise.
 */
export function stripLinemanMarkers(remark) {
    return String(remark || '')
        .replace(/paid by lineman/gi, ' ')
        .replace(/\[LINEMAN_POS\]/gi, ' ')
        .replace(/line\s*man\b(?:\s+[^\s[\]|]+)?/gi, ' ')
        .replace(/\s*\|\s*/g, ' | ')
        .replace(/\s+/g, ' ')
        .replace(/^(?:\s*\|\s*)+|(?:\s*\|\s*)+$/g, '')
        .trim();
}

/** Text for one line's price: "—" on a LINE MAN bill, otherwise `format(amount)`. */
export function linePriceText(b, amount, format = (n) => `฿${Number(n || 0).toLocaleString()}`) {
    return isLinemanBooking(b) ? LINEMAN_LINE_PRICE : format(amount);
}
