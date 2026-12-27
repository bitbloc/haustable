import { beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient } from '@supabase/supabase-js';

// The real supabase-js client on a fake network, so errors have the shape the POS really gets.
const h = vi.hoisted(() => ({ client: null }));
vi.mock('../../lib/supabaseClient', () => ({
    supabase: { from: (...a) => h.client.from(...a), rpc: (...a) => h.client.rpc(...a) }
}));
vi.mock('sonner', () => ({
    toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() })
}));

const NEVER = new Promise(() => {});
const REPLY_LOST = Symbol('saved in the database, but the answer never came back');
let net;

const json = (body, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' }
});
const refuse = (code, message) => json({ code, message, details: null, hint: null }, 400);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const dropConnection = (message = 'Failed to fetch') => { net.down = true; throw new TypeError(message); };

async function fakeFetch(input, init = {}) {
    if (net.down) throw new TypeError('Failed to fetch');
    const url = new URL(String(input));
    const method = init.method || 'GET';
    if (method === 'HEAD') return new Response(null, { status: 200 });

    const target = url.pathname.replace('/rest/v1/', '');
    if (method === 'GET' && target === 'bookings') {
        const id = (url.searchParams.get('id') || '').replace('eq.', '');
        return json(savedTo('bookings', 'POST').map(w => w.row).filter(r => r.id === id));
    }
    if (method === 'GET') {
        const requestId = (url.searchParams.get('client_request_id') || '').replace('eq.', '');
        const rows = requestId ? savedTo('order_items', 'POST').flatMap(w => w.body) : [];
        return json(rows.filter(r => r.client_request_id === requestId).map((_, i) => ({ id: i + 1 })));
    }
    const write = {
        target,
        method,
        id: (url.searchParams.get('id') || '').replace('eq.', '') || null,
        body: init.body ? JSON.parse(init.body) : null
    };
    const answer = await net.onWrite?.(write);
    if (answer && answer !== REPLY_LOST) return answer;

    if (target === 'bookings' && method === 'POST') {
        if (savedTo('bookings', 'POST').some(w => w.row.id === write.body.id)) {
            return refuse('23505', 'duplicate key value violates unique constraint "bookings_pkey"');
        }
        write.row = { ...write.body, id: write.body.id || `db-${net.saved.length + 1}` };
    }
    net.saved.push(write);
    if (answer === REPLY_LOST) dropConnection();
    if (method === 'PATCH') return new Response(null, { status: 204 });
    if (target === 'bookings') return json(write.row, 201);
    if (target === 'order_items') return json(write.body.map((_, i) => ({ id: net.saved.length * 100 + i })), 201);
    return json(null);
}

// A fresh copy of the module on the same localStorage: the app closed and opened again
async function openApp() {
    vi.resetModules();
    const app = await import('../offlineHelper');
    app.setNetworkStatus(true);
    return app;
}

// The order screen's own functions, on the same queue as `openApp`
async function openOrderScreen() {
    const app = await openApp();
    const { usePOSOrder } = await import('../../hooks/usePOSOrder');
    const rendered = vi.fn();
    function Screen() { rendered(usePOSOrder()); return null; }
    act(() => { createRoot(document.createElement('div')).render(createElement(Screen)); });
    return { app, order: rendered.mock.lastCall[0] };
}

const reconnectAndSync = async (app) => {
    net.down = false;
    net.onWrite = null;
    app.setNetworkStatus(true);
    await app.syncOfflineQueue();
};

const types = (list) => list.map(a => a.type);
const savedTo = (target, method) => net.saved.filter(w => w.target === target && w.method === method);
const checkout = (bookingId) => ({ bookingId, totalAmount: 100, paymentMethod: 'cash' });
const walkIn = (tempBookingId) => ({ tableId: 't1', tempBookingId, pax: 2 });

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.restoreAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.clear();
    net = { down: false, onWrite: null, saved: [] };
    h.client = createClient('http://127.0.0.1:1', 'test', {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: fakeFetch }
    });
});

