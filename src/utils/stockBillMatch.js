/**
 * Reading a purchase bill into the receive page ("อ่านจากบิล").
 *
 * The edge function stock-bill-match reads the bill with Claude and matches each line to a
 * stock item. These helpers are the rules around that answer:
 *   billKey / vendorKey      the keys a remembered line is stored under (stock_bill_aliases)
 *   stockUnitContent etc.    grams / millilitres in one bill unit and one counted unit, so a
 *                            weighed line (1.778 กก.) or a multipack (1.5ล. x6) converts exactly
 *   applyMatchLadder         remembered line > Makro code on the item > the model's suggestion
 *   billTotals               bill total vs what is received + skipped
 *   rowsToReceiveLines       confirmed rows -> the page's own `lines` (receive_stock is unchanged)
 *   aliasPayload             confirmed rows -> save_stock_bill_aliases
 *
 * TWINS: billKey, vendorKey, the unit rules and applyMatchLadder are repeated in
 *   supabase/functions/stock-bill-match/billMatch.ts            (the edge function, Deno)
 *   supabase/migrations/20261130100000_stock_bill_aliases.sql    (stock_bill_key / stock_bill_vendor_key)
 * stock_bill_match.test.js checks the JS and TS copies give identical output and that the SQL
 * names the same markers. Change all three together.
 */
import { usagePerStockUnit } from './recipeGraph';

const round4 = (n) => Math.round(n * 10000) / 10000;
const round2 = (n) => Math.round(n * 100) / 100;
const num = (v) => {
    if (v === null || v === undefined || v === '') return NaN;
    const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : NaN;
};

// ---------------------------------------------------------------------------
// Keys (identical in billMatch.ts and in SQL stock_bill_key / stock_bill_vendor_key)
// ---------------------------------------------------------------------------

/**
 * One key per way of writing the same bill text: ASCII letters lower-cased, then everything
 * that is not a-z, 0-9 or the Thai block removed (spaces, dots, brackets, x, ×...).
 * "ARO พริกไทยเม็ดดำ 500ก." and "aro พริกไทยเม็ดดำ 500 ก" give the same key.
 */
export const billKey = (text) => String(text ?? '')
    .replace(/[A-Z]/g, (c) => c.toLowerCase())
    .replace(/[^a-z0-9\u0E00-\u0E7F]/g, '');

/** Any of these inside a vendor's key means the bill is from Makro (CP Axtra). */
export const MAKRO_MARKERS = Object.freeze([
    'makro', 'แม็คโคร', 'แมคโคร', 'แม็กโคร', 'แมกโคร',
    'ซีพีแอ็กซ์ตร้า', 'ซีพีแอกซ์ตร้า', 'ซีพีแอ็กซ์ตรา', 'cpaxtra', 'axtra',
]);
/** Company words dropped from other vendors' keys (longest first). */
export const COMPANY_WORDS = Object.freeze(['ห้างหุ้นส่วนจำกัด', 'สำนักงานใหญ่', 'บริษัท', 'จำกัด', 'มหาชน', 'หจก']);
export const UNKNOWN_VENDOR = 'other';

/**
 * Vendor key: 'makro' for every Makro / CP Axtra spelling and branch, otherwise the vendor's
 * key without company words and branch ("สาขาที่ 00012"). Empty -> 'other'.
 */
export const vendorKey = (vendor) => {
    const k = billKey(vendor);
    if (!k) return UNKNOWN_VENDOR;
    if (MAKRO_MARKERS.some((m) => k.includes(m))) return 'makro';
    let v = k.replace(/สาขา.*$/, '');
    for (const w of COMPANY_WORDS) v = v.split(w).join('');
    return v || k;
};

/** What the vendor field on the receive page should say for this bill. */
export const vendorLabel = (vendor) => (vendorKey(vendor) === 'makro' ? 'Makro' : String(vendor || '').trim());

// ---------------------------------------------------------------------------
// Units: grams or millilitres in one bill unit and in one counted stock unit
// ---------------------------------------------------------------------------

