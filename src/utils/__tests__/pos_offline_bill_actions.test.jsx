import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient } from '@supabase/supabase-js';
import * as app from '../offlineHelper';
import POSDashboard from '../../pos/POSDashboard';

// The real POS dashboard with the real offline queue and cache, on a fake network. Its child panels are
// replaced by stand-ins that only remember their props, so a test presses what the staff would press.
const h = vi.hoisted(() => ({ client: null, panel: null, grid: null, split: null }));

vi.mock('../../lib/supabaseClient', () => {
    const channel = { on: () => channel, subscribe: () => channel, unsubscribe: async () => 'ok', send: async () => 'ok' };
    return {
        IS_POS_READONLY_PREVIEW: false,
        supabase: {
            from: (...a) => h.client.from(...a),
            rpc: (...a) => h.client.rpc(...a),
            get auth() { return h.client.auth; },
            channel: () => channel,
            removeChannel: async () => 'ok'
        }
    };
});
vi.mock('sonner', () => ({
    Toaster: () => null,
    toast: Object.assign(vi.fn(), {
        success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), loading: vi.fn(() => 't'), dismiss: vi.fn(), custom: vi.fn()
    })
}));
vi.mock('../printerHelper', async (importOriginal) => ({
    ...await importOriginal(),
    silentPrintSlip: vi.fn(async () => true),
    printSplitRoundReceipt: vi.fn(async () => true),
    autoPrintQROrderDetailed: vi.fn(async () => ({ printedAny: false, printedItems: [], failedItems: [] })),
    prewarmPrintOptionMap: vi.fn(async () => {}),
    initPrinterConfigSync: vi.fn(() => () => {})
}));
vi.mock('../../pos/POSLayout', () => ({ default: ({ children }) => children }));
vi.mock('../../pos/POSTableGrid', () => ({
    default: (props) => { h.grid = props; return null; },
    getReservationDiffMins: () => 9999,
    formatReservationCountdown: () => ''
}));
vi.mock('../../pos/POSOrderPanel', () => ({ default: (props) => { h.panel = props; return null; } }));
vi.mock('../../pos/POSSplitPaymentModal', () => ({ default: (props) => { h.split = props; return null; } }));
vi.mock('../../pos/POSMenuGrid', () => ({ default: () => null }));
vi.mock('../../pos/POSOpenBillsGrid', () => ({ default: () => null }));
vi.mock('../../pos/POSOnlineHub', () => ({ default: () => null }));
vi.mock('../../pos/POSOfflineQueueDrawer', () => ({ default: () => null }));
vi.mock('../../components/shared/SlipModal', () => ({ default: () => null }));

const T1 = { id: 'table-1', table_name: 'A1', capacity: 2 };
const T2 = { id: 'table-2', table_name: 'A2', capacity: 2 };
const LOCAL_ID = 'local_1700000000000';
const DB_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let net;
let db;

async function fakeFetch(input, init = {}) {
    if (net.down) throw new TypeError('Failed to fetch');
    const url = new URL(String(input));
    const method = init.method || 'GET';
    if (method === 'HEAD') return new Response(null, { status: 200 });
    const target = url.pathname.replace('/rest/v1/', '');
    const id = (url.searchParams.get('id') || '').replace('eq.', '');
    const body = init.body ? JSON.parse(init.body) : null;

    if (target === 'bookings' && id.startsWith('local_')) {
        return json({ code: '22P02', message: `invalid input syntax for type uuid: "${id}"`, details: null, hint: null }, 400);
    }
    if (net.tables && target === 'tables_layout') return json(net.tables);
    if (target === 'bookings' && method === 'GET') return json(db.bookings.filter(b => b.id === id || (net.tables && !id)));
    if (target === 'bookings' && method === 'POST') {
        db.bookings.push({ ...body });
        return json(body, 201);
    }
    if (target === 'bookings' && method === 'PATCH') {
        const row = db.bookings.find(b => b.id === id);
        if (row) Object.assign(row, body);
        return json(row ? [row] : []);
    }
    if (target === 'order_items' && method === 'POST') {
        const rows = body.map((r, i) => ({ ...r, id: `item-${db.items.length + i}` }));
        db.items.push(...rows);
        return json(rows, 201);
    }
    if (target === 'order_items' && method === 'PATCH') {
        const from = (url.searchParams.get('booking_id') || '').replace('eq.', '');
        db.items.filter(i => from && i.booking_id === from).forEach(i => Object.assign(i, body));
        return new Response(null, { status: 204 });
    }
    return json(method === 'GET' ? [] : null);
}

