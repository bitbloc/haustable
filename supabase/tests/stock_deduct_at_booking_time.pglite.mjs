// SQL-level tests for supabase/migrations/20261211200000_stock_deduct_at_booking_time.sql and
// 20261211230000_stock_waiting_usage.sql (case 7) on PGlite (Postgres compiled to WebAssembly, in process). Not a vitest file on purpose: it needs
// PGlite, which is not a project dependency.
//
// Run (PGlite installed anywhere outside the repo, never added to package.json):
//   mkdir -p /tmp/pglite && npm --prefix /tmp/pglite i --no-save @electric-sql/pglite
//   PGLITE_DIR=/tmp/pglite node supabase/tests/stock_deduct_at_booking_time.pglite.mjs
//
// Fixture: stock_live_deduction_base.sql + the live deduction migrations, as in
// stock_live_deduction.pglite.mjs. The fixture's bookings table has no booking_time; it is
// added here the way production has it (timestamptz), with the contact columns
// stock_waiting_usage() reads. All data here is made up.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const BASE = read('supabase/tests/fixtures/stock_live_deduction_base.sql');
const RECON_PRE = read('supabase/tests/fixtures/stock_live_deduction_recon_pre.sql');
const LIVE = read('supabase/migrations/20261128150000_stock_live_deduction.sql');
const SUMMARY = read('supabase/migrations/20261128230000_stock_live_summary.sql');
const START_FROM_NOW = read('supabase/migrations/20261129090000_stock_live_start_from_now.sql');
const STATUS_ALL = read('supabase/migrations/20261129230000_stock_live_status_all_items.sql');
const MIGRATION = read('supabase/migrations/20261211200000_stock_deduct_at_booking_time.sql');
const WAITING = read('supabase/migrations/20261211230000_stock_waiting_usage.sql');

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Database helpers
// ---------------------------------------------------------------------------

// withFix = false leaves the database as production was before this migration.
async function freshDb({ withFix = true } = {}) {
    const pg = new PGlite();
    await pg.exec(BASE);
    await pg.exec(RECON_PRE);
    await pg.exec(LIVE);
    await pg.exec(SUMMARY);
    await pg.exec(START_FROM_NOW);
    await pg.exec(STATUS_ALL);
    await pg.exec(`ALTER TABLE public.bookings ADD COLUMN booking_time timestamptz, ADD COLUMN pickup_contact_name text,
            ADD COLUMN customer_name text, ADD COLUMN pax integer;
        ALTER TABLE public.order_items ADD COLUMN custom_name text;
        -- STUB: recipe tables stock_live_deduction_status() reads to say how sales reach an item.
        CREATE TABLE IF NOT EXISTS public.recipe_ingredients (parent_menu_item_id bigint, parent_stock_item_id uuid, ingredient_id uuid);
        CREATE TABLE IF NOT EXISTS public.option_choice_ingredients (stock_item_id uuid);`);
    if (withFix) { await pg.exec(MIGRATION); await pg.exec(WAITING); }
    const db = {
        pg,
        async q(sql, params = []) { return (await pg.query(sql, params)).rows; },
        async val(sql, params = []) { const r = (await pg.query(sql, params)).rows[0]; return r ? Object.values(r)[0] : undefined; },
        async asStaff() { await pg.exec(`SET test.role = 'authenticated'; SET test.staff = '1'; SET test.admin = '1';`); },
        async asCustomer() { await pg.exec(`SET test.role = 'authenticated'; SET test.staff = ''; SET test.admin = '';`); },
        async asCron() { await pg.exec(`SET test.role = ''; SET test.staff = ''; SET test.admin = '';`); },
        async applyFix() { await pg.exec(MIGRATION); },
    };
    await db.q(`INSERT INTO stock_items (id, name, category, unit, track_mode, cost_price) VALUES
        ($1, 'Item A', 'Kitchen', 'kg', 'daily', 10),
        ($2, 'Item B', 'Kitchen', 'pack', 'daily', 4)`, [A, B]);
    // Menu 1: 1 A + 0.5 B.
    await db.q(`INSERT INTO menu_items (id, name) VALUES (1, 'Menu 1')`);
    await db.q(`INSERT INTO test_menu_usage VALUES (1, $1, 'recipe', 1), (1, $2, 'recipe', 0.5)`, [A, B]);
    await db.asStaff();
    // Counted, then live from now with the poster on.
    await count(db, A, 100);
    await count(db, B, 100);
    await db.val(`SELECT public.set_stock_live_deduction(p_item_ids => $1::uuid[], p_live => true, p_from_last_count => false)`, [[A, B]]);
    await db.val(`SELECT public.set_stock_live_posting(true)`);
    return db;
}

