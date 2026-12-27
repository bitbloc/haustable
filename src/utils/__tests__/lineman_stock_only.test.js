// LINE MAN bills keyed at the POS: stock and nothing else (owner decision 2026-11-29).
// Lines at price 0, no slips, closed at ฿0, and never part of the shop's figures.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

// Minimal renderHook (@testing-library/dom is not installed)
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
function renderHook(useHook) {
    const result = {};
    function Probe() { result.current = useHook(); return null; }
    const root = createRoot(document.createElement('div'));
    act(() => { root.render(createElement(Probe)); });
    return { result };
}

// ---- Supabase / offline / print-claim doubles for the order hook ------------------------------
const db = { inserts: [], updates: [], online: true, cache: [] };

const queryFor = (table) => {
    const q = {
        _table: table,
        insert(rows) { db.inserts.push({ table, rows }); q._rows = Array.isArray(rows) ? rows : [rows]; return q; },
        update(payload) { db.updates.push({ table, payload }); return q; },
        select() { return q; },
        eq() { return q; },
        in() { return q; },
        gte() { return q; },
        order() { return q; },
        limit() { return q; },
        maybeSingle: async () => ({ data: null, error: null }),
        single: async () => ({ data: { id: 'b-new', ...(q._rows?.[0] || {}) }, error: null }),
        then(resolve) {
            const rows = (q._rows || []).map((r, i) => ({ id: 900 + i, ...r }));
            return Promise.resolve({ data: rows, error: null }).then(resolve);
        }
    };
    return q;
};

vi.mock('../../lib/supabaseClient', () => ({
    supabase: {
        from: (table) => queryFor(table),
        rpc: async () => ({ data: null, error: null }),
        channel: () => ({ on: () => ({ subscribe: () => ({}) }), subscribe: () => ({}), send: async () => ({}) }),
        removeChannel: () => {}
    }
}));

const queued = [];
vi.mock('../offlineHelper', () => ({
    isOnline: () => db.online,
    addToOfflineQueue: (type, payload) => queued.push({ type, payload }),
    posCache: { getBookings: () => db.cache, setBookings: (b) => { db.cache = b; } },
    syncOfflineQueue: async () => {},
    getOfflineQueue: () => [],
    isSameBooking: (id) => (b) => b.id === id,
    saveOfflineQueue: () => {},
    checkRealConnectivity: async () => db.online
}));

const shiftTx = vi.fn();
vi.mock('../shiftHelper', async (orig) => {
    const real = await orig();
    return { ...real, recordShiftTransaction: (...a) => shiftTx(...a) };
});

vi.mock('../printClaim', () => ({
    addLocallyPrintedIds: vi.fn(),
    markItemsPrinted: vi.fn(async () => {})
}));
vi.mock('../realtimeNotifier', () => ({ sendTrackingBroadcast: vi.fn(), sendPOSBroadcast: vi.fn() }));

import {
    isLinemanBooking, isShopSalesBooking, needsPrintedSlip, isStaffKeyedLinemanBooking,
    priceLinemanLine, priceLinesForBill, normalizeLinemanCode, linemanCodeKey, getLinemanCode,
    linemanContactName, linemanStaffRemark, linemanCloseRemark, findLinemanDuplicate,
    linemanBillsToday, linemanBillState, LINEMAN_STATE_LABEL,
    LINEMAN_ITEM_CHANNEL
} from '../linemanHelper';
import { calculateShiftMetrics } from '../shiftHelper';
import { compileShiftReportData, printKitchenStations, silentPrintSlip } from '../printerHelper';
import { computeDailyOverviewMetrics } from '../overviewMetricsHelper';
import { isTaxableSale } from '../thaiTaxHelper';
import { usePOSOrder } from '../../hooks/usePOSOrder';
import { markItemsPrinted } from '../printClaim';