const MEASURE = {
    g: ['mass', 1], kg: ['mass', 1000], ml: ['volume', 1], l: ['volume', 1000],
};
const BILL_UNIT_CODES = {
    g: 'g', gr: 'g', 'ก': 'g', 'กรัม': 'g',
    kg: 'kg', 'กก': 'kg', 'กิโล': 'kg', 'กิโลกรัม': 'kg',
    ml: 'ml', 'มล': 'ml', 'มิลลิลิตร': 'ml', cc: 'ml',
    l: 'l', lt: 'l', ltr: 'l', 'ล': 'l', 'ลิตร': 'l',
};
/** 'กก.' -> 'kg', 'มล.' -> 'ml'; anything else (ชิ้น, แพ็ค, EA) -> null. */
export const measureUnit = (unit) => BILL_UNIT_CODES[billKey(unit)] || null;

/** Content of one counted unit of a stock item: { kind: 'mass'|'volume', base: g|ml } or null. */
export const stockUnitContent = (item) => {
    if (!item) return null;
    const counted = measureUnit(item.unit || item.pack_unit);
    if (counted) return { kind: MEASURE[counted][0], base: MEASURE[counted][1] };
    const usage = measureUnit(item.usage_unit);
    const per = Number(usagePerStockUnit(item)) || 0;
    if (usage && per > 0) return { kind: MEASURE[usage][0], base: round4(per * MEASURE[usage][1]) };
    const pack = measureUnit(item.pack_unit);
    const size = Number(item.pack_size) || 0;
    if (pack && size > 0) return { kind: MEASURE[pack][0], base: round4(size * MEASURE[pack][1]) };
    return null;
};

// "500ก." "1.5ล." "1,000 มล." "2กก" "500 g" followed by an optional "x6" / "×6". A unit written
// without its dot must not run into a Thai word ("2 ลัง" is not 2 litres).
const SIZE_RE = /(\d{1,3}(?:,\d{3})+|\d+(?:[.,]\d+)?)\s*(?:(กก\.|ก\.|มล\.|ล\.)|(กิโลกรัม|กรัม|ลิตร|มิลลิลิตร|กก|มล|kg|ml|gr|ltr|lt|cc|g|l|ก|ล)(?![a-wyz\u0E00-\u0E7F]))(?:\s*[x×*]\s*(\d+))?/i;

const sizeNumber = (text) => num(/^\d{1,3}(,\d{3})+$/.test(text) ? text.replace(/,/g, '') : text.replace(',', '.'));

/** Content of one bill unit: the unit itself when it is a weight / volume, else the size in the name. */
export const billUnitContent = (billUnit, billName) => {
    const u = measureUnit(billUnit);
    if (u) return { kind: MEASURE[u][0], base: MEASURE[u][1], exact: true };
    const m = String(billName || '').match(SIZE_RE);
    if (!m) return null;
    const size = sizeNumber(m[1]);
    const unit = measureUnit(m[2] || m[3]);
    if (!unit || !(size > 0)) return null;
    const times = m[4] ? Number(m[4]) : 1;
    return { kind: MEASURE[unit][0], base: round4(size * MEASURE[unit][1] * (times > 0 ? times : 1)), exact: false };
};

const WHOLE_TOLERANCE = 0.1;

/**
 * Counted stock units per bill unit worked out from sizes, or null when either size is unknown.
 * exact = the bill unit itself is a weight / volume (a weighed line), so the maths is certain.
 */
export const measureFactor = (item, billUnit, billName) => {
    const stock = stockUnitContent(item);
    const bill = billUnitContent(billUnit, billName);
    if (!stock || !bill || stock.kind !== bill.kind || !(stock.base > 0)) return null;
    const ratio = bill.base / stock.base;
    // Counted in bottles / cans: a 700 ml bottle on the bill is one 680 ml bottle in stock, not 1.03
    const whole = Math.round(ratio);
    const containers = !bill.exact && !measureUnit(item.unit || item.pack_unit);
    const factor = containers && whole >= 1 && Math.abs(ratio - whole) / whole <= WHOLE_TOLERANCE ? whole : round4(ratio);
    return { factor, exact: bill.exact };
};

