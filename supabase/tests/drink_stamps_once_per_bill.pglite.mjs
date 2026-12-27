// SQL-level tests for supabase/migrations/20261226140000_drink_stamps_once_per_bill.sql on PGlite
// (Postgres compiled to WebAssembly, in process). Not a vitest file on purpose: it needs PGlite,
// which is not a project dependency.
//
// Run (PGlite installed anywhere outside the repo, never added to package.json):
//   mkdir -p /tmp/pglite && npm --prefix /tmp/pglite i --no-save @electric-sql/pglite
//   PGLITE_DIR=/tmp/pglite node supabase/tests/drink_stamps_once_per_bill.pglite.mjs
//
// PGlite has one connection, so two calls at the same moment are not covered here; the primary key
// of drink_stamp_log is what decides that case. All members and bills are made up.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
const OLD_STAMPS = functionFrom('supabase/migrations/20260813200000_system_wide_sql_optimization.sql', 'process_drink_stamps');
const MIGRATION = read('supabase/migrations/20261226140000_drink_stamps_once_per_bill.sql');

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
const MEMBER = id(1), OTHER = id(2), NOBODY = id(9);
const BILL = id(101), BILL_2 = id(102), NO_BILL = id(199);

async function freshDb({ stamps = 0, quota = 0, total = 0 } = {}) {
    const pg = new PGlite();
    await pg.exec(`
        CREATE ROLE anon NOLOGIN;
        CREATE ROLE authenticated NOLOGIN;
        CREATE ROLE service_role NOLOGIN;
        CREATE TABLE public.profiles (id uuid PRIMARY KEY, drink_stamp_count int, free_drink_quota int, total_drinks_purchased int);
        CREATE TABLE public.bookings (id uuid PRIMARY KEY, status text);
        CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS
            $$ SELECT COALESCE(current_setting('test.admin', true), '') = 'yes' $$;
        INSERT INTO public.profiles VALUES ('${MEMBER}', ${stamps}, ${quota}, ${total}), ('${OTHER}', NULL, NULL, NULL);
        INSERT INTO public.bookings VALUES ('${BILL}', 'completed'), ('${BILL_2}', 'completed');
    `);
    await pg.exec(OLD_STAMPS);
    await pg.exec(MIGRATION);
    const rows = async (sql, params = []) => (await pg.query(sql, params)).rows;
    return {
        pg,
        rows,
        award: async (bill, member, count, used = 0) =>
            (await rows('SELECT * FROM public.award_booking_drink_stamps($1, $2, $3, $4)', [bill, member, count, used]))[0],
        member: async (who = MEMBER) =>
            (await rows('SELECT drink_stamp_count AS stamps, free_drink_quota AS quota, total_drinks_purchased AS total FROM public.profiles WHERE id = $1', [who]))[0],
    };
}