describe('an action added while a sync is running', () => {
    it('is sent, not overwritten', async () => {
        const app = await openApp();
        app.addToOfflineQueue('update_pax', { bookingId: 'b1', pax: 3 });
        net.onWrite = (w) => { if (w.id === 'b1') app.addToOfflineQueue('complete_checkout', checkout('b9')); };

        await app.syncOfflineQueue();
        await app.syncOfflineQueue();

        expect(net.saved.filter(w => w.id === 'b9' && w.body.status === 'completed')).toHaveLength(1);
        expect(net.saved.filter(w => w.id === 'b1')).toHaveLength(1);
        expect(app.getOfflineQueue()).toEqual([]);
    });

    it('stays in the queue when the connection drops during that sync', async () => {
        const app = await openApp();
        app.addToOfflineQueue('update_pax', { bookingId: 'b1', pax: 3 });
        net.onWrite = () => {
            app.addToOfflineQueue('complete_checkout', checkout('b9'));
            dropConnection();
        };

        await app.syncOfflineQueue();
        expect(types(app.getOfflineQueue())).toEqual(['update_pax', 'complete_checkout']);
        expect(app.getDeadLetterQueue()).toEqual([]);

        await reconnectAndSync(app);
        expect(net.saved.map(w => w.id)).toEqual(['b1', 'b9']);
        expect(app.getOfflineQueue()).toEqual([]);
    });

    it('is not sent when staff remove it before its turn', async () => {
        const app = await openApp();
        app.addToOfflineQueue('update_pax', { bookingId: 'b1', pax: 3 });
        app.addToOfflineQueue('update_pax', { bookingId: 'b2', pax: 4 });
        net.onWrite = (w) => {
            if (w.id === 'b1') app.saveOfflineQueue(app.getOfflineQueue().filter(a => a.payload.bookingId !== 'b2'));
        };

        await app.syncOfflineQueue();
        expect(net.saved.map(w => w.id)).toEqual(['b1']);
        expect(app.getOfflineQueue()).toEqual([]);
    });
});

describe('the connection drops mid-sync with a create queued after other actions', () => {
    it('keeps the older action when the create fails', async () => {
        const app = await openApp();
        app.addToOfflineQueue('update_pax', { bookingId: 'b1', pax: 3 });
        app.addToOfflineQueue('create_walkin', walkIn('local_1'));
        net.onWrite = (w) => { if (w.method === 'POST') dropConnection(); };

        await app.syncOfflineQueue();
        expect(types(app.getOfflineQueue())).toEqual(['update_pax', 'create_walkin']);

        await reconnectAndSync(app);
        expect(savedTo('bookings', 'POST')).toHaveLength(1);
        expect(savedTo('bookings', 'PATCH').map(w => w.id)).toEqual(['b1']);
        expect(app.getOfflineQueue()).toEqual([]);
    });

    it('does not send a create again when a later action fails', async () => {
        const app = await openApp();
        app.addToOfflineQueue('update_pax', { bookingId: 'b1', pax: 3 });
        app.addToOfflineQueue('create_walkin', walkIn('local_1'));
        app.addToOfflineQueue('complete_checkout', checkout('local_1'));
        net.onWrite = (w) => { if (w.method === 'PATCH') dropConnection(); };

        await app.syncOfflineQueue();
        expect(types(app.getOfflineQueue())).toEqual(['update_pax', 'complete_checkout']);

        await reconnectAndSync(app);
        const [created] = savedTo('bookings', 'POST');
        expect(savedTo('bookings', 'POST')).toHaveLength(1);
        expect(savedTo('bookings', 'PATCH').map(w => w.id)).toEqual(['b1', created.row.id]);
        expect(app.getOfflineQueue()).toEqual([]);
    });
});

describe('the app is closed after some actions were sent', () => {
    it('only sends what is left when it opens again', async () => {
        const app = await openApp();
        app.addToOfflineQueue('create_walkin', walkIn('local_1'));
        app.addToOfflineQueue('update_pax', { bookingId: 'b1', pax: 3 });
        app.addToOfflineQueue('complete_checkout', checkout('local_1'));
        let reached;
        const closing = new Promise(r => { reached = r; });
        net.onWrite = (w) => { if (w.body.status === 'completed') { reached(); return NEVER; } };
        app.syncOfflineQueue();
        await closing;

        const reopened = await openApp();
        expect(types(reopened.getOfflineQueue())).toEqual(['complete_checkout']);

        await reconnectAndSync(reopened);
        expect(savedTo('bookings', 'POST')).toHaveLength(1);
        expect(net.saved.filter(w => w.id === 'b1')).toHaveLength(1);
        expect(net.saved.filter(w => w.body.status === 'completed').map(w => w.id)).toEqual([savedTo('bookings', 'POST')[0].row.id]);
        expect(reopened.getOfflineQueue()).toEqual([]);
    });

    it('does not insert food items again when only the print flag was pending', async () => {
        const app = await openApp();
        app.addToOfflineQueue('submit_items', { bookingId: 'b1', items: [{ id: 'custom_1', name: 'a', price: 1, quantity: 1 }] });
        let reached;
        const closing = new Promise(r => { reached = r; });
        net.onWrite = (w) => { if (w.target === 'rpc/mark_order_items_printed') { reached(); return NEVER; } };
        app.syncOfflineQueue();
        await closing;

        await reconnectAndSync(await openApp());
        expect(savedTo('order_items', 'POST')).toHaveLength(1);
    });

    it('does not create a booking again when its database id is already known', async () => {
        // What an older version leaves behind: the id is saved, the create is still queued
        localStorage.setItem('pos_offline_id_mapping', JSON.stringify({ local_1: 'db-known' }));
        const app = await openApp();
        app.addToOfflineQueue('create_walkin', walkIn('local_1'));
        app.addToOfflineQueue('complete_checkout', checkout('local_1'));

        await app.syncOfflineQueue();
        expect(savedTo('bookings', 'POST')).toEqual([]);
        expect(savedTo('bookings', 'PATCH').map(w => w.id)).toEqual(['db-known']);
        expect(app.getOfflineQueue()).toEqual([]);
    });
});

