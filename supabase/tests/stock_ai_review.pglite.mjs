// SQL-level tests for supabase/migrations/20261129200000_stock_ai_review.sql on PGlite
// (Postgres compiled to WebAssembly, in process). Not a vitest file on purpose: it needs
// PGlite, which is not a project dependency.
//
// Run (PGlite installed anywhere outside the repo, never added to package.json):
//   mkdir -p /tmp/pglite && npm --prefix /tmp/pglite i --no-save @electric-sql/pglite
//   PGLITE_DIR=/tmp/pglite node supabase/tests/stock_ai_review.pglite.mjs
//
// Fixtures: stock_live_deduction_base.sql + the reconciliation migrations (the production
// stock_daily_reconciliation), stock_requirements_real.sql (recipe tables, production unit
// conversion), then the few production columns / tables the context functions read that those
// fixtures do not have (app_settings, recipe_versions, store_expenses, menu price). All data
// here is made up.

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
const MIGRATION = read('supabase/migrations/20261129200000_stock_ai_review.sql');

// Production columns (2026-11-29, read-only) of the tables the context functions read,
// trimmed to what they use.
const EXTRA = `
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS price double precision;
CREATE TABLE IF NOT EXISTS public.app_settings (key text PRIMARY KEY, value text, description text, updated_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS public.recipe_versions (
    id bigserial PRIMARY KEY, parent_menu_item_id bigint, parent_stock_item_id uuid,
    rows jsonb NOT NULL DEFAULT '[]'::jsonb, total_cost numeric(14,2), saved_by text, note text,
    created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS public.store_expenses (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), expense_date date NOT NULL, title text, category text,
    vendor_name text, amount numeric, created_at timestamptz DEFAULT now());
`;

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
const BEANS = '00000000-0000-4000-8000-0000000000a1'; // counted in kg, recipe in g, priced
const MILK = '00000000-0000-4000-8000-0000000000a2';  // counted in l, recipe in ml, priced
const HERB = '00000000-0000-4000-8000-0000000000a3';  // counted in bunches, unpriced
const LIME = '00000000-0000-4000-8000-0000000000a4';  // weekly item, never counted
const JUICE = '00000000-0000-4000-8000-0000000000a5'; // base (prep), made from lime
const LATTE = 21, SALAD = 22, SODA = 23;
const DAY = '2026-11-20';

async function freshDb() {
    const pg = new PGlite();
    for (const sql of [BASE, RECON_PRE, LIVE, SUMMARY, START_FROM_NOW, REAL_REQ, EXTRA, MIGRATION]) await pg.exec(sql);
    const db = {
        pg,
        async q(sql, params = []) { return (await pg.query(sql, params)).rows; },
        async one(sql, params = []) { return (await pg.query(sql, params)).rows[0]; },
        async val(sql, params = []) { const r = (await pg.query(sql, params)).rows[0]; return r ? Object.values(r)[0] : undefined; },
    };
    await db.q(`INSERT INTO stock_items (id, name, category, unit, pack_unit, usage_unit, conversion_factor, pack_size, track_mode, current_quantity, item_type, cost_price, prep_mode, portion_yield_qty) VALUES
        ($1, 'Beans', 'Bar',     'kg',    'kg',    'g',     1000, 1, 'daily',  5,  'raw',  400, NULL, NULL),
        ($2, 'Milk',  'Bar',     'l',     'l',     'ml',    1000, 1, 'daily',  10, 'raw',  60,  NULL, NULL),
        ($3, 'Herb',  'Kitchen', 'bunch', 'bunch', 'bunch', 1,    1, 'daily',  4,  'raw',  0,   NULL, NULL),
        ($4, 'Lime',  'Bar',     'kg',    'kg',    'g',     1000, 1, 'weekly', 3,  'raw',  80,  NULL, NULL),
        ($5, 'Lime juice', 'Bar', 'ml',   'ml',    'ml',    1,    1, 'weekly', 0,  'prep', 0.2, 'stocked', 500)`,
        [BEANS, MILK, HERB, LIME, JUICE]);
    await db.q(`INSERT INTO menu_items (id, name, category, is_available, price) VALUES
        (${LATTE}, 'Latte', 'Coffee', true, 90), (${SALAD}, 'Salad', 'Food', true, 120), (${SODA}, 'Lime soda', 'Drinks', true, 70)`);
    await db.q(`INSERT INTO recipe_ingredients (parent_menu_item_id, parent_stock_item_id, ingredient_id, quantity, unit, layer_order, order_scope) VALUES
        (${LATTE}, NULL, $1, 18, 'g', 0, 'all'), (${LATTE}, NULL, $2, 150, 'ml', 1, 'all'),
        (${SALAD}, NULL, $3, 0.25, 'bunch', 0, 'all'),
        (${SODA}, NULL, $5, 30, 'ml', 0, 'all'), (${SODA}, NULL, $1, 1, 'g', 1, 'takeaway'),
        (NULL, $5, $4, 1000, 'g', 0, 'all')`, [BEANS, MILK, HERB, LIME, JUICE]);
    return db;
}

