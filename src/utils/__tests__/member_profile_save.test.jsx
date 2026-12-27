import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import fs from 'fs';
import path from 'path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// A stand-in for the database. `db.profileRows` is what an update on `profiles` really changed:
// [] is what row level security answers when the caller may not edit the member (no error).
const db = vi.hoisted(() => ({ profileRows: [], profileError: null, member: null, rpcError: null, profileWrites: [] }));

vi.mock('../../lib/supabaseClient', () => {
    const query = (table) => {
        const state = { write: null, returning: false };
        const answer = () => {
            if (table === 'profiles' && state.write) {
                db.profileWrites.push(state.write);
                if (db.profileError) return { data: null, error: db.profileError };
                // Without .select() PostgREST sends nothing back, whether or not a row changed
                return { data: state.returning ? db.profileRows : null, error: null };
            }
            if (table === 'profiles' && state.single) return { data: state.duplicateCheck ? null : db.member, error: null };
            return { data: state.single ? null : [], error: null };
        };
        const chain = new Proxy({}, {
            get: (_, prop) => {
                if (prop === 'then') return (resolve, reject) => Promise.resolve(answer()).then(resolve, reject);
                return (...args) => {
                    if (prop === 'update') state.write = args[0];
                    if (prop === 'select') state.returning = true;
                    if (prop === 'neq') state.duplicateCheck = true;
                    if (prop === 'single' || prop === 'maybeSingle') state.single = true;
                    return chain;
                };
            },
        });
        return chain;
    };
    const channel = { on: () => channel, subscribe: () => channel, unsubscribe: () => {}, send: async () => 'ok' };
    return {
        IS_POS_READONLY_PREVIEW: false,
        supabase: {
            from: query,
            rpc: async (name) => (name === 'search_member_crm_pos' ? { data: [], error: null } : { data: null, error: db.rpcError }),
            channel: () => channel,
            removeChannel: () => {},
            functions: { invoke: async () => ({ data: null, error: null }) },
            auth: { getSession: async () => ({ data: { session: null } }) },
        },
    };
});

vi.mock('sonner', () => ({
    toast: Object.assign(vi.fn(), {
        success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), loading: vi.fn(), dismiss: vi.fn(),
    }),
}));

import { toast } from 'sonner';
import { supabase } from '../../lib/supabaseClient';
import { saveMemberProfile } from '../memberProfileSave';
import { addToOfflineQueue, getOfflineQueue, setNetworkStatus, syncOfflineQueue } from '../offlineHelper';
import { usePOSOrder } from '../../hooks/usePOSOrder';
import POSOrderPanel from '../../pos/POSOrderPanel';

const MEMBER = {
    id: 'member-1', display_name: 'Test member', nickname: '', phone_number: '0000000001',
    current_tier: 'Haus Common', xhaus_balance: 10, total_earned_xhaus: 10, total_redeemed_xhaus: 0,
};
let root = null;
const mount = async (element) => {
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => { root.render(element); });
};
const phoneInput = () => document.querySelector('input[placeholder="e.g. 0812345678"]');