describe('the answer is lost after the database saved the items', () => {
    const items = [
        { id: 'custom_1', name: 'a', price: 1, quantity: 1 },
        { id: 'custom_2', name: 'b', price: 2, quantity: 2 }
    ];

    it('does not add them to the bill a second time', async () => {
        const app = await openApp();
        app.addToOfflineQueue('submit_items', { bookingId: 'b1', items });
        net.onWrite = () => REPLY_LOST;

        await app.syncOfflineQueue();
        expect(types(app.getOfflineQueue())).toEqual(['submit_items']);

        await reconnectAndSync(app);
        expect(savedTo('order_items', 'POST')).toHaveLength(1);
        expect(app.getOfflineQueue()).toEqual([]);
        // The rows found again still get their "slip printed" mark
        expect(net.saved.at(-1)).toMatchObject({ target: 'rpc/mark_order_items_printed', body: { p_item_ids: [1, 2] } });
    });

    it('still sends the same order twice when staff keyed it twice', async () => {
        const app = await openApp();
        app.addToOfflineQueue('submit_items', { bookingId: 'b1', items });
        app.addToOfflineQueue('submit_items', { bookingId: 'b1', items });

        await app.syncOfflineQueue();
        expect(savedTo('order_items', 'POST')).toHaveLength(2);
    });

    it('sends an action whose id is not a uuid without a request id', async () => {
        const app = await openApp();
        app.saveOfflineQueue([{ id: 'queue_1', type: 'submit_items', payload: { bookingId: 'b1', items } }]);

        await app.syncOfflineQueue();
        const [insert] = savedTo('order_items', 'POST');
        expect(insert.body).toHaveLength(2);
        expect(insert.body[0]).not.toHaveProperty('client_request_id');
        expect(app.getOfflineQueue()).toEqual([]);
    });
});

describe('the answer is lost after the database saved a queued booking', () => {
    const creates = [
        ['create_walkin', walkIn('local_1')],
        ['create_pickup', { tempBookingId: 'local_1', customerNote: 'take-away', status: 'seated' }]
    ];

    it.each(creates)('%s is not saved a second time, and its bill is still closed', async (type, payload) => {
        const app = await openApp();
        app.addToOfflineQueue(type, payload);
        app.addToOfflineQueue('complete_checkout', checkout('local_1'));
        net.onWrite = () => REPLY_LOST;

        await app.syncOfflineQueue();
        expect(types(app.getOfflineQueue())).toEqual([type, 'complete_checkout']);

        await reconnectAndSync(app);
        const created = savedTo('bookings', 'POST');
        expect(created).toHaveLength(1);
        expect(created[0].row.id).toMatch(UUID);
        expect(savedTo('bookings', 'PATCH').map(w => w.id)).toEqual([created[0].row.id]);
        expect(app.getOfflineQueue()).toEqual([]);
    });

    it.each(creates)('%s stays in the queue when the refused duplicate is something else', async (type, payload) => {
        const app = await openApp();
        app.addToOfflineQueue(type, payload);
        net.onWrite = () => refuse('23505', 'duplicate key value violates unique constraint "bookings_tracking_token_key"');

        await app.syncOfflineQueue();
        expect(app.getOfflineQueue().map(a => [a.type, a.retryCount])).toEqual([[type, 1]]);

        await reconnectAndSync(app);
        expect(savedTo('bookings', 'POST')).toHaveLength(1);
        expect(app.getOfflineQueue()).toEqual([]);
    });

    it.each(creates)('%s queued with an id that is not a uuid lets the database choose the id', async (type, payload) => {
        const app = await openApp();
        app.saveOfflineQueue([{ id: 'queue_1', type, payload }]);

        await app.syncOfflineQueue();
        expect(savedTo('bookings', 'POST').map(w => w.body.id)).toEqual([undefined]);
        expect(app.getOfflineQueue()).toEqual([]);
    });
});