// One counted shop day: opening count, sales from shadow rows, closing count.
async function countDay(db, day, lines) {
    const start = `public.stock_shop_day_start('${day}'::date)`;
    const op = await db.val(`INSERT INTO stock_count_sessions (kind, shop_day, created_at) VALUES ('opening', $1, ${start} + interval '1 hour') RETURNING id`, [day]);
    const cl = await db.val(`INSERT INTO stock_count_sessions (kind, shop_day, created_at) VALUES ('closing', $1, ${start} + interval '19 hours') RETURNING id`, [day]);
    let oi = Math.floor(Math.random() * 1e6);
    for (const l of lines) {
        await db.q(`INSERT INTO stock_count_lines (session_id, stock_item_id, counted_qty) VALUES ($1, $2, $3)`, [op, l.item, l.open]);
        await db.q(`INSERT INTO stock_count_lines (session_id, stock_item_id, counted_qty) VALUES ($1, $2, $3)`, [cl, l.item, l.close]);
        for (const s of l.sales || []) {
            await db.q(`INSERT INTO sale_stock_shadow (order_item_id, menu_item_id, stock_item_id, source, quantity, order_quantity, sold_at)
                VALUES ($1, $2, $3, 'recipe', $4, $5, ${start} + interval '6 hours')`, [oi++, s.menu, l.item, s.used, s.dishes]);
        }
    }
}

const ctx = (db, day = DAY) => db.val(`SELECT public.stock_ai_variance_context($1::date)`, [day]);
const rctx = (db, since) => db.val(`SELECT public.stock_ai_recipe_context($1::timestamptz)`, [since]);

