import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { answerShiftsRequest } from './fakeShiftsApi';

// The real supabase-js client on a small in-memory pos_shifts table, so "closed" is decided by what the
// requests really ask for and not by a mock that always agrees.
const h = vi.hoisted(() => ({ client: null }));
vi.mock('../../lib/supabaseClient', () => ({
    supabase: { from: (...a) => h.client.from(...a), rpc: (...a) => h.client.rpc(...a) }
}));
vi.mock('sonner', () => ({
    toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() })
}));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let net;
let shifts; // the pos_shifts table, by id
let requests;

async function fakeFetch(input, init = {}) {
    if (net.down) throw new TypeError('Failed to fetch');
    const url = new URL(String(input));
    const method = init.method || 'GET';
    if (method === 'HEAD') return new Response(null, { status: 200 });
    const target = url.pathname.replace('/rest/v1/', '');
    const body = init.body ? JSON.parse(init.body) : null;
    requests.push({ target, method, url, body });
    await net.onRequest?.({ target, method, body });
    if (target === 'bookings' && method === 'POST') return json(body, 201);
    if (target !== 'pos_shifts') return method === 'GET' ? json([]) : json(null, 201);
    return answerShiftsRequest(shifts, url, method, init, net.signedOut);
}

const hoursAgo = (hours) => new Date(Date.now() - hours * 3600 * 1000).toISOString();
const sale = (bookingId, amount, paymentMethod, hours) => ({ bookingId, amount, paymentMethod, timestamp: hoursAgo(hours) });
const ID = 'shift_1';
const SOLD_ONLINE = sale('bill-1', 2000, 'cash', 12);
const SODA = sale('bill-2', 50, 'cash', 9.5);
const LATE_QR = sale('bill-3', 300, 'qr', 9);

// What the device still holds after a night without a connection
const deviceShift = (transactions = [SOLD_ONLINE, SODA, LATE_QR]) => {
    const paidBy = (method) => transactions.filter(t => t.paymentMethod === method).reduce((sum, t) => sum + t.amount, 0);
    return {
        id: ID, staffName: 'Evening', openedAt: hoursAgo(15), openingFloat: 1000, status: 'open', closedAt: null,
        closedCash: 0, difference: 0, transactions, adjustments: [], totalIn: 0, totalOut: 0, creditSales: 0,
        cashSales: paidBy('cash'), qrSales: paidBy('qr'), totalSales: paidBy('cash') + paidBy('qr'), expectedCash: 1000 + paidBy('cash')
    };
};
// The same shift, closed in the database while the device was offline
const closedRow = () => ({
    id: ID, staff_name: 'Evening', opened_at: hoursAgo(15), closed_at: hoursAgo(8.5), status: 'closed', opening_float: 1000,
    transactions: [SOLD_ONLINE], adjustments: [], cash_sales: 2000, qr_sales: 0, credit_sales: 0, total_sales: 2000,
    total_in: 0, total_out: 0, expected_cash: 3000, closed_cash: 3050, difference: 50
});

const keepOnDevice = (shift) => localStorage.setItem('pos_current_shift', JSON.stringify(shift));
const load = async () => {
    vi.resetModules();
    const queue = await import('../offlineHelper');
    queue.setNetworkStatus(true);
    return { queue, ...await import('../shiftHelper') };
};

beforeEach(() => {
    vi.restoreAllMocks();
    ['log', 'warn', 'error'].forEach(level => vi.spyOn(console, level).mockImplementation(() => {}));
    localStorage.clear();
    net = { down: false, signedOut: false, onRequest: null };
    shifts = new Map();
    requests = [];
    h.client = createClient('http://127.0.0.1:1', 'test', {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: fakeFetch }
    });
});