describe('the answer is lost after the database saved something sent from the order screen', () => {
    const items = [
        { id: 'custom_1', name: 'a', price: 1, quantity: 1 },
        { id: 'custom_2', name: 'b', price: 2, quantity: 2 }
    ];
    const table = { id: 't1', capacity: 2 };
    const loseReplyTo = (target) => (w) => (w.target === target && w.method === 'POST' ? REPLY_LOST : undefined);

    it('items are not added to the bill a second time', async () => {
        const { app, order } = await openOrderScreen();
        net.onWrite = loseReplyTo('order_items');

        await order.submitOrderItems('b1', items);
        expect(types(app.getOfflineQueue())).toEqual(['submit_items']);

        await reconnectAndSync(app);
        const inserts = savedTo('order_items', 'POST');
        expect(inserts).toHaveLength(1);
        expect(inserts[0].body.map(r => r.booking_id)).toEqual(['b1', 'b1']);
        expect(app.getOfflineQueue()).toEqual([]);
        // The rows found again still get their "slip printed" mark
        expect(net.saved.at(-1)).toMatchObject({ target: 'rpc/mark_order_items_printed', body: { p_item_ids: [1, 2] } });
    });

    it('items that never reached the database are sent once', async () => {
        const { app, order } = await openOrderScreen();
        net.onWrite = (w) => { if (w.target === 'order_items') dropConnection(); };

        await order.submitOrderItems('b1', items);
        expect(savedTo('order_items', 'POST')).toEqual([]);

        await reconnectAndSync(app);
        expect(savedTo('order_items', 'POST')).toHaveLength(1);
        expect(app.getOfflineQueue()).toEqual([]);
    });

    it('the same order keyed twice on purpose is still saved twice', async () => {
        const { app, order } = await openOrderScreen();
        await order.submitOrderItems('b1', items);
        await order.submitOrderItems('b1', items);
        expect(savedTo('order_items', 'POST')).toHaveLength(2);

        // Also when the answer to the first is lost and the second is keyed offline
        net.onWrite = loseReplyTo('order_items');
        await order.submitOrderItems('b2', items);
        app.setNetworkStatus(false);
        await order.submitOrderItems('b2', items);
        await reconnectAndSync(app);

        const inserts = savedTo('order_items', 'POST');
        expect(inserts.map(w => w.body[0].booking_id)).toEqual(['b1', 'b1', 'b2', 'b2']);
        const requestIds = inserts.map(w => w.body[0].client_request_id);
        expect(new Set(requestIds).size).toBe(4);
        requestIds.forEach(id => expect(id).toMatch(UUID));
        expect(app.getOfflineQueue()).toEqual([]);
    });

    it('items still get a uuid of their own where crypto.randomUUID is missing', async () => {
        const { order } = await openOrderScreen();
        vi.stubGlobal('crypto', { getRandomValues: (bytes) => webcrypto.getRandomValues(bytes) });
        await order.submitOrderItems('b1', items);
        await order.submitOrderItems('b1', items);
        vi.unstubAllGlobals();

        const [first, second] = savedTo('order_items', 'POST').map(w => w.body[0].client_request_id);
        expect(first).toMatch(UUID);
        expect(second).toMatch(UUID);
        expect(first).not.toBe(second);
    });

    it.each([
        ['walk-in', (order) => order.createWalkIn(table)],
        ['take-away', (order) => order.createWalkInPickup('take-away')],
        ['LINE MAN bill', (order) => order.createWalkInPickup('x', null, { lineman: { code: 'LM-1' } })]
    ])('a %s is opened once and gets the items keyed on it', async (_, open) => {
        const { app, order } = await openOrderScreen();
        net.onWrite = loseReplyTo('bookings');

        const booking = await open(order);
        expect(booking.id).toMatch(/^local_/);
        app.setNetworkStatus(false);
        await order.submitOrderItems(booking.id, items);

        await reconnectAndSync(app);
        const created = savedTo('bookings', 'POST');
        expect(created).toHaveLength(1);
        expect(savedTo('order_items', 'POST').map(w => w.body[0].booking_id)).toEqual([created[0].row.id]);
        expect(app.getOfflineQueue()).toEqual([]);
    });

    it('a bill opened offline is saved once when its first order puts it online', async () => {
        const { app, order } = await openOrderScreen();
        app.setNetworkStatus(false);
        const booking = await order.createWalkIn(table);
        app.setNetworkStatus(true);
        net.onWrite = loseReplyTo('bookings');

        await order.submitOrderItems(booking.id, items);
        expect(types(app.getOfflineQueue())).toEqual(['create_walkin', 'submit_items']);

        await reconnectAndSync(app);
        const created = savedTo('bookings', 'POST');
        expect(created).toHaveLength(1);
        expect(savedTo('order_items', 'POST').map(w => w.body[0].booking_id)).toEqual([created[0].row.id]);
        expect(app.getOfflineQueue()).toEqual([]);
    });

    it('a bill whose first answer was lost is found again by its next order', async () => {
        const { app, order } = await openOrderScreen();
        net.onWrite = loseReplyTo('bookings');
        const booking = await order.createWalkIn(table);
        net.down = false;
        net.onWrite = null;

        const { bookingId } = await order.submitOrderItems(booking.id, items);
        const created = savedTo('bookings', 'POST');
        expect(created).toHaveLength(1);
        expect(bookingId).toBe(created[0].row.id);
        expect(savedTo('order_items', 'POST').map(w => w.body[0].booking_id)).toEqual([bookingId]);
        expect(app.getOfflineQueue()).toEqual([]);
    });
});

