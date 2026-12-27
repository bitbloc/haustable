// SQL-level tests for supabase/migrations/20261206120000_set_drink_sweetness.sql on PGlite
// (Postgres compiled to WebAssembly, in process). Not a vitest file on purpose: it needs
// PGlite, which is not a project dependency.
//
// Run (PGlite installed anywhere outside the repo, never added to package.json):
//   mkdir -p /tmp/pglite && npm --prefix /tmp/pglite i --no-save @electric-sql/pglite
//   PGLITE_DIR=/tmp/pglite node supabase/tests/set_drink_sweetness.pglite.mjs
//
// Fixtures: stock_live_deduction_base.sql (stock tables, roles) + stock_requirements_real.sql
// (the production recipe explosion as of 2026-11-29). All data here is made up; the amounts
// mirror the shape of the real sweetness recipes (a level that swaps the base, a level that
// adds syrup, a drink whose syrup exists only at some levels).

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const BASE = read('supabase/tests/fixtures/stock_live_deduction_base.sql');
const REAL_REQ = read('supabase/tests/fixtures/stock_requirements_real.sql');
const MIGRATION = read('supabase/migrations/20261206120000_set_drink_sweetness.sql');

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
// Stock items (all counted in their usage unit, so a requirement reads as the recipe amount)
const SWEET_BASE = id(1), BLACK_BASE = id(2), MILK = id(3), MIX = id(4), CREAMER = id(5),
    EVAP = id(6), SYRUP = id(7), WATER = id(8), RICE = id(9), SUGAR = id(10);
// Option groups and choices
const G_SWEET = id(100), G_PAIR = id(101), G_TEMP = id(102);
const NONE = id(110), LESS = id(111), NORMAL = id(112), EXTRA = id(113);
const P_TEA = id(120), P_JASMINE = id(121), P_AMERICANO = id(122), P_SODA = id(123), P_FIXED = id(124);
const ICED = id(130);
// Menus
const TEA = 20, JASMINE = 21, AMERICANO = 22, SODA = 23, RICE_BOWL = 31, SET = 30;

