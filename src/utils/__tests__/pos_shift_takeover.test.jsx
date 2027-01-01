import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient } from '@supabase/supabase-js';
import * as app from '../offlineHelper';
import { syncShiftToCloud } from '../shiftHelper';
import POSDashboard from '../../pos/POSDashboard';
import { answerShiftsRequest } from './fakeShiftsApi';

// The real POS dashboard and PIN pad on a fake network: what happens when a PIN belongs to somebody
// other than the person whose shift is still open.
const h = vi.hoisted(() => ({ client: null }));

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
    printToSunmiBuiltIn: vi.fn(async () => true),
    prewarmPrintOptionMap: vi.fn(async () => {}),
    initPrinterConfigSync: vi.fn(() => () => {})
}));
vi.mock('../../pos/POSLayout', () => ({ default: ({ children }) => children }));
vi.mock('../../pos/POSTableGrid', () => ({
    default: () => null, getReservationDiffMins: () => 9999, formatReservationCountdown: () => ''
}));
vi.mock('../../pos/POSOrderPanel', () => ({ default: () => null }));
vi.mock('../../pos/POSMenuGrid', () => ({ default: () => null }));
vi.mock('../../pos/POSOpenBillsGrid', () => ({ default: () => null }));
vi.mock('../../pos/POSOnlineHub', () => ({ default: () => null }));
vi.mock('../../pos/POSOfflineQueueDrawer', () => ({ default: () => null }));
vi.mock('../../components/shared/SlipModal', () => ({ default: () => null }));

const STAFF = { 1111: { id: 's1', display_name: 'Evening' }, 2222: { id: 's2', display_name: 'Morning' } };
const ID = 'shift_1';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let shifts;
let logs;
let root;

async function fakeFetch(input, init = {}) {
    const url = new URL(String(input));
    const method = init.method || 'GET';
    if (method === 'HEAD') return new Response(null, { status: 200 });
    const target = url.pathname.replace('/rest/v1/', '');
    const body = init.body ? JSON.parse(init.body) : null;
    if (target === 'rpc/verify_staff_pin_login') return json(STAFF[body.p_pin] ? [STAFF[body.p_pin]] : []);
    if (target === 'pos_shifts') return answerShiftsRequest(shifts, url, method, init);
    if (target === 'pos_audit_logs' && method === 'POST') logs.push(body);
    return json(method === 'GET' ? [] : null);
}

const wait = (ms) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
const screenText = () => document.body.textContent;
const buttonWith = (text) => [...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(text));
const press = async (text) => {
    expect(buttonWith(text), `button "${text}"`).toBeTruthy();
    await act(async () => { buttonWith(text).click(); });
    await wait(20);
};
const enterPin = async (pin) => {
    for (const digit of pin) await act(async () => { buttonWith(digit).click(); });
    await wait(120); // the pad waits 60 ms so the last dot is seen
};
const storedShift = () => JSON.parse(localStorage.getItem('pos_current_shift'));
const activeStaff = () => JSON.parse(localStorage.getItem('pos_active_staff'));
const openPos = async () => {
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => { root.render(createElement(POSDashboard)); });
    await wait(20);
};
const PIN_SCREEN = 'ระบบลงชื่อเข้าเวร POS';
const LOCK_SCREEN = 'POS หน้าจอถูกล็อค';
const QUESTION = 'กะของ Evening ยังไม่ปิด';

function leaveShiftOpen(hours) {
    const openedAt = new Date(Date.now() - hours * 3600 * 1000).toISOString();
    shifts.set(ID, {
        id: ID, staff_name: 'Evening', status: 'open', opened_at: openedAt, closed_at: null, opening_float: 1000,
        transactions: [], adjustments: [], cash_sales: 0, qr_sales: 0, credit_sales: 0, total_sales: 0,
        total_in: 0, total_out: 0, expected_cash: 1000, closed_cash: 0, difference: 0
    });
    localStorage.setItem('pos_current_shift', JSON.stringify({
        id: ID, staffName: 'Evening', status: 'open', openedAt, openingFloat: 1000, transactions: [], adjustments: []
    }));
}

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    ['log', 'warn', 'error'].forEach(level => vi.spyOn(console, level).mockImplementation(() => {}));
    localStorage.clear();
    shifts = new Map();
    logs = [];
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