const lmOpen = (over = {}) => ({
    id: 'lm1', source: 'lineman', booking_type: 'pickup', status: 'seated',
    pickup_contact_name: 'LINE MAN LM-1234', customer_note: 'LINE MAN LM-1234',
    staff_remark: 'LINE MAN LM-1234 [LINEMAN_POS]', total_amount: 0, pax: 1,
    booking_time: '2026-11-29T05:00:00.000Z', ...over
});
const lmClosed = (over = {}) => lmOpen({
    status: 'completed', payment_method: 'lineman',
    staff_remark: 'Paid by LINEMAN | LINE MAN LM-1234 [LINEMAN_POS]', ...over
});
const cashBill = (over = {}) => ({
    id: 'c1', source: 'pos', booking_type: 'walk_in', status: 'completed', total_amount: 300,
    staff_remark: 'Paid by CASH', pax: 2, table_id: 't1', ...over
});
const takeaway = (over = {}) => ({
    id: 't1', source: 'pos', booking_type: 'pickup', status: 'completed', total_amount: 120,
    staff_remark: 'Paid by QR', pickup_contact_name: 'ออเดอร์กลับบ้าน', pax: 1, ...over
});

describe('LINE MAN predicate', () => {
    it('recognises the bills this feature writes, open and closed, online and offline', () => {
        expect(isLinemanBooking(lmOpen())).toBe(true);
        expect(isLinemanBooking(lmClosed())).toBe(true);
        expect(isLinemanBooking({ source: 'pos', payment_method: 'lineman' })).toBe(true);
        // a select without source / payment_method still finds it by the remark tag
        expect(isLinemanBooking({ staff_remark: 'LINE MAN 55 [LINEMAN_POS] (Offline Sync)' })).toBe(true);
    });

    it('never matches a normal bill that only mentions LINE MAN in a note or name', () => {
        // these decide ฿0 pricing and tax numbering, so loose text matches are not enough
        expect(isLinemanBooking({ source: 'pos', booking_type: 'pickup', customer_note: 'lineman rider picks up' })).toBe(false);
        expect(isLinemanBooking({ source: 'pos', staff_remark: 'Walk-in Pick-up lineman' })).toBe(false);
        expect(isLinemanBooking({ source: 'pos', pickup_contact_name: 'LINE MAN' })).toBe(false);
        expect(isLinemanBooking({ source: 'pos', customer_name: 'LM-77' })).toBe(false);
    });

    it('leaves normal bills alone', () => {
        expect(isLinemanBooking(cashBill())).toBe(false);
        expect(isLinemanBooking(takeaway())).toBe(false);
        expect(isLinemanBooking(null)).toBe(false);
        expect(isShopSalesBooking(cashBill())).toBe(true);
        expect(isShopSalesBooking(lmClosed())).toBe(false);
    });

    it('a staff-keyed bill is quiet for the incoming-order alerts', () => {
        expect(isStaffKeyedLinemanBooking(lmOpen())).toBe(true);
        expect(isStaffKeyedLinemanBooking({ source: 'lineman', staff_remark: 'from platform' })).toBe(false);
    });
});