/** Bill quantity x factor, in the stock item's counted unit. */
export const toStockQty = (billQty, factor) => {
    const q = num(billQty);
    const f = num(factor);
    return Number.isFinite(q) && Number.isFinite(f) && q > 0 && f > 0 ? round4(q * f) : 0;
};

// ---------------------------------------------------------------------------
// The matching ladder (identical in billMatch.ts)
// ---------------------------------------------------------------------------

const FACTOR_TOLERANCE = 0.02;
const validFactor = (f) => { const n = num(f); return Number.isFinite(n) && n > 0 && n <= 100000 ? round4(n) : null; };

/**
 * Turn the model's lines into review rows.
 *   lines    [{ line_no, code, bill_name, qty, bill_unit, line_total, kind, item, confidence,
 *               alternatives, factor, note }]   item / alternatives are the 1-based numbers of
 *             the list sent to the model
 *   items    the list sent, in order: [{ id, name, unit, pack_size, pack_unit, usage_unit,
 *             conversion_factor, item_type, makro_id }]
 *   aliases  stock_bill_aliases rows for this vendor: [{ code, name_key, stock_item_id, factor }]
 * Every stock_item_id in the result exists in `items` (made-up numbers are dropped).
 * source: 'remembered' (staff confirmed this line before), 'code' (Makro code on the item),
 * 'suggested' (the model's pick, needs a tap), 'none' (nothing fits yet).
 * check: the quantity factor is a guess or disagrees with the sizes; the row needs a look.
 */
export const applyMatchLadder = (lines = [], items = [], aliases = []) => {
    const byNo = new Map(items.map((it, i) => [i + 1, it]));
    const byId = new Map(items.map((it) => [it.id, it]));
    const byCode = new Map();
    for (const it of items) {
        const k = billKey(it.makro_id);
        if (!k) continue;
        byCode.set(k, byCode.has(k) ? null : it); // two items on one code: no code match
    }
    const aliasByCode = new Map();
    const aliasByName = new Map();
    for (const a of aliases || []) {
        if (a?.stock_item_id && !byId.has(a.stock_item_id)) continue; // item gone or not receivable
        const code = billKey(a?.code);
        const name = billKey(a?.name_key);
        if (code) aliasByCode.set(code, a);
        else if (name) aliasByName.set(name, a);
    }

    return (lines || []).map((l, idx) => {
        const code = String(l?.code ?? '').trim();
        const billName = String(l?.bill_name ?? '').trim();
        const qty = num(l?.qty);
        const lineTotal = num(l?.line_total);
        const billUnit = String(l?.bill_unit ?? '').trim();
        const modelItem = Number.isInteger(l?.item) ? byNo.get(l.item) || null : null;
        const modelFactor = validFactor(l?.factor);
        const alternativesFrom = (exclude) => [...new Set((Array.isArray(l?.alternatives) ? l.alternatives : [])
            .map((n) => byNo.get(n)?.id).filter(Boolean))]
            .filter((id) => id !== exclude).slice(0, 2);
        const base = {
            line_no: Number.isInteger(l?.line_no) ? l.line_no : idx + 1,
            code,
            bill_name: billName,
            qty: Number.isFinite(qty) ? qty : 0,
            bill_unit: billUnit,
            line_total: Number.isFinite(lineTotal) ? round2(lineTotal) : null,
            note: String(l?.note ?? '').trim(),
        };
        const sized = (item, factor) => {
            const m = measureFactor(item, billUnit, billName);
            if (m?.exact) return { factor: m.factor, check: false };
            if (factor && m && Math.abs(m.factor - factor) / m.factor > FACTOR_TOLERANCE) return { factor, check: true };
            if (factor) return { factor, check: false };
            if (m) return { factor: m.factor, check: false };
            return { factor: 1, check: true };
        };
        const row = (kind, item, source, confidence, factorInfo, alternatives) => ({
            ...base,
            kind,
            stock_item_id: item?.id || null,
            source,
            confidence,
            alternatives,
            factor: factorInfo.factor,
            stock_qty: kind === 'stock' ? toStockQty(base.qty, factorInfo.factor) : 0,
            check: factorInfo.check,
        });

        // 1. remembered: staff confirmed this bill line before
        const alias = (billKey(code) && aliasByCode.get(billKey(code))) || aliasByName.get(billKey(billName));
        if (alias) {
            if (!alias.stock_item_id) return row('not_stock', null, 'remembered', 1, { factor: 1, check: false }, []);
            const item = byId.get(alias.stock_item_id);
            const remembered = validFactor(alias.factor);
            const m = measureFactor(item, billUnit, billName);
            const f = m?.exact ? { factor: m.factor, check: false } : { factor: remembered || 1, check: !remembered };
            return row('stock', item, 'remembered', 1, f, alternativesFrom(item.id));
        }
        // 2. the Makro code printed on the line is the code saved on exactly one item
        const coded = billKey(code) ? byCode.get(billKey(code)) : null;
        if (coded) {
            const f = sized(coded, modelItem?.id === coded.id ? modelFactor : null);
            return row('stock', coded, 'code', Math.max(num(l?.confidence) || 0, 0.95), f, alternativesFrom(coded.id));
        }
        // 3. the model's suggestion
        const conf = Math.min(Math.max(num(l?.confidence) || 0, 0), 1);
        if (l?.kind === 'not_stock' && !modelItem) return row('not_stock', null, 'suggested', conf, { factor: 1, check: false }, alternativesFrom(null));
        if (modelItem) return row('stock', modelItem, 'suggested', conf, sized(modelItem, modelFactor), alternativesFrom(modelItem.id));
        return row('unknown', null, 'none', conf, { factor: 1, check: false }, alternativesFrom(null));
    });
};

