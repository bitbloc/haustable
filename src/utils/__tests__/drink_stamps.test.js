import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The real supabase-js client on a made-up network, so a lost connection has the exact shape the POS
// sees. `net.database` keeps one entry per counted bill, like drink_stamp_log.
const net = vi.hoisted(() => ({ mode: 'up', orderItems: [], database: new Map(), awardCalls: 0 }));

vi.mock('../../lib/supabaseClient', async () => {
    const { createClient } = await import('@supabase/supabase-js');
    const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const fetch = async (input, init = {}) => {
        const url = String(input?.url || input);
        if (net.mode === 'down') throw new TypeError('Failed to fetch');
        if (url.includes('/rpc/award_booking_drink_stamps')) {
            net.awardCalls++;
            if (net.mode === 'refuse') return answer(403, { code: '42501', message: 'permission denied' });
            const p = JSON.parse(init.body);
            const awarded = !net.database.has(p.p_booking_id);
            if (awarded) net.database.set(p.p_booking_id, { member: p.p_user_id, stamps: p.p_stamp_count, used: p.p_quota_used });
            if (net.mode === 'answer-lost') throw new TypeError('Failed to fetch');
            const total = [...net.database.values()].reduce((sum, row) => sum + row.stamps, 0);
            return answer(200, [{ awarded, new_stamp_count: total % 10, new_free_quota: 0 }]);
        }
        if (url.includes('/order_items')) return answer(200, net.orderItems);
        return answer(200, []);
    };
    return {
        IS_POS_READONLY_PREVIEW: false,
        supabase: createClient('http://pos.test', 'test-key', { auth: { persistSession: false }, global: { fetch } }),
    };
});
vi.mock('sonner', () => ({
    toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }),
}));

import { getOfflineQueue, setNetworkStatus } from '../offlineHelper';
import { countStampDrinks, settleDrinkStamps } from '../drinkStamps';

const LATTE = { quantity: 2, is_drink_stamp_eligible: true };
const RICE = { quantity: 1, is_drink_stamp_eligible: false };
const bill = (over = {}) => ({ profileId: 'member-1', bookingId: 'bill-1', items: [LATTE, RICE], ...over });
const queued = () => getOfflineQueue().map(({ type, payload }) => ({ type, ...payload }));

beforeEach(() => {
    localStorage.clear();
    setNetworkStatus(true);
    Object.assign(net, { mode: 'up', orderItems: [], database: new Map(), awardCalls: 0 });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('countStampDrinks', () => {
    it('counts cups of eligible drinks only, and never a reward item', () => {
        expect(countStampDrinks([LATTE, RICE, { quantity: 1, is_drink_stamp_eligible: true, is_reward: true }, null])).toBe(2);
    });
    it('lets the menu item overrule its category, and uses the category when the item says nothing', () => {
        const category = { is_drink_stamp_eligible: true };
        expect(countStampDrinks([{ quantity: 1, menu_items: { is_drink_stamp_eligible: false, menu_categories: category } }])).toBe(0);
        expect(countStampDrinks([{ quantity: 3, menu_items: { is_drink_stamp_eligible: null, menu_categories: category } }])).toBe(3);
    });
    it('gives no stamp for the free cup', () => {
        expect(countStampDrinks([LATTE], true)).toBe(1);
        expect(countStampDrinks([], true)).toBe(0);
    });
});

describe('settleDrinkStamps', () => {
    it('online: saves the stamps, counting the rows in the database rather than the cart', async () => {
        net.orderItems = [{ quantity: 3, menu_items: { is_drink_stamp_eligible: true } }];
        expect(await settleDrinkStamps(bill())).toEqual({ status: 'awarded', drinks: 3, stampCount: 3 });
        expect(queued()).toEqual([]);
    });

    it('network down although the POS still thinks it is online: queues the bill once', async () => {
        net.mode = 'down';
        expect(await settleDrinkStamps(bill())).toEqual({ status: 'queued', drinks: 2 });
        expect(queued()).toEqual([
            { type: 'drink_stamp_update', bookingId: 'bill-1', profileId: 'member-1', eligibleDrinkCount: 2, useFreeDrinkQuota: false },
        ]);
    });

    it('POS already offline, or a bill opened offline: queues without calling the database', async () => {
        setNetworkStatus(false);
        expect((await settleDrinkStamps(bill())).status).toBe('queued');
        setNetworkStatus(true);
        expect((await settleDrinkStamps(bill({ bookingId: 'local_7' }))).status).toBe('queued');
        expect(queued().map((q) => q.bookingId)).toEqual(['bill-1', 'local_7']);
        expect(net.awardCalls).toBe(0);
    });

    it('answer lost after the database saved it: queued, and sending it again does not count twice', async () => {
        net.mode = 'answer-lost';
        expect((await settleDrinkStamps(bill())).status).toBe('queued');
        expect(net.database.get('bill-1').stamps).toBe(2);

        net.mode = 'up';
        expect(await settleDrinkStamps(bill())).toMatchObject({ status: 'already', stampCount: 2 });
        expect(net.database.size).toBe(1);
    });

    it('refused by the database: reported, not queued', async () => {
        net.mode = 'refuse';
        expect(await settleDrinkStamps(bill())).toEqual({ status: 'refused', drinks: 2 });
        expect(queued()).toEqual([]);
    });

    it('a bill with only a free cup is still settled, online and offline', async () => {
        const freeCup = bill({ items: [{ quantity: 1, is_drink_stamp_eligible: true }], useFreeDrinkQuota: true });
        expect((await settleDrinkStamps(freeCup)).status).toBe('awarded');
        expect(net.database.get('bill-1')).toMatchObject({ stamps: 0, used: 1 });

        net.mode = 'down';
        expect((await settleDrinkStamps({ ...freeCup, bookingId: 'bill-2' })).status).toBe('queued');
        expect(queued()[0]).toMatchObject({ bookingId: 'bill-2', eligibleDrinkCount: 0, useFreeDrinkQuota: true });
    });

    it('nothing to settle: no member, or no eligible drink', async () => {
        expect((await settleDrinkStamps(bill({ profileId: null }))).status).toBe('none');
        expect((await settleDrinkStamps(bill({ items: [RICE] }))).status).toBe('none');
        net.mode = 'down';
        expect((await settleDrinkStamps(bill({ items: [RICE] }))).status).toBe('none');
        expect(net.awardCalls).toBe(0);
        expect(queued()).toEqual([]);
    });
});