const line = (name, price) => ({ id: `line-${name}`, name, custom_name: name, is_custom: true, price_at_time: price, quantity: 1 });
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const tapTable = async (table) => {
    const booking = app.posCache.getBookings().find(b => b.table_id === table.id && !['void', 'completed'].includes(b.status)) || null;
    await act(async () => { await h.grid.onSelectTable({ ...table, booking, status: booking ? 'occupied' : 'free' }); });
};
const click = async (text) => {
    const button = [...document.querySelectorAll('button')].find(b => b.textContent.includes(text));
    expect(button, `button "${text}"`).toBeTruthy();
    await act(async () => { button.click(); });
    await settle();
};
const goOffline = () => act(async () => { net.down = true; app.setNetworkStatus(false); });
const goOnlineAndSync = () => act(async () => {
    net.down = false;
    app.setNetworkStatus(true);
    await app.syncOfflineQueue();
});

let root;

// A1 was opened and ordered from without internet, and is open on screen while the queue is sent.
// `beforeSync` is what the staff do between opening it and the internet coming back.
async function openBillOfflineThenSync(extraBookings = [], beforeSync = null) {
    app.posCache.setTables([T1, T2]);
    app.posCache.setBookings([
        { id: LOCAL_ID, table_id: T1.id, status: 'seated', booking_type: 'walk_in', booking_time: new Date().toISOString(), pax: 2, staff_remark: 'Walk-in Guest', order_items: [line('Soup', 100)] },
        ...extraBookings
    ]);
    db.bookings.push(...extraBookings.map(b => ({ ...b, order_items: undefined })));
    app.addToOfflineQueue('create_walkin', { tableId: T1.id, tempBookingId: LOCAL_ID, pax: 2 }, DB_ID);
    app.addToOfflineQueue('submit_items', { bookingId: LOCAL_ID, items: [{ ...line('Soup', 100), price: 100 }] });

    await goOffline();
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => { root.render(createElement(POSDashboard)); });
    await settle();
    await tapTable(T1);
    expect(h.panel.booking.id).toBe(LOCAL_ID);
    await beforeSync?.();
    const onScreen = h.panel.booking.id;
    await goOnlineAndSync();

    expect(app.getOfflineQueue()).toEqual([]);
    expect(app.posCache.getBookings()[0].id).toBe(DB_ID);
    expect(h.panel.booking.id).toBe(onScreen); // sending the queue does not change the id on screen
}

const openBillOn = (table) => app.posCache.getBookings().filter(b => b.table_id === table.id && !['void', 'completed'].includes(b.status));
const queued = () => app.getOfflineQueue().map(a => a.type);
const paid = (round, amount, left) => ({
    splitMode: 'EQUAL', splitTotal: amount, paymentMethod: 'qr',
    splitMeta: { roundNumber: round, remainingBalanceAfterSplit: left, fullOrderTotal: 100, totalPeople: 2 }
});
const openSplit = async () => {
    await act(async () => { h.panel.onOpenSplitPayment(false, 100, 0); });
    await vi.waitFor(async () => { await settle(); expect(h.split).toBeTruthy(); });
};
const paySplit = (round, amount, left) => act(async () => { net.saved = await h.split.onConfirmSplit(paid(round, amount, left)); });

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    localStorage.clear();
    localStorage.setItem('pos_active_staff', JSON.stringify({ id: 's1', display_name: 'Test' }));
    localStorage.setItem('pos_current_shift', JSON.stringify({
        id: 'shift-1', staffName: 'Test', status: 'open', openedAt: new Date(Date.now() - 3600_000).toISOString(), openingFloat: 0, transactions: [], adjustments: []
    }));
    net = { down: false, saved: null };
    db = { bookings: [], items: [] };
    Object.assign(h, { panel: null, grid: null, split: null });
    h.client = createClient('http://127.0.0.1:1', 'test', {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: fakeFetch }
    });
    app.setNetworkStatus(true);
});