const tests = {
    'counts a bill once, however often it is sent': async () => {
        const db = await freshDb({ stamps: 3, total: 3 });
        assert.deepEqual(await db.award(BILL, MEMBER, 2), { awarded: true, new_stamp_count: 5, new_free_quota: 0 });
        for (let i = 0; i < 3; i++) {
            assert.deepEqual(await db.award(BILL, MEMBER, 2), { awarded: false, new_stamp_count: 5, new_free_quota: 0 });
        }
        assert.deepEqual(await db.member(), { stamps: 5, quota: 0, total: 5 });
    },
    'the old function counts the same bill twice (what this replaces)': async () => {
        const db = await freshDb();
        for (let i = 0; i < 2; i++) await db.rows('SELECT * FROM public.process_drink_stamps($1, 2, 0)', [MEMBER]);
        assert.equal((await db.member()).stamps, 4);
    },
    'a repeat with other numbers or another member changes nothing': async () => {
        const db = await freshDb();
        await db.award(BILL, MEMBER, 2);
        assert.equal((await db.award(BILL, MEMBER, 9, 1)).awarded, false);
        assert.equal((await db.award(BILL, OTHER, 2)).awarded, false);
        assert.deepEqual(await db.member(), { stamps: 2, quota: 0, total: 2 });
        assert.deepEqual(await db.member(OTHER), { stamps: null, quota: null, total: null });
    },
    'different bills each count': async () => {
        const db = await freshDb();
        await db.award(BILL, MEMBER, 2);
        await db.award(BILL_2, MEMBER, 3);
        assert.equal((await db.member()).stamps, 5);
    },
    'a free cup is taken once per bill': async () => {
        const db = await freshDb({ stamps: 1, quota: 2 });
        await db.award(BILL, MEMBER, 0, 1);
        await db.award(BILL, MEMBER, 0, 1);
        assert.deepEqual(await db.member(), { stamps: 1, quota: 1, total: 0 });
    },
    'same result as the old function for one call': async () => {
        for (const [stamps, quota, count, used] of [[0, 0, 1, 0], [9, 0, 1, 0], [8, 1, 13, 1], [0, 0, 0, 1], [5, 3, 25, 0], [4, 0, -3, -1]]) {
            const a = await freshDb({ stamps, quota });
            const b = await freshDb({ stamps, quota });
            await a.award(BILL, MEMBER, count, used);
            await b.rows('SELECT * FROM public.process_drink_stamps($1, $2, $3)', [MEMBER, count, used]);
            assert.deepEqual(await a.member(), await b.member(), `stamps ${stamps}, quota ${quota}, +${count}, used ${used}`);
        }
    },
    'a voided bill closed again does not count twice': async () => {
        const db = await freshDb();
        await db.award(BILL, MEMBER, 2);
        await db.rows(`UPDATE public.bookings SET status = 'void' WHERE id = $1`, [BILL]);
        await db.rows(`UPDATE public.bookings SET status = 'completed' WHERE id = $1`, [BILL]);
        assert.equal((await db.award(BILL, MEMBER, 2)).awarded, false);
        assert.equal((await db.member()).stamps, 2);
    },
    'nothing to award does not use up the bill': async () => {
        const db = await freshDb();
        assert.equal((await db.award(BILL, MEMBER, 0, 0)).awarded, false);
        assert.equal((await db.award(BILL, MEMBER, 2)).awarded, true);
    },
    'an unknown bill or member is an error, and the bill can still be counted later': async () => {
        const db = await freshDb();
        await assert.rejects(db.award(NO_BILL, MEMBER, 1), /bill not found/);
        await assert.rejects(db.award(BILL, NOBODY, 1), /member not found/);
        assert.deepEqual(await db.rows('SELECT * FROM public.drink_stamp_log'), []);
        assert.equal((await db.award(BILL, MEMBER, 1)).awarded, true);
    },
    'the POS key may call the function but not touch the log; only admins read it': async () => {
        const db = await freshDb();
        await db.pg.exec('GRANT USAGE ON SCHEMA public TO anon, authenticated; SET ROLE anon;');
        assert.equal((await db.award(BILL, MEMBER, 1)).awarded, true);
        await assert.rejects(db.rows('SELECT * FROM public.drink_stamp_log'), /permission denied/);
        await assert.rejects(db.rows('DELETE FROM public.drink_stamp_log'), /permission denied/);
        await db.pg.exec('RESET ROLE; SET ROLE authenticated;');
        assert.equal((await db.rows('SELECT * FROM public.drink_stamp_log')).length, 0);
        await db.pg.exec(`SET test.admin = 'yes';`);
        assert.equal((await db.rows('SELECT * FROM public.drink_stamp_log')).length, 1);
        await assert.rejects(db.rows('DELETE FROM public.drink_stamp_log'), /permission denied/);
    },
    'running the file twice keeps the log': async () => {
        const db = await freshDb();
        await db.award(BILL, MEMBER, 2);
        await db.pg.exec(MIGRATION);
        assert.equal((await db.award(BILL, MEMBER, 2)).awarded, false);
    },
};

let failed = 0;
for (const [name, run] of Object.entries(tests)) {
    try {
        await run();
        console.log(`ok    ${name}`);
    } catch (err) {
        failed++;
        console.log(`FAIL  ${name}\n      ${err.message}`);
    }
}
console.log(`\n${Object.keys(tests).length - failed}/${Object.keys(tests).length} passed`);
process.exit(failed ? 1 : 0);
