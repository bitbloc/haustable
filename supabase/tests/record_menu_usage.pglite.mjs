// SQL-level tests for supabase/migrations/20261129120000_record_menu_usage.sql on PGlite
// (Postgres compiled to WebAssembly, in process). Not a vitest file on purpose: it needs
// PGlite, which is not a project dependency.
//
// Run (PGlite installed anywhere outside the repo, never added to package.json):
//   mkdir -p /tmp/pglite && npm --prefix /tmp/pglite i --no-save @electric-sql/pglite
//   PGLITE_DIR=/tmp/pglite node supabase/tests/record_menu_usage.pglite.mjs
//
// Fixtures: stock_live_deduction_base.sql (stock tables, ledger, auth stubs) + the
// reconciliation migrations, then stock_requirements_real.sql, which swaps the base fixture's
// stubbed recipe explosion for the production source (recipes, unit conversion, sets,
// options). All data here is made up.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const BASE = read('supabase/tests/fixtures/stock_live_deduction_base.sql');
const RECON_PRE = read('supabase/tests/fixtures/stock_live_deduction_recon_pre.sql');
const REAL_REQ = read('supabase/tests/fixtures/stock_requirements_real.sql');
const LIVE = read('supabase/migrations/20261128150000_stock_live_deduction.sql');
const SUMMARY = read('supabase/migrations/20261128230000_stock_live_summary.sql');
const START_FROM_NOW = read('supabase/migrations/20261129090000_stock_live_start_from_now.sql');
const MIGRATION = read('supabase/migrations/20261129120000_record_menu_usage.sql');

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

// Made-up stock items
const BEANS = '00000000-0000-4000-8000-0000000000b1'; // counted in kg, recipe in g
const WATER = '00000000-0000-4000-8000-0000000000b2'; // counted in bottles of 1500 ml
const MILK = '00000000-0000-4000-8000-0000000000b3';  // counted in g, bought in kg
const SUGAR = '00000000-0000-4000-8000-0000000000b4'; // counted in litres, recipe in ml
const CUP = '00000000-0000-4000-8000-0000000000b5';   // takeaway-only packaging
const SYRUP = '00000000-0000-4000-8000-0000000000c1'; // per-glass recipe (never stocked)
const SHOT = 10, LATTE = 11, NO_RECIPE = 12, SET = 13;