// ---------------------------------------------------------------------------
// Tiny test runner (same shape as the other harnesses)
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
async function refused(fn, re = /permission denied/) {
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

await test('1. cron job scheduled exactly once, also on re-run; table and functions exist', async () => {
    const db = await freshDb();
    eq('to_regproc guard would have skipped (overloaded schedule)', await db.val(`SELECT to_regproc('cron.schedule') IS NULL`), true);
    const job = () => db.q(`SELECT jobname, schedule, command FROM cron.job WHERE jobname = 'stock-ai-review'`);
    eq('one job', await job(), [{ jobname: 'stock-ai-review', schedule: '*/20 * * * *', command: "SELECT public.fn_stock_ai_review_dispatch('tick')" }]);
    await db.pg.exec(MIGRATION);
    await db.pg.exec(MIGRATION);
    eq('still one job after two re-runs', (await job()).length, 1);
    eq('other jobs untouched', (await db.q(`SELECT jobname FROM cron.job ORDER BY jobname`)).map((r) => r.jobname), ['stock-ai-review', 'stock-sale-post']);
    eq('table exists', await db.val(`SELECT to_regclass('public.stock_ai_runs') IS NOT NULL`), true);
    eq('dispatcher does nothing while Telegram is off (no vault/net needed)', await db.val(`SELECT public.fn_stock_ai_review_dispatch('tick')::text`), '');
});

await test('2. context functions: service_role only; table: back office read, nobody writes', async () => {
    const db = await freshDb();
    for (const fn of ['public.stock_ai_variance_context(date)', 'public.stock_ai_recipe_context(timestamptz)', 'public.stock_ai_calibration_context(timestamptz, integer)', 'public.fn_stock_ai_review_dispatch(text)']) {
        for (const role of ['anon', 'authenticated']) {
            eq(`${role} cannot execute ${fn}`, await db.val(`SELECT has_function_privilege('${role}', '${fn}', 'EXECUTE')`), false);
        }
    }
    eq('service_role executes variance', await db.val(`SELECT has_function_privilege('service_role', 'public.stock_ai_variance_context(date)', 'EXECUTE')`), true);
    eq('service_role executes calibration', await db.val(`SELECT has_function_privilege('service_role', 'public.stock_ai_calibration_context(timestamptz, integer)', 'EXECUTE')`), true);
    eq('service_role executes recipe', await db.val(`SELECT has_function_privilege('service_role', 'public.stock_ai_recipe_context(timestamptz)', 'EXECUTE')`), true);
    eq('SECURITY DEFINER + STABLE', await db.q(`SELECT proname, prosecdef, provolatile FROM pg_proc WHERE proname IN ('stock_ai_variance_context', 'stock_ai_recipe_context') ORDER BY proname`),
        [{ proname: 'stock_ai_recipe_context', prosecdef: true, provolatile: 's' }, { proname: 'stock_ai_variance_context', prosecdef: true, provolatile: 's' }]);

    // Supabase grants table privileges to anon/authenticated by default; simulate that, then
    // check what the migration's REVOKE and policy leave.
    await db.pg.exec(`GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
        GRANT SELECT ON public.stock_ai_runs TO anon, authenticated;
        GRANT INSERT, UPDATE, DELETE ON public.stock_ai_runs TO anon, authenticated;`);
    await db.pg.exec(MIGRATION); // re-run applies the REVOKEs again over those grants
    for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        eq(`anon ${p}`, await db.val(`SELECT has_table_privilege('anon', 'public.stock_ai_runs', '${p}')`), false);
    }
    for (const p of ['INSERT', 'UPDATE', 'DELETE']) {
        eq(`authenticated ${p}`, await db.val(`SELECT has_table_privilege('authenticated', 'public.stock_ai_runs', '${p}')`), false);
    }
    await db.q(`INSERT INTO stock_ai_runs (kind, period_key, status) VALUES ('daily_variance', '${DAY}', 'done')`);
    await db.pg.exec(`SET ROLE authenticated; SET test.staff = '';`);
    eq('signed-in non-staff sees no rows', Number(await db.val(`SELECT COUNT(*) FROM stock_ai_runs`)), 0);
    await db.pg.exec(`SET test.staff = '1';`);
    eq('back-office staff reads', Number(await db.val(`SELECT COUNT(*) FROM stock_ai_runs`)), 1);
    check('staff cannot write', await refused(() => db.q(`UPDATE stock_ai_runs SET status = 'failed'`)));
    check('authenticated cannot run the context', await refused(() => ctx(db)));
    await db.pg.exec(`RESET ROLE; SET ROLE anon;`);
    check('anon cannot run the recipe context', await refused(() => rctx(db, null)));
    await db.pg.exec(`RESET ROLE; SET ROLE service_role;`);
    eq('service_role runs it', typeof (await ctx(db)), 'object');
    await db.pg.exec(`RESET ROLE;`);
    eq('unique (kind, period)', await refused(() => db.q(`INSERT INTO stock_ai_runs (kind, period_key, status) VALUES ('daily_variance', '${DAY}', 'pending')`), /duplicate key/), true);
});

await test('3. variance context: empty when nothing counted or nothing abnormal', async () => {
    const db = await freshDb();
    let c = await ctx(db);
    eq('nothing counted', [c.counted, c.abnormal, c.items, c.exp], [0, 0, [], []]);
    await countDay(db, DAY, [
        { item: BEANS, open: 5, close: 4.99, sales: [{ menu: LATTE, used: 0, dishes: 0 }] }, // -0.2%: normal
        { item: MILK, open: 10, close: 10 },
    ]);
    c = await ctx(db);
    eq('counted but normal', [c.counted, c.abnormal, c.items], [2, 0, []]);
    eq('thresholds echoed (defaults)', c.th, { pct: 5, baht: 100 });
});