// ---------------------------------------------------------------------------
// Review state (browser only)
// ---------------------------------------------------------------------------

/** Remembered and code matches start confirmed; a suggestion, a guess or a doubt needs a tap. */
export const startsConfirmed = (row) => (row?.source === 'remembered' || row?.source === 'code') && !row?.check
    && (row?.kind === 'not_stock' || Boolean(row?.stock_item_id));

/** A row the staff can confirm: a stock item and a quantity, or marked not stock. */
export const rowReady = (row) => row?.kind === 'not_stock'
    || (row?.kind === 'stock' && Boolean(row?.stock_item_id) && toStockQty(row?.qty, row?.factor) > 0);

const BAHT_SLACK = 1; // rounding on long bills

/**
 * Money on the bill: what the lines add up to, what goes into stock, what is skipped and what is
 * still waiting for a tap. linesMatchBill: the lines read add up to the printed total.
 */
export const billTotals = (rows = [], billTotal = null) => {
    let lines = 0; let received = 0; let skipped = 0; let pending = 0; let unpriced = 0;
    for (const r of rows || []) {
        const t = num(r?.line_total);
        if (!Number.isFinite(t)) { unpriced += 1; continue; }
        lines += t;
        if (r.confirmed && r.kind === 'not_stock') skipped += t;
        else if (r.confirmed && rowReady(r)) received += t;
        else pending += t;
    }
    const total = num(billTotal);
    const hasTotal = Number.isFinite(total) && total > 0;
    const diff = hasTotal ? round2(total - lines) : null;
    return {
        billTotal: hasTotal ? round2(total) : null,
        lines: round2(lines),
        received: round2(received),
        skipped: round2(skipped),
        pending: round2(pending),
        unpriced,
        diff,
        linesMatchBill: hasTotal ? Math.abs(diff) <= BAHT_SLACK : null,
    };
};