describe('a member picked before the bill exists', () => {
    const MEMBER = '11111111-1111-4111-8111-111111111111';
    const openings = [
        ['walk-in', (order) => order.createWalkIn({ id: 't1', capacity: 2 }, null, MEMBER)],
        ['take-away', (order) => order.createWalkInPickup('take-away', MEMBER)]
    ];

    it.each(openings)('stays on a %s opened offline', async (_, open) => {
        const { app, order } = await openOrderScreen();
        app.setNetworkStatus(false);
        const booking = await open(order);
        expect(booking.user_id).toBe(MEMBER);

        await reconnectAndSync(app);
        expect(savedTo('bookings', 'POST').map(w => w.row.user_id)).toEqual([MEMBER]);
        expect(app.posCache.getBookings().map(b => b.user_id)).toEqual([MEMBER]);
        expect(app.getOfflineQueue()).toEqual([]);
    });

    it.each(openings)('stays on a %s when the connection drops while it is sent', async (_, open) => {
        const { app, order } = await openOrderScreen();
        net.onWrite = () => dropConnection();
        const booking = await open(order);
        expect(booking.user_id).toBe(MEMBER);

        await reconnectAndSync(app);
        expect(savedTo('bookings', 'POST').map(w => w.row.user_id)).toEqual([MEMBER]);
        expect(app.getOfflineQueue()).toEqual([]);
    });

    // Quick sign-up falls back to a made-up id. The database refuses it, and with it the whole bill
    it.each(openings.map(([name]) => name))('does not hold back a %s when the member id is not a database id', async (name) => {
        const { app, order } = await openOrderScreen();
        app.setNetworkStatus(false);
        if (name === 'walk-in') await order.createWalkIn({ id: 't1', capacity: 2 }, null, '1798268982752');
        else await order.createWalkInPickup('take-away', '1798268982752');

        await reconnectAndSync(app);
        expect(savedTo('bookings', 'POST').map(w => w.row.user_id)).toEqual([null]);
        expect(app.getOfflineQueue()).toEqual([]);
    });

    it('is taken off again when staff remove them before the sync', async () => {
        const { app, order } = await openOrderScreen();
        app.setNetworkStatus(false);
        const booking = await order.createWalkIn({ id: 't1', capacity: 2 }, null, MEMBER);
        await order.attachCustomerToBooking(booking.id, null);

        await reconnectAndSync(app);
        const [created] = savedTo('bookings', 'POST');
        expect(savedTo('bookings', 'PATCH')).toMatchObject([{ id: created.row.id, body: { user_id: null } }]);
        expect(app.getOfflineQueue()).toEqual([]);
    });

    it.each([
        ['opened offline', (app) => app.setNetworkStatus(false)],
        ['dropped while it is sent', () => { net.onWrite = () => dropConnection(); }]
    ])('is never put on a LINE MAN bill %s', async (_, loseConnection) => {
        const { app, order } = await openOrderScreen();
        loseConnection(app);
        const booking = await order.createWalkInPickup('x', MEMBER, { lineman: { code: 'LM-1' } });
        expect(booking.user_id ?? null).toBeNull();
        // Even if an entry in the queue carries one
        app.saveOfflineQueue(app.getOfflineQueue().map(a => ({ ...a, payload: { ...a.payload, userId: MEMBER } })));

        await reconnectAndSync(app);
        expect(savedTo('bookings', 'POST').map(w => [w.row.source, w.row.user_id ?? null])).toEqual([['lineman', null]]);
    });
});