describe('No slip for LINE MAN', () => {
    it('needsPrintedSlip is false only for the explicit LINE MAN markers', () => {
        expect(needsPrintedSlip(lmOpen())).toBe(false);
        expect(needsPrintedSlip(lmClosed())).toBe(false);
        expect(needsPrintedSlip({ staff_remark: 'LINE MAN 9 [LINEMAN_POS] (Offline)' })).toBe(false);
        // a normal order whose note says "lineman" must still reach the kitchen
        expect(needsPrintedSlip({ source: 'pos', customer_note: 'ส่งให้ lineman ด้วย' })).toBe(true);
        expect(needsPrintedSlip(cashBill())).toBe(true);
        expect(needsPrintedSlip(null)).toBe(true);
    });

    it('printKitchenStations prints nothing and reports every line handled, so callers mark them printed', async () => {
        const booking = {
            ...lmOpen(),
            order_items: [
                { id: 1, quantity: 1, name: 'ข้าวผัด', destination: 'kitchen', menu_items: { name: 'ข้าวผัด' } },
                { id: 2, quantity: 2, name: 'ชาเย็น', destination: 'bar', menu_items: { name: 'ชาเย็น' } }
            ]
        };
        const out = await printKitchenStations(booking, {}, { printerType: 'sunmi' });
        expect(out.skipped).toBe('lineman');
        expect(out.printedAny).toBe(true);
        expect(out.failedItems).toHaveLength(0);
        expect(out.printedItems.map(i => i.id)).toEqual([1, 2]);
    });

    it('a normal bill still goes to the printer (fails here only because there is no Sunmi plugin)', async () => {
        const booking = { ...cashBill(), order_items: [{ id: 3, quantity: 1, name: 'ข้าวผัด', destination: 'kitchen', menu_items: { name: 'ข้าวผัด' } }] };
        const out = await printKitchenStations(booking, {}, { printerType: 'sunmi' });
        expect(out.skipped).toBeUndefined();
        expect(out.printedAny).toBe(false);
    });

    it('silentPrintSlip reports done for any LINE MAN slip type, so no manual print window opens', async () => {
        for (const type of ['kitchen', 'bar', 'receipt', 'billing']) {
            expect(await silentPrintSlip(lmClosed(), type)).toBe(true);
        }
    });
});

describe('Line pricing is forced to 0', () => {
    const line = {
        id: 'draft_1', menu_item_id: 42, name: 'กะเพรา', price: 89, quantity: 3,
        selected_options: [
            { choice_id: '11111111-1111-4111-8111-111111111111', name: 'ไข่ดาว', price: 15 },
            { name: 'Note: ไม่เผ็ด' }
        ]
    };

    it('menu, quantity and chosen options stay; every price is 0; channel is take-away', () => {
        const p = priceLinemanLine(line);
        expect(p.price).toBe(0);
        expect(p.menu_item_id).toBe(42);
        expect(p.quantity).toBe(3);
        expect(p.channel).toBe(LINEMAN_ITEM_CHANNEL);
        expect(p.channel).toBe('pickup');
        expect(p.selected_options[0]).toEqual({ choice_id: '11111111-1111-4111-8111-111111111111', name: 'ไข่ดาว', price: 0 });
        expect(p.selected_options[1]).toEqual({ name: 'Note: ไม่เผ็ด' });
        expect(line.price).toBe(89); // the original is not mutated
    });

    it('set menus and other price fields are zeroed too; a normal bill is untouched', () => {
        const set = { menu_item_id: 7, name: 'ชุดอิ่ม', price: 199, price_at_time: 199, quantity: 1,
            selected_options: [{ choice_id: 'x', name: 'เพิ่มชีส', extra_price: 20, price_modifier: 20 }] };
        const p = priceLinemanLine(set);
        expect(p.price_at_time).toBe(0);
        expect(p.selected_options[0].extra_price).toBe(0);
        expect(p.selected_options[0].price_modifier).toBe(0);
        expect(p.menu_item_id).toBe(7);
        expect(priceLinesForBill([set], false)[0]).toBe(set);
        expect(priceLinesForBill([set], true)[0].price).toBe(0);
    });
});