await test('4. variance context: only abnormal items, fields, history, menus, expenses, settings', async () => {
    const db = await freshDb();
    // Two days earlier: beans short 0.3 kg
    await countDay(db, '2026-11-18', [{ item: BEANS, open: 5, close: 4.4, sales: [{ menu: LATTE, used: 0.3, dishes: 16 }] }]);
    // The day: beans expected 5 - 0.36 = 4.64, counted 4.1 -> -0.54 kg = -฿216 (abnormal)
    //          milk expected 10 - 3 = 7, counted 6.95 -> -0.05 l = -฿3 (0.7%, normal)
    //          herb expected 4, counted 2 -> -2 bunches, unpriced, 50% (abnormal)
    await countDay(db, DAY, [
        { item: BEANS, open: 5, close: 4.1, sales: [{ menu: LATTE, used: 0.36, dishes: 20 }] },
        { item: MILK, open: 10, close: 6.95, sales: [{ menu: LATTE, used: 3, dishes: 20 }] },
        { item: HERB, open: 4, close: 2 },
    ]);
    await db.q(`INSERT INTO store_expenses (expense_date, title, category, amount) VALUES
        ('${DAY}', 'Coffee beans', 'Supplies', 800), ('2026-11-21', 'Vegetables', 'Supplies', 300), ('2026-11-10', 'Old', 'Supplies', 50)`);
    const txBefore = Number(await db.val(`SELECT COUNT(*) FROM stock_transactions`));
    const c = await ctx(db);
    eq('counts', [c.counted, c.abnormal, c.sent], [3, 2, 2]);
    eq('largest ฿ first, normal item left out', c.items.map((i) => [i.i, i.n]), [[1, 'Beans'], [2, 'Herb']]);
    const b = c.items[0];
    eq('beans numbers', [b.u, b.uu, Number(b.per), Number(b.op), Number(b.su), Number(b.ex), Number(b.ct), Number(b.v), Number(b.vb), Number(b.uc), b.live, b.os],
        ['kg', 'g', 1000, 5, 0.36, 4.64, 4.1, -0.54, -216, 400, false, 'count']);
    eq('beans keeps its id for the function (dropped before sending)', b.id, BEANS);
    eq('history: the earlier counted day only', b.h, [['11-18', -0.3, -120, 0.3, 0, 0]]);
    eq('menus: latte 18 g, 20 dishes, 0.36 kg today; takeaway-only line in lime soda', b.m.map((m) => m.map((x) => (typeof x === 'string' ? x : Number(x)))),
        [['Latte', 18, 'g', 20, 0.36], ['Lime soda', 1, 'g', 0, 0]]);
    const h = c.items[1];
    eq('herb: unpriced, % rule only', [Number(h.v), Number(h.vb), Number(h.uc), h.h, h.m.map((m) => m[0])], [-2, 0, 0, [], ['Salad']]);
    eq('expenses: day before to day after only', c.exp.map((e) => e[1]), ['Coffee beans', 'Vegetables']);

    // Admin thresholds apply (same keys as Stock Recon): ฿300 leaves beans (฿216) out
    await db.q(`INSERT INTO app_settings (key, value) VALUES ('stock_variance_baht', '300'), ('stock_variance_percent', ' 5 ')`);
    const c2 = await ctx(db);
    eq('baht threshold 300', [c2.th, c2.items.map((i) => i.n)], [{ pct: 5, baht: 300 }, ['Herb']]);
    await db.q(`UPDATE app_settings SET value = 'abc' WHERE key = 'stock_variance_baht'`);
    eq('bad setting falls back to the default', (await ctx(db)).th.baht, 100);

    // Live flag needs the item switch AND the global switch
    await db.q(`UPDATE stock_items SET deduct_live_since = now() WHERE id = $1`, [BEANS]);
    eq('item live but global off', (await ctx(db)).items[0].live, false);
    await db.q(`UPDATE stock_deduction_settings SET live_posting = true`);
    eq('both on', (await ctx(db)).items[0].live, true);

    eq('another day with no counts is empty', (await ctx(db, '2026-11-25')).items, []);
    eq('read only: no ledger row written by the context calls', Number(await db.val(`SELECT COUNT(*) FROM stock_transactions`)), txBefore);
});