afterEach(async () => {
    await act(async () => { root?.unmount(); });
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

describe('a bill opened offline, sent, and still open on screen when the internet drops again', () => {
    it('moves to the new table', async () => {
        await openBillOfflineThenSync();
        await goOffline();

        await act(async () => { await h.panel.onMoveTable(); });
        await click('โต๊ะ A2');

        expect(openBillOn(T1)).toEqual([]);
        expect(openBillOn(T2).map(b => b.id)).toEqual([DB_ID]);

        await goOnlineAndSync();
        expect(queued()).toEqual([]);
        expect(db.bookings.find(b => b.id === DB_ID).table_id).toBe(T2.id);
    });

    it('merges into another table', async () => {
        const other = { id: OTHER_ID, table_id: T2.id, status: 'seated', booking_type: 'walk_in', booking_time: new Date().toISOString(), pax: 2, total_amount: 50, order_items: [line('Tea', 50)] };
        await openBillOfflineThenSync([other]);
        await goOffline();

        await act(async () => { await h.panel.onMergeBill(); });
        await click('โต๊ะ A2');

        expect(openBillOn(T1)).toEqual([]);
        expect(openBillOn(T2)[0].order_items.map(i => i.name)).toEqual(['Tea', 'Soup']);

        await goOnlineAndSync();
        expect(queued()).toEqual([]);
        expect(db.bookings.find(b => b.id === DB_ID).status).toBe('void');
        expect(db.items.map(i => i.booking_id)).toEqual([OTHER_ID]);
    });

    it('takes another table into it', async () => {
        const other = { id: OTHER_ID, table_id: T2.id, status: 'seated', booking_type: 'walk_in', booking_time: new Date().toISOString(), pax: 2, total_amount: 50, order_items: [line('Tea', 50)] };
        // The merge list was opened before the bill was sent, so it offers A1 under its local id
        await openBillOfflineThenSync([other], async () => {
            await tapTable(T2);
            await act(async () => { await h.panel.onMergeBill(); });
        });
        await goOffline();

        await click('โต๊ะ A1');

        expect(openBillOn(T2)).toEqual([]);
        expect(openBillOn(T1).map(b => b.id)).toEqual([DB_ID]);
        expect(openBillOn(T1)[0].order_items.map(i => i.name)).toEqual(['Soup', 'Tea']);

        await goOnlineAndSync();
        expect(queued()).toEqual([]);
        expect(db.bookings.find(b => b.id === OTHER_ID).status).toBe('void');
    });

    it('is closed by a full split payment, so it cannot be charged again', async () => {
        await openBillOfflineThenSync();
        await goOffline();

        await openSplit();
        await paySplit(1, 50, 50);
        expect(openBillOn(T1)[0].staff_remark).toContain('50');
        await paySplit(2, 50, 0);

        expect(openBillOn(T1)).toEqual([]);

        await goOnlineAndSync();
        expect(queued()).toEqual([]);
        expect(db.bookings.find(b => b.id === DB_ID)).toMatchObject({ status: 'completed', total_amount: 100 });
    });

    it('keeps its discount when the table is opened again', async () => {
        await openBillOfflineThenSync();
        await goOffline();

        await act(async () => { await h.panel.onUpdateDiscount({ discountAmount: 20, discountVal: 20, discountType: 'percent' }); });
        await tapTable(T2);
        await tapTable(T1);

        expect(h.panel.booking.discount_amount).toBe(20);
        expect(h.panel.booking.staff_remark).toContain('20%');

        await goOnlineAndSync();
        expect(queued()).toEqual([]);
        expect(db.bookings.find(b => b.id === DB_ID).discount_amount).toBe(20);
    });
});

describe('a bill opened offline, sent, and paid while the screen still holds the local id', () => {
    it('takes a split payment with the internet on', async () => {
        await openBillOfflineThenSync();

        await openSplit();
        await paySplit(1, 100, 0);

        expect(net.saved).toBe(true);
        expect(openBillOn(T1)).toEqual([]);
        await vi.waitFor(() => expect(queued()).toEqual([])); // sent at once, not at the next 15 s check
        expect(db.bookings.find(b => b.id === DB_ID)).toMatchObject({ status: 'completed', total_amount: 100 });
    });

    it('frees the table once the payment is in the database', async () => {
        await openBillOfflineThenSync();
        const billWhenFreed = [];
        const onCleared = (e) => { if (e.detail.tableId === T1.id) billWhenFreed.push(db.bookings.find(b => b.id === DB_ID).status); };
        window.addEventListener('pos_table_cleared', onCleared);

        await openSplit();
        await paySplit(1, 50, 50);
        await vi.waitFor(() => expect(queued()).toEqual([]));
        expect(billWhenFreed).toEqual([]); // half paid: still taken
        await paySplit(2, 50, 0);

        await vi.waitFor(() => expect(billWhenFreed).toEqual(['completed']));
        window.removeEventListener('pos_table_cleared', onCleared);
    });
});

describe('the move and merge windows, opened online before the queue is sent', () => {
    const T3 = { id: 'table-3', table_name: 'A3', capacity: 2 };
    const PAID_ID = '33333333-3333-4333-8333-333333333333';
    const open = (id, table, items) => ({ id, table_id: table.id, status: 'seated', booking_type: 'walk_in', booking_time: new Date().toISOString(), pax: 2, total_amount: 100, staff_remark: '', order_items: items });
    const offered = () => [...document.querySelectorAll('button')].map(b => b.textContent).filter(t => t.includes('โต๊ะ A'));

    // A1 is open on screen. A2 was opened offline and is not saved yet. A3 is paid here, still open in the database.
    beforeEach(async () => {
        const here = open(OTHER_ID, T1, [line('Tea', 100)]);
        net.tables = [T1, T2, T3];
        db.bookings = [here, open(PAID_ID, T3, [line('Cake', 100)])];
        app.posCache.setTables(net.tables);
        app.posCache.setBookings([here, open(LOCAL_ID, T2, [line('Soup', 100)])]);
        root = createRoot(document.body.appendChild(document.createElement('div')));
        await act(async () => { root.render(createElement(POSDashboard)); });
        await settle();
        await tapTable(T1);
        app.addToOfflineQueue('create_walkin', { tableId: T2.id, tempBookingId: LOCAL_ID, pax: 2 }, DB_ID);
        app.addToOfflineQueue('complete_checkout', { bookingId: PAID_ID });
    });

    it('offers to move to the table that was paid, not to the one with an unsent bill', async () => {
        await act(async () => { await h.panel.onMoveTable(); });
        await settle();

        expect(offered().join()).toContain('A3');
        expect(offered().join()).not.toContain('A2');
    });

    it('offers to merge with the unsent bill, not with the paid one', async () => {
        await act(async () => { await h.panel.onMergeBill(); });
        await settle();

        expect(offered().join()).toContain('A2');
        expect(offered().join()).not.toContain('A3');
        expect(openBillOn(T2).map(b => b.order_items.map(i => i.name))).toEqual([['Soup']]);
        expect(openBillOn(T3)).toEqual([]);
    });
});