describe('a bill the open screen still knows by its local id after the sync', () => {
    const order1 = [{ id: 'custom_1', name: 'a', price: 1, quantity: 1 }];
    const order2 = [{ id: 'custom_2', name: 'b', price: 2, quantity: 2 }];
    const MEMBER = '11111111-1111-4111-8111-111111111111';

    // Opened and ordered offline, synced, then the connection is gone again
    async function syncedThenOffline(open = (order) => order.createWalkIn({ id: 't1', capacity: 2 })) {
        const { app, order } = await openOrderScreen();
        app.setNetworkStatus(false);
        const { id: localId } = await open(order);
        await order.submitOrderItems(localId, order1);
        await reconnectAndSync(app);
        const realId = savedTo('bookings', 'POST')[0].row.id;
        expect(app.posCache.getBookings().map(b => b.id)).toEqual([realId]);
        app.setNetworkStatus(false);
        return { app, order, localId, realId, bill: () => app.posCache.getBookings()[0] };
    }

    it('shows an order keyed offline, and saves it once on that bill', async () => {
        const { app, order, localId, realId, bill } = await syncedThenOffline();
        await order.submitOrderItems(localId, order2);
        expect(bill().order_items.map(i => i.name)).toEqual(['a', 'b']);
        expect((await order.getActiveBooking('t1')).order_items).toHaveLength(2);

        await reconnectAndSync(app);
        expect(savedTo('bookings', 'POST')).toHaveLength(1);
        expect(savedTo('order_items', 'POST').map(w => w.body.map(r => [r.booking_id, r.custom_name]))).toEqual([
            [[realId, 'a']], [[realId, 'b']]
        ]);
    });

    it('shows an order keyed after the connection dropped halfway through the sync', async () => {
        const { app, order } = await openOrderScreen();
        app.setNetworkStatus(false);
        const { id: localId } = await order.createWalkIn({ id: 't1', capacity: 2 });
        await order.submitOrderItems(localId, order1);
        app.setNetworkStatus(true);
        net.onWrite = (w) => { if (w.target === 'order_items') dropConnection(); };
        await app.syncOfflineQueue();
        expect(types(app.getOfflineQueue())).toEqual(['submit_items']);

        await order.submitOrderItems(localId, order2);
        expect(app.posCache.getBookings()[0].order_items.map(i => i.name)).toEqual(['a', 'b']);

        await reconnectAndSync(app);
        expect(savedTo('bookings', 'POST')).toHaveLength(1);
        expect(savedTo('order_items', 'POST').map(w => w.body[0].custom_name)).toEqual(['a', 'b']);
    });

    it('keeps an order keyed online in line behind what the bill still has in the queue', async () => {
        const { app, order, localId, realId } = await syncedThenOffline();
        await order.submitOrderItems(localId, order2);
        net.down = false;
        app.setNetworkStatus(true);
        await order.submitOrderItems(localId, order1);
        await order.completeCheckout(localId, 100, 'cash');
        expect(types(app.getOfflineQueue())).toEqual(['submit_items', 'submit_items', 'complete_checkout']);

        await reconnectAndSync(app);
        expect(savedTo('bookings', 'POST')).toHaveLength(1);
        expect(savedTo('order_items', 'POST').map(w => w.body[0].custom_name)).toEqual(['a', 'b', 'a']);
        expect(savedTo('bookings', 'PATCH').map(w => [w.id, w.body.status])).toEqual([[realId, 'completed']]);
    });

    it.each([
        ['guest count', (order, id) => order.updateGuestCount(id, 7), { pax: 7 }],
        ['member', (order, id) => order.attachCustomerToBooking(id, MEMBER), { user_id: MEMBER }],
        ['payment', (order, id) => order.completeCheckout(id, 100, 'cash'), { status: 'completed', total_amount: 100 }]
    ])('takes a new %s', async (_, change, expected) => {
        const { app, order, localId, realId, bill } = await syncedThenOffline();
        await change(order, localId);
        expect(bill()).toMatchObject({ id: realId, ...expected });

        await reconnectAndSync(app);
        expect(savedTo('bookings', 'PATCH')).toMatchObject([{ id: realId, body: expected }]);
    });

    it('is still known as a LINE MAN bill: no prices, and it closes', async () => {
        const { app, order, localId, bill } = await syncedThenOffline(
            (o) => o.createWalkInPickup('x', null, { lineman: { code: 'LM-1' } })
        );
        await order.submitOrderItems(localId, order2);
        expect(app.getOfflineQueue().at(-1).payload.items.map(i => i.price)).toEqual([0]);
        expect(bill().order_items.map(i => i.price_at_time)).toEqual([0, 0]);

        await order.completeLinemanCheckout(localId);
        expect(bill()).toMatchObject({ status: 'completed', payment_method: 'lineman', total_amount: 0 });
    });
});

