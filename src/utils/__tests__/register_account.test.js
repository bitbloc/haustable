import { describe, it, expect } from 'vitest';
import { registerAccount, randomPassword, PHONE_ACCOUNT_DOMAIN } from '../../../supabase/functions/manage-booking/registerAccount.ts';

const OWNER = {
    id: 'owner-1', display_name: 'เจ้าของร้าน', nickname: 'บ้าน', phone_number: '0811111111',
    role: 'owner', line_user_id: 'U-owner', xhaus_balance: 25,
};

/** In-memory stand-in for the service-role client. `createUser` fills a profile like the DB trigger does. */
function fakeAdmin({ profiles = [OWNER], users = [], failUpsert = false, trigger = true } = {}) {
    const state = {
        profiles: profiles.map(p => ({ ...p })),
        users: users.map(u => ({ ...u })),
        writes: [],
        deleted: [],
    };
    const admin = {
        from: () => ({
            select: () => {
                let rows = state.profiles;
                const q = {
                    eq: (col, val) => { rows = rows.filter(r => r[col] === val); return q; },
                    limit: () => q,
                    maybeSingle: async () => ({ data: rows[0] || null, error: null }),
                };
                return q;
            },
            upsert: async (row) => {
                if (failUpsert) return { error: new Error('profile write failed') };
                state.writes.push(row);
                const found = state.profiles.find(p => p.id === row.id);
                if (found) Object.assign(found, row); else state.profiles.push({ ...row });
                return { error: null };
            },
        }),
        auth: {
            admin: {
                createUser: async ({ email, password }) => {
                    if (state.users.some(u => u.email === email)) {
                        return { data: { user: null }, error: { code: 'email_exists', message: 'A user with this email address has already been registered' } };
                    }
                    const user = { id: `new-${state.users.length + 1}`, email, password };
                    state.users.push(user);
                    if (trigger) state.profiles.push({ id: user.id, role: 'customer', xhaus_balance: 10 });
                    return { data: { user }, error: null };
                },
                deleteUser: async (id) => { state.deleted.push(id); },
            },
        },
    };
    return { admin, state };
}

const phoneSignup = (phone, extra = {}, profile = {}) => ({
    action: 'register_account',
    email: `${phone}${PHONE_ACCOUNT_DOMAIN}`,
    profileData: { display_name: 'คุณทดสอบ', phone_number: phone, ...profile },
    ...extra,
});

describe('registerAccount: phone sign-up (QR page, POS)', () => {
    it('creates a member and keeps what the database trigger set', async () => {
        const { admin, state } = fakeAdmin();
        const res = await registerAccount(admin, phoneSignup('0899999999'));
        expect(res).toEqual({ success: true, userId: 'new-1' });
        expect(state.profiles.find(p => p.id === 'new-1')).toMatchObject({
            display_name: 'คุณทดสอบ', phone_number: '0899999999', role: 'customer', xhaus_balance: 10,
        });
    });

    it('ignores the password the caller sends, and never repeats one', async () => {
        const { admin, state } = fakeAdmin();
        await registerAccount(admin, phoneSignup('0899999999', { password: 'sent-by-an-old-pos' }));
        await registerAccount(admin, phoneSignup('0888888888', { password: 'sent-by-an-old-pos' }));
        const [a, b] = state.users.map(u => u.password);
        expect(a).not.toBe('sent-by-an-old-pos');
        expect(a).toMatch(/^[0-9a-f]{64}$/);
        expect(a).not.toBe(b);
    });

    it('returns an existing member untouched', async () => {
        const { admin, state } = fakeAdmin();
        const res = await registerAccount(admin, phoneSignup('0811111111', {}, {
            display_name: 'คนอื่น', nickname: 'x', line_user_id: 'U-someone-else',
        }));
        expect(res).toEqual({ success: true, userId: 'owner-1', alreadyMember: true });
        expect(state.writes).toEqual([]);
        expect(state.users).toEqual([]);
        expect(state.profiles).toEqual([OWNER]);
    });

    it('refuses, and writes nothing, when the address is taken but the phone was changed since', async () => {
        const { admin, state } = fakeAdmin({
            profiles: [{ ...OWNER, phone_number: '0822222222' }],
            users: [{ id: 'owner-1', email: `0811111111${PHONE_ACCOUNT_DOMAIN}` }],
        });
        await expect(registerAccount(admin, phoneSignup('0811111111'))).rejects.toThrow('เบอร์นี้เคยสมัครไว้แล้ว');
        expect(state.writes).toEqual([]);
    });

    it('refuses an address that does not match the phone number', async () => {
        const { admin, state } = fakeAdmin();
        await expect(registerAccount(admin, {
            ...phoneSignup('0899999999'), email: `0877777777${PHONE_ACCOUNT_DOMAIN}`,
        })).rejects.toThrow();
        expect(state.users).toEqual([]);
    });

    it('needs a name and a real phone number', async () => {
        const { admin } = fakeAdmin();
        await expect(registerAccount(admin, phoneSignup('0899999999', {}, { display_name: '  ' }))).rejects.toThrow('กรุณากรอกชื่อ');
        await expect(registerAccount(admin, phoneSignup('123'))).rejects.toThrow('เบอร์โทรศัพท์');
        await expect(registerAccount(admin, { email: 'a@b.c' })).rejects.toThrow('Missing Parameters');
    });
});

describe('registerAccount: own email and password (login dialog)', () => {
    const body = {
        action: 'register_account', email: 'New@Example.com', password: 'their-own-password',
        profileData: { display_name: 'คุณทดสอบ', phone_number: '089-999-9999', line_user_id: 'U-owner', role: 'owner', xhaus_balance: 999 },
    };

    it('keeps their password, and takes no LINE id, role or coins from the form', async () => {
        const { admin, state } = fakeAdmin();
        const res = await registerAccount(admin, body);
        expect(res.success).toBe(true);
        expect(state.users[0]).toMatchObject({ email: 'new@example.com', password: 'their-own-password' });
        const made = state.profiles.find(p => p.id === res.userId);
        expect(made).toMatchObject({ phone_number: '0899999999', role: 'customer', xhaus_balance: 10 });
        expect(made).not.toHaveProperty('line_user_id');
    });

    it('refuses an address that already has an account, and leaves that account alone', async () => {
        const { admin, state } = fakeAdmin({ users: [{ id: 'owner-1', email: 'new@example.com' }] });
        await expect(registerAccount(admin, {
            ...body, profileData: { ...body.profileData, phone_number: '0811111111' },
        })).rejects.toThrow('อีเมลนี้สมัครไว้แล้ว');
        expect(state.writes).toEqual([]);
        expect(state.profiles).toEqual([OWNER]);
    });

    it('needs a password', async () => {
        const { admin } = fakeAdmin();
        await expect(registerAccount(admin, { ...body, password: '' })).rejects.toThrow('Missing Parameters');
    });

    it('removes the new account when its profile cannot be saved', async () => {
        const { admin, state } = fakeAdmin({ failUpsert: true });
        await expect(registerAccount(admin, body)).rejects.toThrow('profile write failed');
        expect(state.deleted).toEqual(['new-1']);
    });
});

describe('randomPassword', () => {
    it('is long and different every time', () => {
        const made = new Set(Array.from({ length: 50 }, randomPassword));
        expect(made.size).toBe(50);
        for (const p of made) expect(p).toHaveLength(64);
    });
});
