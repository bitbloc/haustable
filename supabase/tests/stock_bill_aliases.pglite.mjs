// SQL-level tests for supabase/migrations/20261130100000_stock_bill_aliases.sql on PGlite
// (Postgres compiled to WebAssembly, in process). Not a vitest file on purpose: it needs
// PGlite, which is not a project dependency.
//
// Run (PGlite installed anywhere outside the repo, never added to package.json; Node 23.6+ so
// the TypeScript twin loads without a build step):
//   mkdir -p /tmp/pglite && npm --prefix /tmp/pglite i --no-save @electric-sql/pglite
//   PGLITE_DIR=/tmp/pglite node supabase/tests/stock_bill_aliases.pglite.mjs
//
// Checks that SQL stock_bill_key / stock_bill_vendor_key give exactly what the edge function's
// billKey / vendorKey give (the edge function matches bill lines against keys SQL stored), and
// how save_stock_bill_aliases / stock_bill_aliases_for behave. All data here is made up.

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { billKey, vendorKey } from '../functions/stock-bill-match/billMatch.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const BASE = read('supabase/tests/fixtures/stock_live_deduction_base.sql');
const MIGRATION = read('supabase/migrations/20261130100000_stock_bill_aliases.sql');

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

const PEPPER = '00000000-0000-4000-8000-0000000000b1';
const SUGAR = '00000000-0000-4000-8000-0000000000b2';
const GONE = '00000000-0000-4000-8000-0000000000b9';

let passed = 0;
const test = async (name, fn) => {
    try { await fn(); passed += 1; console.log(`ok   ${name}`); } catch (err) { console.error(`FAIL ${name}\n${err.stack}`); process.exitCode = 1; }
};

const pg = new PGlite();
await pg.exec(BASE);
await pg.exec(MIGRATION);
await pg.exec(MIGRATION); // re-runnable
const q = async (sql, params = []) => (await pg.query(sql, params)).rows;
const val = async (sql, params = []) => Object.values((await pg.query(sql, params)).rows[0] || {})[0];
const as = async (role, staff) => {
    await pg.exec(`SELECT set_config('test.role', '${role}', false), set_config('test.staff', '${staff ? '1' : ''}', false)`);
};

await q(`INSERT INTO stock_items (id, name, category, unit, pack_unit, usage_unit, conversion_factor, pack_size, item_type)
         VALUES ($1, 'เมล็ดพริกไทยดำ', 'dry', 'pack', 'g', 'g', 1, 500, 'raw'),
                ($2, 'น้ำตาลทราย', 'dry', 'kg', 'kg', 'g', 1000, 1, 'raw')`, [PEPPER, SUGAR]);

const TEXTS = [
    'ARO พริกไทยเม็ดดำ 500ก.', 'aro  พริกไทยเม็ดดำ 500 ก', 'น้ำดื่ม 1.5ล. x6', 'Siam Makro', 'MAKRO PCL',
    'บริษัท ซีพี แอ็กซ์ตร้า จำกัด (มหาชน) สาขาที่ 00012', 'แม็คโคร', 'CP AXTRA PUBLIC COMPANY LIMITED',
    'ร้านป้าแดง สาขา 2', 'บริษัท ตัวอย่างฟู้ด จำกัด (สำนักงานใหญ่)', 'หจก. ผักสดตัวอย่าง', 'บริษัท จำกัด',
    '', '   ', 'ÉCLAIR 2x', '00123-45', 'กุ้งขาว 1.778 กก.', 'ฟอลคอน นมข้นจืด 1,000มล.', 'ตลาด', 'Zz-Top [A]',
];

await test('stock_bill_key equals billKey', async () => {
    for (const t of TEXTS) assert.equal(await val('SELECT public.stock_bill_key($1)', [t]), billKey(t), t);
    assert.equal(await val('SELECT public.stock_bill_key(NULL)'), billKey(null));
});

await test('stock_bill_vendor_key equals vendorKey', async () => {
    for (const t of TEXTS) assert.equal(await val('SELECT public.stock_bill_vendor_key($1)', [t]), vendorKey(t), t);
    assert.equal(await val('SELECT public.stock_bill_vendor_key(NULL)'), vendorKey(null));
});

await test('keys are their own keys', async () => {
    for (const t of TEXTS) {
        const k = billKey(t);
        assert.equal(await val('SELECT public.stock_bill_key($1)', [k]), k);
    }
});

