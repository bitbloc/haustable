// stock-bill-match: keys, unit rules and the matching ladder. Pure module (no Deno APIs, no
// network), so the app's vitest suite loads it.
//
// TWIN of src/utils/stockBillMatch.js (billKey, vendorKey, stockUnitContent, billUnitContent,
// measureFactor, toStockQty, applyMatchLadder) and of SQL stock_bill_key / stock_bill_vendor_key
// in supabase/migrations/20261130100000_stock_bill_aliases.sql. stock_bill_match.test.js checks
// the copies agree. usagePerStockUnit below is a port of src/utils/recipeGraph.js (same as SQL
// stock_usage_per_count_unit); the test checks that too.

// deno-lint-ignore-file no-explicit-any

const round4 = (n: number) => Math.round(n * 10000) / 10000
const round2 = (n: number) => Math.round(n * 100) / 100
const num = (v: unknown): number => {
  if (v === null || v === undefined || v === '') return NaN
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, '').trim())
  return Number.isFinite(n) ? n : NaN
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

export const billKey = (text: unknown): string => String(text ?? '')
  .replace(/[A-Z]/g, (c) => c.toLowerCase())
  .replace(/[^a-z0-9\u0E00-\u0E7F]/g, '')

export const MAKRO_MARKERS = Object.freeze([
  'makro', 'แม็คโคร', 'แมคโคร', 'แม็กโคร', 'แมกโคร',
  'ซีพีแอ็กซ์ตร้า', 'ซีพีแอกซ์ตร้า', 'ซีพีแอ็กซ์ตรา', 'cpaxtra', 'axtra',
])
export const COMPANY_WORDS = Object.freeze(['ห้างหุ้นส่วนจำกัด', 'สำนักงานใหญ่', 'บริษัท', 'จำกัด', 'มหาชน', 'หจก'])
export const UNKNOWN_VENDOR = 'other'

export const vendorKey = (vendor: unknown): string => {
  const k = billKey(vendor)
  if (!k) return UNKNOWN_VENDOR
  if (MAKRO_MARKERS.some((m) => k.includes(m))) return 'makro'
  let v = k.replace(/สาขา.*$/, '')
  for (const w of COMPANY_WORDS) v = v.split(w).join('')
  return v || k
}

// ---------------------------------------------------------------------------
// usage_unit per counted unit (port of recipeGraph.js usagePerStockUnit)
// ---------------------------------------------------------------------------

const UNIT_CODES: Record<string, string> = {
  g: 'g', 'กรัม': 'g', 'ก.': 'g', kg: 'kg', 'กก.': 'kg', 'กก': 'kg', 'กิโลกรัม': 'kg', mg: 'mg', 'ขีด': 'ขีด',
  ml: 'ml', 'มล.': 'ml', 'มล': 'ml', 'มิลลิลิตร': 'ml', l: 'l', 'ลิตร': 'l', 'ล.': 'l',
  gallon: 'gallon', 'แกลลอน': 'gallon', 'แกลอน': 'gallon',
  bottle: 'bottle', 'ขวด': 'bottle', can: 'can', 'กระป๋อง': 'can', pcs: 'pcs', piece: 'pcs', 'ชิ้น': 'pcs',
  pack: 'pack', 'แพ็ค': 'pack', 'แพค': 'pack', crate: 'crate', 'ลัง': 'crate', box: 'box', 'กล่อง': 'box',
  bag: 'bag', 'ถุง': 'bag', glass: 'glass', 'แก้ว': 'glass',
  portion: 'portion', potion: 'portion', 'สูตร': 'portion',
}
const unitCode = (u: unknown) => { const k = String(u || '').trim().toLowerCase(); return UNIT_CODES[k] || k }
const MEASURE_BASE: Record<string, [string, number]> = {
  g: ['mass', 1], kg: ['mass', 1000], mg: ['mass', 0.001], 'ขีด': ['mass', 100], lb: ['mass', 453.592], oz: ['mass', 28.3495],
  ml: ['volume', 1], l: ['volume', 1000], oz_fl: ['volume', 29.5735], cup: ['volume', 240], tbsp: ['volume', 15], tsp: ['volume', 5],
}
const MEASURE_UNITS = new Set([...Object.keys(MEASURE_BASE), 'gallon', 'shot'])
const pf = (v: unknown, fallback = 0) => { const n = parseFloat(String(v)); return Number.isFinite(n) ? n : fallback }
const itemType = (item: any) => {
  if (!item) return 'raw'
  if (item.item_type === 'raw' || item.item_type === 'prep' || item.item_type === 'recipe') return item.item_type
  return item.is_base_recipe ? 'recipe' : 'raw'
}