describe('Code handling and the duplicate warning (05:00 Bangkok cut)', () => {
    it('normalises codes and builds the contact / remark', () => {
        expect(normalizeLinemanCode('  lm-1234 ')).toBe('LM-1234');
        expect(normalizeLinemanCode('LINE MAN 55')).toBe('55');
        expect(normalizeLinemanCode('[x]|y')).toBe('X Y');
        expect(linemanCodeKey('lm 1234')).toBe(linemanCodeKey('LM-1234'));
        expect(linemanContactName('')).toBe('LINE MAN');
        expect(linemanStaffRemark('lm-1')).toBe('LINE MAN LM-1 [LINEMAN_POS]');
        expect(getLinemanCode(lmOpen())).toBe('LM-1234');
        expect(getLinemanCode({ staff_remark: 'LINE MAN 88 [LINEMAN_POS] (Offline Sync)' })).toBe('88');
        expect(linemanCloseRemark(lmOpen(), '[MOVED: A1]')).toBe('Paid by LINEMAN | LINE MAN LM-1234 [LINEMAN_POS] [MOVED: A1]');
    });

    // 2026-11-29 06:00 Bangkok = 2026-11-28T23:00Z
    const now = new Date('2026-11-28T23:00:00Z');

    it('same code earlier in the same shop day warns, open or closed', () => {
        const earlier = lmClosed({ booking_time: '2026-11-28T22:30:00Z' }); // 05:30 Bangkok, same shop day
        expect(findLinemanDuplicate([earlier], 'lm1234', now)).toBe(earlier);
    });

    it('04:30 Bangkok belongs to the previous shop day: no warning', () => {
        const beforeCut = lmClosed({ booking_time: '2026-11-28T21:30:00Z' }); // 04:30 Bangkok
        expect(findLinemanDuplicate([beforeCut], 'LM-1234', now)).toBeNull();
    });

    it('23:30 and 03:00 the next calendar day are the same shop day', () => {
        const lateNight = lmOpen({ booking_time: '2026-11-28T16:30:00Z' }); // 23:30 Bangkok on the 28th
        const at3am = new Date('2026-11-28T20:00:00Z'); // 03:00 Bangkok on the 29th
        expect(findLinemanDuplicate([lateNight], 'LM-1234', at3am)).toBe(lateNight);
    });

    it('voided bills, other codes, normal bills and empty codes never warn', () => {
        const t = '2026-11-28T22:30:00Z';
        expect(findLinemanDuplicate([lmClosed({ status: 'void', booking_time: t })], 'LM-1234', now)).toBeNull();
        expect(findLinemanDuplicate([lmClosed({ booking_time: t })], 'LM-9999', now)).toBeNull();
        expect(findLinemanDuplicate([takeaway({ booking_time: t })], 'LM-1234', now)).toBeNull();
        expect(findLinemanDuplicate([lmClosed({ pickup_contact_name: 'LINE MAN', customer_note: 'LINE MAN', staff_remark: 'Paid by LINEMAN | LINE MAN [LINEMAN_POS]', booking_time: t })], '', now)).toBeNull();
    });
});