await test('5. variance context caps at 25 items', async () => {
    const db = await freshDb();
    const ids = [];
    for (let k = 0; k < 30; k++) {
        const id = `00000000-0000-4000-8000-0000000001${String(k).padStart(2, '0')}`;
        ids.push(id);
        await db.q(`INSERT INTO stock_items (id, name, category, unit, track_mode, item_type, cost_price) VALUES ($1, $2, 'Bar', 'pcs', 'daily', 'raw', 100)`, [id, `Item ${k}`]);
    }
    await countDay(db, DAY, ids.map((item, k) => ({ item, open: 10, close: 10 - (k % 5) - 2 })));
    const c = await ctx(db);
    eq('30 abnormal, 25 sent, largest first', [c.abnormal, c.sent, c.items.length, Number(c.items[0].vb) <= Number(c.items[24].vb)], [30, 25, 25, true]);
});

await test('6. recipe context: all on first run, only saved since, empty when nothing changed', async () => {
    const db = await freshDb();
    await db.q(`INSERT INTO recipe_versions (parent_menu_item_id, total_cost, created_at) VALUES
        (${LATTE}, 15.5, now() - interval '10 days'), (${SALAD}, 9, now() - interval '1 day'), (${SALAD}, 9.5, now() - interval '2 hours')`);
    await db.q(`INSERT INTO recipe_versions (parent_stock_item_id, created_at) VALUES ($1, now() - interval '3 days')`, [JUICE]);

    const all = await rctx(db, null);
    eq('first run: every recipe', [all.menus, all.bases, all.lines, all.recipes.map((r) => [r.i, r.k, r.n])],
        [3, 1, 6, [[1, 'm', 'Latte'], [2, 'm', 'Lime soda'], [3, 'm', 'Salad'], [4, 'b', 'Lime juice']]]);
    const ing = Object.fromEntries(all.ing.map((g) => [g[1], g]));
    const latte = all.recipes[0];
    eq('menu fields', [latte.c, Number(latte.p), Number(latte.tc), latte.y], ['Coffee', 90, 15.5, undefined]);
    eq('latte lines -> ingredient indexes', latte.l.map((l) => [l[0], Number(l[1]), l[2]]), [[ing.Beans[0], 18, 'g'], [ing.Milk[0], 150, 'ml']]);
    eq('takeaway scope marked', all.recipes[1].l.map((l) => l.slice(3)), [[], ['t']]);
    eq('salad cost = latest save', Number(all.recipes[2].tc), 9.5);
    const base = all.recipes[3];
    eq('base fields', [base.c, base.p, base.y.map((x) => (typeof x === 'string' ? x : Number(x))), base.l.map((l) => [l[0], Number(l[1]), l[2]])],
        ['Bar', undefined, [500, 'ml'], [[ing.Lime[0], 1000, 'g']]]);
    eq('ingredient row: name, type, units, per, yield, cost per usage unit, base yield',
        [ing.Beans.slice(1, 5), Number(ing.Beans[5]), Number(ing.Beans[6]), Number(ing.Beans[7]), ing.Beans[8]],
        [['Beans', 'raw', 'kg', 'g'], 1000, 100, 0.4, null]);
    eq('base as ingredient carries its batch yield', ing['Lime juice'][8].map((x) => (typeof x === 'string' ? x : Number(x))), [500, 'ml']);

    const since = await rctx(db, new Date(Date.now() - 5 * 864e5).toISOString());
    eq('saved in the last 5 days: salad and the base', since.recipes.map((r) => r.n), ['Salad', 'Lime juice']);
    eq('only their ingredients listed', since.ing.map((g) => g[1]).sort(), ['Herb', 'Lime']);
    const none = await rctx(db, new Date().toISOString());
    eq('nothing changed', [none.recipes, none.ing, none.menus, none.bases, none.lines], [[], [], 0, 0, 0]);

    await db.q(`DELETE FROM menu_items WHERE id = ${SALAD}`);
    eq('deleted menu dropped', (await rctx(db, new Date(Date.now() - 5 * 864e5).toISOString())).recipes.map((r) => r.n), ['Lime juice']);
});