export const usagePerStockUnit = (item: any): number => {
  const factor = pf(item?.conversion_factor, 1) || 1
  if (itemType(item) !== 'raw') return factor
  const pk = unitCode(item?.pack_unit)
  const cu = unitCode(item?.unit || item?.pack_unit)
  const uu = unitCode(item?.usage_unit)
  const packSize = pf(item?.pack_size, 0)
  const pm = MEASURE_BASE[pk]
  const cm = MEASURE_BASE[cu]
  if (pm && cm && pm[0] === cm[0]) return cm[1] / pm[1] * factor
  if (cu === pk) return factor
  if (MEASURE_UNITS.has(pk) && packSize > 0) return packSize * factor
  if (packSize > 0 && cu !== uu) return packSize * factor
  return factor
}

// ---------------------------------------------------------------------------
// Units on the bill
// ---------------------------------------------------------------------------

const MEASURE: Record<string, [string, number]> = { g: ['mass', 1], kg: ['mass', 1000], ml: ['volume', 1], l: ['volume', 1000] }
const BILL_UNIT_CODES: Record<string, string> = {
  g: 'g', gr: 'g', 'ก': 'g', 'กรัม': 'g',
  kg: 'kg', 'กก': 'kg', 'กิโล': 'kg', 'กิโลกรัม': 'kg',
  ml: 'ml', 'มล': 'ml', 'มิลลิลิตร': 'ml', cc: 'ml',
  l: 'l', lt: 'l', ltr: 'l', 'ล': 'l', 'ลิตร': 'l',
}
export const measureUnit = (unit: unknown): string | null => BILL_UNIT_CODES[billKey(unit)] || null

export type Content = { kind: string; base: number }

export const stockUnitContent = (item: any): Content | null => {
  if (!item) return null
  const counted = measureUnit(item.unit || item.pack_unit)
  if (counted) return { kind: MEASURE[counted][0], base: MEASURE[counted][1] }
  const usage = measureUnit(item.usage_unit)
  const per = Number(usagePerStockUnit(item)) || 0
  if (usage && per > 0) return { kind: MEASURE[usage][0], base: round4(per * MEASURE[usage][1]) }
  const pack = measureUnit(item.pack_unit)
  const size = Number(item.pack_size) || 0
  if (pack && size > 0) return { kind: MEASURE[pack][0], base: round4(size * MEASURE[pack][1]) }
  return null
}

const SIZE_RE = /(\d{1,3}(?:,\d{3})+|\d+(?:[.,]\d+)?)\s*(?:(กก\.|ก\.|มล\.|ล\.)|(กิโลกรัม|กรัม|ลิตร|มิลลิลิตร|กก|มล|kg|ml|gr|ltr|lt|cc|g|l|ก|ล)(?![a-wyz\u0E00-\u0E7F]))(?:\s*[x×*]\s*(\d+))?/i
const sizeNumber = (text: string) => num(/^\d{1,3}(,\d{3})+$/.test(text) ? text.replace(/,/g, '') : text.replace(',', '.'))

export const billUnitContent = (billUnit: unknown, billName: unknown): (Content & { exact: boolean }) | null => {
  const u = measureUnit(billUnit)
  if (u) return { kind: MEASURE[u][0], base: MEASURE[u][1], exact: true }
  const m = String(billName || '').match(SIZE_RE)
  if (!m) return null
  const size = sizeNumber(m[1])
  const unit = measureUnit(m[2] || m[3])
  if (!unit || !(size > 0)) return null
  const times = m[4] ? Number(m[4]) : 1
  return { kind: MEASURE[unit][0], base: round4(size * MEASURE[unit][1] * (times > 0 ? times : 1)), exact: false }
}

const WHOLE_TOLERANCE = 0.1

export const measureFactor = (item: any, billUnit: unknown, billName: unknown) => {
  const stock = stockUnitContent(item)
  const bill = billUnitContent(billUnit, billName)
  if (!stock || !bill || stock.kind !== bill.kind || !(stock.base > 0)) return null
  const ratio = bill.base / stock.base
  const whole = Math.round(ratio)
  const containers = !bill.exact && !measureUnit(item.unit || item.pack_unit)
  const factor = containers && whole >= 1 && Math.abs(ratio - whole) / whole <= WHOLE_TOLERANCE ? whole : round4(ratio)
  return { factor, exact: bill.exact }
}

export const toStockQty = (billQty: unknown, factor: unknown): number => {
  const q = num(billQty)
  const f = num(factor)
  return Number.isFinite(q) && Number.isFinite(f) && q > 0 && f > 0 ? round4(q * f) : 0
}

// ---------------------------------------------------------------------------
// The matching ladder
// ---------------------------------------------------------------------------

const FACTOR_TOLERANCE = 0.02
const validFactor = (f: unknown) => { const n = num(f); return Number.isFinite(n) && n > 0 && n <= 100000 ? round4(n) : null }