describe('Shop figures leave LINE MAN out', () => {
    const shift = { openingFloat: 1000, adjustments: [] };
    const day = [cashBill(), takeaway(), lmClosed(), lmClosed({ id: 'lm2' }), lmOpen({ id: 'lm3', status: 'void' })];

    it('calculateShiftMetrics: bill and online counts ignore LINE MAN', () => {
        const withLm = calculateShiftMetrics(shift, day);
        const without = calculateShiftMetrics(shift, [cashBill(), takeaway()]);
        expect(withLm.completedBookingsCount).toBe(2);
        expect(withLm.onlineOrdersCount).toBe(0);
        expect(withLm).toEqual(without);
    });

    it('compileShiftReportData: bills, averages, items, pickup and voids ignore LINE MAN; the old LINE MAN row still counts', () => {
        const lmItems = [{ id: 11, quantity: 5, price_at_time: 0, menu_items: { name: 'กะเพรา' } }];
        const withLm = compileShiftReportData(shift, [
            { ...cashBill(), order_items: [{ id: 1, quantity: 1, price_at_time: 300, menu_items: { name: 'ข้าวผัด' } }] },
            { ...takeaway(), order_items: [{ id: 2, quantity: 1, price_at_time: 120, menu_items: { name: 'ชาเย็น' } }] },
            { ...lmClosed(), order_items: lmItems },
            { ...lmOpen({ id: 'lm9', status: 'void' }), order_items: lmItems }
        ], []);
        expect(withLm.totalBookings).toBe(2);
        expect(withLm.netSales).toBe(420);
        expect(withLm.averageSalesPerBill).toBe(210);
        expect(withLm.totalItemsCount).toBe(2);
        expect(withLm.topSellingItems.map(i => i.name)).not.toContain('กะเพรา');
        expect(withLm.orderTypeSales.pickup.count).toBe(1);
        expect(withLm.voidData.wholeBill.count).toBe(0);
        expect(withLm.totalGuests).toBe(3);
        // existing LINE MAN counter left as it was (count shows, amount ฿0)
        expect(withLm.channelSales.linemanDelivery).toEqual({ count: 1, amount: 0 });
        expect(withLm.channelSales.walkin.count).toBe(2);
    });

    it('computeDailyOverviewMetrics: completed and pickup counts ignore LINE MAN', () => {
        const m = computeDailyOverviewMetrics([cashBill(), takeaway(), lmClosed(), lmOpen({ id: 'lm4' })]);
        expect(m.completedOrdersCount).toBe(2);
        expect(m.pickupCount).toBe(1);
        expect(m.revenueToday).toBe(420);
    });

    it('isTaxableSale never takes a LINE MAN bill (no bill number, no tax invoice)', () => {
        expect(isTaxableSale(cashBill())).toBe(true);
        expect(isTaxableSale(lmClosed())).toBe(false);
    });
});