describe('a shift closed in the database while the device was offline', () => {
    const expectClosedWithLateBills = (row, before) => {
        expect(row.status).toBe('closed');
        expect(row.closed_at).toBe(before.closed_at);
        expect(row.closed_cash).toBe(3050);
        expect(row.transactions).toEqual([SOLD_ONLINE, SODA, LATE_QR]);
        expect(row).toMatchObject({ cash_sales: 2050, qr_sales: 300, total_sales: 2350, expected_cash: 3050, difference: 0 });
    };

    it('stays closed when the offline queue is sent, and gets the bills sold offline once', async () => {
        const before = closedRow();
        shifts.set(ID, { ...before });
        keepOnDevice(deviceShift());
        const app = await load();
        const closedElsewhere = vi.fn();
        window.addEventListener('pos-shift-closed-elsewhere', closedElsewhere, { once: true });
        app.queue.addToOfflineQueue('sync_shift', deviceShift([SOLD_ONLINE, SODA]));
        app.queue.addToOfflineQueue('sync_shift', deviceShift());

        await app.queue.syncOfflineQueue();

        expectClosedWithLateBills(shifts.get(ID), before);
        expect(app.queue.getOfflineQueue()).toEqual([]);
        expect(app.getCurrentShift()).toBeNull();
        expect(closedElsewhere).toHaveBeenCalledTimes(1);
        expect(closedElsewhere.mock.calls[0][0].detail.staffName).toBe('Evening');
    });

    it('is not handed to the next person who logs in', async () => {
        const before = closedRow();
        shifts.set(ID, { ...before });
        keepOnDevice(deviceShift());
        const app = await load();

        expect(await app.checkAndRestoreActiveShift()).toBeNull();

        expectClosedWithLateBills(shifts.get(ID), before);
        expect(app.getCurrentShift()).toBeNull();
    });

    it('keeps a bill paid while the late bills are being sent', async () => {
        shifts.set(ID, closedRow());
        keepOnDevice(deviceShift([SOLD_ONLINE, SODA]));
        const app = await load();
        net.onRequest = ({ method, body }) => {
            if (method !== 'PATCH' || body.status) return;
            net.onRequest = null;
            keepOnDevice(deviceShift());
        };

        await app.checkAndRestoreActiveShift();

        expect(shifts.get(ID)).toMatchObject({ total_sales: 2350, difference: 0 });
    });

    it('stays on the device and in the queue when the late bills cannot be saved', async () => {
        shifts.set(ID, closedRow());
        keepOnDevice(deviceShift());
        const app = await load();
        net.onRequest = ({ method, body }) => { if (method === 'PATCH' && !body.status) throw new TypeError('Failed to fetch'); };

        await app.checkAndRestoreActiveShift();

        expect(app.getCurrentShift()?.transactions).toHaveLength(3);
        expect(app.queue.getOfflineQueue().map(a => a.type)).toEqual(['sync_shift']);
        expect(shifts.get(ID).status).toBe('closed');
    });

    it('leaves the difference alone when nobody counted the drawer', async () => {
        const { addLateFigures } = await import('../shiftSync');
        const figures = addLateFigures({ ...closedRow(), closed_cash: 0, difference: 0 }, deviceShift());
        expect(figures).toMatchObject({ expected_cash: 3050, difference: 0 });
    });
});

describe('a shift closed on this device', () => {
    it('does not come back while its close waits in the offline queue', async () => {
        shifts.set(ID, { ...closedRow(), status: 'open', closed_at: null, closed_cash: 0, difference: 0 });
        keepOnDevice(deviceShift());
        const app = await load();
        net.down = true;
        app.closeShift(3050);
        await vi.waitFor(() => expect(app.queue.getOfflineQueue()).toHaveLength(1));

        net.down = false;
        expect(await app.checkAndRestoreActiveShift()).toBeNull();
        expect(app.getCurrentShift()).toBeNull();

        app.queue.setNetworkStatus(true);
        await app.queue.syncOfflineQueue();
        expect(shifts.get(ID)).toMatchObject({ status: 'closed', closed_cash: 3050, total_sales: 2350, difference: 0 });
    });

    it('is not changed by an older open copy that arrives later', async () => {
        shifts.set(ID, { ...closedRow(), status: 'open', closed_at: null });
        keepOnDevice(deviceShift([SOLD_ONLINE]));
        const app = await load();
        app.closeShift(3000);
        await vi.waitFor(() => expect(shifts.get(ID).status).toBe('closed'));
        const closed = structuredClone(shifts.get(ID));

        // This copy still has a sale that was voided before closing
        expect(await app.syncShiftToCloud(deviceShift([SOLD_ONLINE, SODA]))).toBe(true);

        expect(shifts.get(ID)).toEqual(closed);
    });

    it('records who closed it when that is somebody else', async () => {
        keepOnDevice(deviceShift());
        const app = await load();
        app.closeShift(3050, null, 'Morning');
        await vi.waitFor(() => expect(requests.some(r => r.target === 'pos_audit_logs')).toBe(true));
        const log = requests.find(r => r.target === 'pos_audit_logs').body;
        expect(log).toMatchObject({ staff_name: 'Evening', action_type: 'close_shift', metadata: { closedBy: 'Morning' } });
        expect(log.reason).toContain('ปิดโดย Morning');
    });
});