export type MatchRow = {
  line_no: number
  code: string
  bill_name: string
  qty: number
  bill_unit: string
  line_total: number | null
  note: string
  kind: 'stock' | 'not_stock' | 'unknown'
  stock_item_id: string | null
  source: 'remembered' | 'code' | 'suggested' | 'none'
  confidence: number
  alternatives: string[]
  factor: number
  stock_qty: number
  check: boolean
}

export const applyMatchLadder = (lines: any[] = [], items: any[] = [], aliases: any[] = []): MatchRow[] => {
  const byNo = new Map(items.map((it, i) => [i + 1, it]))
  const byId = new Map(items.map((it) => [it.id, it]))
  const byCode = new Map<string, any>()
  for (const it of items) {
    const k = billKey(it.makro_id)
    if (!k) continue
    byCode.set(k, byCode.has(k) ? null : it)
  }
  const aliasByCode = new Map<string, any>()
  const aliasByName = new Map<string, any>()
  for (const a of aliases || []) {
    if (a?.stock_item_id && !byId.has(a.stock_item_id)) continue
    const code = billKey(a?.code)
    const name = billKey(a?.name_key)
    if (code) aliasByCode.set(code, a)
    else if (name) aliasByName.set(name, a)
  }

  return (lines || []).map((l: any, idx: number) => {
    const code = String(l?.code ?? '').trim()
    const billName = String(l?.bill_name ?? '').trim()
    const qty = num(l?.qty)
    const lineTotal = num(l?.line_total)
    const billUnit = String(l?.bill_unit ?? '').trim()
    const modelItem = Number.isInteger(l?.item) ? byNo.get(l.item) || null : null
    const modelFactor = validFactor(l?.factor)
    const alternativesFrom = (exclude: string | null) => [...new Set((Array.isArray(l?.alternatives) ? l.alternatives : [])
      .map((n: number) => byNo.get(n)?.id).filter(Boolean))]
      .filter((id) => id !== exclude).slice(0, 2) as string[]
    const base = {
      line_no: Number.isInteger(l?.line_no) ? l.line_no : idx + 1,
      code,
      bill_name: billName,
      qty: Number.isFinite(qty) ? qty : 0,
      bill_unit: billUnit,
      line_total: Number.isFinite(lineTotal) ? round2(lineTotal) : null,
      note: String(l?.note ?? '').trim(),
    }
    const sized = (item: any, factor: number | null) => {
      const m = measureFactor(item, billUnit, billName)
      if (m?.exact) return { factor: m.factor, check: false }
      if (factor && m && Math.abs(m.factor - factor) / m.factor > FACTOR_TOLERANCE) return { factor, check: true }
      if (factor) return { factor, check: false }
      if (m) return { factor: m.factor, check: false }
      return { factor: 1, check: true }
    }
    const row = (kind: MatchRow['kind'], item: any, source: MatchRow['source'], confidence: number,
      f: { factor: number; check: boolean }, alternatives: string[]): MatchRow => ({
      ...base,
      kind,
      stock_item_id: item?.id || null,
      source,
      confidence,
      alternatives,
      factor: f.factor,
      stock_qty: kind === 'stock' ? toStockQty(base.qty, f.factor) : 0,
      check: f.check,
    })

    const alias = (billKey(code) && aliasByCode.get(billKey(code))) || aliasByName.get(billKey(billName))
    if (alias) {
      if (!alias.stock_item_id) return row('not_stock', null, 'remembered', 1, { factor: 1, check: false }, [])
      const item = byId.get(alias.stock_item_id)
      const remembered = validFactor(alias.factor)
      const m = measureFactor(item, billUnit, billName)
      const f = m?.exact ? { factor: m.factor, check: false } : { factor: remembered || 1, check: !remembered }
      return row('stock', item, 'remembered', 1, f, alternativesFrom(item.id))
    }
    const coded = billKey(code) ? byCode.get(billKey(code)) : null
    if (coded) {
      const f = sized(coded, modelItem?.id === coded.id ? modelFactor : null)
      return row('stock', coded, 'code', Math.max(num(l?.confidence) || 0, 0.95), f, alternativesFrom(coded.id))
    }
    const conf = Math.min(Math.max(num(l?.confidence) || 0, 0), 1)
    if (l?.kind === 'not_stock' && !modelItem) return row('not_stock', null, 'suggested', conf, { factor: 1, check: false }, alternativesFrom(null))
    if (modelItem) return row('stock', modelItem, 'suggested', conf, sized(modelItem, modelFactor), alternativesFrom(modelItem.id))
    return row('unknown', null, 'none', conf, { factor: 1, check: false }, alternativesFrom(null))
  })
}

/** Sum of the lines read vs the printed total (header check returned with the rows). */
export const linesSum = (rows: MatchRow[]) => round2(rows.reduce((s, r) => s + (Number.isFinite(r.line_total as number) ? Number(r.line_total) : 0), 0))
