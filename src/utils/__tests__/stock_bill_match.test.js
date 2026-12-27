import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import * as js from '../stockBillMatch';
import { usagePerStockUnit as usagePerStockUnitJs } from '../recipeGraph';
import { validateReceiveLines } from '../stockReceiving';
import * as ts from '../../../supabase/functions/stock-bill-match/billMatch.ts';
import {
    BILL_MODEL, BILL_EFFORT, BILL_SYSTEM, BILL_SCHEMA, MAX_HINTS,
    buildBillRequest, stockListText, hintsText, parseBillAnswer,
} from '../../../supabase/functions/stock-bill-match/billPrompt.ts';

// ---------------------------------------------------------------------------
// Made-up stock items and a made-up bill (no shop data)
// ---------------------------------------------------------------------------

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ITEMS = [
    { id: id(1), name: 'เมล็ดพริกไทยดำ', category: 'dry', unit: 'pack', pack_size: 500, pack_unit: 'g', usage_unit: 'g', conversion_factor: 1, item_type: 'raw', makro_id: '' },
    { id: id(2), name: 'นมข้นจืด กระป๋องใหญ่', category: 'bar', unit: 'can', pack_size: 1000, pack_unit: 'ml', usage_unit: 'ml', conversion_factor: 1, item_type: 'raw', makro_id: '200002' },
    { id: id(3), name: 'กุ้งขาว', category: 'meat', unit: 'kg', pack_size: 1, pack_unit: 'kg', usage_unit: 'g', conversion_factor: 1000, item_type: 'raw', makro_id: '' },
    { id: id(4), name: 'น้ำดื่มขวดใหญ่', category: 'bar', unit: 'bottle', pack_size: 1500, pack_unit: 'ml', usage_unit: 'ml', conversion_factor: 1, item_type: 'raw', makro_id: '' },
    { id: id(5), name: 'ไข่ไก่', category: 'dry', unit: 'แผง', pack_size: 30, pack_unit: 'ฟอง', usage_unit: 'ฟอง', conversion_factor: 1, item_type: 'raw', makro_id: '' },
    { id: id(6), name: 'น้ำตาลทราย', category: 'dry', unit: 'kg', pack_size: 1, pack_unit: 'kg', usage_unit: 'g', conversion_factor: 1000, item_type: 'raw', makro_id: '600006' },
    { id: id(7), name: 'โซดา', category: 'bar', unit: 'crate', pack_size: 12, pack_unit: 'bottle', usage_unit: 'bottle', conversion_factor: 1, item_type: 'raw', makro_id: '700007' },
    { id: id(8), name: 'ซอสตัวอย่าง A', category: 'sauce', unit: 'bottle', pack_size: 700, pack_unit: 'ml', usage_unit: 'ml', conversion_factor: 1, item_type: 'raw', makro_id: '880088' },
    { id: id(9), name: 'ซอสตัวอย่าง B', category: 'sauce', unit: 'bottle', pack_size: 700, pack_unit: 'ml', usage_unit: 'ml', conversion_factor: 1, item_type: 'raw', makro_id: '880088' },
];
const ALIASES = [
    // remembered by name (bill prints no code for this line)
    { code: null, name_key: js.billKey('ARO พริกไทยเม็ดดำ 500ก.'), bill_name: 'ARO พริกไทยเม็ดดำ 500ก.', stock_item_id: id(1), factor: 1, confirmed_count: 4 },
    // remembered "not stock"
    { code: '900009', name_key: js.billKey('น้ำยาถูพื้น 5ล.'), bill_name: 'น้ำยาถูพื้น 5ล.', stock_item_id: null, factor: 1, confirmed_count: 2 },
    // points at an item that is gone: ignored
    { code: '111111', name_key: null, bill_name: 'ของที่ลบไปแล้ว', stock_item_id: id(99), factor: 1, confirmed_count: 1 },
];
// What the model answered; item numbers are 1-based positions in ITEMS
const MODEL_LINES = [
    { line_no: 1, code: '', bill_name: 'ARO พริกไทยเม็ดดำ 500ก.', qty: 2, bill_unit: 'ชิ้น', line_total: 318, kind: 'stock', item: 3, confidence: 0.4, alternatives: [1], factor: 1, note: '' },
    { line_no: 2, code: '200002', bill_name: 'ฟอลคอน นมข้นจืด 1000มล.', qty: 3, bill_unit: 'ชิ้น', line_total: 165, kind: 'stock', item: 2, confidence: 0.9, alternatives: [], factor: 1, note: '' },
    { line_no: 3, code: '', bill_name: 'กุ้งขาว 1.778 กก.', qty: 1.778, bill_unit: 'กก.', line_total: 497.84, kind: 'stock', item: 3, confidence: 0.8, alternatives: [], factor: 2, note: '' },
    { line_no: 4, code: '', bill_name: 'น้ำดื่ม 1.5ล. x6', qty: 2, bill_unit: 'แพ็ค', line_total: 118, kind: 'stock', item: 4, confidence: 0.85, alternatives: [], factor: 6, note: '' },
    { line_no: 5, code: '900009', bill_name: 'น้ำยาถูพื้น 5ล.', qty: 1, bill_unit: 'ชิ้น', line_total: 129, kind: 'not_stock', item: null, confidence: 0.9, alternatives: [], factor: null, note: '' },
    { line_no: 6, code: '', bill_name: 'กระดาษ A4 500 แผ่น', qty: 1, bill_unit: 'รีม', line_total: 115, kind: 'not_stock', item: null, confidence: 0.95, alternatives: [], factor: null, note: '' },
    { line_no: 7, code: '', bill_name: 'ไข่ไก่ เบอร์ 2 30 ฟอง', qty: 2, bill_unit: 'แผง', line_total: 230, kind: 'stock', item: 5, confidence: 0.9, alternatives: [42], factor: 1, note: '' },
    { line_no: 8, code: '', bill_name: 'ของแปลก', qty: 1, bill_unit: 'ชิ้น', line_total: 50, kind: 'stock', item: 42, confidence: 0.6, alternatives: [42, 8], factor: 1, note: '' },
    { line_no: 9, code: '880088', bill_name: 'ซอสตัวอย่าง 700มล.', qty: 1, bill_unit: 'ขวด', line_total: 60, kind: 'unsure', item: null, confidence: 0.3, alternatives: [8, 9], factor: null, note: '' },
    { line_no: 10, code: '600006', bill_name: 'มิตรผล น้ำตาลทราย 1กก.', qty: 5, bill_unit: 'ชิ้น', line_total: 140, kind: 'stock', item: 6, confidence: 0.9, alternatives: [], factor: 1, note: '' },
    { line_no: 11, code: '', bill_name: 'นมข้นจืด 1000มล.', qty: 1, bill_unit: 'ชิ้น', line_total: 55, kind: 'stock', item: 2, confidence: 0.7, alternatives: [], factor: 2.6, note: '' },
];

