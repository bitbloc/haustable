// SQL-level check that a LINE MAN line deducts exactly what a pick-up (take-away) line deducts:
// same recipe lines, the 'takeaway'-scoped packaging included, the 'dine_in'-scoped ones left out.
// Runs the real function source on PGlite (Postgres in WebAssembly, in process):
//   - is_takeaway_sale            from supabase/tests/fixtures/stock_live_deduction_base.sql (production source)
//   - stock_requirements_for_*    from supabase/migrations/20261127120000_menu_set_components.sql
//   - fn_order_items_enrich_snapshots (channel snapshot) from 20261124110000_cost_at_sale_from_recipe.sql
// Only the tables those functions read are created here, with made-up data, plus one marked stub
// (stock_recipe_requirements: a stock item resolves to itself). Not a vitest file: PGlite is not a
// project dependency.
//
// Run (PGlite installed anywhere outside the repo, never added to package.json):
//   mkdir -p /tmp/pglite && npm --prefix /tmp/pglite i --no-save @electric-sql/pglite
//   PGLITE_DIR=/tmp/pglite node supabase/tests/lineman_stock_parity.pglite.mjs

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const between = (text, start, end) => {
    const i = text.indexOf(start);
    if (i < 0) throw new Error(`not found: ${start}`);
    const j = text.indexOf(end, i);
    if (j < 0) throw new Error(`end not found after: ${start}`);
    return text.slice(i, j + end.length);
};

const BASE = read('supabase/tests/fixtures/stock_live_deduction_base.sql');
const SETS = read('supabase/migrations/20261127120000_menu_set_components.sql');
const COST = read('supabase/migrations/20261124110000_cost_at_sale_from_recipe.sql');

const IS_TAKEAWAY = between(BASE, 'CREATE OR REPLACE FUNCTION public.is_takeaway_sale(', '$function$;');
const REQUIREMENTS = between(SETS, 'CREATE OR REPLACE FUNCTION public.option_sweetener_factor(', "-- 4. Save the components of one set")
    .replace(/^REVOKE .*$/gm, '').replace(/^GRANT .*$/gm, '').replace(/^-- -+\s*$/gm, '');
const ENRICH = between(COST, 'CREATE OR REPLACE FUNCTION public.fn_order_items_enrich_snapshots()', '$function$;');

async function loadPGlite() {
    for (const dir of [process.env.PGLITE_DIR, root, process.cwd()].filter(Boolean)) {
        try {
            const req = createRequire(path.join(dir, 'noop.js'));
            const main = req.resolve('@electric-sql/pglite');
            const mod = await import(pathToFileURL(path.join(path.dirname(main), 'index.js')).href);
            return mod.PGlite;
        } catch { /* next */ }
    }
    throw new Error('PGlite not found: npm --prefix <dir> i --no-save @electric-sql/pglite, then PGLITE_DIR=<dir>');
}
const PGlite = await loadPGlite();

