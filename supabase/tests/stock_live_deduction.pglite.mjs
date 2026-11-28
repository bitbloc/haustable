// SQL-level tests for supabase/migrations/20261128150000_stock_live_deduction.sql and
// 20261128230000_stock_live_summary.sql (cases 18+) and
// 20261129090000_stock_live_start_from_now.sql (cases 26+) on PGlite
// (Postgres compiled to WebAssembly, in process). Not a vitest file on purpose: it needs
// PGlite, which is not a project dependency.
//
// Run (PGlite installed anywhere outside the repo, never added to package.json):
//   mkdir -p /tmp/pglite && npm --prefix /tmp/pglite i --no-save @electric-sql/pglite
//   PGLITE_DIR=/tmp/pglite node supabase/tests/stock_live_deduction.pglite.mjs
//
// Fixture: supabase/tests/fixtures/stock_live_deduction_base.sql (production DDL and
// function source before the migration, with marked stubs for auth, cron, recipes) and
// stock_live_deduction_recon_pre.sql (the reconciliation functions before the migration,
// loaded a second time as *_pre to diff old and new output). All data here is made up.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const BASE = read('supabase/tests/fixtures/stock_live_deduction_base.sql');
const RECON_PRE = read('supabase/tests/fixtures/stock_live_deduction_recon_pre.sql');
const MIGRATION = read('supabase/migrations/20261128150000_stock_live_deduction.sql');
const SUMMARY = read('supabase/migrations/20261128230000_stock_live_summary.sql');
const CRON_JOB = read('supabase/migrations/20261128233000_stock_live_cron_job.sql');
const START_FROM_NOW = read('supabase/migrations/20261129090000_stock_live_start_from_now.sql');

async function loadPGlite() {
    for (const dir of [process.env.PGLITE_DIR, root, process.cwd()].filter(Boolean)) {
        try {
            const req = createRequire(path.join(dir, 'noop.js'));
            const main = req.resolve('@electric-sql/pglite');   // dist/index.cjs
            const mod = await import(pathToFileURL(path.join(path.dirname(main), 'index.js')).href);
            return mod.PGlite;
        } catch { /* try the next place */ }
    }
    throw new Error('PGlite not found: npm --prefix <dir> i --no-save @electric-sql/pglite, then PGLITE_DIR=<dir>');
}
const PGlite = await loadPGlite();

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (v) => (v === null || v === undefined ? null : Number(v));

// ---------------------------------------------------------------------------
// Database helpers
// ---------------------------------------------------------------------------

async function freshDb() {
    const pg = new PGlite();
    await pg.exec(BASE);
    await pg.exec(RECON_PRE);
    await pg.exec(RECON_PRE
        .replaceAll('public.stock_daily_reconciliation(', 'public.stock_daily_reconciliation_pre(')
        .replaceAll('public.stock_shadow_carryover(', 'public.stock_shadow_carryover_pre('));
    await pg.exec(MIGRATION);
    await pg.exec(SUMMARY);
    await pg.exec(START_FROM_NOW);
    const db = {
        pg,
        async q(sql, params = []) { return (await pg.query(sql, params)).rows; },
        async one(sql, params = []) { return (await pg.query(sql, params)).rows[0]; },
        async val(sql, params = []) { const r = (await pg.query(sql, params)).rows[0]; return r ? Object.values(r)[0] : undefined; },
        async asStaff() { await pg.exec(`SET test.role = 'authenticated'; SET test.staff = '1'; SET test.admin = '1';`); },
        async asCron() { await pg.exec(`SET test.role = ''; SET test.staff = ''; SET test.admin = '';`); },
        async asCustomer() { await pg.exec(`SET test.role = 'authenticated'; SET test.staff = ''; SET test.admin = '';`); },
        // Back-office staff who is not owner / admin (staff, cashier, kitchen).
        async asBackoffice() { await pg.exec(`SET test.role = 'authenticated'; SET test.staff = '1'; SET test.admin = '';`); },
        async asServiceRole() { await pg.exec(`SET test.role = 'service_role'; SET test.staff = ''; SET test.admin = '';`); },
    };
    await db.q(`INSERT INTO stock_items (id, name, category, unit, track_mode, cost_price) VALUES
        ($1, 'Item A', 'Bar', 'bottle', 'daily', 10),
        ($2, 'Item B', 'Bar', 'bottle', 'weekly', 4),
        ($3, 'Item C', 'Kitchen', 'kg', 'daily', 2)`, [A, B, C]);
    await db.q(`INSERT INTO menu_items (id, name) VALUES (1, 'Menu 1'), (2, 'Menu 2'), (3, 'Menu 3'), (4, 'Menu 4')`);
    // Menu 1: 1 A + 0.5 B. Menu 2: 2 B. Menu 3: 1 A, its option takes 0.25 A off.
    // Menu 4: 1 C, its option takes 1.5 C off (option nets below zero on its own row).
    await db.q(`INSERT INTO test_menu_usage VALUES
        (1, $1, 'recipe', 1), (1, $2, 'recipe', 0.5),
        (2, $2, 'recipe', 2),
        (3, $1, 'recipe', 1), (3, $1, 'option', -0.25),
        (4, $3, 'recipe', 1), (4, $3, 'option', -1.5)`, [A, B, C]);
    await db.asStaff();
    return db;
}

const T = {
    // A time on shop day today+offset, h hours after the 05:00 day start.
    at: (offset, h) => `(public.stock_shop_day_start(public.stock_shop_day(now()) + ${Number(offset)}) + interval '${Number(h)} hours')`,
};

async function count(db, item, qty, kind = 'spot') {
    await sleep(3);
    const r = await db.val(`SELECT public.submit_stock_count($1, $2::jsonb)`,
        [kind, JSON.stringify([{ stock_item_id: item, counted_qty: qty }])]);
    await sleep(3);
    return r;
}
async function sale(db, menu, qty, { booking = null, at = null } = {}) {
    await sleep(3);
    const id = at
        ? await db.val(`INSERT INTO order_items (menu_item_id, quantity, booking_id, created_at) VALUES ($1, $2, $3, ${at}) RETURNING id`, [menu, qty, booking])
        : await db.val(`INSERT INTO order_items (menu_item_id, quantity, booking_id) VALUES ($1, $2, $3) RETURNING id`, [menu, qty, booking]);
    await sleep(3);
    return id;
}
async function poster(db, items = null) {
    await sleep(3);
    await db.asCron();
    const r = items
        ? await db.val(`SELECT public.post_sale_stock_usage($1::uuid[])`, [items])
        : await db.val(`SELECT public.post_sale_stock_usage()`);
    await db.asStaff();
    await sleep(3);
    return r;
}
// Cases 1-25 were written for going live with a back-post from the last count: they ask for it
// explicitly. goLiveNow is the default start (from now) of 20261129090000.
async function goLive(db, items, posting = true) {
    const r = await db.val(`SELECT public.set_stock_live_deduction(p_item_ids => $1::uuid[], p_live => true, p_from_last_count => true)`, [items]);
    if (posting) await db.val(`SELECT public.set_stock_live_posting(true)`);
    return r;
}
async function goLiveNow(db, items, posting = true) {
    const r = await db.val(`SELECT public.set_stock_live_deduction(p_item_ids => $1::uuid[], p_live => true, p_from_last_count => false)`, [items]);
    if (posting) await db.val(`SELECT public.set_stock_live_posting(true)`);
    return r;
}
const qty = (db, item) => db.val(`SELECT current_quantity::numeric FROM stock_items WHERE id = $1`, [item]).then(Number);
const ledgerSum = (db, item) => db.val(`SELECT COALESCE(SUM(quantity_change), 0) FROM stock_transactions WHERE stock_item_id = $1`, [item]).then(Number);
const postRows = (db, item) => db.q(`SELECT reason, quantity_change::numeric AS q, ref_id FROM stock_transactions
    WHERE stock_item_id = $1 AND ref_type = 'sale_post' ORDER BY created_at, reason`, [item]);