describe('failed actions', () => {
    it('are tried 5 times, then moved to the dead letter queue', async () => {
        const app = await openApp();
        app.addToOfflineQueue('complete_checkout', checkout('bad'));
        app.addToOfflineQueue('update_pax', { bookingId: 'b1', pax: 3 });
        net.onWrite = (w) => (w.id === 'bad' ? refuse('23514', 'violates check constraint') : undefined);

        for (let round = 1; round <= 4; round++) {
            await app.syncOfflineQueue();
            expect(app.getOfflineQueue().map(a => [a.type, a.retryCount])).toEqual([['complete_checkout', round]]);
        }
        expect(app.getDeadLetterQueue()).toEqual([]);

        await app.syncOfflineQueue();
        expect(app.getOfflineQueue()).toEqual([]);
        expect(app.getDeadLetterQueue().map(a => [a.type, a.payload.bookingId])).toEqual([['complete_checkout', 'bad']]);
        expect(net.saved.map(w => w.id)).toEqual(['b1']);
    });

    it('stay in the queue when the dead letter queue cannot be saved', async () => {
        const app = await openApp();
        app.addToOfflineQueue('complete_checkout', checkout('bad'));
        net.onWrite = () => refuse('23514', 'violates check constraint');
        const setItem = Storage.prototype.setItem;
        const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (key, value) {
            if (key === 'pos_offline_dlq') throw new DOMException('full', 'QuotaExceededError');
            return setItem.call(this, key, value);
        });

        for (let round = 0; round < 6; round++) await app.syncOfflineQueue();
        expect(types(app.getOfflineQueue())).toEqual(['complete_checkout']);

        full.mockRestore();
        await app.syncOfflineQueue();
        expect(app.getOfflineQueue()).toEqual([]);
        expect(types(app.getDeadLetterQueue())).toEqual(['complete_checkout']);
    });

    it.each([
        ['void_booking', { bookingId: 'b1' }, () => true],
        ['merge_bills', { sourceBookingId: 'b2', targetBookingId: 'b1', targetRemark: 'merged' }, (w) => w.id === 'b1']
    ])('%s is kept when the database did not take it', async (type, payload, fails) => {
        const app = await openApp();
        app.addToOfflineQueue(type, payload);
        net.onWrite = (w) => { if (fails(w)) dropConnection(); };

        await app.syncOfflineQueue();
        expect(types(app.getOfflineQueue())).toEqual([type]);

        await reconnectAndSync(app);
        expect(net.saved.filter(w => w.id === 'b1')).toHaveLength(1);
        expect(app.getOfflineQueue()).toEqual([]);
    });

    it('a void waits for the booking it belongs to', async () => {
        const app = await openApp();
        app.addToOfflineQueue('create_walkin', walkIn('local_1'));
        app.addToOfflineQueue('void_booking', { bookingId: 'local_1' });
        net.onWrite = (w) => (w.method === 'POST' ? refuse('40001', 'could not serialize access') : undefined);

        await app.syncOfflineQueue();
        expect(types(app.getOfflineQueue())).toEqual(['create_walkin', 'void_booking']);

        await reconnectAndSync(app);
        expect(savedTo('bookings', 'PATCH').map(w => [w.id, w.body.status])).toEqual([[savedTo('bookings', 'POST')[0].row.id, 'void']]);
        expect(app.getOfflineQueue()).toEqual([]);
    });
});

describe('telling a lost connection from a database answer', () => {
    it.each([
        'Failed to fetch',
        'Load failed',
        'NetworkError when attempting to fetch resource.',
        'The network connection was lost.',
        'The request timed out.'
    ])('"%s" never uses up the 5 tries', async (message) => {
        const app = await openApp();
        app.addToOfflineQueue('complete_checkout', checkout('b1'));

        for (let round = 0; round < 6; round++) {
            net.down = false;
            net.onWrite = () => dropConnection(message);
            app.setNetworkStatus(true);
            await app.syncOfflineQueue();
        }
        expect(app.isOnline()).toBe(false);
        expect(app.getOfflineQueue().map(a => [a.type, a.retryCount])).toEqual([['complete_checkout', undefined]]);
        expect(app.getDeadLetterQueue()).toEqual([]);
    });

    it('a database timeout counts as a try and does not hold up the other actions', async () => {
        const app = await openApp();
        app.addToOfflineQueue('update_pax', { bookingId: 'slow', pax: 3 });
        app.addToOfflineQueue('complete_checkout', checkout('b1'));
        net.onWrite = (w) => (w.id === 'slow' ? refuse('57014', 'canceling statement due to statement timeout') : undefined);

        await app.syncOfflineQueue();
        expect(app.isOnline()).toBe(true);
        expect(app.getOfflineQueue().map(a => [a.type, a.retryCount])).toEqual([['update_pax', 1]]);
        expect(net.saved.map(w => w.id)).toEqual(['b1']);
    });
});