async function count(db, item, qty, kind = 'spot') {
    await sleep(3);
    const r = await db.val(`SELECT public.submit_stock_count($1, $2::jsonb)`,
        [kind, JSON.stringify([{ stock_item_id: item, counted_qty: qty }])]);
    await sleep(3);
    return r;
}
// when: SQL expression for booking_time, e.g. "now() + interval '2 days'".
async function booking(db, when, { status = 'confirmed', type = 'pickup' } = {}) {
    return db.val(`INSERT INTO bookings (status, booking_type, booking_time) VALUES ($1, $2, ${when}) RETURNING id`, [status, type]);
}
async function line(db, bookingId, qty, menu = 1) {
    await sleep(3);
    const id = await db.val(`INSERT INTO order_items (menu_item_id, quantity, booking_id) VALUES ($1, $2, $3) RETURNING id`, [menu, qty, bookingId]);
    await sleep(3);
    return id;
}
async function reschedule(db, bookingId, when) {
    await sleep(3);
    await db.q(`UPDATE bookings SET booking_time = ${when} WHERE id = $1`, [bookingId]);
    await sleep(8);
}
async function poster(db) {
    await sleep(3);
    await db.asCron();
    const r = await db.val(`SELECT public.post_sale_stock_usage()`);
    await db.asStaff();
    await sleep(3);
    return r;
}
const qty = (db, item) => db.val(`SELECT current_quantity::numeric FROM stock_items WHERE id = $1`, [item]).then(Number);
const openRows = (db, bookingId) => db.q(`SELECT s.stock_item_id, s.quantity::numeric AS q, s.ledger_state,
        s.sold_at = b.booking_time AS at_booking, s.sold_at = oi.created_at AS at_line
    FROM sale_stock_shadow s JOIN bookings b ON b.id = s.booking_id JOIN order_items oi ON oi.id = s.order_item_id
    WHERE s.booking_id = $1 AND s.voided_at IS NULL ORDER BY s.stock_item_id, s.id`, [bookingId])
    .then((rows) => rows.map((x) => ({ ...x, q: Number(x.q) })));
const allRows = (db, bookingId) => db.val(`SELECT count(*) FROM sale_stock_shadow WHERE booking_id = $1`, [bookingId]).then(Number);
const errors = (db) => db.q(`SELECT message FROM stock_deduction_errors`);
const summary = (db) => db.val(`SELECT public.stock_live_summary()`);
const status = async (db, item) => (await db.q(`SELECT * FROM public.stock_live_deduction_status()`)).find((x) => x.stock_item_id === item);

// ---------------------------------------------------------------------------
// Tiny test harness
// ---------------------------------------------------------------------------