const run = (impl) => impl.applyMatchLadder(MODEL_LINES, ITEMS, ALIASES);
const byLine = (rows) => Object.fromEntries(rows.map((r) => [r.line_no, r]));

// ---------------------------------------------------------------------------

describe('keys', () => {
    it('one key for every way of writing the same text', () => {
        expect(js.billKey('ARO พริกไทยเม็ดดำ 500ก.')).toBe('aroพริกไทยเม็ดดำ500ก');
        expect(js.billKey('aro  พริกไทยเม็ดดำ 500 ก')).toBe(js.billKey('ARO พริกไทยเม็ดดำ 500ก.'));
        expect(js.billKey('น้ำดื่ม 1.5ล. x6')).toBe('น้ำดื่ม15ลx6');
        expect(js.billKey(null)).toBe('');
        expect(js.billKey('  ')).toBe('');
    });

    it('a key is its own key (SQL can re-key what the page sends)', () => {
        for (const s of ['ARO พริกไทยเม็ดดำ 500ก.', 'Siam Makro (สาขา 1)', 'ÉCLAIR 2x', '00123-45']) {
            expect(js.billKey(js.billKey(s))).toBe(js.billKey(s));
        }
    });

    it('every Makro / CP Axtra spelling is one vendor', () => {
        for (const v of [
            'บริษัท ซีพี แอ็กซ์ตร้า จำกัด (มหาชน) สาขาที่ 00012',
            'บริษัท ซีพี แอ็กซ์ตร้า จำกัด (มหาชน) สาขาที่ 00345',
            'Siam Makro', 'Makro', 'MAKRO PCL', 'แม็คโคร', 'สยามแม็คโคร', 'CP AXTRA PUBLIC COMPANY LIMITED',
        ]) expect(js.vendorKey(v)).toBe('makro');
    });

    it('other vendors lose company words and the branch', () => {
        expect(js.vendorKey('ร้านป้าแดง สาขา 2')).toBe('ร้านป้าแดง');
        expect(js.vendorKey('บริษัท ตัวอย่างฟู้ด จำกัด (สำนักงานใหญ่)')).toBe('ตัวอย่างฟู้ด');
        expect(js.vendorKey('หจก. ผักสดตัวอย่าง')).toBe('ผักสดตัวอย่าง');
        expect(js.vendorKey('บริษัท จำกัด')).toBe('บริษัทจำกัด');
        expect(js.vendorKey('')).toBe('other');
        expect(js.vendorKey(null)).toBe('other');
        expect(js.vendorLabel('บริษัท ซีพี แอ็กซ์ตร้า จำกัด (มหาชน) สาขาที่ 00012')).toBe('Makro');
        expect(js.vendorLabel(' ตลาด ')).toBe('ตลาด');
    });
});