const shadow = (db, item) => db.q(`SELECT id, order_item_id, source, quantity::numeric AS q, voided_at IS NOT NULL AS voided,
    ledger_state, post_batch, reverse_batch FROM sale_stock_shadow WHERE stock_item_id = $1 ORDER BY id`, [item]);

async function pastCount(db, item, counted, at, kind = 'spot') {
    await db.q(`WITH s AS (
            INSERT INTO stock_count_sessions (kind, shop_day, performed_by, line_count, created_at)
            VALUES ($3, public.stock_shop_day(${at}), 'Test', 1, ${at}) RETURNING id)
        INSERT INTO stock_count_lines (session_id, stock_item_id, system_qty, counted_qty, diff)
        SELECT s.id, si.id, si.current_quantity, $2, $2 - si.current_quantity FROM s, stock_items si WHERE si.id = $1`,
        [item, counted, kind]);
    await db.q(`INSERT INTO stock_transactions (stock_item_id, transaction_type, quantity_change, reason, performed_by, created_at)
        SELECT id, 'in', $2 - COALESCE(current_quantity, 0), 'count_adjust', 'Test', ${at} FROM stock_items WHERE id = $1`, [item, counted]);
}
async function pastPurchase(db, item, q, at) {
    await db.q(`INSERT INTO stock_transactions (stock_item_id, transaction_type, quantity_change, reason, performed_by, created_at)
        VALUES ($1, 'in', $2, 'purchase', 'Test', ${at})`, [item, q]);
}

// ---------------------------------------------------------------------------
// Tiny test runner
// ---------------------------------------------------------------------------

const results = [];
let current;
function check(label, cond, detail) {
    current.checks.push({ label, ok: !!cond, detail });
}
const stable = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));
function eq(label, actual, expected) {
    const ok = stable(actual) === stable(expected);
    check(label, ok, ok ? undefined : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function close(label, actual, expected) {
    const ok = Math.abs(Number(actual) - Number(expected)) < 1e-9;
    check(label, ok, ok ? undefined : `expected ${expected}, got ${actual}`);
}
async function test(name, fn) {
    current = { name, checks: [], error: null, skipped: null };
    try { await fn(); } catch (e) { current.error = e; }
    results.push(current);
    const bad = current.error || current.checks.some((c) => !c.ok);
    console.log(`${current.skipped ? 'SKIP' : bad ? 'FAIL' : 'PASS'}  ${name}${current.skipped ? ' (' + current.skipped + ')' : ''}`);
    for (const c of current.checks) if (!c.ok) console.log(`        x ${c.label}: ${c.detail}`);
    if (current.error) console.log(`        ! ${current.error.message}`);
}

// Compare reconciliation output of the pre-migration and the new functions.
async function reconRows(db, fn, day) {
    return db.q(`SELECT * FROM public.${fn}((public.stock_shop_day(now()) + ${day})::date) ORDER BY 1`);
}
async function diffRecon(db, days, { other = null, skip = [] } = {}) {
    const diffs = [];
    for (const d of days) {
        for (const [newFn, oldFn] of [['stock_daily_reconciliation', 'stock_daily_reconciliation_pre'],
                                      ['stock_shadow_carryover', 'stock_shadow_carryover_pre']]) {
            const a = await reconRows(db, newFn, d);
            const b = other ? await reconRows(other, newFn, d) : await reconRows(db, oldFn, d);
            const strip = (rows) => rows.map((r) => Object.fromEntries(Object.entries(r)
                .filter(([k]) => !skip.includes(k))
                .map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v === null ? null : typeof v === 'object' ? JSON.stringify(v) : String(v)])));
            const sa = JSON.stringify(strip(a)), sb = JSON.stringify(strip(b));
            if (sa !== sb) diffs.push({ day: d, fn: newFn, got: strip(a), want: strip(b) });
            if (a.length === 0 && newFn === 'stock_daily_reconciliation') diffs.push({ day: d, fn: newFn, note: 'no rows' });
        }
    }
    return diffs;
}

// The multi-day fixture used by cases 1 and 13 (all timestamps explicit, in the past).
async function buildHistory(db) {
    await pastCount(db, A, 20, T.at(-3, 5));            // D-3 10:00 spot count
    await pastCount(db, B, 10, T.at(-3, 5));
    await sale(db, 1, 2, { at: T.at(-3, 7) });           // D-3 12:00
    await pastPurchase(db, A, 12, T.at(-2, 3));         // D-2 08:00
    await pastCount(db, A, 30, T.at(-2, 4), 'opening'); // D-2 09:00 opening count
    await sale(db, 1, 3, { at: T.at(-2, 7) });           // D-2 12:00
    const voidMe = await sale(db, 3, 4, { at: T.at(-2, 8) }); // D-2 13:00
    await pastCount(db, A, 25, T.at(-2, 15), 'closing'); // D-2 20:00 closing count
    const d1 = await sale(db, 1, 1, { at: T.at(-1, 7) }); // D-1 12:00
    await db.val(`SELECT public.log_order_item_removal($1, 0, 'made_wasted', 'Test', NULL)`, [d1]);
    await db.q(`UPDATE sale_stock_shadow SET sold_at = ${T.at(-1, 8)} WHERE source = 'waste'`); // D-1 13:00
    return { voidMe, d1 };
}

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------

await test('0. migration re-runs cleanly; cron job scheduled once; nothing switched on', async () => {
    const db = await freshDb();
    await db.pg.exec(MIGRATION);
    await db.pg.exec(START_FROM_NOW);   // after a re-run of the base file, this file drops its overload again
    await db.pg.exec(START_FROM_NOW);
    // The fixture gives cron.schedule two signatures, as pg_cron has: a to_regproc() guard
    // would skip the block. The repair file re-schedules and never duplicates the job.
    await db.pg.exec(CRON_JOB);
    await db.pg.exec(CRON_JOB);
    eq('one cron job', await db.q(`SELECT jobname, schedule, command FROM cron.job`),
        [{ jobname: 'stock-sale-post', schedule: '*/5 * * * *', command: 'SELECT public.post_sale_stock_usage()' }]);
    eq('live_posting false', await db.val(`SELECT live_posting FROM stock_deduction_settings`), false);
    eq('no item live', Number(await db.val(`SELECT COUNT(*) FROM stock_items WHERE deduct_live_since IS NOT NULL`)), 0);
    eq('mode still shadow', await db.val(`SELECT mode FROM stock_deduction_settings`), 'shadow');
    await db.asCustomer();
    let denied = false;
    try { await db.val(`SELECT public.set_stock_live_posting(true)`); } catch (e) { denied = /owner\/admin/.test(e.message); }
    check('non-staff cannot flip the switch', denied);
    await db.asStaff();
});

