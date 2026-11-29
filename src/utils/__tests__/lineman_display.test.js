import { describe, it, expect } from 'vitest';
import {
    linemanDisplay,
    billAmountText,
    linePriceText,
    stripLinemanMarkers,
    LINEMAN_AMOUNT_TH,
    LINEMAN_LINE_PRICE,
} from '../linemanDisplay';
import { LINEMAN_NOTE_TH } from '../linemanHelper';

// Made-up bills shaped like the ones the POS writes.
const openLineman = {
    id: 'lm-open',
    source: 'lineman',
    booking_type: 'pickup',
    status: 'seated',
    pickup_contact_name: 'LINE MAN LM-1001',
    staff_remark: 'LINE MAN LM-1001 [LINEMAN_POS]',
    total_amount: 0,
};
const closedLineman = {
    id: 'lm-closed',
    source: 'lineman',
    booking_type: 'pickup',
    status: 'completed',
    payment_method: 'lineman',
    pickup_contact_name: 'LINE MAN LM-1002',
    staff_remark: 'Paid by LINEMAN | LINE MAN LM-1002 [LINEMAN_POS]',
    total_amount: 0,
};
const takeAway = { id: 'ta', source: 'pos', booking_type: 'pickup', status: 'completed', total_amount: 180 };
const noteMentionsLineman = { id: 'n', source: 'pos', booking_type: 'dine_in', status: 'completed', customer_note: 'ลูกค้าเคยสั่ง lineman', total_amount: 320 };

describe('linemanDisplay', () => {
    it('describes an open LINE MAN bill with its code and the stock-only wording', () => {
        expect(linemanDisplay(openLineman)).toEqual({
            label: 'LINE MAN',
            code: 'LM-1001',
            title: 'LINE MAN LM-1001',
            amountLabel: 'ตัดสต๊อก',
            paymentLabel: 'ไม่นับยอดร้าน',
            note: LINEMAN_NOTE_TH,
            state: 'open',
            stateLabel: 'ยังเปิดอยู่',
        });
    });

    it('marks a closed LINE MAN bill as closed', () => {
        const d = linemanDisplay(closedLineman);
        expect(d.code).toBe('LM-1002');
        expect(d.state).toBe('closed');
        expect(d.stateLabel).toBe('ปิดบิลแล้ว');
    });

    it('keeps the tag without a code when staff left the code empty', () => {
        const d = linemanDisplay({ source: 'lineman', pickup_contact_name: 'LINE MAN', staff_remark: 'LINE MAN [LINEMAN_POS]' });
        expect(d.code).toBe('');
        expect(d.title).toBe('LINE MAN');
    });

    it('is null for other bills, including one whose note only mentions lineman', () => {
        expect(linemanDisplay(takeAway)).toBeNull();
        expect(linemanDisplay(noteMentionsLineman)).toBeNull();
        expect(linemanDisplay(null)).toBeNull();
        expect(linemanDisplay(undefined)).toBeNull();
    });
});

describe('amount and line price text', () => {
    it('shows ตัดสต๊อก instead of ฿0 for a LINE MAN bill', () => {
        expect(billAmountText(closedLineman, 0)).toBe(LINEMAN_AMOUNT_TH);
        expect(billAmountText(closedLineman, 0)).not.toContain('฿');
    });

    it('shows the amount for any other bill', () => {
        expect(billAmountText(takeAway, 1180)).toBe('฿1,180');
        expect(billAmountText(noteMentionsLineman, 320)).toBe('฿320');
        expect(billAmountText(takeAway, 0)).toBe('฿0');
    });

    it('accepts a custom money format', () => {
        expect(billAmountText(takeAway, 5, (n) => `฿${n.toFixed(2)}`)).toBe('฿5.00');
    });

    it('shows — for a LINE MAN line price and the price for others', () => {
        expect(linePriceText(openLineman, 0)).toBe(LINEMAN_LINE_PRICE);
        expect(linePriceText(takeAway, 90)).toBe('฿90');
    });
});

describe('stripLinemanMarkers', () => {
    it('leaves nothing of the remarks the POS writes', () => {
        expect(stripLinemanMarkers('LINE MAN LM-1001 [LINEMAN_POS]')).toBe('');
        expect(stripLinemanMarkers('Paid by LINEMAN | LINE MAN LM-1002 [LINEMAN_POS]')).toBe('');
        expect(stripLinemanMarkers('LINE MAN [LINEMAN_POS]')).toBe('');
        expect(stripLinemanMarkers(null)).toBe('');
    });

    it('keeps what staff wrote and carry-over tags', () => {
        expect(stripLinemanMarkers('Paid by LINEMAN | LINE MAN LM-1002 [LINEMAN_POS] ไม่ใส่ช้อน')).toBe('ไม่ใส่ช้อน');
        expect(stripLinemanMarkers('LINE MAN LM-7 [LINEMAN_POS] [AD: fb]')).toBe('[AD: fb]');
    });
});