const results = [];
let current;
function check(label, cond, detail) {
    current.checks.push({ label, ok: !!cond, detail: cond ? undefined : detail });
}
function eq(label, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    check(label, ok, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
async function test(name, fn) {
    current = { name, checks: [], error: null };
    try { await fn(); } catch (e) { current.error = e; }
    results.push(current);
    const bad = current.error || current.checks.some((c) => !c.ok);
    console.log(`${bad ? 'FAIL' : 'PASS'}  ${name}`);
    for (const c of current.checks) if (!c.ok) console.log(`        x ${c.label}: ${c.detail}`);
    if (current.error) console.log(`        ! ${current.error.message}`);
}

// ---------------------------------------------------------------------------

await test('1. before the fix an order for another day is deducted at once; the migration puts it right', async () => {
    const db = await freshDb({ withFix: false });
    const f = await booking(db, `now() + interval '2 days'`);
    const g = await booking(db, `now() + interval '3 days'`);
    await line(db, f, 10);
    await line(db, g, 10);
    await poster(db);
    eq('the bug: both deducted two days early', [await qty(db, A), await qty(db, B)], [80, 90]);

    // g is returned by hand the way production was on 2026-12-11; f is left deducted.
    await db.q(`UPDATE sale_stock_shadow SET voided_at = now() WHERE booking_id = $1`, [g]);
    await poster(db);
    eq('g returned by hand', [await qty(db, A), await qty(db, B)], [90, 95]);

    await db.applyFix();
    for (const [name, id] of [['f', f], ['g', g]]) {
        const rows = await openRows(db, id);
        eq(`${name}: usage written again, due at the booking time, not settled`,
            rows.map((r) => [r.q, r.ledger_state, r.at_booking]), [[10, null, true], [5, null, true]]);
    }
    const r = await poster(db);
    eq('f returned by the poster, nothing posted', [r.rows_reversed, r.rows_posted], [2, 0]);
    eq('balances are whole again', [await qty(db, A), await qty(db, B)], [100, 100]);

    await db.applyFix();   // safe to re-run
    const again = await poster(db);
    eq('re-run: no ledger effect', [again.ledger_rows, await qty(db, A), await qty(db, B)], [0, 100, 100]);
    eq('re-run: still one open pair per order', [(await openRows(db, f)).length, (await openRows(db, g)).length], [2, 2]);
    eq('no errors', await errors(db), []);
});

await test('2. ordinary bills deduct as before', async () => {
    const db = await freshDb();
    const n = await booking(db, `now()`, { status: 'seated', type: 'walk_in' });
    await line(db, n, 2);
    let r = await poster(db);
    eq('posted on the next run', [r.rows_posted, await qty(db, A), await qty(db, B)], [2, 98, 99]);
    await line(db, n, 1);   // added later: booking_time is behind it
    eq('a line added later keeps its own time', (await openRows(db, n)).every((x) => x.at_line), true);
    r = await poster(db);
    eq('second line posted', [r.rows_posted, await qty(db, A)], [2, 97]);
    const noBill = await db.val(`INSERT INTO order_items (menu_item_id, quantity) VALUES (1, 1) RETURNING id`);
    r = await poster(db);
    eq('a line with no bill posts too', [r.rows_posted, await qty(db, A), noBill > 0], [2, 96, true]);
    eq('no errors', await errors(db), []);
});

await test('3. an order for later waits: poster, Telegram summary and back office agree', async () => {
    const db = await freshDb();
    const h = await booking(db, `now() + interval '5 days'`);
    await line(db, h, 4);
    const r = await poster(db);
    eq('not deducted', [r.items, r.rows_posted, await qty(db, A), await qty(db, B)], [0, 0, 100, 100]);
    eq('summary: nothing is waiting on the poster', (await summary(db)).pending.rows, 0);
    const st = await status(db, A);
    eq('status: no pending, no usage yet, never sold',
        [Number(st.pending_qty), Number(st.projected_qty), Number(st.usage_14d), st.last_sold_at], [0, 100, 0, null]);

    // An ordinary sale next to it is still reported and posted.
    const n = await booking(db, `now()`, { status: 'seated', type: 'walk_in' });
    await line(db, n, 1);
    eq('summary: the ordinary sale is waiting', (await summary(db)).pending.rows, 2);
    eq('status: only the ordinary sale is pending', Number((await status(db, A)).pending_qty), 1);
    await poster(db);
    eq('only the ordinary sale deducted', [await qty(db, A), await qty(db, B)], [99, 99.5]);
    eq('no errors', await errors(db), []);
});

await test('4. a count before the order is due does not swallow it', async () => {
    const db = await freshDb();
    const h = await booking(db, `now() + interval '5 days'`);
    await line(db, h, 4);
    await count(db, A, 100);                    // the ingredients are still on the shelf
    await sleep(20);
    await reschedule(db, h, `now() - interval '5 milliseconds'`);   // its time has come
    const r = await poster(db);
    eq('posted, not absorbed', [r.rows_posted, r.rows_absorbed], [2, 0]);
    eq('deducted when due', [await qty(db, A), await qty(db, B)], [96, 98]);
    eq('no errors', await errors(db), []);
});

await test('5. rescheduling moves the usage with the booking', async () => {
    const db = await freshDb();
    const f = await booking(db, `now() + interval '2 days'`);
    await line(db, f, 10);

    // Still waiting, moved later: the same rows follow, nothing new is written.
    const before = await allRows(db, f);
    await reschedule(db, f, `now() + interval '9 days'`);
    eq('waiting rows follow the new time', (await openRows(db, f)).map((x) => [x.q, x.at_booking]), [[10, true], [5, true]]);
    eq('no new rows', await allRows(db, f), before);
    eq('still not deducted', [(await poster(db)).rows_posted, await qty(db, A)], [0, 100]);

    // Moved to a moment ago: due now.
    await reschedule(db, f, `now() - interval '5 milliseconds'`);
    eq('due: deducted', [(await poster(db)).rows_posted, await qty(db, A), await qty(db, B)], [2, 90, 95]);

    // Moved ahead again after it was deducted: returned, and it waits for the new time.
    await reschedule(db, f, `now() + interval '1 day'`);
    const r = await poster(db);
    eq('returned to stock', [r.rows_reversed, r.rows_posted, await qty(db, A), await qty(db, B)], [2, 0, 100, 100]);
    eq('waits at the new time', (await openRows(db, f)).map((x) => [x.q, x.ledger_state, x.at_booking]), [[10, null, true], [5, null, true]]);

    // A past bill whose time is edited within the past: nothing moves.
    const n = await booking(db, `now()`, { status: 'seated', type: 'walk_in' });
    await line(db, n, 1);
    await poster(db);
    await reschedule(db, n, `now() - interval '3 hours'`);
    const idle = await poster(db);
    eq('past bill edit changes nothing', [idle.items, await qty(db, A)], [0, 99]);
    eq('no errors', await errors(db), []);
});

await test('6. a waiting order that is edited or cancelled', async () => {
    const db = await freshDb();
    const h = await booking(db, `now() + interval '5 days'`);
    const id = await line(db, h, 3);
    await db.q(`UPDATE order_items SET quantity = 4 WHERE id = $1`, [id]);
    eq('edited line keeps the booking time', (await openRows(db, h)).map((x) => [x.q, x.at_booking]), [[4, true], [2, true]]);
    eq('still not deducted', [(await poster(db)).ledger_rows, await qty(db, A)], [0, 100]);

    await db.q(`UPDATE bookings SET status = 'cancelled' WHERE id = $1`, [h]);
    eq('cancelled: no open usage', (await openRows(db, h)).length, 0);
    eq('never touched stock', [(await poster(db)).ledger_rows, await qty(db, A), await qty(db, B)], [0, 100, 100]);

    // Rescheduling a cancelled booking writes nothing.
    await reschedule(db, h, `now() - interval '5 milliseconds'`);
    eq('cancelled and rescheduled: still nothing', [(await poster(db)).ledger_rows, (await openRows(db, h)).length], [0, 0]);
    eq('no errors', await errors(db), []);
});

await test('7. stock_waiting_usage: what is waiting, per bill and per item', async () => {
    const db = await freshDb();
    const waiting = () => db.val(`SELECT public.stock_waiting_usage()`);
    let w = await waiting();
    eq('nothing waiting: empty lists', [w.bookings, w.items], [[], []]);

    const late = await booking(db, `now() + interval '5 days'`);
    const soon = await booking(db, `now() + interval '2 days'`, { type: 'dine_in' });
    await db.q(`UPDATE bookings SET pickup_contact_name = '  Khun A ', source = 'facebook', pax = 2 WHERE id = $1`, [late]);
    await db.q(`UPDATE bookings SET customer_name = 'Khun B' WHERE id = $1`, [soon]);
    await line(db, late, 4);
    await line(db, soon, 2);
    await line(db, soon, 1);
    // A menu with no recipe and a custom line: on the bill, nothing to deduct.
    await db.q(`INSERT INTO menu_items (id, name) VALUES (2, 'Menu 2')`);
    await line(db, late, 5, 2);
    await db.q(`INSERT INTO order_items (menu_item_id, quantity, booking_id, custom_name) VALUES (NULL, 1, $1, ' Special ')`, [late]);
    const n = await booking(db, `now()`, { status: 'seated', type: 'walk_in' });
    await line(db, n, 3);   // due now: not in the list, before or after it is posted

    w = await waiting();
    eq('bills soonest first, with who and what',
        w.bookings.map((b) => [b.booking_id, b.booking_type, b.source, b.customer, b.pax, b.lines.map((l) => [l.name, Number(l.qty), l.waiting])]),
        [[soon, 'dine_in', null, 'Khun B', null, [['Menu 1', 2, true], ['Menu 1', 1, true]]],
         [late, 'pickup', 'facebook', 'Khun A', 2, [['Menu 1', 4, true], ['Menu 2', 5, false], ['Special', 1, false]]]]);
    eq('items: summed over the waiting bills, with balance and live flag',
        w.items.map((i) => [i.name, Number(i.qty), i.bookings, Number(i.current_quantity), i.live, i.unit]),
        [['Item A', 7, 2, 100, true, 'kg'], ['Item B', 3.5, 2, 100, true, 'pack']]);
    eq('first due = the sooner bill', w.items.every((i) => new Date(i.first_due_at).getTime() === new Date(w.bookings[0].due_at).getTime()), true);

    await poster(db);
    w = await waiting();
    eq('after the poster: same waiting usage, balance without the walk-in',
        w.items.map((i) => [Number(i.qty), Number(i.current_quantity)]), [[7, 97], [3.5, 98.5]]);

    // An item switched back to shadow mode still shows what the recipe will take.
    await db.val(`SELECT public.set_stock_live_deduction(p_item_ids => $1::uuid[], p_live => false)`, [[B]]);
    w = await waiting();
    eq('shadow item is flagged not live', w.items.map((i) => i.live), [true, false]);

    // Due, cancelled and voided usage leave the list.
    await reschedule(db, soon, `now() - interval '5 milliseconds'`);
    await db.q(`UPDATE bookings SET status = 'cancelled' WHERE id = $1`, [late]);
    w = await waiting();
    eq('due and cancelled bills are gone', [w.bookings, w.items], [[], []]);

    await db.asCustomer();
    let refused = false;
    try { await waiting(); } catch { refused = true; }
    await db.asStaff();
    eq('customers are refused', refused, true);
    eq('no errors', await errors(db), []);
});

// ---------------------------------------------------------------------------

const failed = results.filter((r) => r.error || r.checks.some((c) => !c.ok));
const checks = results.reduce((n, r) => n + r.checks.length, 0);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed (${checks} checks)`);
process.exit(failed.length ? 1 : 0);