describe('units on the bill', () => {
    it('a weighed line converts exactly', () => {
        expect(js.measureFactor(ITEMS[2], 'กก.', 'กุ้งขาว 1.778 กก.')).toEqual({ factor: 1, exact: true });
        expect(js.measureFactor(ITEMS[0], 'kg', 'พริกไทย')).toEqual({ factor: 2, exact: true }); // packs of 500 g
    });

    it('pack sizes and multipacks in the name', () => {
        expect(js.billUnitContent('แพ็ค', 'น้ำดื่ม 1.5ล. x6')).toEqual({ kind: 'volume', base: 9000, exact: false });
        expect(js.measureFactor(ITEMS[3], 'แพ็ค', 'น้ำดื่ม 1.5ล. x6')).toEqual({ factor: 6, exact: false });
        expect(js.billUnitContent('ชิ้น', 'นม 1,000 มล.')).toEqual({ kind: 'volume', base: 1000, exact: false });
        expect(js.billUnitContent('ชิ้น', 'ARO พริกไทยเม็ดดำ 500ก.')).toEqual({ kind: 'mass', base: 500, exact: false });
        expect(js.billUnitContent('ชิ้น', 'ซอส 700ML')).toEqual({ kind: 'volume', base: 700, exact: false });
    });

    it('a bottle of a slightly different size is still one bottle', () => {
        const bottle680 = { ...ITEMS[7], pack_size: 680 };
        expect(js.measureFactor(bottle680, 'ขวด', 'ซอส 700มล.')).toEqual({ factor: 1, exact: false });
        expect(ts.measureFactor(bottle680, 'ขวด', 'ซอส 700มล.')).toEqual({ factor: 1, exact: false });
        expect(js.measureFactor(ITEMS[1], 'ชิ้น', 'นม 385มล.')).toEqual({ factor: 0.385, exact: false });
        expect(js.measureFactor(ITEMS[0], 'ชิ้น', 'พริกไทย 520ก.')).toEqual({ factor: 1, exact: false }); // counted in packs: a pack is a pack
        expect(js.measureFactor(ITEMS[2], 'ชิ้น', 'กุ้ง 1.05กก.')).toEqual({ factor: 1.05, exact: false }); // counted in kg
    });

    it('a count is not read as a size', () => {
        expect(js.billUnitContent('ชิ้น', 'โซดา 2 ลัง')).toBeNull();
        expect(js.billUnitContent('ชิ้น', 'ไข่ไก่ เบอร์ 2 30 ฟอง')).toBeNull();
        expect(js.billUnitContent('ชิ้น', 'กระดาษ A4 500 แผ่น')).toBeNull();
        expect(js.measureFactor(ITEMS[4], 'แผง', 'ไข่ไก่ 30 ฟอง')).toBeNull();
    });

    it('stock content follows the counted-unit rule', () => {
        expect(js.stockUnitContent(ITEMS[0])).toEqual({ kind: 'mass', base: 500 });
        expect(js.stockUnitContent(ITEMS[2])).toEqual({ kind: 'mass', base: 1000 });
        expect(js.stockUnitContent(ITEMS[3])).toEqual({ kind: 'volume', base: 1500 });
        expect(js.stockUnitContent(ITEMS[6])).toBeNull(); // crate of bottles
        expect(js.toStockQty(2, 6)).toBe(12);
        expect(js.toStockQty(1.778, 1)).toBe(1.778);
        expect(js.toStockQty(0, 1)).toBe(0);
        expect(js.toStockQty('x', 1)).toBe(0);
    });
});