describe('Order hook: LINE MAN create, lines and close', () => {
    beforeEach(() => {
        db.inserts = []; db.updates = []; db.online = true; db.cache = [];
        queued.length = 0; shiftTx.mockReset(); markItemsPrinted.mockClear();
        localStorage.clear();
    });

    const line = { id: 'draft_1', menu_item_id: 42, name: 'กะเพรา', price: 89, quantity: 2,
        selected_options: [{ choice_id: 'c-1', name: 'ไข่ดาว', price: 15 }] };

    it('online: creates a pickup bill with source lineman, no member, code in remark and contact', async () => {
        const { result } = renderHook(() => usePOSOrder());
        await result.current.createWalkInPickup('LINE MAN LM-1', 'member-9', { lineman: { code: 'LM-1' } });
        const ins = db.inserts.find(i => i.table === 'bookings').rows;
        expect(ins).toMatchObject({ source: 'lineman', booking_type: 'pickup', status: 'seated', user_id: null,
            pickup_contact_name: 'LINE MAN LM-1', customer_note: 'LINE MAN LM-1', staff_remark: 'LINE MAN LM-1 [LINEMAN_POS]' });
    });

    it('take-away is unchanged by the new option', async () => {
        const { result } = renderHook(() => usePOSOrder());
        await result.current.createWalkInPickup('ออเดอร์กลับบ้าน', 'member-9');
        const ins = db.inserts.find(i => i.table === 'bookings').rows;
        expect(ins).toMatchObject({ source: 'pos', staff_remark: 'Walk-in Pick-up', user_id: 'member-9', pickup_contact_name: 'ออเดอร์กลับบ้าน' });
    });

    it('offline: the queued create keeps source lineman and the remark, so sync keeps it LINE MAN', async () => {
        db.online = false;
        const { result } = renderHook(() => usePOSOrder());
        const b = await result.current.createWalkInPickup('x', null, { lineman: { code: '77' } });
        expect(b.source).toBe('lineman');
        const q = queued.find(x => x.type === 'create_pickup').payload;
        expect(q.source).toBe('lineman');
        expect(q.staffRemark).toBe('LINE MAN 77 [LINEMAN_POS] (Offline)');
        expect(q.customerNote).toBe('LINE MAN 77');
    });

    it('online lines: saved at price 0 with options kept and channel pickup, and flagged printed', async () => {
        const { result } = renderHook(() => usePOSOrder());
        await result.current.submitOrderItems('b-lm', [line], { lineman: true });
        const rows = db.inserts.find(i => i.table === 'order_items').rows;
        expect(rows[0]).toMatchObject({ menu_item_id: 42, quantity: 2, price_at_time: 0, channel: 'pickup' });
        expect(rows[0].selected_options[0]).toMatchObject({ choice_id: 'c-1', price: 0 });
        expect(markItemsPrinted).toHaveBeenCalled();
    });

    it('a caller that forgets the flag still saves ฿0 when the cached bill is LINE MAN', async () => {
        db.cache = [lmOpen({ id: 'b-lm2' })];
        const { result } = renderHook(() => usePOSOrder());
        await result.current.submitOrderItems('b-lm2', [line]);
        const rows = db.inserts.find(i => i.table === 'order_items').rows;
        expect(rows[0].price_at_time).toBe(0);
    });

    it('a normal bill keeps its prices and gets no explicit channel (the trigger decides, as before)', async () => {
        const { result } = renderHook(() => usePOSOrder());
        await result.current.submitOrderItems('b-normal', [line]);
        const rows = db.inserts.find(i => i.table === 'order_items').rows;
        expect(rows[0].price_at_time).toBe(89);
        expect('channel' in rows[0]).toBe(false);
    });

    it('offline lines are queued at price 0 with the channel', async () => {
        db.online = false;
        const { result } = renderHook(() => usePOSOrder());
        await result.current.submitOrderItems('local_pickup_1', [line], { lineman: true });
        const q = queued.find(x => x.type === 'submit_items').payload;
        expect(q.items[0]).toMatchObject({ price: 0, channel: 'pickup', menu_item_id: 42, quantity: 2 });
    });

    it('close: completed at ฿0 with payment_method lineman, no shift transaction', async () => {
        const { result } = renderHook(() => usePOSOrder());
        const ok = await result.current.completeLinemanCheckout('b-lm', lmOpen({ id: 'b-lm' }));
        expect(ok).toBe(true);
        const up = db.updates.find(u => u.table === 'bookings').payload;
        expect(up).toMatchObject({ status: 'completed', total_amount: 0, discount_amount: 0, payment_method: 'lineman', xhaus_earned: 0 });
        expect(up.staff_remark).toBe('Paid by LINEMAN | LINE MAN LM-1234 [LINEMAN_POS]');
        expect(shiftTx).not.toHaveBeenCalled();
    });

    it('close offline: queued as a ฿0 lineman checkout, no shift transaction', async () => {
        db.online = false;
        db.cache = [lmOpen({ id: 'local_pickup_9' })];
        const { result } = renderHook(() => usePOSOrder());
        await result.current.completeLinemanCheckout('local_pickup_9');
        const q = queued.find(x => x.type === 'complete_checkout').payload;
        expect(q).toMatchObject({ totalAmount: 0, paymentMethod: 'lineman', discountAmount: 0, profileId: null });
        expect(db.cache[0]).toMatchObject({ status: 'completed', total_amount: 0, payment_method: 'lineman' });
        expect(shiftTx).not.toHaveBeenCalled();
    });
});