await test('1. nothing live / switch off: poster no-op, reconciliation identical to pre-migration', async () => {
    const db = await freshDb();
    await buildHistory(db);
    await sale(db, 1, 2);                                  // today
    const before = await db.val(`SELECT COUNT(*) FROM stock_transactions`);
    eq('switch off -> disabled', await poster(db), { success: true, enabled: false });
    await db.val(`SELECT public.set_stock_live_posting(true)`);
    const r = await poster(db);
    eq('switch on, no live item -> no item touched', [r.items, r.ledger_rows, r.errors], [0, 0, 0]);
    eq('no ledger row added', await db.val(`SELECT COUNT(*) FROM stock_transactions`), before);
    eq('no shadow row settled', Number(await db.val(`SELECT COUNT(*) FROM sale_stock_shadow WHERE ledger_state IS NOT NULL`)), 0);
    const diffs = await diffRecon(db, [-3, -2, -1, 0]);
    check('recon + carryover new == pre-migration, days D-3..D', diffs.length === 0, JSON.stringify(diffs).slice(0, 1500));
    const rows = await reconRows(db, 'stock_daily_reconciliation', -2);
    check('fixture has real numbers (D-2 sales of A = 3 + 4*0.75 = 6)', rows.some((x) => x.stock_item_id === A && Number(x.sales_usage) === 6),
        JSON.stringify(rows.map((x) => [x.name, x.sales_usage])));
});

await test('2. item goes live after a count: shadow since the count posted once; ledger sum = balance', async () => {
    const db = await freshDb();
    await count(db, A, 20);
    await count(db, B, 10);
    await sale(db, 1, 2);
    const g = await goLive(db, [A]);
    eq('set_stock_live_deduction result', g.items.map((x) => x.status), ['live']);
    const r1 = await poster(db);
    eq('run 1: 1 item, 1 row posted, 1 ledger row', [r1.items, r1.rows_posted, r1.ledger_rows], [1, 1, 1]);
    eq('A ledger rows', (await postRows(db, A)).map((x) => [x.reason, Number(x.q)]), [['sale', -2]]);
    close('A balance 18', await qty(db, A), 18);
    close('A ledger sum = balance', await ledgerSum(db, A), await qty(db, A));
    close('B (not live) untouched', await qty(db, B), 10);
    eq('B shadow unsettled', (await shadow(db, B)).map((x) => x.ledger_state), [null]);
    const r2 = await poster(db);
    eq('run 2 posts nothing', [r2.items, r2.ledger_rows], [0, 0]);
    eq('still one ledger row', (await postRows(db, A)).length, 1);
    const sh = await shadow(db, A);
    eq('row posted with the ledger row batch', [sh[0].ledger_state, sh[0].post_batch], ['posted', (await postRows(db, A))[0].ref_id]);
    eq('already live on second call', (await goLive(db, [A], false)).items[0].status, 'already_live');
});

await test('3. churn: void + identical re-insert of a posted line -> no new ledger row', async () => {
    const db = await freshDb();
    await count(db, A, 20);
    const line = await sale(db, 1, 2);
    await goLive(db, [A]);
    await poster(db);
    await db.q(`UPDATE order_items SET status = 'served' WHERE id = $1`, [line]);
    await db.q(`UPDATE order_items SET channel = 'dine_in' WHERE id = $1`, [line]);
    const r = await poster(db);
    // the first update voids the posted row and re-inserts; the second voids that unsettled
    // copy (never posted) and re-inserts again: one reversal, one post, zero net
    eq('one reversal + one post, zero net', [r.rows_reversed, r.rows_posted, r.ledger_rows], [1, 1, 0]);
    eq('still one ledger row', (await postRows(db, A)).length, 1);
    close('balance unchanged 18', await qty(db, A), 18);
    eq('states', (await shadow(db, A)).map((x) => [x.voided, x.ledger_state, x.reverse_batch !== null]),
        [[true, 'reversed', true], [true, null, false], [false, 'posted', false]]);
    close('ledger sum = balance', await ledgerSum(db, A), await qty(db, A));
});

await test('4. quantity 2 -> 3 posts one net row of -1; deleting the line gives stock back', async () => {
    const db = await freshDb();
    await count(db, A, 20);
    const line = await sale(db, 1, 2);
    await goLive(db, [A]);
    await poster(db);
    await db.q(`UPDATE order_items SET quantity = 3 WHERE id = $1`, [line]);
    await poster(db);
    eq('ledger rows after edit', (await postRows(db, A)).map((x) => [x.reason, Number(x.q)]), [['sale', -2], ['sale', -1]]);
    close('balance 17', await qty(db, A), 17);
    await db.q(`DELETE FROM order_items WHERE id = $1`, [line]);
    await poster(db);
    eq('ledger rows after delete', (await postRows(db, A)).map((x) => [x.reason, Number(x.q)]), [['sale', -2], ['sale', -1], ['sale_void', 3]]);
    close('balance back to 20', await qty(db, A), 20);
    eq('every row settled', (await shadow(db, A)).map((x) => x.ledger_state), ['reversed', 'reversed']);
});

await test('5. bill voided after posting: stock back; with a count in between: no ledger movement', async () => {
    const db = await freshDb();
    await count(db, A, 20);
    const b1 = await db.val(`INSERT INTO bookings (status) VALUES ('confirmed') RETURNING id`);
    await sale(db, 1, 2, { booking: b1 });
    await goLive(db, [A]);
    await poster(db);
    await db.q(`UPDATE bookings SET status = 'void' WHERE id = $1`, [b1]);
    await poster(db);
    eq('a) void -> sale_void +2', (await postRows(db, A)).map((x) => [x.reason, Number(x.q)]), [['sale', -2], ['sale_void', 2]]);
    close('a) balance 20', await qty(db, A), 20);

    const b2 = await db.val(`INSERT INTO bookings (status) VALUES ('confirmed') RETURNING id`);
    await sale(db, 1, 4, { booking: b2 });
    await poster(db);
    close('b) after sale 16', await qty(db, A), 16);
    await count(db, A, 15);                       // count after posting
    await db.q(`UPDATE bookings SET status = 'cancelled' WHERE id = $1`, [b2]);
    const r = await poster(db);
    eq('b) reversed silently', [r.rows_reversed, r.rows_reversed_silent, r.ledger_rows], [0, 1, 0]);
    eq('b) no new poster row', (await postRows(db, A)).length, 3);
    close('b) balance stays at the count', await qty(db, A), 15);
    const last = (await shadow(db, A)).at(-1);
    eq('b) state reversed without batch', [last.ledger_state, last.reverse_batch], ['reversed', null]);
});