describe('matching ladder', () => {
    const rows = byLine(run(js));

    it('a remembered line wins over the model', () => {
        expect(rows[1]).toMatchObject({ kind: 'stock', stock_item_id: id(1), source: 'remembered', factor: 1, stock_qty: 2, check: false, confidence: 1 });
        expect(rows[5]).toMatchObject({ kind: 'not_stock', stock_item_id: null, source: 'remembered' });
    });

    it('the Makro code on one item is a code match', () => {
        expect(rows[2]).toMatchObject({ kind: 'stock', stock_item_id: id(2), source: 'code', factor: 1, stock_qty: 3, check: false });
        expect(rows[10]).toMatchObject({ stock_item_id: id(6), source: 'code', factor: 5 * 0 + 1, stock_qty: 5 });
    });

    it('two items on one code is no code match', () => {
        expect(rows[9]).toMatchObject({ kind: 'unknown', source: 'none', stock_item_id: null });
        expect(rows[9].alternatives).toEqual([id(8), id(9)]);
    });

    it('weighed lines use the exact weight, whatever the model said', () => {
        expect(rows[3]).toMatchObject({ source: 'suggested', stock_item_id: id(3), factor: 1, stock_qty: 1.778, check: false });
    });

    it('a multipack counts the bottles', () => {
        expect(rows[4]).toMatchObject({ source: 'suggested', stock_item_id: id(4), factor: 6, stock_qty: 12, check: false });
    });

    it('not stock and unknown lines', () => {
        expect(rows[6]).toMatchObject({ kind: 'not_stock', source: 'suggested', stock_item_id: null });
        expect(rows[8]).toMatchObject({ kind: 'unknown', source: 'none', stock_item_id: null });
    });

    it('made-up item numbers never reach the page', () => {
        expect(rows[8].alternatives).toEqual([id(8)]);
        expect(rows[7].alternatives).toEqual([]);
        const ids = new Set(ITEMS.map((i) => i.id));
        for (const r of Object.values(rows)) {
            if (r.stock_item_id) expect(ids.has(r.stock_item_id)).toBe(true);
            for (const a of r.alternatives) expect(ids.has(a)).toBe(true);
        }
    });

    it('a factor that disagrees with the sizes needs a look', () => {
        expect(rows[11]).toMatchObject({ source: 'suggested', stock_item_id: id(2), factor: 2.6, check: true });
    });

    it('which rows start confirmed', () => {
        const start = Object.fromEntries(Object.values(rows).map((r) => [r.line_no, js.startsConfirmed(r)]));
        expect(start).toEqual({ 1: true, 2: true, 3: false, 4: false, 5: true, 6: false, 7: false, 8: false, 9: false, 10: true, 11: false });
    });
});