describe('Stock parity at the JS level: a LINE MAN line deducts like a pick-up line', () => {
    // is_takeaway_sale(booking, channel) returns true early for channel 'pickup', and for a booking
    // with booking_type 'pickup' or source 'lineman'. A pick-up line gets channel 'pickup' from the
    // order_items trigger; a LINE MAN line carries it explicitly. Same menu, quantity and options.
    const isTakeawayLikeSql = (booking, channel) => {
        const c = String(channel || '').toLowerCase();
        if (['pickup', 'takeaway', 'delivery', 'lineman'].includes(c)) return true;
        if (!booking) return false;
        return ['pickup', 'delivery', 'hausmade'].includes(String(booking.booking_type || '').toLowerCase())
            || ['lineman', 'grab', 'delivery'].includes(String(booking.source || '').toLowerCase());
    };
    const triggerChannel = (row, booking) => (!row.channel || row.channel === 'dine_in') ? (booking?.booking_type || 'dine_in') : row.channel;

    it('both lines end with channel pickup and the takeaway recipe scope', () => {
        const base = { menu_item_id: 42, quantity: 2, selected_options: [{ choice_id: 'c-1', name: 'ไข่ดาว', price: 15 }], price: 89 };
        const pickupBooking = takeaway({ status: 'seated' });
        const lmBooking = lmOpen();
        const pickupRow = { ...base };
        const lmRow = priceLinemanLine(base);
        expect(triggerChannel(pickupRow, pickupBooking)).toBe('pickup');
        expect(triggerChannel(lmRow, lmBooking)).toBe('pickup');
        expect(isTakeawayLikeSql(pickupBooking, triggerChannel(pickupRow, pickupBooking))).toBe(true);
        expect(isTakeawayLikeSql(lmBooking, triggerChannel(lmRow, lmBooking))).toBe(true);
        // without the booking lookup at all, the LINE MAN line alone still says take-away
        expect(isTakeawayLikeSql(null, lmRow.channel)).toBe(true);
        expect({ menu: lmRow.menu_item_id, qty: lmRow.quantity, choices: lmRow.selected_options.map(o => o.choice_id) })
            .toEqual({ menu: pickupRow.menu_item_id, qty: pickupRow.quantity, choices: pickupRow.selected_options.map(o => o.choice_id) });
    });
});

describe('LINE MAN bills keyed today (shown in the LINE MAN entry window)', () => {
    // 2026-11-29 06:00 Bangkok = 2026-11-28T23:00Z
    const now = new Date('2026-11-28T23:00:00Z');

    it('lists this shop day only, newest first, with code and state', () => {
        const a = lmClosed({ id: 'a', booking_time: '2026-11-28T22:10:00Z' });                     // 05:10, closed
        const b = lmOpen({ id: 'b', pickup_contact_name: 'LINE MAN LM-77', customer_note: 'LINE MAN LM-77', staff_remark: 'LINE MAN LM-77 [LINEMAN_POS]', booking_time: '2026-11-28T22:50:00Z' }); // 05:50, open
        const yesterday = lmClosed({ id: 'y', booking_time: '2026-11-28T21:30:00Z' });            // 04:30, previous shop day
        const voided = lmOpen({ id: 'v', status: 'void', booking_time: '2026-11-28T22:20:00Z' });
        const list = linemanBillsToday([a, b, yesterday, voided, cashBill({ booking_time: '2026-11-28T22:40:00Z' })], now);
        expect(list.map(x => x.id)).toEqual(['b', 'v', 'a']);
        expect(list.map(x => x.code)).toEqual(['LM-77', 'LM-1234', 'LM-1234']);
        expect(list.map(x => x.state)).toEqual(['open', 'void', 'closed']);
        expect(LINEMAN_STATE_LABEL.open).toBe('ยังเปิดอยู่');
    });

    it('the same bill from the cache and the database appears once, the later copy wins', () => {
        const cached = lmOpen({ id: 'x', booking_time: '2026-11-28T22:30:00Z' });
        const fromDb = lmClosed({ id: 'x', booking_time: '2026-11-28T22:30:00Z' });
        const list = linemanBillsToday([cached, fromDb], now);
        expect(list).toHaveLength(1);
        expect(list[0].state).toBe('closed');
    });

    it('state: completed or paid by LINE MAN is closed, void/cancelled is void, else open', () => {
        expect(linemanBillState(lmClosed())).toBe('closed');
        expect(linemanBillState(lmOpen({ status: 'cancelled' }))).toBe('void');
        expect(linemanBillState(lmOpen())).toBe('open');
        expect(linemanBillsToday(null, now)).toEqual([]);
    });
});