async function freshDb({ migrate = true } = {}) {
    const pg = new PGlite();
    await pg.exec(BASE);
    await pg.exec(REAL_REQ);
    // Columns and tables of production that the trimmed fixtures leave out
    await pg.exec(`
        ALTER TABLE public.option_choices ADD COLUMN group_id uuid, ADD COLUMN display_order int DEFAULT 0;
        CREATE TABLE public.menu_item_options (menu_item_id bigint, option_group_id uuid, display_order int DEFAULT 0);
    `);
    const db = {
        pg,
        async q(sql, params = []) { return (await pg.query(sql, params)).rows; },
        async val(sql, params = []) { const r = (await pg.query(sql, params)).rows[0]; return r ? Object.values(r)[0] : undefined; },
    };
    await db.q(`INSERT INTO stock_items (id, name, category, unit, pack_unit, usage_unit, conversion_factor, pack_size, item_type, is_sweetener) VALUES
        ($1, 'Sweet tea base', 'Bar', 'ml', 'ml', 'ml', 1, 1, 'raw', false),
        ($2, 'Black tea base', 'Bar', 'ml', 'ml', 'ml', 1, 1, 'raw', false),
        ($3, 'Milk',           'Bar', 'ml', 'ml', 'ml', 1, 1, 'raw', false),
        ($4, 'Milk mix',       'Bar', 'ml', 'ml', 'ml', 1, 1, 'raw', true),
        ($5, 'Creamer',        'Bar', 'g',  'g',  'g',  1, 1, 'raw', false),
        ($6, 'Evaporated milk','Bar', 'ml', 'ml', 'ml', 1, 1, 'raw', false),
        ($7, 'Syrup',          'Bar', 'ml', 'ml', 'ml', 1, 1, 'raw', true),
        ($8, 'Water',          'Bar', 'ml', 'ml', 'ml', 1, 1, 'raw', false),
        ($9, 'Rice',           'Kitchen', 'g', 'g', 'g', 1, 1, 'raw', false),
        ($10, 'Sugar',         'Kitchen', 'g', 'g', 'g', 1, 1, 'raw', true)`,
        [SWEET_BASE, BLACK_BASE, MILK, MIX, CREAMER, EVAP, SYRUP, WATER, RICE, SUGAR]);
    await db.q(`INSERT INTO menu_items (id, name, category, is_available) VALUES
        (${TEA}, 'Milk tea', 'drink', true), (${JASMINE}, 'Jasmine tea', 'drink', true),
        (${AMERICANO}, 'Americano', 'drink', true), (${SODA}, 'Red soda', 'drink', true),
        (${RICE_BOWL}, 'Rice bowl', 'food', true), (${SET}, 'Rice + drink', 'food', true)`);
    await db.q(`INSERT INTO recipe_ingredients (parent_menu_item_id, ingredient_id, quantity, order_scope) VALUES
        (${TEA}, $1, 240, 'all'),
        (${JASMINE}, $2, 20, 'all'), (${JASMINE}, $3, 200, 'all'),
        (${AMERICANO}, $3, 160, 'all'),
        (${SODA}, $3, 150, 'all'),
        (${RICE_BOWL}, $4, 200, 'all'), (${RICE_BOWL}, $5, 5, 'all')`,
        [SWEET_BASE, SYRUP, WATER, RICE, SUGAR]);
    await db.q(`INSERT INTO menu_set_components (set_menu_item_id, component_menu_item_id, quantity) VALUES (${SET}, ${RICE_BOWL}, 1)`);
    await db.q(`INSERT INTO option_choices (id, name, sweetener_factor, group_id, display_order) VALUES
        ($1, 'none', 0, $5, 0), ($2, 'less', 0.5, $5, 1), ($3, 'normal', 1, $5, 2), ($4, 'extra', 1.2, $5, 3)`,
        [NONE, LESS, NORMAL, EXTRA, G_SWEET]);
    await db.q(`INSERT INTO option_choices (id, name, group_id, display_order) VALUES
        ($1, 'tea', $6, 0), ($2, 'jasmine', $6, 1), ($3, 'americano', $6, 2), ($4, 'soda', $6, 3), ($5, 'tea, always less sweet', $6, 4),
        ($7, 'iced', $8, 0)`,
        [P_TEA, P_JASMINE, P_AMERICANO, P_SODA, P_FIXED, G_PAIR, ICED, G_TEMP]);
    await db.q(`INSERT INTO menu_item_options (menu_item_id, option_group_id) VALUES
        (${TEA}, $1), (${JASMINE}, $1), (${JASMINE}, $3), (${AMERICANO}, $1), (${SET}, $2)`,
        [G_SWEET, G_PAIR, G_TEMP]);
    // The set drink: one serving of the drink's recipe; jasmine in a set is always iced
    await db.q(`INSERT INTO option_choice_ingredients (choice_id, menu_item_id, linked_menu_item_id, quantity, linked_choice_ids) VALUES
        ($1, NULL, ${TEA}, 1, '{}'), ($2, NULL, ${JASMINE}, 1, ARRAY[$6]::uuid[]),
        ($3, NULL, ${AMERICANO}, 1, '{}'), ($4, NULL, ${SODA}, 1, '{}'),
        ($5, NULL, ${TEA}, 1, ARRAY[$7]::uuid[])`,
        [P_TEA, P_JASMINE, P_AMERICANO, P_SODA, P_FIXED, ICED, LESS]);
    // Iced adds 4 ml of syrup on every menu (a sweetener: the level's multiplier scales it)
    await db.q(`INSERT INTO option_choice_ingredients (choice_id, menu_item_id, stock_item_id, quantity) VALUES ($1, NULL, $2, 4)`, [ICED, SYRUP]);
    if (migrate) {
        await pg.exec(MIGRATION);
        await seedLevels(db);
    }
    return db;
}

// The sweetness recipes, written the way the back office (and the migration's seed) writes them
async function seedLevels(db) {
    await db.q(`INSERT INTO option_choice_ingredients (choice_id, menu_item_id, stock_item_id, quantity) VALUES
        ($1, ${TEA}, $5, -240), ($1, ${TEA}, $6, 120), ($1, ${TEA}, $7, 20), ($1, ${TEA}, $8, 60), ($1, ${TEA}, $9, 6),
        ($2, ${TEA}, $5, -240), ($2, ${TEA}, $6, 150), ($2, ${TEA}, $7, 25), ($2, ${TEA}, $10, 25), ($2, ${TEA}, $9, 6),
        ($3, ${TEA}, $11, 10),
        ($4, ${AMERICANO}, $11, 15), ($1, ${AMERICANO}, $11, 10), ($3, ${AMERICANO}, $11, 18)`,
        [LESS, NONE, EXTRA, NORMAL, SWEET_BASE, BLACK_BASE, MILK, MIX, CREAMER, EVAP, SYRUP]);
}

const opt = (...choices) => JSON.stringify(choices.map((c) => ({ choice_id: c })));
// Net requirement per stock item of one sale; items that net to zero are left out
async function needs(db, menu, qty, options) {
    const rows = await db.q(
        `SELECT stock_item_id, SUM(stock_qty)::float AS qty
         FROM public.stock_requirements_for_sale($1, $2, $3::jsonb, false) GROUP BY stock_item_id`,
        [menu, qty, options]);
    const out = {};
    for (const r of rows) if (Math.abs(Number(r.qty)) > 1e-9) out[r.stock_item_id] = Number(Number(r.qty).toFixed(6));
    return out;
}