/**
 * Confirmed stock rows -> lines in the receive page's shape. One line per stock item (two bill
 * lines of the same eggs add up); the price is kept only when every bill line for it has one.
 */
export const rowsToReceiveLines = (rows = [], makeKey = () => `b${Math.random().toString(36).slice(2)}`) => {
    const byItem = new Map();
    for (const r of rows || []) {
        if (!r?.confirmed || r.kind !== 'stock' || !r.stock_item_id) continue;
        const q = toStockQty(r.qty, r.factor);
        if (!(q > 0)) continue;
        const prev = byItem.get(r.stock_item_id) || { qty: 0, total: 0, priced: true, names: [] };
        const t = num(r.line_total);
        prev.qty += q;
        if (Number.isFinite(t)) prev.total += t; else prev.priced = false;
        if (r.bill_name && !prev.names.includes(r.bill_name)) prev.names.push(r.bill_name);
        byItem.set(r.stock_item_id, prev);
    }
    return [...byItem.entries()].map(([stockItemId, v]) => ({
        key: makeKey(),
        stockItemId,
        quantity: String(round4(v.qty)),
        lineTotal: v.priced ? String(round2(v.total)) : '',
        updateCost: true,
        fromBill: true,
        billText: v.names.join(' + '),
    }));
};

/**
 * Lines to remember (save_stock_bill_aliases). Only rows staff confirmed, and a stock row only
 * while its item is still on the receive sheet (a line deleted there was not received).
 */
export const aliasPayload = (rows = [], keptItemIds = null) => (rows || [])
    .filter((r) => r?.confirmed && (r.kind === 'not_stock' || (r.kind === 'stock' && r.stock_item_id)))
    .filter((r) => r.kind === 'not_stock' || !keptItemIds || keptItemIds.has(r.stock_item_id))
    .filter((r) => billKey(r.code) || billKey(r.bill_name))
    .map((r) => ({
        code: String(r.code || '').trim() || null,
        name: String(r.bill_name || '').trim() || null,
        stock_item_id: r.kind === 'stock' ? r.stock_item_id : null,
        factor: r.kind === 'stock' ? (validFactor(r.factor) || 1) : 1,
    }));

/** Plain Thai for an edge function failure. */
export const billErrorText = (code, status) => {
    const c = String(code || '');
    if (c === 'EXPENSE_NOT_FOUND') return 'ไม่พบค่าใช้จ่ายนี้ในบัญชี';
    // Supabase answers 404 { code: 'NOT_FOUND' } for a function that is not deployed
    if (status === 404 || c === 'NOT_FOUND') return 'ยังไม่ได้ติดตั้งระบบอ่านบิล';
    if (c === 'UNAUTHORIZED') return 'ต้องเข้าสู่ระบบก่อน';
    if (c === 'FORBIDDEN') return 'บัญชีนี้ไม่ใช่พนักงานหลังร้าน อ่านบิลไม่ได้';
    if (c === 'NO_IMAGE') return 'ค่าใช้จ่ายนี้ไม่มีรูปบิล ถ่ายรูปบิลใหม่แทนได้';
    if (c === 'PAYLOAD_TOO_LARGE') return 'รูปบิลใหญ่เกินไป ลองถ่ายใหม่หรือส่งทีละหน้า';
    if (c === 'BAD_FILE') return 'ไฟล์นี้อ่านไม่ได้ ใช้รูปถ่ายหรือ PDF';
    if (c === 'AI_DISABLED') return 'ระบบ AI ปิดอยู่ ใส่รายการเองได้ตามปกติ';
    if (c === 'NO_LINES') return 'อ่านรายการในบิลไม่ได้ ลองถ่ายให้ชัดและเห็นทั้งบิล';
    if (c === 'ABORTED') return 'ยกเลิกแล้ว';
    if (c === 'TIMEOUT') return 'อ่านนานเกินไป ลองใหม่อีกครั้ง';
    return 'อ่านบิลไม่สำเร็จ ลองใหม่ หรือใส่รายการเอง';
};