await test('6. late offline sale sold before the last count -> absorbed, no ledger movement', async () => {
    const db = await freshDb();
    await count(db, A, 20);
    await goLive(db, [A]);                                   // live since this count
    const t1 = await db.val(`SELECT now()`);
    await sleep(5);
    await sale(db, 1, 1);
    await poster(db);
    await count(db, A, 19);                                  // second count
    // offline order: sold between the two counts, synced only now
    await db.q(`INSERT INTO order_items (menu_item_id, quantity, created_at) VALUES (1, 2, $1::timestamptz + interval '1 millisecond')`, [t1]);
    // offline order: sold before the item went live
    await db.q(`INSERT INTO order_items (menu_item_id, quantity, created_at) VALUES (1, 5, now() - interval '3 days')`);
    const r = await poster(db);
    eq('absorbed 1, posted 0', [r.rows_absorbed, r.rows_posted, r.ledger_rows], [1, 0, 0]);
    close('balance stays at the count', await qty(db, A), 19);
    eq('states', (await shadow(db, A)).map((x) => [Number(x.q), x.ledger_state]), [[1, 'posted'], [2, 'absorbed'], [5, null]]);
});

await test('7. waste row posts as waste; cancelled removal reverses it', async () => {
    const db = await freshDb();
    await count(db, A, 20);
    const line = await sale(db, 1, 2);
    await goLive(db, [A]);
    await poster(db);
    const rem = await db.val(`SELECT public.log_order_item_removal($1, 1, 'made_wasted', 'Test', NULL)`, [line]);
    await poster(db);
    eq('waste posted', (await postRows(db, A)).map((x) => [x.reason, Number(x.q)]), [['sale', -2], ['waste', -1]]);
    close('balance 17', await qty(db, A), 17);
    await db.val(`SELECT public.cancel_order_item_removal($1)`, [rem.removal_id]);
    await poster(db);
    eq('waste reversed', (await postRows(db, A)).map((x) => [x.reason, Number(x.q)]), [['sale', -2], ['waste', -1], ['waste', 1]]);
    close('balance 18', await qty(db, A), 18);
    const recon = (await reconRows(db, 'stock_daily_reconciliation', 0)).find((x) => x.stock_item_id === A);
    close('recon: poster waste rows not in the waste column twice', recon.waste, 0);
});

await test('8. negative option quantity nets; balance may go negative', async () => {
    const db = await freshDb();
    await count(db, A, 1);
    await count(db, C, 0.5);
    await sale(db, 3, 2);      // A: recipe 2, option -0.5 -> net 1.5
    await sale(db, 4, 1);      // C: recipe 1, option -1.5 -> net -0.5
    await sale(db, 1, 1);      // A: 1 more
    await goLive(db, [A, C]);
    const r = await poster(db);
    eq('no errors', r.errors, 0);
    eq('A one net row', (await postRows(db, A)).map((x) => [x.reason, Number(x.q)]), [['sale', -2.5]]);
    close('A balance -1.5 (negative allowed)', await qty(db, A), -1.5);
    eq('C net gives stock: sale_void +0.5', (await postRows(db, C)).map((x) => [x.reason, Number(x.q)]), [['sale_void', 0.5]]);
    close('C balance 1', await qty(db, C), 1);
});

await test('9. count on a live item: system_qty includes pending sales; no double count in recon', async () => {
    const db = await freshDb();
    await count(db, A, 20, 'opening');
    await goLive(db, [A]);
    await sale(db, 1, 2);
    await poster(db);
    await sale(db, 1, 1);                                   // pending, not posted yet
    let recon = (await reconRows(db, 'stock_daily_reconciliation', 0)).find((x) => x.stock_item_id === A);
    close('before posting: expected_close 17', recon.expected_close, 17);
    await poster(db);
    recon = (await reconRows(db, 'stock_daily_reconciliation', 0)).find((x) => x.stock_item_id === A);
    close('everything posted: expected_close = ledger balance', recon.expected_close, await qty(db, A));
    close('sales_usage 3 (not 6)', recon.sales_usage, 3);
    await sale(db, 1, 1);                                   // pending at count time
    const res = await count(db, A, 15, 'closing');          // true stock 16 -> variance -1
    const line = res.lines[0];
    eq('count line system/diff', [Number(line.system_qty), Number(line.diff)], [16, -1]);
    eq('pending row posted inside the count', (await shadow(db, A)).map((x) => x.ledger_state), ['posted', 'posted', 'posted']);
    recon = (await reconRows(db, 'stock_daily_reconciliation', 0)).find((x) => x.stock_item_id === A);
    eq('recon: open 20, sales 4, expected 16, closing 15, variance -1',
        [recon.opening_qty, recon.sales_usage, recon.expected_close, recon.closing_qty, recon.variance].map(Number), [20, 4, 16, 15, -1]);
    close('balance = count', await qty(db, A), 15);
    // A later poster run must not touch the counted balance.
    const r = await poster(db);
    eq('nothing left', [r.items, r.ledger_rows], [0, 0]);
});

await test('10. switch off with live items: nothing posted; switching on settles by the anchor rule', async () => {
    const db = await freshDb();
    await count(db, A, 20);
    await goLive(db, [A], false);
    await sale(db, 1, 2);                                   // before the second count
    eq('switch off -> no-op', await poster(db), { success: true, enabled: false });
    close('balance untouched', await qty(db, A), 20);
    await count(db, A, 18);                                 // count while off: nothing posted in it
    await sale(db, 1, 3);                                   // after the second count
    await db.val(`SELECT public.set_stock_live_posting(true)`);
    const r = await poster(db);
    eq('absorbed 1 (before count), posted 1 (after)', [r.rows_absorbed, r.rows_posted], [1, 1]);
    eq('one ledger row -3', (await postRows(db, A)).map((x) => [x.reason, Number(x.q)]), [['sale', -3]]);
    close('balance 15', await qty(db, A), 15);
});

await test('11. item locked by another session is skipped in cron mode', async () => {
    current.skipped = 'PGlite has one connection; a lock held by another session cannot be set up. Reasoned in the report.';
});

await test('12. a failing item is logged and the others still post', async () => {
    const db = await freshDb();
    await count(db, A, 20);
    await count(db, B, 10);
    await sale(db, 1, 2);                                   // A -2, B -1
    await goLive(db, [A, B]);
    await db.pg.exec(`
        CREATE FUNCTION test_fail_b() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.stock_item_id = '${B}' AND NEW.ref_type = 'sale_post' THEN RAISE EXCEPTION 'forced failure'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER a_test_fail BEFORE INSERT ON stock_transactions FOR EACH ROW EXECUTE FUNCTION test_fail_b();`);
    const r = await poster(db);
    eq('1 item ok, 1 error', [r.items, r.errors], [1, 1]);
    close('A posted', await qty(db, A), 18);
    close('B untouched', await qty(db, B), 10);
    eq('B rows rolled back to unsettled', (await shadow(db, B)).map((x) => x.ledger_state), [null]);
    check('error logged', /sale post .*forced failure/.test(await db.val(`SELECT message FROM stock_deduction_errors ORDER BY id DESC LIMIT 1`)));
    await db.pg.exec(`DROP TRIGGER a_test_fail ON stock_transactions`);
    await poster(db);
    close('B posts on the next run', await qty(db, B), 9);
});

