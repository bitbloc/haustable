import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient } from '@supabase/supabase-js';
import * as app from '../offlineHelper';
import { usePOSOrder } from '../../hooks/usePOSOrder';
import POSTableGrid from '../../pos/POSTableGrid';
import POSOpenBillsGrid from '../../pos/POSOpenBillsGrid';

// The internet comes back just long enough for the POS to load its bills again, but not to send what is
// waiting in the offline queue. The real table list, order hook, queue and cache, on a fake network.
const h = vi.hoisted(() => ({ client: null }));

vi.mock('../../lib/supabaseClient', () => {
    const channel = { on: () => channel, subscribe: () => channel, unsubscribe: async () => 'ok' };
    return {
        IS_POS_READONLY_PREVIEW: false,
        supabase: {
            from: (...a) => h.client.from(...a),
            rpc: (...a) => h.client.rpc(...a),
            channel: () => channel,
            removeChannel: async () => 'ok'
        }
    };
});
vi.mock('sonner', () => ({
    toast: Object.assign(vi.fn(), {
        success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), loading: vi.fn(() => 't'), dismiss: vi.fn()
    })
}));

const T1 = { id: 'table-1', table_name: 'A1', capacity: 2, floor: 1 };
const T2 = { id: 'table-2', table_name: 'A2', capacity: 2, floor: 1 };
const LOCAL_ID = 'local_1700000000000';
const DB_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const ROUND_ONE = '[SPLIT_ROUNDS: [{"round":1,"amount":50,"method":"qr"}]]';

let db;
let pos;
let root;
let beforeAnswer; // what happens on this device while the list of bills is on its way

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function fakeFetch(input, init = {}) {
    const url = new URL(String(input));
    const method = init.method || 'GET';
    const target = url.pathname.replace('/rest/v1/', '');
    if (method === 'HEAD') return new Response(null, { status: 200 });
    if (method !== 'GET') throw new TypeError('Failed to fetch'); // nothing gets through to the database
    if (target === 'tables_layout') return json([T1, T2]);
    if (target === 'bookings') {
        const tableId = (url.searchParams.get('table_id') || '').replace('eq.', '');
        const rows = structuredClone(db.filter(b => !tableId || b.table_id === tableId));
        await beforeAnswer?.();
        return json(rows);
    }
    return json([]);
}

const bill = (over = {}) => ({
    id: DB_ID, table_id: T1.id, status: 'seated', booking_type: 'walk_in', booking_time: new Date().toISOString(),
    pax: 2, staff_remark: 'Walk-in Guest', total_amount: 100, discount_amount: 0, order_items: [], ...over
});
const dish = (id, name, over = {}) => ({
    id, name, custom_name: name, is_custom: true, price_at_time: 100, quantity: 1, status: 'pending', menu_items: { name }, ...over
});

function Harness({ onReady }) {
    onReady(usePOSOrder());
    return createElement(POSTableGrid, { onSelectTable: () => {}, refreshKey: 0 });
}
// Opens the table list: drawn from the cache first, then from the database
async function openTableList() {
    await act(async () => { root?.unmount(); });
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => { root.render(createElement(Harness, { onReady: (hook) => { pos = hook; } })); });
    await act(async () => { await new Promise(r => setTimeout(r, 200)); }); // it waits 120 ms before it asks
}
const tileOf = (table) => [...document.querySelectorAll('button')].find(el => el.textContent.includes(table.table_name)).textContent;
const openOn = (table) => app.posCache.getBookings()
    .filter(b => b.table_id === table.id && !['void', 'completed'].includes(b.status));
const namesOn = (booking) => booking.order_items.map(i => i.name || i.menu_items?.name || i.custom_name);
const offline = async (work) => {
    app.setNetworkStatus(false);
    let result;
    await act(async () => { result = await work(); });
    app.setNetworkStatus(true);
    return result;
};
const order = (name) => ({ id: `custom_${name}`, name, custom_name: name, is_custom: true, price: 100, quantity: 1 });

beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    ['log', 'warn', 'error'].forEach(m => vi.spyOn(console, m).mockImplementation(() => {}));
    localStorage.clear();
    localStorage.setItem('pos_current_shift', JSON.stringify({ id: 's', status: 'open', openedAt: new Date(Date.now() - 3600_000).toISOString(), transactions: [], adjustments: [] }));
    db = [];
    beforeAnswer = null;
    h.client = createClient('http://127.0.0.1:1', 'test', {
        auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: fakeFetch }
    });
    app.posCache.setTables([T1, T2]);
    app.posCache.setBookings([]);
    app.saveOfflineQueue([]);
    app.setNetworkStatus(true);
    root = null;
    await openTableList();
});

afterEach(async () => {
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

// The two places that load bills: the whole table list, and one table when staff tap it
const reload = {
    'the table list refreshes': openTableList,
    'staff tap the table': (table) => act(async () => { await pos.getActiveBooking(table.id); })
};

describe.each(Object.entries(reload))('%s before the queue is sent', (_name, load) => {
    it('keeps a bill opened offline, with its order', async () => {
        const opened = await offline(() => pos.createWalkIn(T1, 2));
        await offline(() => pos.submitOrderItems(opened.id, [order('Soup')]));

        await load(T1);

        expect(openOn(T1).map(b => b.id)).toEqual([opened.id]);
        expect(namesOn(openOn(T1)[0])).toEqual(['Soup']);
    });

    it('shows that bill once when the database already has it but the reply was lost', async () => {
        const opened = await offline(() => pos.createWalkIn(T1, 2));
        db = [bill({ id: app.getOfflineQueue()[0].id })];

        await load(T1);

        expect(openOn(T1).map(b => b.id)).toEqual([opened.id]);
    });

    it('keeps a split round that was already paid', async () => {
        db = [bill()];
        app.posCache.setBookings([bill({ staff_remark: `Walk-in Guest ${ROUND_ONE}` })]);
        app.addToOfflineQueue('split_payment', { bookingId: DB_ID, isFullySettled: false, bookingMetadata: { staff_remark: ROUND_ONE } });

        await load(T1);

        expect(openOn(T1)[0].staff_remark).toContain(ROUND_ONE);
    });

    it.each([
        ['paid in full', 'complete_checkout', { bookingId: DB_ID }],
        ['paid in rounds', 'split_payment', { bookingId: DB_ID, isFullySettled: true }],
        ['voided', 'void_booking', { bookingId: DB_ID }],
        ['merged into another', 'merge_bills', { sourceBookingId: DB_ID, targetBookingId: OTHER_ID }]
    ])('does not reopen a bill that was %s', async (_how, type, payload) => {
        db = [bill()];
        app.addToOfflineQueue(type, payload);

        await load(T1);

        expect(openOn(T1)).toEqual([]);
    });

    it('keeps a discount', async () => {
        db = [bill()];
        app.posCache.setBookings([bill({ discount_amount: 20, staff_remark: 'Walk-in Guest [ส่วนลด 20%]' })]);
        app.addToOfflineQueue('update_discount', { bookingId: DB_ID, discount_amount: 20 });

        await load(T1);

        expect(openOn(T1)[0]).toMatchObject({ discount_amount: 20, staff_remark: 'Walk-in Guest [ส่วนลด 20%]' });
    });

    it('keeps a moved bill on its new table', async () => {
        db = [bill()];
        app.posCache.setBookings([bill({ table_id: T2.id })]);
        app.addToOfflineQueue('move_table', { bookingId: DB_ID, tableId: T2.id });

        await load(T1);
        await load(T2);

        expect(openOn(T1)).toEqual([]);
        expect(openOn(T2).map(b => b.id)).toEqual([DB_ID]);
    });

    it('keeps the items of both tables on a merged bill', async () => {
        db = [
            bill({ order_items: [dish(1, 'Soup')] }),
            bill({ id: OTHER_ID, table_id: T2.id, order_items: [dish(2, 'Tea')] })
        ];
        app.posCache.setBookings([bill({ id: OTHER_ID, table_id: T2.id, total_amount: 200, order_items: [dish(2, 'Tea'), dish(1, 'Soup')] })]);
        app.addToOfflineQueue('merge_bills', { sourceBookingId: DB_ID, targetBookingId: OTHER_ID });

        await load(T2);

        expect(namesOn(openOn(T2)[0])).toEqual(['Tea', 'Soup']);
        expect(openOn(T2)[0].total_amount).toBe(200);
    });

    it('shows every order once: sent, still waiting, and added by the customer', async () => {
        db = [bill()];
        app.posCache.setBookings([bill()]);
        await offline(() => pos.submitOrderItems(DB_ID, [order('Soup')]));
        await offline(() => pos.submitOrderItems(DB_ID, [order('Tea')]));
        // Soup was sent; the cached bill still holds it under its local id. The customer then ordered Cake by QR.
        const [soup, tea] = app.getOfflineQueue();
        app.saveOfflineQueue([tea]);
        db = [bill({ order_items: [dish(1, 'Soup', { client_request_id: soup.id }), dish(2, 'Cake')] })];

        await load(T1);

        expect(namesOn(openOn(T1)[0]).sort()).toEqual(['Cake', 'Soup', 'Tea']);
    });

    it('takes everything else from the database', async () => {
        db = [bill({ pax: 5, staff_remark: 'Walk-in Guest [CALL_BILL]' })];
        app.posCache.setBookings([bill({ discount_amount: 0, pax: 3 })]);
        app.addToOfflineQueue('update_pax', { bookingId: DB_ID, pax: 3 });

        await load(T1);

        expect(openOn(T1)[0]).toMatchObject({ pax: 3, staff_remark: 'Walk-in Guest [CALL_BILL]' });
    });

    it('lets go of a bill that was closed on another device', async () => {
        app.posCache.setBookings([bill()]);
        app.addToOfflineQueue('update_pax', { bookingId: DB_ID, pax: 3 });

        await load(T1);

        expect(openOn(T1)).toEqual([]);
    });

    it('believes the database once nothing is waiting', async () => {
        db = [bill({ staff_remark: 'from the database', order_items: [dish(1, 'Soup')] })];
        app.posCache.setBookings([bill({ staff_remark: 'old', order_items: [dish('local_item_1_0', 'Soup')] })]);

        await load(T1);

        expect(openOn(T1)[0].staff_remark).toBe('from the database');
        expect(openOn(T1)[0].order_items.map(i => i.id)).toEqual([1]);
    });

    it('does not reopen a paid bill when the payment is sent while the list is on its way', async () => {
        db = [bill()];
        app.addToOfflineQueue('complete_checkout', { bookingId: DB_ID });
        beforeAnswer = () => app.saveOfflineQueue([]); // the answer is older than the payment

        await load(T1);

        expect(openOn(T1)).toEqual([]);
    });
});

describe('what staff see', () => {
    it('on the table list: an unsent bill is taken, a paid one is free', async () => {
        await offline(() => pos.createWalkIn(T1, 2));
        db = [bill({ table_id: T2.id })];
        app.addToOfflineQueue('complete_checkout', { bookingId: DB_ID });

        await openTableList();

        expect(tileOf(T1)).not.toContain('ว่าง');
        expect(tileOf(T2)).toContain('ว่าง');
    });

    it('on the open bills page: the unsent bill, not the paid one', async () => {
        await offline(() => pos.createWalkIn(T1, 2));
        db = [bill({ table_id: T2.id, tables_layout: T2 })];
        const open = () => act(async () => {
            root.render(createElement(POSOpenBillsGrid, { isActive: true, refreshKey: 0, onSelectBooking: () => {} }));
        });

        await open();
        expect(document.body.textContent).toContain('A1');
        expect(document.body.textContent).toContain('A2');

        app.addToOfflineQueue('complete_checkout', { bookingId: DB_ID });
        await act(async () => { window.dispatchEvent(new Event('online')); });
        expect(document.body.textContent).toContain('A1');
        expect(document.body.textContent).not.toContain('A2');
    });
});