describe('local booking ids', () => {
    it('keeps an id the order screen saved during the sync', async () => {
        const app = await openApp();
        app.addToOfflineQueue('create_walkin', walkIn('local_1'));
        app.addToOfflineQueue('complete_checkout', checkout('local_2'));
        net.onWrite = (w) => {
            if (w.method === 'POST') localStorage.setItem('pos_offline_id_mapping', JSON.stringify({ local_2: 'db-screen' }));
        };

        await app.syncOfflineQueue();
        expect(savedTo('bookings', 'PATCH').map(w => w.id)).toEqual(['db-screen']);
        expect(JSON.parse(localStorage.getItem('pos_offline_id_mapping'))).toEqual({ local_1: savedTo('bookings', 'POST')[0].row.id, local_2: 'db-screen' });
        expect(app.getOfflineQueue()).toEqual([]);
    });
});

describe('a sync that breaks', () => {
    it('does not block the next one', async () => {
        const app = await openApp();
        app.addToOfflineQueue('update_pax', { bookingId: 'b1', pax: 3 });
        const { toast } = await import('sonner');
        toast.error.mockImplementationOnce(() => { throw new Error('screen error'); });
        net.onWrite = () => refuse('23514', 'violates check constraint');

        await app.syncOfflineQueue().catch(() => {});
        net.onWrite = null;
        await app.syncOfflineQueue();
        expect(net.saved.map(w => w.id)).toEqual(['b1']);
        expect(app.getOfflineQueue()).toEqual([]);
    });
});

describe('the kitchen slip of an order whose reply was lost', () => {
    const order1 = [{ id: 'custom_1', name: 'a', price: 1, quantity: 1 }];

    // What the safety check on /pos would print: the bill's rows as the database has them, not flagged printed yet
    async function stillToPrint(bookingId, extraRows = []) {
        const { filterLocallyUnprinted } = await import('../printClaim');
        const rows = savedTo('order_items', 'POST').flatMap(w => w.body).map((row, i) => ({ ...row, id: 900 + i }));
        expect(rows).toHaveLength(1);
        return filterLocallyUnprinted(bookingId, [...rows, ...extraRows]).map(r => r.id);
    }

    it('is not printed again before the queue is sent', async () => {
        const { app, order } = await openOrderScreen();
        net.onWrite = (w) => (w.target === 'order_items' ? REPLY_LOST : undefined);
        const sent = await order.submitOrderItems('b1', order1);
        expect(sent.insertedItems).toHaveLength(1); // the order screen prints these at once
        expect(types(app.getOfflineQueue())).toEqual(['submit_items']);

        expect(await stillToPrint('b1')).toEqual([]);
    });

    it('is not printed again when the reply to the queue is lost', async () => {
        const { app, order } = await openOrderScreen();
        app.setNetworkStatus(false);
        const { id: localId } = await order.createWalkIn({ id: 't1', capacity: 2 });
        await order.submitOrderItems(localId, order1);
        net.onWrite = (w) => (w.target === 'order_items' ? REPLY_LOST : undefined);
        app.setNetworkStatus(true);
        await app.syncOfflineQueue();
        expect(types(app.getOfflineQueue())).toEqual(['submit_items']);

        expect(await stillToPrint(savedTo('bookings', 'POST')[0].row.id)).toEqual([]);
    });

    it('does not hide what a customer or the staff phone adds to the same bill', async () => {
        const { order } = await openOrderScreen();
        net.onWrite = (w) => (w.target === 'order_items' ? REPLY_LOST : undefined);
        await order.submitOrderItems('b1', order1);

        expect(await stillToPrint('b1', [
            { id: 1, custom_name: 'a', client_request_id: null },
            { id: 2, custom_name: 'a' },
            { id: 3, custom_name: 'a', client_request_id: '22222222-2222-4222-8222-222222222222' }
        ])).toEqual([1, 2, 3]);
    });

    it('still prints when the app is closed before the order screen knows the order was sent', async () => {
        const { order } = await openOrderScreen();
        let saved;
        const reached = new Promise(resolve => { saved = resolve; });
        net.onWrite = (w) => { net.saved.push(w); saved(); return NEVER; };
        order.submitOrderItems('b1', order1);
        await reached;

        expect(await stillToPrint('b1')).toEqual([900]);
    });
});