// ---------------------------------------------------------------------------
// Tiny test runner (same shape as record_menu_usage.pglite.mjs)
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

await test('1. sales with no sweetness rule deduct exactly what they did before the migration', async () => {
    const before = await freshDb({ migrate: false });
    const after = await freshDb({ migrate: false });
    await after.pg.exec(MIGRATION); // functions replaced, no level rules written
    const cases = [
        [JASMINE, 1, opt(NORMAL)], [JASMINE, 2, opt(LESS, ICED)], [JASMINE, 1, opt(NONE, ICED)], [JASMINE, 1, opt(EXTRA)],
        [TEA, 1, opt(LESS)], [AMERICANO, 3, opt(NORMAL)], [SODA, 1, '[]'],
        [SET, 1, opt(P_TEA)], [SET, 2, opt(P_JASMINE)], [SET, 1, opt(P_JASMINE, LESS)], [SET, 1, opt(P_FIXED)], [SET, 1, null],
    ];
    for (const [menu, qty, options] of cases) {
        eq(`menu ${menu} x${qty} ${options}`, await needs(after, menu, qty, options), await needs(before, menu, qty, options));
    }
});

await test('2. a multiplier-only drink still scales its syrup, and the syrup other options add', async () => {
    const db = await freshDb();
    eq('normal', await needs(db, JASMINE, 1, opt(NORMAL)), { [SYRUP]: 20, [WATER]: 200 });
    eq('less + iced: (20 + 4) x 0.5', await needs(db, JASMINE, 1, opt(LESS, ICED)), { [SYRUP]: 12, [WATER]: 200 });
    eq('none', await needs(db, JASMINE, 1, opt(NONE, ICED)), { [WATER]: 200 });
});

await test('3. a level with its own recipe swaps the base; its amounts are not multiplied', async () => {
    const db = await freshDb();
    eq('normal = the recipe', await needs(db, TEA, 1, opt(NORMAL)), { [SWEET_BASE]: 240 });
    // Milk mix is a sweetener: 60 stays 60, not 60 x 0.5
    eq('less', await needs(db, TEA, 1, opt(LESS)), { [BLACK_BASE]: 120, [MILK]: 20, [MIX]: 60, [CREAMER]: 6 });
    eq('none', await needs(db, TEA, 1, opt(NONE)), { [BLACK_BASE]: 150, [MILK]: 25, [EVAP]: 25, [CREAMER]: 6 });
    // 10 ml of syrup, not 10 x 1.2
    eq('extra', await needs(db, TEA, 1, opt(EXTRA)), { [SWEET_BASE]: 240, [SYRUP]: 10 });
    eq('x3', await needs(db, TEA, 3, opt(LESS)), { [BLACK_BASE]: 360, [MILK]: 60, [MIX]: 180, [CREAMER]: 18 });
});

await test('4. a drink whose syrup exists only at some levels', async () => {
    const db = await freshDb();
    eq('none', await needs(db, AMERICANO, 1, opt(NONE)), { [WATER]: 160 });
    eq('less', await needs(db, AMERICANO, 1, opt(LESS)), { [WATER]: 160, [SYRUP]: 10 });
    eq('normal', await needs(db, AMERICANO, 1, opt(NORMAL)), { [WATER]: 160, [SYRUP]: 15 });
    eq('extra', await needs(db, AMERICANO, 1, opt(EXTRA)), { [WATER]: 160, [SYRUP]: 18 });
});

await test('5. on a set the level follows the drink and never touches the food', async () => {
    const db = await freshDb();
    const food = { [RICE]: 200, [SUGAR]: 5 }; // sugar is a sweetener: still 5 at every level
    eq('tea, no level (an old order)', await needs(db, SET, 1, opt(P_TEA)), { ...food, [SWEET_BASE]: 240 });
    eq('tea normal', await needs(db, SET, 1, opt(P_TEA, NORMAL)), { ...food, [SWEET_BASE]: 240 });
    eq('tea less', await needs(db, SET, 1, opt(P_TEA, LESS)), { ...food, [BLACK_BASE]: 120, [MILK]: 20, [MIX]: 60, [CREAMER]: 6 });
    eq('tea none', await needs(db, SET, 1, opt(P_TEA, NONE)), { ...food, [BLACK_BASE]: 150, [MILK]: 25, [EVAP]: 25, [CREAMER]: 6 });
    eq('tea extra', await needs(db, SET, 1, opt(P_TEA, EXTRA)), { ...food, [SWEET_BASE]: 240, [SYRUP]: 10 });
    eq('americano normal x2', await needs(db, SET, 2, opt(P_AMERICANO, NORMAL)), { [RICE]: 400, [SUGAR]: 10, [WATER]: 320, [SYRUP]: 30 });
    eq('americano less', await needs(db, SET, 1, opt(P_AMERICANO, LESS)), { ...food, [WATER]: 160, [SYRUP]: 10 });
    // jasmine in a set is always iced: (20 + 4) x 0.5
    eq('jasmine less', await needs(db, SET, 1, opt(P_JASMINE, LESS)), { ...food, [WATER]: 200, [SYRUP]: 12 });
    eq('jasmine none', await needs(db, SET, 1, opt(P_JASMINE, NONE)), { ...food, [WATER]: 200 });
    eq('soda has no sweetness: a stray level changes nothing', await needs(db, SET, 1, opt(P_SODA, LESS)), { ...food, [WATER]: 150 });
});