describe('totals, receive lines and remembered payload', () => {
    const rows = run(js).map((r) => ({ ...r, confirmed: js.startsConfirmed(r) }));

    it('bill total vs lines read', () => {
        const t = js.billTotals(rows, 2100);
        const sum = MODEL_LINES.reduce((s, l) => s + l.line_total, 0);
        expect(t.lines).toBeCloseTo(sum, 2);
        expect(t.diff).toBeCloseTo(2100 - sum, 2);
        expect(t.linesMatchBill).toBe(false);
        expect(t.received).toBeCloseTo(318 + 165 + 140, 2);
        expect(t.skipped).toBe(129);
        expect(t.received + t.skipped + t.pending).toBeCloseTo(t.lines, 2);
        expect(js.billTotals(rows, sum).linesMatchBill).toBe(true);
        expect(js.billTotals(rows, null).linesMatchBill).toBeNull();
        expect(js.billTotals([{ line_total: null }], 10)).toMatchObject({ unpriced: 1, lines: 0 });
    });

    it('confirmed rows become the page lines receive_stock already takes', () => {
        const all = rows.map((r) => (r.kind === 'stock' ? { ...r, confirmed: true } : r));
        let n = 0;
        const lines = js.rowsToReceiveLines(all, () => `k${++n}`);
        const milk = lines.find((l) => l.stockItemId === id(2));
        expect(milk).toMatchObject({ quantity: String(3 + 2.6), lineTotal: '220', fromBill: true, updateCost: true });
        expect(milk.billText).toBe('ฟอลคอน นมข้นจืด 1000มล. + นมข้นจืด 1000มล.');
        expect(lines.find((l) => l.stockItemId === id(4))).toMatchObject({ quantity: '12', lineTotal: '118' });
        expect(lines.some((l) => l.stockItemId === null)).toBe(false);
        const check = validateReceiveLines(lines);
        expect(Object.keys(check.errors)).toEqual([]);
        expect(check.allPriced).toBe(true);
        expect(check.lines.find((l) => l.stock_item_id === id(3)).quantity).toBe(1.778);
    });

    it('a stock line without a price keeps an empty price', () => {
        const lines = js.rowsToReceiveLines([{ confirmed: true, kind: 'stock', stock_item_id: id(5), qty: 2, factor: 1, line_total: null, bill_name: 'ไข่' }]);
        expect(lines[0].lineTotal).toBe('');
    });

    it('only confirmed lines still on the sheet are remembered', () => {
        const payload = js.aliasPayload(rows, new Set([id(1)]));
        expect(payload).toEqual([
            { code: null, name: 'ARO พริกไทยเม็ดดำ 500ก.', stock_item_id: id(1), factor: 1 },
            { code: '900009', name: 'น้ำยาถูพื้น 5ล.', stock_item_id: null, factor: 1 },
        ]);
        expect(js.aliasPayload(rows).length).toBe(4);
    });
});

describe('JS and TS twins agree', () => {
    const texts = ['ARO พริกไทยเม็ดดำ 500ก.', 'Siam Makro', 'บริษัท ซีพี แอ็กซ์ตร้า จำกัด (มหาชน) สาขาที่ 00012',
        'ร้านป้าแดง สาขา 2', 'บริษัท จำกัด', '', null, 'หจก. ผักสดตัวอย่าง', 'ÉCLAIR 2x', 'น้ำดื่ม 1.5ล. x6'];
    it('keys', () => {
        for (const t of texts) {
            expect(ts.billKey(t)).toBe(js.billKey(t));
            expect(ts.vendorKey(t)).toBe(js.vendorKey(t));
        }
        expect([...ts.MAKRO_MARKERS]).toEqual([...js.MAKRO_MARKERS]);
        expect([...ts.COMPANY_WORDS]).toEqual([...js.COMPANY_WORDS]);
        expect(ts.UNKNOWN_VENDOR).toBe(js.UNKNOWN_VENDOR);
    });

    it('units', () => {
        const extra = [
            { unit: 'g', pack_unit: 'kg', usage_unit: 'g', conversion_factor: 1000, pack_size: 1, item_type: 'raw' },
            { unit: 'gallon', pack_unit: 'ml', usage_unit: 'ml', conversion_factor: 1, pack_size: 5000, item_type: 'raw' },
            { unit: 'portion', pack_unit: 'portion', usage_unit: 'g', conversion_factor: 1200, pack_size: 1, item_type: 'prep' },
            { unit: 'unit', pack_unit: 'unit', usage_unit: 'unit', conversion_factor: 1, pack_size: 1 },
        ];
        for (const it of [...ITEMS, ...extra]) {
            expect(ts.usagePerStockUnit(it)).toBe(usagePerStockUnitJs(it));
            expect(ts.stockUnitContent(it)).toEqual(js.stockUnitContent(it));
            for (const [u, n] of [['กก.', 'x'], ['ชิ้น', 'น้ำดื่ม 1.5ล. x6'], ['แพ็ค', 'นม 1,000 มล.'], ['ชิ้น', 'โซดา 2 ลัง'], ['L', '']]) {
                expect(ts.measureFactor(it, u, n)).toEqual(js.measureFactor(it, u, n));
            }
        }
    });

    it('ladder', () => {
        expect(run(ts)).toEqual(run(js));
        expect(ts.linesSum(run(ts))).toBeCloseTo(MODEL_LINES.reduce((s, l) => s + l.line_total, 0), 2);
    });
});