await test('customers and anon cannot read or write', async () => {
    await as('authenticated', false);
    await assert.rejects(q(`SELECT public.save_stock_bill_aliases('Makro', '[]'::jsonb)`), /back-office staff only/);
    await assert.rejects(q(`SELECT * FROM public.stock_bill_aliases_for('Makro')`), /back-office staff only/);
    const grants = await q(`SELECT grantee, privilege_type FROM information_schema.role_table_grants
                             WHERE table_name = 'stock_bill_aliases' AND grantee IN ('anon', 'authenticated')`);
    assert.deepEqual(grants, []);
    const rls = await val(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.stock_bill_aliases'::regclass`);
    assert.equal(rls, true);
});

await test('staff save: by code, by name, not stock; bad lines are skipped', async () => {
    await as('authenticated', true);
    const res = await val(`SELECT public.save_stock_bill_aliases($1, $2::jsonb)`, [
        'บริษัท ซีพี แอ็กซ์ตร้า จำกัด (มหาชน) สาขาที่ 00012',
        JSON.stringify([
            { code: null, name: 'ARO พริกไทยเม็ดดำ 500ก.', stock_item_id: PEPPER, factor: 1 },
            { code: '600006', name: 'มิตรผล น้ำตาลทราย 1กก.', stock_item_id: SUGAR, factor: 1 },
            { code: '900009', name: 'น้ำยาถูพื้น 5ล.', stock_item_id: null, factor: 1 },
            { code: null, name: '  ', stock_item_id: PEPPER, factor: 1 },
            { code: null, name: 'ของที่ไม่มี', stock_item_id: GONE, factor: 1 },
            { code: null, name: 'ตัวคูณแปลก', stock_item_id: PEPPER, factor: 'abc' },
            { code: null, name: 'ตัวคูณศูนย์', stock_item_id: PEPPER, factor: 0 },
            { code: null, name: 'ไอดีแปลก', stock_item_id: 'not-a-uuid', factor: 1 },
            'not an object',
        ]),
    ]);
    assert.deepEqual(res, { success: true, vendor_key: 'makro', saved: 3, skipped: 6 });
    const rows = await q(`SELECT * FROM public.stock_bill_aliases_for('Siam Makro') ORDER BY bill_name`);
    assert.equal(rows.length, 3);
    const pepper = rows.find((r) => r.stock_item_id === PEPPER);
    assert.equal(pepper.code, null);
    assert.equal(pepper.name_key, billKey('ARO พริกไทยเม็ดดำ 500ก.'));
    const sugar = rows.find((r) => r.stock_item_id === SUGAR);
    assert.equal(sugar.code, '600006');
    assert.equal(sugar.name_key, billKey('มิตรผล น้ำตาลทราย 1กก.'));
    assert.equal(rows.find((r) => r.code === '900009').stock_item_id, null);
    assert.equal((await q(`SELECT * FROM public.stock_bill_aliases_for('ตลาด')`)).length, 0);
});

await test('same answer again bumps the count; a changed answer restarts it', async () => {
    await as('authenticated', true);
    const save = (lines) => val(`SELECT public.save_stock_bill_aliases('Makro', $1::jsonb)`, [JSON.stringify(lines)]);
    await save([{ name: 'aro พริกไทยเม็ดดำ 500 ก', stock_item_id: PEPPER, factor: 1 }]);
    await save([{ name: 'ARO พริกไทยเม็ดดำ 500ก.', stock_item_id: PEPPER, factor: 1 }]);
    let r = (await q(`SELECT confirmed_count, factor FROM stock_bill_aliases WHERE name_key = $1 AND code IS NULL`, [billKey('ARO พริกไทยเม็ดดำ 500ก.')]))[0];
    assert.equal(r.confirmed_count, 3);
    await save([{ name: 'ARO พริกไทยเม็ดดำ 500ก.', stock_item_id: PEPPER, factor: 2 }]);
    r = (await q(`SELECT confirmed_count, factor FROM stock_bill_aliases WHERE name_key = $1 AND code IS NULL`, [billKey('ARO พริกไทยเม็ดดำ 500ก.')]))[0];
    assert.equal(r.confirmed_count, 1);
    assert.equal(Number(r.factor), 2);
    await save([{ code: '600006', name: 'อ่านชื่อเพี้ยน', stock_item_id: SUGAR, factor: 1 }]);
    r = (await q(`SELECT confirmed_count, bill_name FROM stock_bill_aliases WHERE code = '600006'`))[0];
    assert.equal(r.confirmed_count, 2);
    assert.equal(r.bill_name, 'อ่านชื่อเพี้ยน');
    assert.equal(Number(await val(`SELECT count(*) FROM stock_bill_aliases`)), 3);
});

await test('deleting the stock item drops its remembered lines', async () => {
    await as('', false);
    await q(`DELETE FROM stock_items WHERE id = $1`, [SUGAR]);
    assert.equal(Number(await val(`SELECT count(*) FROM stock_bill_aliases WHERE code = '600006'`)), 0);
});

await test('too many lines is refused', async () => {
    await as('authenticated', true);
    const many = Array.from({ length: 301 }, (_, i) => ({ name: `ของ ${i}`, stock_item_id: null }));
    await assert.rejects(val(`SELECT public.save_stock_bill_aliases('Makro', $1::jsonb)`, [JSON.stringify(many)]), /at most 300/);
});

console.log(`${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