const SCHEMA = `
CREATE TABLE public.bookings (id uuid PRIMARY KEY, status text, booking_type text, order_type text,
    source text, staff_remark text, table_id uuid);
CREATE TABLE public.menu_categories (id uuid PRIMARY KEY, name text);
CREATE TABLE public.menu_items (id bigint PRIMARY KEY, name text, fixed_cost numeric, category_id uuid);
CREATE TABLE public.order_items (id bigserial PRIMARY KEY, booking_id uuid, menu_item_id bigint,
    quantity numeric DEFAULT 1, selected_options jsonb, channel text, cost_at_sale numeric,
    category_snapshot text, is_custom boolean DEFAULT false, status text, price_at_time numeric);
CREATE TABLE public.stock_items (id uuid PRIMARY KEY, name text, is_sweetener boolean DEFAULT false);
CREATE TABLE public.recipe_ingredients (parent_menu_item_id bigint, ingredient_id uuid, quantity numeric,
    order_scope text NOT NULL DEFAULT 'all');
CREATE TABLE public.option_choices (id uuid PRIMARY KEY, sweetener_factor numeric);
CREATE TABLE public.option_choice_ingredients (choice_id uuid, menu_item_id bigint, stock_item_id uuid,
    linked_menu_item_id bigint, quantity numeric, linked_choice_ids uuid[] NOT NULL DEFAULT '{}');
CREATE TABLE public.menu_set_components (set_menu_item_id bigint, component_menu_item_id bigint,
    quantity numeric NOT NULL DEFAULT 1, choice_ids uuid[] NOT NULL DEFAULT '{}', sort_order int NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now());
-- STUB: one recipe unit of a stock item is that stock item (production also expands prep items).
CREATE OR REPLACE FUNCTION public.stock_recipe_requirements(p_item uuid, p_qty numeric, p_depth int DEFAULT 1)
RETURNS TABLE (stock_item_id uuid, stock_qty numeric) LANGUAGE sql STABLE AS $$ SELECT p_item, p_qty $$;
`;

const ID = {
    rice: '00000000-0000-4000-8000-0000000000a1',
    box: '00000000-0000-4000-8000-0000000000a2',
    plate: '00000000-0000-4000-8000-0000000000a3',
    egg: '00000000-0000-4000-8000-0000000000a4',
    cup: '00000000-0000-4000-8000-0000000000a5',
    eggChoice: '00000000-0000-4000-8000-0000000000c1',
    pickup: '00000000-0000-4000-8000-0000000000b1',
    lineman: '00000000-0000-4000-8000-0000000000b2',
    dinein: '00000000-0000-4000-8000-0000000000b3',
    table: '00000000-0000-4000-8000-0000000000d1'
};

const pg = new PGlite();
await pg.exec(SCHEMA);
await pg.exec(IS_TAKEAWAY);
await pg.exec(REQUIREMENTS);
await pg.exec(ENRICH);
await pg.exec(`CREATE TRIGGER trg_order_items_enrich_snapshots BEFORE INSERT ON public.order_items
    FOR EACH ROW EXECUTE FUNCTION public.fn_order_items_enrich_snapshots();`);

await pg.exec(`
INSERT INTO stock_items (id, name) VALUES
  ('${ID.rice}', 'rice'), ('${ID.box}', 'take-away box'), ('${ID.plate}', 'plate wrap'),
  ('${ID.egg}', 'egg'), ('${ID.cup}', 'take-away cup');
INSERT INTO menu_items (id, name) VALUES (42, 'menu A'), (50, 'set B'), (60, 'drink C');
-- menu A: rice for everyone, a box only for take-away, plate wrap only for dine-in
INSERT INTO recipe_ingredients VALUES (42, '${ID.rice}', 100, 'all'), (42, '${ID.box}', 1, 'takeaway'), (42, '${ID.plate}', 1, 'dine_in');
INSERT INTO recipe_ingredients VALUES (60, '${ID.cup}', 1, 'takeaway');
INSERT INTO option_choices (id) VALUES ('${ID.eggChoice}');
INSERT INTO option_choice_ingredients (choice_id, menu_item_id, stock_item_id, quantity) VALUES ('${ID.eggChoice}', NULL, '${ID.egg}', 1);
-- set B = 1 x menu A + 1 x drink C
INSERT INTO menu_set_components (set_menu_item_id, component_menu_item_id, quantity) VALUES (50, 42, 1), (50, 60, 1);
INSERT INTO bookings VALUES
  ('${ID.pickup}', 'seated', 'pickup', NULL, 'pos', 'Walk-in Pick-up', NULL),
  ('${ID.lineman}', 'seated', 'pickup', NULL, 'lineman', 'LINE MAN LM-1 [LINEMAN_POS]', NULL),
  ('${ID.dinein}', 'seated', 'walk_in', NULL, 'pos', 'Walk-in Guest', '${ID.table}');
`);