describe('SQL twin names the same rules', () => {
    const sql = fs.readFileSync(path.resolve(__dirname, '../../../supabase/migrations/20261130100000_stock_bill_aliases.sql'), 'utf8');
    it('markers, company words and the character class', () => {
        expect(sql).toContain(js.MAKRO_MARKERS.map((m) => `'${m}'`).slice(0, 5).join(', '));
        for (const m of js.MAKRO_MARKERS) expect(sql).toContain(`'${m}'`);
        expect(sql).toContain(`ARRAY[${js.COMPANY_WORDS.map((w) => `'${w}'`).join(', ')}]`);
        expect(sql).toContain(`'[^a-z0-9\\u0E00-\\u0E7F]'`);
        expect(sql).toContain(`'สาขา.*$'`);
        expect(sql).toContain(`RETURN '${js.UNKNOWN_VENDOR}'`);
    });

    it('re-runnable, guarded, and never grants the table', () => {
        expect(sql).toMatch(/^BEGIN;/m);
        expect(sql).toContain(`SET LOCAL lock_timeout = '3s';`);
        expect(sql).toMatch(/COMMIT;\s+NOTIFY pgrst, 'reload schema';\s*$/);
        expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.stock_bill_aliases');
        expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
        expect(sql).toContain('REVOKE ALL ON TABLE public.stock_bill_aliases FROM PUBLIC, anon, authenticated;');
        expect(sql.match(/PERFORM public\.assert_stock_writer\(\);/g)).toHaveLength(2);
        expect(sql).not.toMatch(/GRANT [^;]* ON TABLE public\.stock_bill_aliases TO [^;]*(anon|authenticated)/);
        const code = sql.replace(/--.*$/gm, '');
        expect(code).not.toMatch(/receive_stock|pos_|sale_stock|stock_transactions|stock_receipts/);
    });
});