await test('13. reconciliation with live posting == shadow-only reconciliation (two databases, same history)', async () => {
    const live = await freshDb();
    const shadowOnly = await freshDb();
    const ids = {};
    for (const db of [live, shadowOnly]) Object.assign(ids, await buildHistory(db));
    // live db: A live since its D-3 count; a poster run "at D-1 20:00" (run now, then dated back)
    await live.q(`UPDATE stock_items SET deduct_live_since = ${T.at(-3, 5)} WHERE id = $1`, [A]);
    await live.val(`SELECT public.set_stock_live_posting(true)`);
    const r1 = await poster(live);
    eq('run at D-1 20:00: D-3/D-2 rows absorbed by the D-2 counts, D-1 sale + waste posted',
        [r1.rows_absorbed, r1.rows_posted, r1.ledger_rows], [4, 2, 2]);
    await live.q(`UPDATE stock_transactions SET created_at = ${T.at(-1, 15)} WHERE ref_type = 'sale_post'`);
    await live.q(`UPDATE sale_stock_shadow SET posted_at = ${T.at(-1, 15)} WHERE posted_at IS NOT NULL`);
    for (const db of [live, shadowOnly]) {
        await db.q(`DELETE FROM order_items WHERE id IN ($1, $2)`, [ids.voidMe, ids.d1]); // void an absorbed and a posted line
        await sale(db, 1, 2);                                                           // today
    }
    const r2 = await poster(live);
    eq('run now: reverse D-1 line, post today', [r2.rows_reversed, r2.rows_posted], [1, 1]);
    eq('live ledger: sale -1, waste -1 (D-1); sale -1 net now', (await postRows(live, A)).map((x) => [x.reason, Number(x.q)]),
        [['sale', -1], ['waste', -1], ['sale', -1]]);
    close('live ledger sum = balance', await ledgerSum(live, A), await qty(live, A));
    close('live balance = shadow balance - posted usage', await qty(live, A), (await qty(shadowOnly, A)) - 3);
    const diffs = await diffRecon(live, [-3, -2, -1, 0], { other: shadowOnly, skip: ['opening_source', 'raw_opening_qty', 'prior_shadow_usage'] });
    check('recon + carryover numbers equal, days D-3..D', diffs.length === 0, JSON.stringify(diffs).slice(0, 2000));
    const today = (await reconRows(live, 'stock_daily_reconciliation', 0)).find((x) => x.stock_item_id === A);
    const todayS = (await reconRows(shadowOnly, 'stock_daily_reconciliation', 0)).find((x) => x.stock_item_id === A);
    // live: shadow since the anchor (waste 1) is in the ledger already, plus 1 the ledger still
    // holds for a line voided after posting -> nothing to carry; shadow-only carries the waste.
    eq('opening source: live "ledger", shadow-only "shadow_carry"', [today.opening_source, todayS.opening_source], ['ledger', 'shadow_carry']);
    const carry = (await reconRows(live, 'stock_shadow_carryover', 0)).find((x) => x.stock_item_id === A);
    const carryS = (await reconRows(shadowOnly, 'stock_shadow_carryover', 0)).find((x) => x.stock_item_id === A);
    eq('carryover: raw - prior equal in both', Number(carry.raw_opening_qty) - Number(carry.prior_shadow_usage),
        Number(carryS.raw_opening_qty) - Number(carryS.prior_shadow_usage));
});

await test('14. purge of orders does not hand posted stock back', async () => {
    const db = await freshDb();
    await count(db, A, 20);
    await sale(db, 1, 2);
    await goLive(db, [A]);
    await poster(db);
    close('posted', await qty(db, A), 18);
    await db.val(`SELECT public.purge_system_data('orders', 'x', false)`);
    eq('rows reversed without batch', (await shadow(db, A)).map((x) => [x.voided, x.ledger_state, x.reverse_batch]), [[true, 'reversed', null]]);
    const r = await poster(db);
    eq('poster: nothing to reverse', [r.items, r.ledger_rows], [0, 0]);
    close('balance stays 18', await qty(db, A), 18);
});

await test('15. status view: pending, projected, accuracy between counts', async () => {
    const db = await freshDb();
    await pastCount(db, A, 20, T.at(-3, 5));
    await sale(db, 1, 4, { at: T.at(-2, 5) });
    await pastPurchase(db, A, 6, T.at(-2, 6));
    await pastCount(db, A, 21, T.at(-1, 5));               // actual use 20 + 6 - 21 = 5, shadow 4
    await sale(db, 1, 2);                                   // after the last count: pending 2
    const s = (await db.q(`SELECT * FROM public.stock_live_deduction_status()`)).find((x) => x.stock_item_id === A);
    eq('pending / projected / usage', [s.pending_qty, s.projected_qty, s.usage_14d].map(Number), [2, 19, 6]);
    eq('accuracy pair', [s.actual_between_counts, s.shadow_between_counts].map(Number), [5, 4]);
    eq('live flags', [s.deduct_live_since, s.live_posting], [null, false]);
    await goLive(db, [A]);
    await poster(db);
    const s2 = (await db.q(`SELECT * FROM public.stock_live_deduction_status()`)).find((x) => x.stock_item_id === A);
    eq('after going live: pending 0, balance 19', [s2.pending_qty, s2.current_quantity].map(Number), [0, 19]);
    eq('accuracy unchanged by posting', [s2.actual_between_counts, s2.shadow_between_counts].map(Number), [5, 4]);
    eq('global flag function', await db.val(`SELECT public.stock_live_posting_enabled()`), true);
});

await test('16. only owner / admin (or internal callers) may switch; status stays open to back office', async () => {
    const db = await freshDb();
    await count(db, A, 20);
    await sale(db, 1, 2);
    const refused = async (sql) => {
        try { await db.val(sql); return false; } catch (e) { return /owner\/admin/.test(e.message) ? true : e.message; }
    };
    await db.asBackoffice();
    eq('back office, not admin: set_stock_live_deduction refused', await refused(`SELECT public.set_stock_live_deduction(ARRAY['${A}']::uuid[], true)`), true);
    eq('back office, not admin: set_stock_live_posting refused', await refused(`SELECT public.set_stock_live_posting(true)`), true);
    check('back office, not admin: status still readable',
        (await db.q(`SELECT * FROM public.stock_live_deduction_status()`)).some((x) => x.stock_item_id === A));
    await db.asStaff();                                   // staff + admin
    eq('nothing changed by the refused calls', [await db.val(`SELECT deduct_live_since FROM stock_items WHERE id = $1`, [A]),
        await db.val(`SELECT live_posting FROM stock_deduction_settings`)], [null, false]);
    eq('admin: item goes live', (await db.val(`SELECT public.set_stock_live_deduction(ARRAY['${A}']::uuid[], true)`)).items[0].status, 'live');
    eq('admin: switch on', (await db.val(`SELECT public.set_stock_live_posting(true)`)).live_posting, true);
    await db.asServiceRole();
    eq('service role: switch off', (await db.val(`SELECT public.set_stock_live_posting(false)`)).live_posting, false);
    await db.asCron();
    eq('no JWT (SQL editor / cron): item back to shadow', (await db.val(`SELECT public.set_stock_live_deduction(ARRAY['${A}']::uuid[], false)`)).items[0].status, 'shadow');
    await db.asStaff();
});

