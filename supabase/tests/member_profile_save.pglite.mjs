// Who can update a member's row in public.profiles, checked on PGlite (Postgres compiled to
// WebAssembly, in process). Not a vitest file on purpose: it needs PGlite, which is not a
// project dependency.
//
// Run (PGlite installed anywhere outside the repo, never added to package.json):
//   mkdir -p /tmp/pglite && npm --prefix /tmp/pglite i --no-save @electric-sql/pglite
//   PGLITE_DIR=/tmp/pglite node supabase/tests/member_profile_save.pglite.mjs
//
// The policies are the ones listed for `profiles` in docs/security-audit.md; is_admin() and the
// guard trigger are read from their migrations. All members here are made up.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { saveMemberProfile } from '../../src/utils/memberProfileSave.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

/** One CREATE FUNCTION statement, cut out of a migration file. */
function functionFrom(file, name) {
    const sql = read(file);
    const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
    if (start < 0) throw new Error(`${name} not found in ${file}`);
    const bodyOpen = sql.indexOf('$$', start);
    const bodyClose = sql.indexOf('$$', bodyOpen + 2);
    return sql.slice(start, sql.indexOf(';', bodyClose) + 1);
}
const IS_ADMIN = functionFrom('supabase/migrations/20261009120000_fix_menu_items_rbac_and_admin_permissions.sql', 'is_admin');
const GUARD = functionFrom('supabase/migrations/20261117000000_crm_points_hardening.sql', 'guard_profile_privileged_columns');

async function loadPGlite() {
    for (const dir of [process.env.PGLITE_DIR, root, process.cwd()].filter(Boolean)) {
        try {
            const req = createRequire(path.join(dir, 'noop.js'));
            const main = req.resolve('@electric-sql/pglite');
            const mod = await import(pathToFileURL(path.join(path.dirname(main), 'index.js')).href);
            return mod.PGlite;
        } catch { /* try the next place */ }
    }
    throw new Error('PGlite not found: npm --prefix <dir> i --no-save @electric-sql/pglite, then PGLITE_DIR=<dir>');
}
const PGlite = await loadPGlite();

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ADMIN = id(1), STAFF = id(2), MEMBER = id(3), OTHER = id(4);

const pg = new PGlite();
await pg.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth, public TO anon, authenticated;

    CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        display_name text, nickname text, phone_number text,
        role text DEFAULT 'customer', admin_permissions text[] DEFAULT '{}', pin text,
        current_tier text DEFAULT 'Haus Common',
        xhaus_balance numeric DEFAULT 0, total_earned_xhaus numeric DEFAULT 0, total_redeemed_xhaus numeric DEFAULT 0,
        drink_stamp_count int DEFAULT 0, free_drink_quota int DEFAULT 0, total_drinks_purchased int DEFAULT 0
    );
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO anon, authenticated;
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
`);
await pg.exec(IS_ADMIN);
await pg.exec(GUARD);
await pg.exec(`
    CREATE TRIGGER guard_profile_privileged_columns_upd BEFORE UPDATE ON public.profiles
        FOR EACH ROW EXECUTE FUNCTION public.guard_profile_privileged_columns();
    CREATE POLICY "Admins can update all profiles" ON public.profiles FOR UPDATE USING (public.is_admin());
    CREATE POLICY "Users can update own profile" ON public.profiles FOR UPDATE USING (auth.uid() = id);
    CREATE POLICY "profiles_select_all" ON public.profiles FOR SELECT USING (true);

    INSERT INTO public.profiles (id, display_name, phone_number, role) VALUES
        ('${ADMIN}', 'Test admin', NULL, 'admin'),
        ('${STAFF}', 'Test staff', NULL, 'staff'),
        ('${MEMBER}', 'Test member', '0000000001', 'customer'),
        ('${OTHER}', 'Other member', '0000000002', 'customer');
`);

/** Run as the API would: `anon` without a login, `authenticated` with the caller's id. */
async function as(userId, run) {
    await pg.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [userId || '']);
    await pg.exec(`SET ROLE ${userId ? 'authenticated' : 'anon'}`);
    try { return await run(); } finally { await pg.exec('RESET ROLE'); }
}

/** The few supabase-js calls saveMemberProfile makes, answered by the database above. */
const client = {
    from: (table) => ({
        update: (changes) => ({
            eq: (column, value) => ({
                select: async (columns) => {
                    const keys = Object.keys(changes);
                    const set = keys.map((k, i) => `${k} = $${i + 1}`).join(', ');
                    try {
                        const res = await pg.query(
                            `UPDATE public.${table} SET ${set} WHERE ${column} = $${keys.length + 1} RETURNING ${columns}`,
                            [...Object.values(changes), value]);
                        return { data: res.rows, error: null };
                    } catch (error) {
                        return { data: null, error };
                    }
                },
            }),
        }),
    }),
};

let failed = 0;
function check(name, ok, detail = '') {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `: ${detail}`}`);
    if (!ok) failed += 1;
}
const nameOf = async (who) => (await pg.query('SELECT display_name FROM public.profiles WHERE id = $1', [who])).rows[0].display_name;
const outcome = async (userId, target, changes) => {
    try { await as(userId, () => saveMemberProfile(client, target, changes, 'not saved')); return 'saved'; }
    catch (e) { return e.message; }
};

// 1. The bug: the update the POS sent is refused without any error
const plain = await as(null, () => pg.query(
    `UPDATE public.profiles SET display_name = 'Changed at the POS', phone_number = '0000000009' WHERE id = $1`, [MEMBER]));
check('PIN-only POS: the plain update raises no error and touches 0 rows', plain.affectedRows === 0, `${plain.affectedRows} rows`);
check('PIN-only POS: the member is unchanged', await nameOf(MEMBER) === 'Test member', await nameOf(MEMBER));

// 2. saveMemberProfile tells the two apart
const cases = [
    ['PIN-only POS (no login)', null, MEMBER, 'not saved'],
    ['staff account that is not an admin', STAFF, MEMBER, 'not saved'],
    ['member editing someone else', MEMBER, OTHER, 'not saved'],
    ['member editing themself', MEMBER, MEMBER, 'saved'],
    ['admin signed in', ADMIN, OTHER, 'saved'],
    ['admin, member no longer exists', ADMIN, id(99), 'not saved'],
];
for (const [name, caller, target, want] of cases) {
    const before = target === id(99) ? null : await nameOf(target);
    const got = await outcome(caller, target, { display_name: `Edited: ${name}` });
    check(`${name} -> ${want}`, got === want, got);
    if (before !== null) {
        const changed = await nameOf(target) !== before;
        check(`${name}: the row ${want === 'saved' ? 'changed' : 'did not change'}`, changed === (want === 'saved'));
    }
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
await pg.close();
process.exitCode = failed ? 1 : 0;