async function freshDb() {
    const pg = new PGlite();
    await pg.exec(BASE);
    await pg.exec(RECON_PRE);
    await pg.exec(LIVE);
    await pg.exec(SUMMARY);
    await pg.exec(START_FROM_NOW);
    await pg.exec(REAL_REQ);
    await pg.exec(MIGRATION);
    const db = {
        pg,
        async q(sql, params = []) { return (await pg.query(sql, params)).rows; },
        async one(sql, params = []) { return (await pg.query(sql, params)).rows[0]; },
        async val(sql, params = []) { const r = (await pg.query(sql, params)).rows[0]; return r ? Object.values(r)[0] : undefined; },
        async asStaff() { await pg.exec(`SET test.role = 'authenticated'; SET test.staff = '1'; SET test.admin = '1';`); },
        async asBackoffice() { await pg.exec(`SET test.role = 'authenticated'; SET test.staff = '1'; SET test.admin = '';`); },
        async asCustomer() { await pg.exec(`SET test.role = 'authenticated'; SET test.staff = ''; SET test.admin = '';`); },
    };
    await db.q(`INSERT INTO stock_items (id, name, category, unit, pack_unit, usage_unit, conversion_factor, pack_size, track_mode, current_quantity, item_type) VALUES
        ($1, 'Beans',  'Bar', 'kg',     'kg',     'g',  1000, 1, 'daily',  2,    'raw'),
        ($2, 'Water',  'Bar', 'bottle', 'bottle', 'ml', 1500, 1, 'daily',  10,   'raw'),
        ($3, 'Milk',   'Bar', 'g',      'kg',     'g',  1000, 1, 'weekly', 5000, 'raw'),
        ($4, 'Sugar',  'Bar', 'l',      'l',      'ml', 1000, 1, 'weekly', 3,    'raw'),
        ($5, 'Cup',    'Bar', 'pcs',    'pcs',    'pcs', 1,   1, 'weekly', 100,  'raw')`,
        [BEANS, WATER, MILK, SUGAR, CUP]);
    await db.q(`INSERT INTO stock_items (id, name, category, unit, item_type) VALUES ($1, 'Syrup', 'Bar', 'unit', 'recipe')`, [SYRUP]);
    await db.q(`INSERT INTO menu_items (id, name, category, is_available) VALUES
        (${SHOT}, 'เทสช็อต', 'กาแฟ', false), (${LATTE}, 'Latte', 'กาแฟ', true),
        (${NO_RECIPE}, 'Water glass', 'กาแฟ', true), (${SET}, 'Coffee set', 'กาแฟ', true)`);
    await db.q(`INSERT INTO recipe_ingredients (parent_menu_item_id, parent_stock_item_id, ingredient_id, quantity, order_scope) VALUES
        (${SHOT}, NULL, $1, 20, 'all'), (${SHOT}, NULL, $2, 30, 'all'), (${SHOT}, NULL, $5, 1, 'takeaway'),
        (${LATTE}, NULL, $1, 20, 'all'), (${LATTE}, NULL, $3, 150, 'all'), (${LATTE}, NULL, $6, 1, 'all'),
        (NULL, $6, $4, 10, 'all')`, [BEANS, WATER, MILK, SUGAR, CUP, SYRUP]);
    // A set has no recipe of its own: its components carry it.
    await db.q(`INSERT INTO menu_set_components (set_menu_item_id, component_menu_item_id, quantity) VALUES (${SET}, ${SHOT}, 2)`);
    await db.asStaff();
    return db;
}

const qty = (db, item) => db.val(`SELECT current_quantity::numeric FROM stock_items WHERE id = $1`, [item]).then(Number);
const txCount = (db) => db.val(`SELECT COUNT(*) FROM stock_transactions WHERE ref_type = 'menu_usage'`).then(Number);
const record = (db, menu, q, reason = 'waste', by = 'Tester', note = null) =>
    db.val(`SELECT public.record_menu_usage($1, $2, $3, $4, $5)`, [menu, q, reason, by, note]);
const linesById = (res) => Object.fromEntries((res.lines || []).map((l) => [l.stock_item_id, Number(l.quantity)]));
const dayStart = `public.stock_shop_day_start(public.stock_shop_day(now()))`;

// ---------------------------------------------------------------------------
// Tiny test runner (same shape as stock_live_deduction.pglite.mjs)
// ---------------------------------------------------------------------------