await test('17. lock strength: no FOR UPDATE on stock_items in the poster / post_stock_movement / item switch', async () => {
    const db = await freshDb();
    const src = async (sig) => db.val(`SELECT prosrc FROM pg_proc WHERE oid = $1::regprocedure`, [sig]);
    for (const sig of ['public.post_sale_stock_usage(uuid[],boolean)',
                       'public.post_stock_movement(uuid,text,numeric,text,text,text,text,text,text,timestamptz)',
                       'public.set_stock_live_deduction(uuid[],boolean,boolean)']) {
        // statements that lock a stock_items row (shadow-row locks stay FOR UPDATE SKIP LOCKED)
        const stmts = (await src(sig)).replace(/--[^\n]*/g, '').split(';')
            .filter((x) => /FROM\s+public\.stock_items\b/i.test(x) && /\bFOR\s+(NO\s+KEY\s+)?UPDATE/i.test(x));
        check(`${sig}: locks stock_items`, stmts.length > 0);
        check(`${sig}: every stock_items lock is FOR NO KEY UPDATE`,
            stmts.every((x) => /FOR\s+NO\s+KEY\s+UPDATE/i.test(x)), stmts.join(' | '));
    }
    // post_stock_movement = the fixture's production source with only the lock changed.
    const block = (text) => {
        const s = text.indexOf('CREATE OR REPLACE FUNCTION public.post_stock_movement(');
        return text.slice(s, text.indexOf('$function$;', s)).split('\n')
            .filter((l) => !/^\s*--/.test(l)).join('\n');
    };
    eq('post_stock_movement: only the lock differs from production',
        block(MIGRATION), block(BASE).replace('FOR UPDATE;', 'FOR NO KEY UPDATE;'));
    check('submit_stock_count keeps its own FOR UPDATE',
        /FOR UPDATE/.test(await src('public.submit_stock_count(text,jsonb,text,text,boolean,date)')));
});

// ---------------------------------------------------------------------------
// stock_live_summary (20261128230000_stock_live_summary.sql)
// ---------------------------------------------------------------------------

const summary = (db, dayOffset = null) => (dayOffset === null
    ? db.val(`SELECT public.stock_live_summary()`)
    : db.val(`SELECT public.stock_live_summary((public.stock_shop_day(now()) + ${Number(dayOffset)})::date)`));

await test('18. summary: nothing live -> zeros and empty lists', async () => {
    const db = await freshDb();
    await count(db, A, 20);
    await sale(db, 1, 2);
    await db.pg.exec(SUMMARY);                              // re-runs cleanly
    const s = await summary(db);
    eq('day = current shop day', s.day, await db.val(`SELECT public.stock_shop_day(now())::text`));
    eq('switch and live items', [s.live_posting, s.live_items], [false, 0]);
    eq('posted', s.posted, { items: 0, value: 0, priced_items: 0, waste_items: 0, waste_value: 0, top: [] });
    eq('negative', s.negative, { count: 0, items: [] });
    eq('pending', s.pending, { rows: 0, oldest_sold_at: null, oldest_recorded_at: null });
    eq('errors', s.errors, { count: 0, last_at: null, last_message: null });
    eq('no_recipe (menu 1 has shadow rows)', s.no_recipe, { count: 0, items: [] });
    eq('counted_live', s.counted_live, { count: 0, items: [] });
    eq('last_post_at', s.last_post_at, null);
});

await test('19. summary: posted sale and void net per item; waste apart; other days empty', async () => {
    const db = await freshDb();
    await count(db, A, 20);
    await count(db, B, 10);
    await goLive(db, [A]);
    const l1 = await sale(db, 1, 3);                        // A 3, B 1.5 (B not live)
    const l2 = await sale(db, 1, 1);
    await poster(db);
    await db.q(`DELETE FROM order_items WHERE id = $1`, [l2]);
    await poster(db);                                       // sale_void +1
    await db.val(`SELECT public.log_order_item_removal($1, 2, 'made_wasted', 'Test', NULL)`, [l1]);
    await poster(db);                                       // waste -1 (the line itself is unchanged, as in case 7)
    eq('poster rows', (await postRows(db, A)).map((x) => [x.reason, Number(x.q)]),
        [['sale', -4], ['sale_void', 1], ['waste', -1]]);
    const s = await summary(db);
    eq('totals: 1 item, value 3 x 10, waste 1 item 10', [s.posted.items, Number(s.posted.value), s.posted.priced_items,
        s.posted.waste_items, Number(s.posted.waste_value)], [1, 30, 1, 1, 10]);
    eq('top: net sale usage 4 - 1', s.posted.top.map((x) => [x.name, Number(x.qty), Number(x.waste_qty), Number(x.value), x.unit]),
        [['Item A', 3, 1, 30, 'bottle']]);
    check('top carries unit fields', ['pack_unit', 'usage_unit', 'conversion_factor'].every((k) => k in s.posted.top[0]));
    check('last_post_at set', s.last_post_at !== null);
    eq('pending 0 after posting', s.pending.rows, 0);
    eq('yesterday: nothing posted', (await summary(db, -1)).posted.items, 0);
});

await test('20. summary: negative live item, worst first; non-live negative left out', async () => {
    const db = await freshDb();
    await count(db, A, 1);
    await count(db, C, 1);
    await goLive(db, [A, C]);
    await sale(db, 1, 3);                                   // A -> -2
    await sale(db, 4, 1);                                   // C: recipe 1, option -1.5 -> +0.5
    await sale(db, 2, 2);                                   // B (not live): shadow only
    await poster(db);
    await db.q(`UPDATE stock_items SET current_quantity = -5 WHERE id = $1`, [B]);
    const s = await summary(db);
    eq('one negative', s.negative.count, 1);
    eq('item', s.negative.items.map((x) => [x.stock_item_id, x.name, Number(x.qty), Number(x.value)]), [[A, 'Item A', -2, -20]]);
});

await test('21. summary: pending rows of live items after the anchor, with the oldest time', async () => {
    const db = await freshDb();
    await count(db, A, 20);
    await goLive(db, [A], false);                           // live, global switch off: nothing posts
    await sale(db, 1, 1);                                   // before the next count -> absorbed later
    await count(db, A, 19);
    const l1 = await sale(db, 1, 2);
    await sale(db, 3, 1);
    await sale(db, 2, 1);                                   // B is not live
    const s = await summary(db);
    // A rows after the count: menu 1 (recipe) + menu 3 (recipe, option) = 3
    eq('pending rows', s.pending.rows, 3);
    const sold = await db.val(`SELECT created_at FROM order_items WHERE id = $1`, [l1]);
    eq('oldest sold = first line after the count', new Date(s.pending.oldest_sold_at).getTime(), new Date(sold).getTime());
    check('oldest recorded set', s.pending.oldest_recorded_at !== null);
    await db.val(`SELECT public.set_stock_live_posting(true)`);
    await poster(db);
    eq('after a poster run: 0 pending', (await summary(db)).pending, { rows: 0, oldest_sold_at: null, oldest_recorded_at: null });
});