const options = JSON.stringify([{ choice_id: ID.eggChoice, name: 'egg', price: 0 }]);
// Take-away and dine-in lines: inserted the way the POS does (no channel; the trigger fills it).
// LINE MAN line: inserted the way this feature does (price 0, channel 'pickup').
for (const [booking, channel, price] of [[ID.pickup, null, 89], [ID.lineman, 'pickup', 0], [ID.dinein, null, 89]]) {
    for (const menu of [42, 50]) {
        await pg.query(
            `INSERT INTO order_items (booking_id, menu_item_id, quantity, selected_options, channel, price_at_time)
             VALUES ($1, $2, 2, $3::jsonb, $4, $5)`,
            [booking, menu, menu === 42 ? options : '[]', channel, price]
        );
    }
}

const requirementsOf = async (bookingId, { withoutBooking = false } = {}) => {
    const { rows } = await pg.query(
        `SELECT oi.menu_item_id, oi.channel, r.stock_item_id::text AS item, sum(r.stock_qty)::numeric AS qty
         FROM order_items oi
         CROSS JOIN LATERAL public.stock_requirements_for_sale(
             oi.menu_item_id, oi.quantity, oi.selected_options,
             public.is_takeaway_sale(CASE WHEN $2 THEN NULL ELSE oi.booking_id END, oi.channel)) r
         WHERE oi.booking_id = $1
         GROUP BY 1, 2, 3 ORDER BY 1, 3`,
        [bookingId, withoutBooking]
    );
    return rows.map(r => `${r.menu_item_id}:${r.item}:${Number(r.qty)}`);
};

let failures = 0;
const check = (label, ok, detail = '') => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` ${detail}` : ''}`);
    if (!ok) failures++;
};

const { rows: channels } = await pg.query(`SELECT booking_id::text AS b, array_agg(DISTINCT channel) AS ch FROM order_items GROUP BY 1`);
const channelOf = Object.fromEntries(channels.map(r => [r.b, r.ch.join(',')]));
check('pick-up lines get channel pickup from the trigger', channelOf[ID.pickup] === 'pickup', channelOf[ID.pickup]);
check('LINE MAN lines keep channel pickup', channelOf[ID.lineman] === 'pickup', channelOf[ID.lineman]);
check('dine-in lines get channel walk_in', channelOf[ID.dinein] === 'walk_in', channelOf[ID.dinein]);

const pickupReq = await requirementsOf(ID.pickup);
const linemanReq = await requirementsOf(ID.lineman);
const dineinReq = await requirementsOf(ID.dinein);
const linemanNoLookup = await requirementsOf(ID.lineman, { withoutBooking: true });

const name = Object.fromEntries(Object.entries(ID).map(([k, v]) => [v, k]));
const pretty = (list) => list.map(s => { const [m, i, q] = s.split(':'); return `${m}:${name[i]}:${q}`; }).join(' ');
console.log('pick-up :', pretty(pickupReq));
console.log('LINE MAN:', pretty(linemanReq));
console.log('dine-in :', pretty(dineinReq));

check('LINE MAN deducts exactly what pick-up deducts (menu, option, set)', JSON.stringify(linemanReq) === JSON.stringify(pickupReq));
check('the take-away box and cup are in it, the dine-in plate wrap is not',
    linemanReq.some(s => s.includes(ID.box)) && linemanReq.some(s => s.includes(ID.cup)) && !linemanReq.some(s => s.includes(ID.plate)));
check('dine-in differs (plate wrap, no box), so the check can tell them apart',
    dineinReq.some(s => s.includes(ID.plate)) && !dineinReq.some(s => s.includes(ID.box)));
check('the LINE MAN line alone (no booking lookup) still deducts take-away', JSON.stringify(linemanNoLookup) === JSON.stringify(pickupReq));

if (failures > 0) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
}
console.log('\nall checks passed');