await test('6. a level rule written for every menu is counted once on a set', async () => {
    const db = await freshDb();
    // "extra" adds 1 g of creamer on every menu (a generic rule), on top of the tea's own rule
    await db.q(`INSERT INTO option_choice_ingredients (choice_id, menu_item_id, stock_item_id, quantity) VALUES ($1, NULL, $2, 1)`, [EXTRA, CREAMER]);
    eq('jasmine alone', await needs(db, JASMINE, 1, opt(EXTRA)), { [SYRUP]: 24, [WATER]: 200, [CREAMER]: 1 });
    eq('set + jasmine', await needs(db, SET, 1, opt(P_JASMINE, EXTRA)), { [RICE]: 200, [SUGAR]: 5, [WATER]: 200, [SYRUP]: 28.8, [CREAMER]: 1 });
    // The tea has its own rule for "extra", which replaces the generic one for the tea itself
    eq('tea alone', await needs(db, TEA, 1, opt(EXTRA)), { [SWEET_BASE]: 240, [SYRUP]: 10 });
});

await test('7. menu_choice_follow_ups: which set drinks ask for a sweetness level', async () => {
    const db = await freshDb();
    const rows = await db.q(`SELECT choice_id, for_menu_item_id, linked_menu_item_id::int AS linked, group_id, default_choice_id
                             FROM public.menu_choice_follow_ups() ORDER BY linked_menu_item_id`);
    eq('tea, jasmine, americano ask; soda (no group) and the fixed-level rule do not',
        rows.map((r) => [r.choice_id, r.linked, r.group_id]),
        [[P_TEA, TEA, G_SWEET], [P_JASMINE, JASMINE, G_SWEET], [P_AMERICANO, AMERICANO, G_SWEET]]);
    eq('no menu default yet', rows.map((r) => r.default_choice_id), [null, null, null]);

    await db.q(`UPDATE menu_items SET option_defaults = jsonb_build_object($1::text, $2::text) WHERE id = ${AMERICANO}`, [G_SWEET, NONE]);
    await db.q(`UPDATE menu_items SET option_defaults = jsonb_build_object($1::text, $2::text) WHERE id = ${TEA}`, [G_SWEET, ICED]); // not a level of this group
    const again = await db.q(`SELECT linked_menu_item_id::int AS linked, default_choice_id FROM public.menu_choice_follow_ups() ORDER BY linked_menu_item_id`);
    eq('the drink\'s own default is passed on; a stale id is not', again.map((r) => [r.linked, r.default_choice_id]),
        [[TEA, null], [JASMINE, null], [AMERICANO, NONE]]);

    // The order sheets run as anon (customer page, PIN-only POS)
    eq('anon may call it', await db.val(`SELECT has_function_privilege('anon', 'public.menu_choice_follow_ups()', 'EXECUTE')`), true);
});

await test('8. defaults: the multiplier-1 level is marked once, and re-running changes nothing', async () => {
    const db = await freshDb();
    const marked = () => db.q(`SELECT id FROM option_choices WHERE is_default ORDER BY id`);
    eq('normal is the default level', (await marked()).map((r) => r.id), [NORMAL]);
    // The owner moves the default, then the file is applied again
    await db.q(`UPDATE option_choices SET is_default = (id = $1) WHERE group_id = $2`, [LESS, G_SWEET]);
    const rulesBefore = await db.val(`SELECT COUNT(*)::int FROM option_choice_ingredients`);
    await db.pg.exec(MIGRATION);
    eq('the owner\'s default survives', (await marked()).map((r) => r.id), [LESS]);
    eq('no rule added or removed', await db.val(`SELECT COUNT(*)::int FROM option_choice_ingredients`), rulesBefore);
    eq('amounts unchanged', await needs(db, SET, 1, opt(P_TEA, LESS)),
        { [RICE]: 200, [SUGAR]: 5, [BLACK_BASE]: 120, [MILK]: 20, [MIX]: 60, [CREAMER]: 6 });
});

const failed = results.filter((r) => r.error || r.checks.some((c) => !c.ok));
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