await test('22. summary: errors of the day, last message truncated', async () => {
    const db = await freshDb();
    await db.q(`INSERT INTO stock_deduction_errors (order_item_id, message, created_at) VALUES
        (NULL, 'old error', now() - interval '2 days'),
        (1, 'first error', now() - interval '1 second'),
        (NULL, repeat('x', 300), now())`);
    const s = await summary(db);
    eq('count today', s.errors.count, 2);
    eq('last message 200 chars', s.errors.last_message, 'x'.repeat(200));
    check('last_at set', s.errors.last_at !== null);
});

await test('23. summary: menus sold with no stock usage (custom / void lines and bills left out), top 5', async () => {
    const db = await freshDb();
    await db.q(`INSERT INTO menu_items (id, name) SELECT g, 'Menu ' || g FROM generate_series(5, 10) g`);
    await sale(db, 5, 2);
    await sale(db, 5, 1);
    for (const m of [6, 7, 8, 9]) await sale(db, m, 1);
    await sale(db, 10, 0.5);                                // smallest -> past the top 5
    await sale(db, 1, 1);                                   // has a recipe
    await db.q(`INSERT INTO order_items (menu_item_id, quantity, is_custom) VALUES (5, 9, true)`);
    await db.q(`INSERT INTO order_items (menu_item_id, quantity, status) VALUES (5, 9, 'void')`);
    const bill = await db.val(`INSERT INTO bookings (status) VALUES ('cancelled') RETURNING id`);
    await db.q(`INSERT INTO order_items (menu_item_id, quantity, booking_id) VALUES (5, 9, $1)`, [bill]);
    await sale(db, 6, 1, { at: T.at(-1, 5) });              // yesterday
    const s = await summary(db);
    eq('count', s.no_recipe.count, 6);
    eq('top 5', s.no_recipe.items.map((x) => [x.menu_item_id, x.name, Number(x.qty)]),
        [[5, 'Menu 5', 3], [6, 'Menu 6', 1], [7, 'Menu 7', 1], [8, 'Menu 8', 1], [9, 'Menu 9', 1]]);
});

await test('24. summary: counted live item with its variance; counts of other items left out', async () => {
    const db = await freshDb();
    await count(db, A, 20);
    await count(db, B, 10);
    await goLive(db, [A]);
    check('the go-live count is not a counted line', (await summary(db)).counted_live.count === 0);
    await sale(db, 1, 2);                                   // A 2 pending, B 1 (shadow)
    await count(db, A, 17);                                 // system 18 after the pre-post -> -1
    await count(db, B, 9);
    const s = await summary(db);
    eq('one counted live item', s.counted_live.count, 1);
    const l = s.counted_live.items[0];
    eq('line', [l.stock_item_id, l.name, l.kind, Number(l.system_qty), Number(l.counted_qty), Number(l.diff),
        Number(l.unit_cost), Number(l.value_diff), l.unit], [A, 'Item A', 'spot', 18, 17, -1, 10, -10, 'bottle']);
    check('counted_at set', !!l.counted_at && !('ord' in l));
});

await test('25. summary: back office and service role only', async () => {
    const db = await freshDb();
    await db.asCustomer();
    let msg = null;
    try { await summary(db); } catch (e) { msg = e.message; }
    check('customer refused', /back-office staff only/.test(msg || ''), msg);
    await db.asBackoffice();
    check('back office reads', (await summary(db)).day);
    await db.asServiceRole();
    check('service role reads', (await summary(db)).day);
    await db.asStaff();
    eq('grants', await db.q(`SELECT r.rolname, has_function_privilege(r.rolname, 'public.stock_live_summary(date)', 'EXECUTE') AS ok
        FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated', 'service_role') ORDER BY 1`),
        [{ rolname: 'anon', ok: false }, { rolname: 'authenticated', ok: true }, { rolname: 'service_role', ok: true }]);
});

// ---------------------------------------------------------------------------
// Start option (20261129090000_stock_live_start_from_now.sql)
// ---------------------------------------------------------------------------

const status = async (db, item) => (await db.q(`SELECT * FROM public.stock_live_deduction_status()`)).find((x) => x.stock_item_id === item);

await test('26. default start (from now): earlier sales stay unsettled, balance unchanged, later sale posted once', async () => {
    const db = await freshDb();
    await count(db, A, 20);
    await sale(db, 1, 2);                                   // A 2 since the count, before going live
    const s0 = await status(db, A);
    eq('not live: pending = sales since the count, projected = balance after a back-post', [s0.pending_qty, s0.projected_qty].map(Number), [2, 18]);
    const lastCount = await db.val(`SELECT MAX(created_at) FROM stock_transactions WHERE stock_item_id = $1 AND reason = 'count_adjust'`, [A]);
    await sleep(5);
    const g = await goLiveNow(db, [A]);
    eq('result: live, from_last_count false', [g.items[0].status, g.from_last_count, g.changed], ['live', false, 1]);
    const since = await db.val(`SELECT deduct_live_since FROM stock_items WHERE id = $1`, [A]);
    check('deduct_live_since is after the last count (now, not the count)', new Date(since) > new Date(lastCount));
    const s1 = await status(db, A);
    eq('live from now: nothing waiting, projected = balance', [s1.pending_qty, s1.projected_qty].map(Number), [0, 20]);
    eq('summary: no pending rows', (await summary(db)).pending.rows, 0);
    const r1 = await poster(db);
    eq('run 1 posts nothing', [r1.items, r1.rows_posted, r1.rows_absorbed, r1.ledger_rows], [0, 0, 0, 0]);
    close('balance unchanged 20', await qty(db, A), 20);
    eq('earlier row stays unsettled', (await shadow(db, A)).map((x) => x.ledger_state), [null]);
    await sale(db, 1, 1);                                   // after going live
    eq('status: 1 waiting', Number((await status(db, A)).pending_qty), 1);
    const r2 = await poster(db);
    eq('run 2: one row posted, one ledger row', [r2.items, r2.rows_posted, r2.ledger_rows], [1, 1, 1]);
    eq('A ledger rows', (await postRows(db, A)).map((x) => [x.reason, Number(x.q)]), [['sale', -1]]);
    close('balance 19', await qty(db, A), 19);
    const r3 = await poster(db);
    eq('run 3 posts nothing', [r3.items, r3.ledger_rows], [0, 0]);
    eq('states: earlier unsettled, later posted', (await shadow(db, A)).map((x) => [Number(x.q), x.ledger_state]), [[2, null], [1, 'posted']]);
    close('ledger sum = balance', await ledgerSum(db, A), await qty(db, A));
    const again = (await goLive(db, [A], false)).items[0];
    eq('already live keeps its start', [again.status, new Date(again.deduct_live_since).getTime()], ['already_live', new Date(since).getTime()]);
});

