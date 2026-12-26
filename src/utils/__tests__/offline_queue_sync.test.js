import { beforeEach, describe, expect, it, vi } from 'vitest';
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
const dropConnection = (message = 'Failed to fetch') => { net.down = true; throw new TypeError(message); };

async function fakeFetch(input, init = {}) {
    if (net.down) throw new TypeError('Failed to fetch');
    const url = new URL(String(input));
    const method = init.method || 'GET';
    if (method === 'HEAD') return new Response(null, { status: 200 });

    const target = url.pathname.replace('/rest/v1/', '');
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

    net.saved.push(write);
    if (answer === REPLY_LOST) dropConnection();
    if (method === 'PATCH') return new Response(null, { status: 204 });
    if (target === 'bookings') return json({ id: `db-${net.saved.length}` }, 201);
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
        expect(savedTo('bookings', 'PATCH').map(w => w.id)).toEqual(['b1', `db-${net.saved.indexOf(created) + 1}`]);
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
        expect(net.saved.filter(w => w.body.status === 'completed').map(w => w.id)).toEqual(['db-1']);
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
        expect(savedTo('bookings', 'PATCH').map(w => [w.id, w.body.status])).toEqual([['db-1', 'void']]);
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
        expect(JSON.parse(localStorage.getItem('pos_offline_id_mapping'))).toEqual({ local_1: 'db-1', local_2: 'db-screen' });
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