describe('prompt', () => {
    const files = [{ mime_type: 'image/jpeg', data: 'AAAA' }, { mime_type: 'application/pdf', data: 'BBBB' }];
    const req = buildBillRequest({ files, items: ITEMS, aliases: ALIASES, vendorHint: 'Makro' });

    it('model and effort', () => {
        expect(BILL_MODEL).toBe('claude-opus-5-5');
        expect(['low', 'medium', 'high']).toContain(BILL_EFFORT);
        expect(req.generationConfig.thinkingConfig.thinkingLevel).toBe(BILL_EFFORT);
        expect(req.generationConfig.responseSchema).toBe(BILL_SCHEMA);
    });

    it('one text part, then the bill files', () => {
        const parts = req.contents[0].parts;
        expect(parts).toHaveLength(3);
        expect(parts[1]).toEqual({ inline_data: { mime_type: 'image/jpeg', data: 'AAAA' } });
        expect(parts[2]).toEqual({ inline_data: { mime_type: 'application/pdf', data: 'BBBB' } });
        expect(parts[0].text).toContain('VENDOR (from the shop\'s records): Makro');
        expect(parts[0].text).toContain('STOCK LIST');
        expect(parts[0].text).toContain('REMEMBERED');
        expect(parts[0].text).toContain('2 file(s)');
        expect(req.system_instruction.parts[0].text).toBe(BILL_SYSTEM);
    });

    it('stock list is numbered from 1 with the counted unit and its content', () => {
        const rows = stockListText(ITEMS).split('\n');
        expect(rows).toHaveLength(ITEMS.length);
        expect(rows[0]).toBe('1|เมล็ดพริกไทยดำ|dry|pack|1 pack = 500 g|');
        expect(rows[2]).toBe('3|กุ้งขาว|meat|kg|1 kg = 1000 g|');
        expect(rows[1]).toBe('2|นมข้นจืด กระป๋องใหญ่|bar|can|1 can = 1000 ml|200002');
        expect(stockListText([{ ...ITEMS[0], name: 'a|b\nc' }])).toBe('1|a b c|dry|pack|1 pack = 500 g|');
    });

    it('hints use item numbers and drop items that are gone', () => {
        const h = hintsText(ALIASES, ITEMS).split('\n');
        expect(h).toEqual(['ARO พริกไทยเม็ดดำ 500ก. -> 1 x1', '[900009] น้ำยาถูพื้น 5ล. -> not stock']);
        expect(MAX_HINTS).toBeGreaterThan(0);
        expect(buildBillRequest({ files, items: ITEMS }).contents[0].parts[0].text).not.toContain('REMEMBERED');
    });

    it('schema asks for every field of a line', () => {
        const line = BILL_SCHEMA.properties.lines.items;
        expect(line.required).toEqual(Object.keys(line.properties));
        expect(BILL_SCHEMA.required).toEqual(Object.keys(BILL_SCHEMA.properties));
        expect(line.properties.kind.enum).toEqual(['stock', 'not_stock', 'unsure']);
    });

    it('parses the answer and rejects anything else', () => {
        const answer = { vendor: 'V', bill_date: '2026-11-30', bill_total: '1,200.50', lines: [
            { line_no: 1, code: ' 123 ', bill_name: ' ของ ', qty: '2', bill_unit: 'ชิ้น', line_total: 10, kind: 'weird', item: 1.5, confidence: 0.5, alternatives: [1, 'x', 2], factor: null, note: '' },
            { line_no: 2, bill_name: '' },
        ] };
        const p = parseBillAnswer(JSON.stringify(answer));
        expect(p.bill_total).toBe(1200.5);
        expect(p.lines).toHaveLength(1);
        expect(p.lines[0]).toMatchObject({ code: '123', bill_name: 'ของ', qty: 2, kind: 'unsure', item: null, alternatives: [1, 2], factor: null });
        expect(parseBillAnswer('```json\n' + JSON.stringify({ ...answer, bill_date: '30/11/2569' }) + '\n```').bill_date).toBe('');
        expect(() => parseBillAnswer('no')).toThrow('BAD_ANSWER');
        expect(() => parseBillAnswer('{"lines": 3}')).toThrow('BAD_ANSWER');
    });
});

describe('error text', () => {
    it('plain Thai for each failure', () => {
        expect(js.billErrorText('', 404)).toBe('ยังไม่ได้ติดตั้งระบบอ่านบิล');
        expect(js.billErrorText('NOT_FOUND', 404)).toBe('ยังไม่ได้ติดตั้งระบบอ่านบิล');
        expect(js.billErrorText('EXPENSE_NOT_FOUND', 404)).toBe('ไม่พบค่าใช้จ่ายนี้ในบัญชี');
        expect(js.billErrorText('FORBIDDEN', 403)).toContain('ไม่ใช่พนักงาน');
        expect(js.billErrorText('NO_IMAGE', 422)).toContain('ไม่มีรูปบิล');
        expect(js.billErrorText('AI_FAILED', 502)).toContain('อ่านบิลไม่สำเร็จ');
    });
});