await test('27. two-argument call shape (deployed web app) and NULL mean from now', async () => {
    const db = await freshDb();
    await count(db, A, 20);
    await count(db, B, 10);
    await count(db, C, 5);
    await sale(db, 1, 2);                                   // A 2, B 1 before going live
    await sale(db, 4, 1);                                   // C net -0.5
    const named = await db.val(`SELECT public.set_stock_live_deduction(p_item_ids => $1::uuid[], p_live => true)`, [[A]]);
    const positional = await db.val(`SELECT public.set_stock_live_deduction($1::uuid[], true)`, [[B]]);
    const asNull = await db.val(`SELECT public.set_stock_live_deduction($1::uuid[], true, NULL)`, [[C]]);
    eq('from_last_count false for all three', [named.from_last_count, positional.from_last_count, asNull.from_last_count], [false, false, false]);
    eq('all live', [named, positional, asNull].map((r) => r.items[0].status), ['live', 'live', 'live']);
    await db.val(`SELECT public.set_stock_live_posting(true)`);
    const r = await poster(db);
    eq('nothing posted', [r.items, r.ledger_rows], [0, 0]);
    eq('balances unchanged', [await qty(db, A), await qty(db, B), await qty(db, C)], [20, 10, 5]);
    const off = await db.val(`SELECT public.set_stock_live_deduction($1::uuid[], false)`, [[A]]);
    eq('switching off unchanged', [off.items[0].status, off.items[0].deduct_live_since], ['shadow', null]);
    const back = await db.val(`SELECT public.set_stock_live_deduction($1::uuid[], true, true)`, [[A]]);
    eq('explicit back-post', back.from_last_count, true);
    await poster(db);
    close('back-post: A 20 - 2', await qty(db, A), 18);
    await db.q(`INSERT INTO stock_items (id, name, category, unit, item_type, prep_mode) VALUES
        ('00000000-0000-4000-8000-0000000000d1', 'Menu prep', 'Kitchen', 'g', 'prep', 'passthrough')`);
    eq('not_stocked unchanged', (await db.val(`SELECT public.set_stock_live_deduction(ARRAY['00000000-0000-4000-8000-0000000000d1']::uuid[], true)`)).items[0].status, 'not_stocked');
    eq('no items', await db.val(`SELECT public.set_stock_live_deduction(ARRAY[]::uuid[], true)`), { success: false, code: 'NO_ITEMS' });
});

await test('28. exactly one set_stock_live_deduction after the migration; guard, grants, comment', async () => {
    const db = await freshDb();
    eq('one function', await db.q(`SELECT p.oid::regprocedure::text AS sig, pg_get_function_arguments(p.oid) AS args
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'set_stock_live_deduction'`),
        [{ sig: 'set_stock_live_deduction(uuid[],boolean,boolean)', args: 'p_item_ids uuid[], p_live boolean, p_from_last_count boolean DEFAULT false' }]);
    eq('grants', await db.q(`SELECT r.rolname, has_function_privilege(r.rolname, 'public.set_stock_live_deduction(uuid[],boolean,boolean)', 'EXECUTE') AS ok
        FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated', 'service_role') ORDER BY 1`),
        [{ rolname: 'anon', ok: false }, { rolname: 'authenticated', ok: true }, { rolname: 'service_role', ok: true }]);
    check('security definer, search_path public', (await db.one(`SELECT prosecdef, proconfig::text AS cfg FROM pg_proc
        WHERE oid = 'public.set_stock_live_deduction(uuid[],boolean,boolean)'::regprocedure`)).prosecdef === true);
    check('comment set', /p_from_last_count/.test(await db.val(`SELECT obj_description('public.set_stock_live_deduction(uuid[],boolean,boolean)'::regprocedure, 'pg_proc')`) || ''));
    await db.asBackoffice();
    let denied = false;
    try { await db.val(`SELECT public.set_stock_live_deduction(ARRAY['${A}']::uuid[], true, true)`); } catch (e) { denied = /owner\/admin/.test(e.message); }
    check('back office, not admin: refused with the three-argument call', denied);
    await db.asStaff();
    eq('nothing changed', await db.val(`SELECT deduct_live_since FROM stock_items WHERE id = $1`, [A]), null);
});

await test('29. reconciliation for a from-now item == shadow-only reconciliation (two databases, same history)', async () => {
    const live = await freshDb();
    const shadowOnly = await freshDb();
    for (const db of [live, shadowOnly]) await buildHistory(db);
    // live db: A goes live "from now" at D-1 12:30, between the D-1 sale (12:00) and its waste (13:00)
    const g = await goLiveNow(live, [A]);
    eq('from now', g.from_last_count, false);
    await live.q(`UPDATE stock_items SET deduct_live_since = ${T.at(-1, 7.5)} WHERE id = $1`, [A]);
    const r1 = await poster(live);
    eq('run at D-1 20:00: only the waste after the start is posted, nothing absorbed',
        [r1.rows_posted, r1.rows_absorbed, r1.ledger_rows], [1, 0, 1]);
    await live.q(`UPDATE stock_transactions SET created_at = ${T.at(-1, 15)} WHERE ref_type = 'sale_post'`);
    await live.q(`UPDATE sale_stock_shadow SET posted_at = ${T.at(-1, 15)} WHERE posted_at IS NOT NULL`);
    for (const db of [live, shadowOnly]) await sale(db, 1, 2);   // today
    const r2 = await poster(live);
    eq('run now: today posted', [r2.rows_posted, r2.ledger_rows], [1, 1]);
    eq('live ledger: waste -1 (D-1), sale -2 (today)', (await postRows(live, A)).map((x) => [x.reason, Number(x.q)]), [['waste', -1], ['sale', -2]]);
    const unsettled = await live.val(`SELECT COUNT(*) FROM sale_stock_shadow WHERE stock_item_id = $1 AND ledger_state IS NULL AND voided_at IS NULL`, [A]);
    check('sales before the start stay unsettled', Number(unsettled) > 0, unsettled);
    close('live ledger sum = balance', await ledgerSum(live, A), await qty(live, A));
    close('live balance = shadow balance - posted usage', await qty(live, A), (await qty(shadowOnly, A)) - 3);
    const diffs = await diffRecon(live, [-3, -2, -1, 0], { other: shadowOnly, skip: ['opening_source', 'raw_opening_qty', 'prior_shadow_usage'] });
    check('recon + carryover numbers equal, days D-3..D', diffs.length === 0, JSON.stringify(diffs).slice(0, 2000));
    const carry = (await reconRows(live, 'stock_shadow_carryover', 0)).find((x) => x.stock_item_id === A);
    const carryS = (await reconRows(shadowOnly, 'stock_shadow_carryover', 0)).find((x) => x.stock_item_id === A);
    eq('carryover: raw - prior equal in both', Number(carry.raw_opening_qty) - Number(carry.prior_shadow_usage),
        Number(carryS.raw_opening_qty) - Number(carryS.prior_shadow_usage));
});

// ---------------------------------------------------------------------------

const failed = results.filter((r) => !r.skipped && (r.error || r.checks.some((c) => !c.ok)));
const skipped = results.filter((r) => r.skipped);
const checks = results.reduce((n, r) => n + r.checks.length, 0);
console.log(`\n${results.length - failed.length - skipped.length} passed, ${failed.length} failed, ${skipped.length} skipped (${checks} checks)`);
process.exit(failed.length ? 1 : 0);
