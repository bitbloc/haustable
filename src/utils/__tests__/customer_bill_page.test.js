import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    billClosedAt, billStage, billSummary, clearPaidBill, formatCoins, isBookingActiveAndFresh,
    isPaidBillVisible, readPaidBill, savePaidBill, stampProgress
} from '../../pos/billPageState';
import { translateTable } from '../../pos/customerOrderStrings';
import zh from '../../pos/customerOrderStrings.zh';
import lo from '../../pos/customerOrderStrings.lo';
import { billPageLine, buildGuestFeedbackMessage, countBillPage } from '../../../supabase/functions/telegram-report/guestFeedback.ts';

vi.mock('../../context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'th' }) }));

const HOUR = 3600 * 1000;
const now = Date.parse('2026-12-26T13:00:00Z');
const iso = (hoursAgo) => new Date(now - hoursAgo * HOUR).toISOString();

const store = new Map();
vi.stubGlobal('localStorage', {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
});
beforeEach(() => store.clear());

describe('which step the bill page shows', () => {
    const open = { id: 'b1', status: 'seated', staff_remark: 'Walk-in' };

    it('waits for the guest to ask, then thanks them once staff close the bill', () => {
        expect(billStage(open)).toBe('order');
        expect(billStage({ ...open, staff_remark: '[CALL_BILL] Walk-in' })).toBe('requested');
        expect(billStage({ ...open, status: 'completed' })).toBe('paid');
    });

    it('stays on the bill page when staff open the table, which removes the tag', () => {
        expect(billStage(open, { askedHere: true })).toBe('requested');
    });

    it('shows the order after sending a new one, but never hides a paid bill', () => {
        const asked = { ...open, staff_remark: '[CALL_BILL]' };
        expect(billStage(asked, { askedHere: true, showOrder: true })).toBe('order');
        expect(billStage({ ...asked, status: 'completed' }, { showOrder: true })).toBe('paid');
    });
});

describe('how long a paid bill stays', () => {
    const paid = { id: 'b1', table_id: 9, status: 'completed', booking_time: iso(2), updated_at: iso(0.5) };

    it('shows for three hours after closing and only for a completed bill', () => {
        expect(isPaidBillVisible(paid, now - HOUR, now)).toBe(true);
        expect(isPaidBillVisible(paid, now - 3 * HOUR, now)).toBe(false);
        for (const status of ['void', 'cancelled', 'no_show', 'seated']) {
            expect(isPaidBillVisible({ ...paid, status }, now, now)).toBe(false);
        }
        expect(isPaidBillVisible({ ...paid, booking_time: iso(17) }, now, now)).toBe(false);
        expect(isPaidBillVisible(null, billClosedAt(null), now)).toBe(false);
    });

    it('keeps the closing time first noted, even if the bill is edited later', () => {
        savePaidBill(paid);
        expect(readPaidBill()).toEqual({ id: 'b1', tableId: 9, at: Date.parse(paid.updated_at) });
        const edited = { ...paid, updated_at: iso(0) };
        savePaidBill(edited);
        expect(billClosedAt(edited)).toBe(Date.parse(paid.updated_at));
        clearPaidBill();
        expect(readPaidBill()).toBe(null);
    });

    it('survives a broken note on the phone', () => {
        store.set('haus_paid_bill', '{oops');
        expect(readPaidBill()).toBe(null);
        store.set('haus_paid_bill', '{"id":"b1"}');
        expect(readPaidBill()).toBe(null);
    });

    it('drops an open bill from another day', () => {
        expect(isBookingActiveAndFresh({ status: 'seated', booking_time: iso(3) }, now)).toBe(true);
        expect(isBookingActiveAndFresh({ status: 'seated', booking_time: iso(17) }, now)).toBe(false);
        expect(isBookingActiveAndFresh({ status: 'completed', booking_time: iso(1) }, now)).toBe(false);
    });
});

describe('amounts and stamps', () => {
    const items = [
        { quantity: 2, price_at_time: 100, status: 'pending' },
        { quantity: 1, price_at_time: 59, status: 'pending' },
        { quantity: 1, price_at_time: 500, status: 'cancelled' }
    ];

    it('adds up what is still on the bill, less the deposit, before paying', () => {
        expect(billSummary({ status: 'seated', deposit_amount: '50' }, items)).toMatchObject({ count: 3, total: 209 });
    });

    it('shows what was charged once paid, so a discount at the till is included', () => {
        expect(billSummary({ status: 'completed', total_amount: '230.50' }, items).total).toBe(230.5);
    });

    it('counts down to the free drink', () => {
        expect(stampProgress({ drink_stamp_count: 7 })).toEqual({ have: 7, left: 3, free: 0 });
        expect(stampProgress({ drink_stamp_count: 0, free_drink_quota: 1 })).toEqual({ have: 0, left: 10, free: 1 });
        expect(stampProgress(null)).toEqual({ have: 0, left: 10, free: 0 });
        expect(formatCoins('1.020000')).toBe('1.02');
    });
});

describe('wording', () => {
    const used = ['blStatusRequested', 'blStatusPaid', 'blTitleRequested', 'blTitlePaid', 'blTotalDue', 'blTotalPaid',
        'blItemCount', 'blItemCountTime', 'blShowItems', 'blHideItems', 'blCallAgain', 'blAskTitle', 'blAskBody',
        'blReviewGoogle', 'blReviewInstead', 'blTellShop', 'blTellBody', 'blTellPlaceholder', 'blTellPrivacy', 'blTellSend',
        'blTellSending', 'blTellEmpty', 'blTellFailed', 'blTellTooMany', 'blTellSentTitle', 'blTellSentBody', 'blJoinTitle',
        'blJoinBodyRequested', 'blJoinBodyPaid', 'blJoinCta', 'blJoinPhone', 'blJoinNext', 'blStampsTitle', 'blStampsLeft',
        'blStampsAfterPay', 'blStampsTellStaff', 'blFreeDrinks', 'blCoinsEarned', 'blCoinsTotal', 'blOrderMore'];

    it('has every line in all four languages', () => {
        for (const key of used) {
            expect(translateTable('th', key), key).toMatch(/[ก-๙]/);
            expect(translateTable('en', key), key).not.toMatch(/[ก-๙]/);
            expect(zh[key], key).toMatch(/[\u4e00-\u9fff]/);
            expect(lo[key], key).toMatch(/[\u0e80-\u0eff]/);
            expect(lo[key], key).not.toMatch(/[ก-๙]/);
        }
    });

    it('never asks for a five-star review', () => {
        for (const key of used) expect(translateTable('th', key) + translateTable('en', key)).not.toMatch(/5 ดาว|★|5-star|5 stars/);
    });

    it('uses the singular in English', () => {
        expect(translateTable('en', 'blItemCount', { n: 1 })).toBe('1 item');
        expect(translateTable('en', 'blStampsLeft', { n: 1 })).toBe('1 more drink for a free one');
    });
});

describe('Telegram text', () => {
    it('sends the message with table and time, and escapes what the guest typed', () => {
        const text = buildGuestFeedbackMessage({ message: 'อร่อย <b>มาก</b> & เร็ว', table_name: 'H9', lang: 'en' }, '19:42');
        expect(text).toBe('<b>ลูกค้าโต๊ะ H9 บอกร้าน</b>\n19:42 · หน้าภาษาอังกฤษ\n<blockquote>อร่อย &lt;b&gt;มาก&lt;/b&gt; &amp; เร็ว</blockquote>');
        expect(buildGuestFeedbackMessage({ message: 'x', lang: 'th' }, '19:42')).toBe('<b>ลูกค้า บอกร้าน</b>\n19:42\n<blockquote>x</blockquote>');
    });

    it('adds one line to the daily summary, or nothing on a day without guests', () => {
        const counts = countBillPage([{ event: 'view' }, { event: 'view' }, { event: 'review' }], 1);
        expect(billPageLine(counts)).toBe('หน้าเช็คบิล: เปิด 2 บิล · กดไป Google 1 · บอกร้าน 1');
        expect(billPageLine(countBillPage([], 0))).toBe('');
    });
});