await test('7. calibration: actual vs recipe usage between two counts; posted, waste, thresholds, extremes', async () => {
    const db = await freshDb();
    const SUGAR = '00000000-0000-4000-8000-0000000000a6'; // cheap: gap under the baht floor
    const SYRUP = '00000000-0000-4000-8000-0000000000a7'; // per-glass base (never stocked) with beans
    const MOCHA = 24;
    await db.q(`INSERT INTO stock_items (id, name, category, unit, pack_unit, usage_unit, conversion_factor, pack_size, track_mode, item_type, cost_price) VALUES
        ($1, 'Sugar', 'Bar', 'kg', 'kg', 'g', 1000, 1, 'weekly', 'raw', 20), ($2, 'Coffee syrup', 'Bar', 'unit', 'unit', 'unit', 1, 1, 'none', 'recipe', 0)`, [SUGAR, SYRUP]);
    await db.q(`INSERT INTO menu_items (id, name, category, is_available, price) VALUES (${MOCHA}, 'Mocha', 'Coffee', true, 110)`);
    await db.q(`INSERT INTO recipe_ingredients (parent_menu_item_id, parent_stock_item_id, ingredient_id, quantity, unit, layer_order, order_scope) VALUES
        (NULL, $1, $2, 10, 'g', 0, 'all'), (${MOCHA}, NULL, $1, 1, 'unit', 0, 'all'), (${LATTE}, NULL, $3, 15, 'g', 2, 'all')`, [SYRUP, BEANS, SUGAR]);

    const ago = (d) => `now() - interval '${d} days'`;
    let oi = 1000;
    const count = (item, q, d) => db.q(`WITH s AS (INSERT INTO stock_count_sessions (kind, shop_day, created_at) VALUES ('spot', public.stock_shop_day(${ago(d)}), ${ago(d)}) RETURNING id)
        INSERT INTO stock_count_lines (session_id, stock_item_id, counted_qty) SELECT id, $1::uuid, $2::numeric FROM s`, [item, q]);
    const tx = (item, q, reason, d, ref = null) => db.q(`INSERT INTO stock_transactions (stock_item_id, transaction_type, quantity_change, reason, ref_type, created_at)
        VALUES ($1, CASE WHEN $2::numeric < 0 THEN 'out' ELSE 'in' END, $2, $3, $4, ${ago(d)})`, [item, q, reason, ref]);
    const sale = (item, menu, q, dishes, d, source = 'recipe') => db.q(`INSERT INTO sale_stock_shadow (order_item_id, menu_item_id, stock_item_id, source, quantity, order_quantity, sold_at)
        VALUES ($1, $2, $3, $4, $5, $6, ${ago(d)}) RETURNING id`, [oi++, menu, item, source, q, dishes]);

    // Beans: counted 10 and 2 days ago (and once between); real use 2.6 kg of which 0.2 kg known
    await count(BEANS, 5, 10); await count(BEANS, 4, 6); await count(BEANS, 3.3, 2);
    await tx(BEANS, 1, 'purchase', 8);
    await tx(BEANS, -0.1, 'waste', 5);
    await tx(BEANS, -0.2, 'count_adjust', 6);          // the middle count: not a movement
    await tx(BEANS, 2, 'opening', 7);                   // a starting balance: not a movement
    await tx(BEANS, -0.5, 'sale', 4, 'sale_post');      // live poster = the shadow rows below, counted once
    await sale(BEANS, LATTE, 1.0, 50, 9); await sale(BEANS, LATTE, 0.6, 30, 5);
    await sale(BEANS, MOCHA, 0.3, 30, 4);
    await sale(BEANS, SODA, 0.1, 100, 3, 'option');
    await sale(BEANS, LATTE, 0.1, 5, 3, 'waste');       // made, then thrown away
    const voided = await sale(BEANS, LATTE, 5, 1, 3);   // voided: ignored
    await db.q(`UPDATE sale_stock_shadow SET voided_at = now() WHERE id = $1`, [voided[0].id]);
    await sale(BEANS, LATTE, 9, 1, 12);                 // before the first count: ignored
    // Milk: ratio 1.05, under 15%
    await count(MILK, 20, 9); await count(MILK, 9.5, 1); await sale(MILK, LATTE, 10, 70, 5);
    // Herb: unpriced, used 4x what recipes say -> kept, flagged extreme
    await count(HERB, 10, 8); await count(HERB, 2, 1); await sale(HERB, SALAD, 2, 8, 4);
    // Lime: counts only 2 days apart -> left out
    await count(LIME, 3, 3); await count(LIME, 1, 1); await sale(LIME, SODA, 1, 10, 2);
    // Lime juice: sold but never counted -> left out
    await sale(JUICE, SODA, 300, 10, 2);
    // Sugar: ratio 1.5 but the gap is 0.5 kg x ฿20 = ฿10, under the ฿100 floor -> left out
    await count(SUGAR, 3, 9); await count(SUGAR, 1.5, 1); await sale(SUGAR, LATTE, 1, 70, 5);

    const c = await db.val(`SELECT public.stock_ai_calibration_context(now(), 14)`);
    eq('window', [c.days, Number(c.floor), c.candidates], [14, 100, 2]);
    eq('items kept: beans (฿) then herb (unpriced)', c.items.map((i) => [i.k, i.n]), [[1, 'Beans'], [2, 'Herb']]);
    const b = c.items[0];
    const num = (o, keys) => keys.map((k) => Number(o[k]));
    eq('beans: act excludes count_adjust / opening / sale_post; waste + made-and-wasted apart',
        num(b, ['c', 'q1', 'q2', 'act', 'ws', 'sm', 'po', 'sw', 'kn', 'rec', 'ratio', 'gap', 'gb', 'uc']),
        [3, 5, 3.3, 2.6, 0.1, 0, 0, 0.1, 0.2, 2, 1.2, 0.4, 160, 400]);
    eq('beans: 8 days between counts, not extreme', [Number(b.d), b.x, b.u, b.uu, Number(b.per)], [8, false, 'kg', 'g', 1000]);
    check('id kept for the function', b.id === BEANS);
    const rl = Object.fromEntries(c.rl.map((r) => [r[2], r]));
    const ln = Object.fromEntries(c.ln.map((l) => [l[0], l]));
    eq('recipes: menus first, then the base', c.rl.map((r) => [r[1], r[2]]), [['m', 'Latte'], ['m', 'Salad'], ['b', 'Coffee syrup']]);
    const menus = Object.fromEntries(b.m.map((m) => [`${m[0]}:${m[4]}`, m]));
    eq('per menu: dishes, usage, via', b.m.map((m) => [m[0], Number(m[1]), Number(m[2]), m[4]]),
        [['Latte', 80, 1.6, 'd'], ['Mocha', 30, 0.3, 'b'], ['Lime soda', 100, 0.1, 'o']]);
    const latteLine = ln[menus['Latte:d'][3]];
    eq('latte line: its own recipe line, 18 g', [latteLine[1] === rl.Latte[0], latteLine[2], Number(latteLine[3]), latteLine[4]], [true, 1, 18, 'g']);
    const mochaLine = ln[menus['Mocha:b'][3]];
    eq('mocha line: the base line, 10 g per batch', [mochaLine[1] === rl['Coffee syrup'][0], Number(mochaLine[3]), mochaLine[4]], [true, 10, 'g']);
    eq('option usage has no line', menus['Lime soda:o'][3], null);
    eq('only lines that carry kept items (latte milk / sugar lines left out)', c.ln.map((l) => [l[2], Number(l[3])]).sort(), [[1, 10], [1, 18], [2, 0.25]]);
    const h = c.items[1];
    eq('herb: ratio 4, extreme, unpriced', [Number(h.ratio), h.x, Number(h.gb), Number(h.uc)], [4, true, 0, 0]);

    // Floor follows the Stock Recon baht setting
    await db.q(`INSERT INTO app_settings (key, value) VALUES ('stock_variance_baht', '200')`);
    eq('baht floor 200 drops beans (฿160)', (await db.val(`SELECT public.stock_ai_calibration_context(now(), 14)`)).items.map((i) => i.n), ['Herb']);
    // A shorter window that holds no two counts 3 days apart -> nothing
    eq('window without two counts 3 days apart', (await db.val(`SELECT public.stock_ai_calibration_context(now(), 3)`)).items, []);
});

await test('8. calibration: empty when nothing was counted', async () => {
    const db = await freshDb();
    const c = await db.val(`SELECT public.stock_ai_calibration_context(now(), 14)`);
    eq('empty', [c.items, c.rl, c.ln, c.candidates], [[], [], [], 0]);
    eq('defaults', (await db.val(`SELECT public.stock_ai_calibration_context()`)).days, 14);
});

// ---------------------------------------------------------------------------

const failed = results.filter((r) => r.error || r.checks.some((c) => !c.ok));
const checks = results.reduce((n, r) => n + r.checks.length, 0);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed (${checks} checks)`);
process.exit(failed.length ? 1 : 0);