describe('an open shift', () => {
    it('is saved when it is new, and updated after that', async () => {
        const app = await load();
        const shift = app.startShift('Morning', '1500');
        await vi.waitFor(() => expect(shifts.get(shift.id)).toMatchObject({ status: 'open', opening_float: 1500 }));

        app.recordShiftTransaction('bill-9', 100, 'cash');
        await vi.waitFor(() => expect(shifts.get(shift.id)).toMatchObject({ status: 'open', cash_sales: 100, expected_cash: 1600 }));
        expect(app.getCurrentShift()?.id).toBe(shift.id);
    });

    it('is not mistaken for a closed one when two saves of a new shift cross', async () => {
        const app = await load();
        keepOnDevice(deviceShift());
        const answers = await Promise.all([app.syncShiftToCloud(deviceShift([SOLD_ONLINE])), app.syncShiftToCloud(deviceShift())]);
        expect(answers).toEqual([false, false]);
        expect(shifts.get(ID).status).toBe('open');
        expect(app.getCurrentShift()?.id).toBe(ID);
    });

    it('stays on the device when the database shows nothing because the session ran out', async () => {
        shifts.set(ID, closedRow());
        keepOnDevice(deviceShift());
        net.signedOut = true;
        const app = await load();
        expect((await app.checkAndRestoreActiveShift())?.id).toBe(ID);
        expect(app.getCurrentShift()?.id).toBe(ID);
        expect(app.queue.getOfflineQueue().map(a => a.type)).toEqual(['sync_shift']);
    });

    it('is carried on under another name without changing its sales', async () => {
        shifts.set(ID, { ...closedRow(), status: 'open', closed_at: null });
        keepOnDevice(deviceShift());
        const app = await load();
        app.takeOverShift('Morning');
        await vi.waitFor(() => expect(shifts.get(ID)).toMatchObject({ staff_name: 'Morning', status: 'open', total_sales: 2350 }));
        const log = requests.find(r => r.target === 'pos_audit_logs').body;
        expect(log).toMatchObject({ action_type: 'shift_takeover', metadata: { from: 'Evening', to: 'Morning' } });
    });
});

describe('a bill opened offline', () => {
    it('is kept in the shift under its database id, so reports and voids find it', async () => {
        keepOnDevice(deviceShift([]));
        const app = await load();
        app.queue.addToOfflineQueue('create_pickup', { tempBookingId: 'local_pickup_7' });
        const databaseId = app.queue.getOfflineQueue()[0].id;

        net.down = true;
        app.recordShiftTransaction('local_pickup_7', 25, 'cash');
        expect(app.getCurrentShift().transactions[0].bookingId).toBe(databaseId);

        app.voidShiftTransaction('local_pickup_7');
        expect(app.getCurrentShift().transactions).toEqual([]);
    });

    it('never makes the database refuse the whole report lookup', async () => {
        const app = await load();
        const shift = deviceShift([SOLD_ONLINE, sale('local_pickup_old', 25, 'cash', 9)]);
        await app.fetchShiftBookings(h.client, shift);
        const byId = requests.find(r => r.target === 'bookings' && r.url.searchParams.has('id'));
        expect(byId.url.searchParams.get('id')).toBe('in.(bill-1)');
    });
});