describe('a PIN entered while somebody else’s shift is still open', () => {
    it('asks first and changes nothing until an answer is given', async () => {
        leaveShiftOpen(15);
        await openPos();
        await enterPin('2222');

        expect(screenText()).toContain(QUESTION);
        expect(screenText()).not.toContain(PIN_SCREEN);
        expect(storedShift().staffName).toBe('Evening');
        expect(shifts.get(ID).staff_name).toBe('Evening');
        expect(activeStaff()).toBeNull(); // opening the app again asks for a PIN again

        await press('กลับไปใส่ PIN');
        expect(screenText()).toContain(PIN_SCREEN);
        expect(storedShift().staffName).toBe('Evening');
    });

    it('closes the old shift under its own name, then starts a new one', async () => {
        leaveShiftOpen(15);
        await openPos();
        await enterPin('2222');
        await press('ปิดกะของ Evening');
        expect(screenText()).toContain('ปิดรอบการทำงานและตรวจสอบเงินสด');

        // Backing out of the cash count comes back to the question, not into the shift
        await press('×');
        expect(screenText()).toContain(QUESTION);
        await press('ปิดกะของ Evening');

        const form = [...document.querySelectorAll('form')].find(f => f.textContent.includes('ปิด'));
        const input = form.querySelector('input[type="number"]');
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '1000');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => { form.requestSubmit(); });
        await vi.waitFor(async () => { await wait(20); expect(shifts.get(ID).status).toBe('closed'); });

        expect(shifts.get(ID)).toMatchObject({ staff_name: 'Evening', closed_cash: 1000, difference: 0 });
        expect(logs.find(l => l.action_type === 'close_shift').metadata.closedBy).toBe('Morning');
        expect(screenText()).toContain(PIN_SCREEN);

        await enterPin('2222');
        expect(screenText()).not.toContain(QUESTION);
        expect(buttonWith('เปิดรอบขาย')).toBeTruthy();
    });

    it('carries on in the shift under the new name when that is chosen', async () => {
        leaveShiftOpen(5);
        await openPos();
        await enterPin('2222');
        await press('ขายต่อในกะนี้');

        expect(screenText()).not.toContain(PIN_SCREEN);
        expect(storedShift().staffName).toBe('Morning');
        expect(activeStaff().display_name).toBe('Morning');
        await vi.waitFor(() => expect(shifts.get(ID)).toMatchObject({ staff_name: 'Morning', status: 'open' }));
        expect(logs.find(l => l.action_type === 'shift_takeover').metadata).toMatchObject({ from: 'Evening', to: 'Morning' });
    });

    it('asks on the lock screen too, and not when it is the same person', async () => {
        leaveShiftOpen(5);
        localStorage.setItem('pos_active_staff', JSON.stringify(STAFF[1111]));
        await openPos();
        const lock = () => act(async () => { window.dispatchEvent(new Event('pos-trigger-lock')); });
        // The lock screen is drawn last, on top of the PIN screen
        const enterLockPin = async (pin) => {
            for (const digit of pin) {
                await act(async () => { [...document.querySelectorAll('button')].filter(b => b.textContent.trim() === digit).at(-1).click(); });
            }
            await wait(120);
        };

        await lock();
        await enterLockPin('1111');
        expect(screenText()).not.toContain(QUESTION);
        expect(screenText()).not.toContain(LOCK_SCREEN);

        await lock();
        await enterLockPin('2222');
        expect(screenText()).toContain(QUESTION);
        expect(storedShift().staffName).toBe('Evening');
        await press('ขายต่อในกะนี้');
        expect(storedShift().staffName).toBe('Morning');
        expect(screenText()).not.toContain(LOCK_SCREEN);
        expect(screenText()).not.toContain(PIN_SCREEN);
    });
});

describe('a shift that was closed somewhere else', () => {
    it('sends the POS back to the PIN screen, and the next PIN starts a new shift', async () => {
        leaveShiftOpen(5);
        localStorage.setItem('pos_active_staff', JSON.stringify(STAFF[1111]));
        await openPos();
        expect(screenText()).not.toContain(PIN_SCREEN);

        Object.assign(shifts.get(ID), { status: 'closed', closed_at: new Date().toISOString(), closed_cash: 1000 });
        await act(async () => { await syncShiftToCloud(storedShift()); });

        expect(screenText()).toContain(PIN_SCREEN);
        expect(activeStaff()).toBeNull();
        await enterPin('2222');
        expect(buttonWith('เปิดรอบขาย')).toBeTruthy();
        expect(shifts.get(ID)).toMatchObject({ status: 'closed', staff_name: 'Evening' });
    });
});