const results = [];
let current;
function check(label, cond, detail) { current.checks.push({ label, ok: !!cond, detail }); }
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
async function refused(fn, re = /back-office staff only/) {
    try { await fn(); return false; } catch (e) { return re.test(e.message); }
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

await test('1. one call deducts the recipe once, right amounts, reason, ref and note', async () => {
    const db = await freshDb();
    const r = await record(db, SHOT, 3);
    eq('success', [r.success, r.menu_item_id, r.menu_name, Number(r.quantity), r.reason], [true, SHOT, 'เทสช็อต', 3, 'waste']);
    check('ref_id <menu>:<uuid>:<qty>', new RegExp(`^${SHOT}:[0-9a-f-]{36}:3$`).test(r.ref_id), r.ref_id);
    eq('lines: 60 g beans = 0.06 kg, 90 ml water = 0.06 bottle; takeaway cup not taken', linesById(r), { [BEANS]: 0.06, [WATER]: 0.06 });
    eq('line names', r.lines.map((l) => l.name).sort(), ['Beans', 'Water']);
    close('beans balance', await qty(db, BEANS), 1.94);
    close('water balance', await qty(db, WATER), 9.94);
    close('cup untouched', await qty(db, CUP), 100);
    const rows = await db.q(`SELECT stock_item_id, transaction_type, quantity_change::numeric AS q, reason, ref_type, ref_id, note, performed_by
        FROM stock_transactions WHERE ref_type = 'menu_usage' ORDER BY stock_item_id`);
    eq('one ledger row per item', rows.map((x) => [x.stock_item_id, x.transaction_type, Number(x.q), x.reason, x.ref_id === r.ref_id, x.note, x.performed_by]),
        [[BEANS, 'out', -0.06, 'waste', true, 'เทสช็อต ×3', 'Tester'], [WATER, 'out', -0.06, 'waste', true, 'เทสช็อต ×3', 'Tester']]);
    const sum = await db.val(`SELECT SUM(quantity_change) FROM stock_transactions WHERE stock_item_id = $1`, [BEANS]);
    close('ledger sum = balance', sum, await qty(db, BEANS));
});

await test('2. every call is its own record; staff_meal; note appended; defaults', async () => {
    const db = await freshDb();
    const a = await record(db, SHOT, 1);
    const b = await record(db, SHOT, 1, 'staff_meal', 'Tester 2', 'ชิมเมล็ดใหม่');
    check('different ref_ids', a.ref_id !== b.ref_id);
    close('beans taken twice', await qty(db, BEANS), 1.96);
    eq('second: reason and note', await db.one(`SELECT reason, note, performed_by FROM stock_transactions WHERE ref_id = $1 AND stock_item_id = $2`, [b.ref_id, BEANS]),
        { reason: 'staff_meal', note: 'เทสช็อต ×1 · ชิมเมล็ดใหม่', performed_by: 'Tester 2' });
    const d = await db.val(`SELECT public.record_menu_usage(${SHOT}, 1.5)`);
    eq('defaults: waste, Staff, 1.5', [d.success, d.reason, Number(d.quantity)], [true, 'waste', 1.5]);
    check('decimal quantity in ref', d.ref_id.endsWith(':1.5'), d.ref_id);
    eq('performed_by default', await db.val(`SELECT performed_by FROM stock_transactions WHERE ref_id = $1 LIMIT 1`, [d.ref_id]), 'Staff');
    eq('blank reason -> waste', (await record(db, SHOT, 1, '  ')).reason, 'waste');
});

await test('3. unit conversion through stock_requirements_for_sale (kg/g, g/kg, recipe item, l/ml)', async () => {
    const db = await freshDb();
    const r = await record(db, LATTE, 2);
    eq('lines', linesById(r), { [BEANS]: 0.04, [MILK]: 300, [SUGAR]: 0.02 });
    const prev = await db.val(`SELECT public.menu_usage_preview(${LATTE}, 2)`);
    eq('preview = record', linesById(prev), linesById(r));
    eq('preview carries units for display', prev.lines.find((l) => l.stock_item_id === MILK).unit, 'g');
    const set = await record(db, SET, 1);
    eq('a set deducts its components (2 shots)', linesById(set), { [BEANS]: 0.04, [WATER]: 0.04 });
});

await test('4. refusals write nothing', async () => {
    const db = await freshDb();
    const before = [await qty(db, BEANS), await qty(db, WATER)];
    eq('no recipe', await record(db, NO_RECIPE, 1), { success: false, code: 'no_recipe' });
    eq('menu missing', await record(db, 999, 1), { success: false, code: 'menu_not_found' });
    for (const bad of ['adjust', 'sale', 'purchase', 'count_adjust']) {
        eq(`reason ${bad}`, await record(db, SHOT, 1, bad), { success: false, code: 'bad_reason' });
    }
    for (const q of [0, -1, 100.01, 0.001]) {
        eq(`quantity ${q}`, await record(db, SHOT, q), { success: false, code: 'bad_quantity' });
    }
    eq('quantity null', await db.val(`SELECT public.record_menu_usage(${SHOT}, NULL)`), { success: false, code: 'bad_quantity' });
    eq('preview no recipe', (await db.val(`SELECT public.menu_usage_preview(${NO_RECIPE}, 1)`)).code, 'no_recipe');
    eq('preview bad quantity', (await db.val(`SELECT public.menu_usage_preview(${SHOT}, 0)`)).code, 'bad_quantity');
    eq('preview of a real menu', (await db.val(`SELECT public.menu_usage_preview(${SHOT}, 1)`)).success, true);
    eq('nothing written by refusals or previews', await txCount(db), 0);
    eq('balances unchanged', [await qty(db, BEANS), await qty(db, WATER)], before);
    eq('100 is allowed', (await record(db, SHOT, 100)).success, true);
});

await test('5. only back-office staff; grants', async () => {
    const db = await freshDb();
    await db.asCustomer();
    check('record refused', await refused(() => record(db, SHOT, 1)));
    check('preview refused', await refused(() => db.val(`SELECT public.menu_usage_preview(${SHOT}, 1)`)));
    check('today refused', await refused(() => db.val(`SELECT public.menu_usage_today()`)));
    await db.asStaff();
    eq('nothing written', await txCount(db), 0);
    close('beans untouched', await qty(db, BEANS), 2);
    await db.asBackoffice();
    eq('back-office staff (not admin) may record', (await record(db, SHOT, 1)).success, true);
    await db.asStaff();
    const grants = await db.q(`SELECT f, r.rolname, has_function_privilege(r.rolname, f, 'EXECUTE') AS ok
        FROM unnest(ARRAY['public.record_menu_usage(bigint,numeric,text,text,text)', 'public.menu_usage_today(bigint)',
                          'public.menu_usage_preview(bigint,numeric)', 'public.menu_usage_lines(bigint,numeric)']) f,
             pg_roles r WHERE r.rolname IN ('anon', 'authenticated', 'service_role') ORDER BY 1, 2`);
    eq('grants', grants.map((g) => `${g.f.replace(/^public\.|\(.*$/g, '')}:${g.rolname}:${g.ok}`), [
        'menu_usage_lines:anon:false', 'menu_usage_lines:authenticated:false', 'menu_usage_lines:service_role:true',
        'menu_usage_preview:anon:false', 'menu_usage_preview:authenticated:true', 'menu_usage_preview:service_role:true',
        'menu_usage_today:anon:false', 'menu_usage_today:authenticated:true', 'menu_usage_today:service_role:true',
        'record_menu_usage:anon:false', 'record_menu_usage:authenticated:true', 'record_menu_usage:service_role:true',
    ]);
    eq('security definer + search_path', await db.q(`SELECT proname, prosecdef, proconfig::text AS cfg FROM pg_proc
        WHERE proname IN ('record_menu_usage', 'menu_usage_today', 'menu_usage_preview') ORDER BY 1`), [
        { proname: 'menu_usage_preview', prosecdef: true, cfg: '{search_path=public}' },
        { proname: 'menu_usage_today', prosecdef: true, cfg: '{search_path=public}' },
        { proname: 'record_menu_usage', prosecdef: true, cfg: '{search_path=public}' },
    ]);
});

await test('6. never touches sales: no shadow rows, orders or bookings', async () => {
    const db = await freshDb();
    await record(db, SHOT, 2);
    await record(db, LATTE, 1, 'staff_meal');
    eq('sale_stock_shadow empty', Number(await db.val(`SELECT COUNT(*) FROM sale_stock_shadow`)), 0);
    eq('order_items empty', Number(await db.val(`SELECT COUNT(*) FROM order_items`)), 0);
    eq('bookings empty', Number(await db.val(`SELECT COUNT(*) FROM bookings`)), 0);
    eq('no sale reasons in the ledger', Number(await db.val(`SELECT COUNT(*) FROM stock_transactions WHERE reason IN ('sale', 'sale_void') OR ref_type = 'sale_post'`)), 0);
    eq('menu left as it was', await db.one(`SELECT name, is_available FROM menu_items WHERE id = ${SHOT}`), { name: 'เทสช็อต', is_available: false });
});

await test('7. menu_usage_today: this shop day only (05:00 cut), grouped, newest first', async () => {
    const db = await freshDb();
    const yday = await record(db, SHOT, 4, 'waste', 'Early');
    await db.q(`UPDATE stock_transactions SET created_at = ${dayStart} - interval '1 minute' WHERE ref_id = $1`, [yday.ref_id]);
    const first = await record(db, SHOT, 2, 'waste', 'Opener');
    await db.q(`UPDATE stock_transactions SET created_at = ${dayStart} + interval '1 minute' WHERE ref_id = $1`, [first.ref_id]);
    const latte = await record(db, LATTE, 1, 'staff_meal', 'Closer');
    const second = await record(db, SHOT, 1, 'waste', 'Closer');
    await db.q(`UPDATE stock_transactions SET created_at = created_at + interval '1 second' WHERE ref_id = $1`, [second.ref_id]);

    const all = await db.val(`SELECT public.menu_usage_today()`);
    eq('shop day', all.shop_day, await db.val(`SELECT public.stock_shop_day(now())::text`));
    eq('all menus, newest first; 04:59 entry is yesterday', all.entries.map((e) => [e.ref_id, e.menu_item_id, Number(e.quantity), e.reason, e.performed_by, e.line_count]), [
        [second.ref_id, SHOT, 1, 'waste', 'Closer', 2],
        [latte.ref_id, LATTE, 1, 'staff_meal', 'Closer', 3],
        [first.ref_id, SHOT, 2, 'waste', 'Opener', 2],
    ]);
    const shot = await db.val(`SELECT public.menu_usage_today(${SHOT})`);
    eq('one menu', shot.entries.map((e) => [e.menu_name, Number(e.quantity)]), [['เทสช็อต', 1], ['เทสช็อต', 2]]);
    check('created_at present', shot.entries.every((e) => !Number.isNaN(Date.parse(e.created_at))));
    eq('menu with nothing today', (await db.val(`SELECT public.menu_usage_today(${NO_RECIPE})`)).entries, []);
    // A hand-made ledger row that borrows the ref_type but not the ref shape is ignored.
    await db.q(`SELECT public.post_stock_movement($1, 'delta', -0.01, 'waste', 'X', 'x', 'menu_usage', 'not-a-ref')`, [BEANS]);
    eq('malformed ref ignored', (await db.val(`SELECT public.menu_usage_today()`)).entries.length, 3);
});

await test('8. stock_daily_reconciliation shows the usage in its waste column', async () => {
    const db = await freshDb();
    await record(db, SHOT, 3);
    await record(db, SHOT, 1, 'staff_meal');
    const rows = await db.q(`SELECT stock_item_id, waste::numeric AS waste, other_out::numeric AS other_out, sales_usage::numeric AS sales
        FROM public.stock_daily_reconciliation(public.stock_shop_day(now())) WHERE stock_item_id IN ($1, $2) ORDER BY 1`, [BEANS, WATER]);
    eq('waste = 4 shots (waste + staff meal), not other-out or sales', rows.map((r) => [r.stock_item_id, Number(r.waste), Number(r.other_out), Number(r.sales)]),
        [[BEANS, 0.08, 0, 0], [WATER, 0.08, 0, 0]]);
});

await test('9. re-running the migration is harmless', async () => {
    const db = await freshDb();
    await record(db, SHOT, 1);
    await db.pg.exec(MIGRATION);
    eq('still one record', (await db.val(`SELECT public.menu_usage_today()`)).entries.length, 1);
    eq('one function each', Number(await db.val(`SELECT COUNT(*) FROM pg_proc WHERE proname IN ('record_menu_usage', 'menu_usage_today', 'menu_usage_preview', 'menu_usage_lines')`)), 4);
});

// ---------------------------------------------------------------------------

const failed = results.filter((r) => r.error || r.checks.some((c) => !c.ok));
const checks = results.reduce((n, r) => n + r.checks.length, 0);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed (${checks} checks)`);
process.exit(failed.length ? 1 : 0);