const errorTexts = () => toast.error.mock.calls.map(([text]) => String(text));
const successTexts = () => toast.success.mock.calls.map(([text]) => String(text));

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    localStorage.clear();
    setNetworkStatus(true);
    Object.assign(db, { profileRows: [], profileError: null, member: { ...MEMBER }, rpcError: null, profileWrites: [] });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(async () => {
    if (root) await act(async () => { root.unmount(); });
    root = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

describe('saveMemberProfile', () => {
    it('resolves when the database returns the updated row', async () => {
        db.profileRows = [{ id: MEMBER.id }];
        await expect(saveMemberProfile(supabase, MEMBER.id, { nickname: 'A' })).resolves.toBeUndefined();
    });

    it('throws when no row was updated, even though the database reports no error', async () => {
        await expect(saveMemberProfile(supabase, MEMBER.id, { nickname: 'A' }, 'not saved')).rejects.toThrow('not saved');
    });

    it('passes a database error through', async () => {
        db.profileError = new Error('duplicate phone');
        await expect(saveMemberProfile(supabase, MEMBER.id, { nickname: 'A' })).rejects.toThrow('duplicate phone');
    });
});

describe('POS: editing a member from the order panel', () => {
    const openEditorAndSave = async (onUpdateCustomerProfile) => {
        await mount(
            <POSOrderPanel
                order={{ items: [] }}
                booking={{ id: 'booking-1', user_id: MEMBER.id, profiles: MEMBER }}
                attachedMemberCrm={MEMBER}
                onUpdateCustomerProfile={onUpdateCustomerProfile}
            />
        );
        await act(async () => { document.querySelector('button[title*="แก้ไขข้อมูลลูกค้า"]').click(); });
        await act(async () => {
            // React listens to the native setter, so a plain `input.value =` would go unnoticed
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(phoneInput(), '0000000009');
            phoneInput().dispatchEvent(new Event('input', { bubbles: true }));
        });
        const save = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save Changes');
        await act(async () => { save.click(); });
        expect(db.profileWrites).toEqual([expect.objectContaining({ phone_number: '0000000009' })]);
    };

    it('0 rows updated: shows an error, no success, and keeps what staff typed', async () => {
        const onUpdate = vi.fn();
        await openEditorAndSave(onUpdate);

        expect(successTexts()).toEqual([]);
        expect(errorTexts()).toHaveLength(1);
        expect(errorTexts()[0]).toContain('ไม่สามารถบันทึกข้อมูลลูกค้าได้');
        expect(errorTexts()[0]).toContain('ให้แอดมินแก้');
        // The open bill must not take on a name or phone that was never saved
        expect(onUpdate).not.toHaveBeenCalled();
        expect(phoneInput().value).toBe('0000000009');
    });

    it('row updated: shows success and hands the new details to the bill', async () => {
        db.profileRows = [{ id: MEMBER.id }];
        const onUpdate = vi.fn();
        await openEditorAndSave(onUpdate);

        expect(errorTexts()).toEqual([]);
        expect(successTexts()).toHaveLength(1);
        expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ id: MEMBER.id, phone_number: '0000000009' }));
        expect(phoneInput()).toBeNull();
    });
});

describe('POS: points fallback when the points function fails', () => {
    const POINTS_NOT_SAVED = /บันทึกแต้มของลูกค้าไม่สำเร็จ/;

    const closeBill = async (earned) => {
        db.rpcError = { message: 'function unavailable' };
        const onReady = vi.fn();
        const Harness = () => {
            const pos = usePOSOrder();
            React.useEffect(() => { onReady(pos); });
            return null;
        };
        await mount(<Harness />);
        let ok;
        await act(async () => {
            ok = await onReady.mock.lastCall[0].completeCheckout('booking-1', 100, 'qr', 0, earned, 0, 0, null, null, MEMBER.id);
        });
        return ok;
    };

    it('0 rows updated: the bill closes and staff are told the points are missing', async () => {
        expect(await closeBill(1)).toBe(true);
        expect(db.profileWrites).toHaveLength(1);
        expect(errorTexts().filter((t) => POINTS_NOT_SAVED.test(t))).toHaveLength(1);
    });

    it('stays quiet when the fallback saved, or when there were no points to save', async () => {
        db.profileRows = [{ id: MEMBER.id }];
        expect(await closeBill(1)).toBe(true);
        db.profileRows = [];
        expect(await closeBill(0)).toBe(true);
        expect(errorTexts()).toEqual([]);
    });

    it('offline sync: 0 rows updated is reported and the bill still leaves the queue', async () => {
        db.rpcError = { message: 'function unavailable' };
        addToOfflineQueue('complete_checkout', {
            bookingId: 'booking-1', totalAmount: 100, paymentMethod: 'qr', xhausEarned: 1, xhausRedeemed: 0, profileId: MEMBER.id,
        });
        await syncOfflineQueue();
        expect(errorTexts().filter((t) => POINTS_NOT_SAVED.test(t))).toHaveLength(1);
        expect(getOfflineQueue()).toEqual([]);
    });
});

describe('Staff screens never write a member without checking the row came back', () => {
    // POSDashboard is too large to mount here, so its drink stamp fallback is held by this rule
    const files = [
        'src/pos/POSDashboard.jsx', 'src/pos/POSOrderPanel.jsx', 'src/pos/POSCRMPanel.jsx',
        'src/hooks/usePOSOrder.js', 'src/utils/offlineHelper.js', 'src/AdminMembers.jsx',
    ];
    it.each(files)('%s', (file) => {
        const code = fs.readFileSync(path.resolve(process.cwd(), file), 'utf8');
        const writes = [...code.matchAll(/\.from\('profiles'\)\s*\.(?:update|upsert)\((?:[^;](?!\n\s*\n))*/g)].map((m) => m[0]);
        expect(writes.filter((statement) => !statement.includes('.select('))).toEqual([]);
    });
});
