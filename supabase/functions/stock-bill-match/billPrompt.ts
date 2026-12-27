// stock-bill-match: prompt, output schema, request builder and answer parser.
// Pure module (no Deno APIs, no network), so the app's vitest suite loads it.
//
// The prompt carries no shop data (the repo is public): the stock list, remembered lines and the
// bill pages go in the user message of each call.

// deno-lint-ignore-file no-explicit-any
import { usagePerStockUnit } from './billMatch.ts'

// Reading a printed bill and matching brand names to the shop's own item names is accuracy work:
// Opus 5.5 (same as receipt OCR, owner decision 2026-11-26). Medium effort: the matching and the
// pack-size maths need some reasoning; 'low' is the lever if bills take too long.
export const BILL_MODEL = 'claude-opus-5-5'
export const BILL_EFFORT = 'medium'
export const BILL_MAX_TOKENS = 16000
export const BILL_TIMEOUT_MS = 120_000
export const MAX_FILES = 6
export const MAX_HINTS = 80

export const BILL_SYSTEM = `You read a shop's purchase bill (photos or a PDF; several pages are ONE bill) and match every purchased line to the shop's own stock list.

The shop is a Thai restaurant and bar. Most bills are Makro (CP Axtra) tax invoices; others are market or supplier bills. Bill names are brand and pack names ("BRAND item 500g."); stock names are the shop's own words for the same thing, often without the brand and in a different word order. Read the pages in any orientation.

READ
- Every purchased line on every page, in printed order, line_no from 1. Skip headers, subtotals, VAT summaries, payment, change, member and points lines.
- code: the article / item code printed on that line (Makro prints a numeric code). "" when none is printed. Never invent one.
- bill_name: the line's text as printed, including its pack size ("1.5ล. x6", "500ก.").
- qty and bill_unit: a weighed line (a weight in กก. / kg with a price per kg) has qty = the weight and bill_unit = "กก.". Otherwise qty = how many were sold and bill_unit = the selling unit printed or implied ("ชิ้น", "แพ็ค", "ขวด", "ถุง"); use "ชิ้น" when nothing is printed.
- line_total: baht paid for the line, after a discount printed directly under it (subtract it). null when unreadable.
- A discount or coupon that belongs to no single line: its own line, kind "not_stock", negative line_total.
- vendor: the seller's name as printed. bill_date: YYYY-MM-DD in the Gregorian calendar (a Thai Buddhist year minus 543). bill_total: the grand total paid. "" / null when unreadable.

MATCH (item numbers come only from the STOCK LIST in the message)
- kind "stock" + item: the line is the same product the shop stocks under that item, even when the brand or wording differs. Anything that is in the list is stock, cleaning products included.
- kind "not_stock" + item null: clearly not in the list (equipment, stationery, bags, a cleaner the list does not have, a deposit, a discount line).
- kind "unsure" + item null: it might be stock but no item fits well enough.
- confidence 0..1 for the item chosen. alternatives: up to 2 other item numbers that could also be it, best first ([] when none).
- factor: how many counted units of the chosen item ONE bill_unit adds. Use the item's counted unit and its content from the list. Examples: bill 2 x a 1 kg pack, item counted in packs of 1000 g -> 1; weighed 1.778 กก., item counted in kg -> 1; item counted in packs of 500 g, bill_unit กก. -> 2; a "x6" pack of bottles, item counted per bottle -> 6; an item counted in crates of 12 bottles, bill sells single bottles -> 0.0833. null when the sizes cannot be known.
- REMEMBERED lines in the message were confirmed by staff before: the same bill text means the same item and factor.
- note: a few Thai words only when something needs the staff's eye (e.g. "อ่านจำนวนไม่ชัด"); "" otherwise.`

const nullable = (s: any) => ({ ...s, nullable: true })

// Gemini-style schema: generateWithClaude turns it into Claude structured outputs.
export const BILL_SCHEMA = {
  type: 'OBJECT',
  properties: {
    vendor: { type: 'STRING' },
    bill_date: { type: 'STRING', description: 'YYYY-MM-DD, Gregorian, or ""' },
    bill_total: nullable({ type: 'NUMBER' }),
    lines: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          line_no: { type: 'INTEGER' },
          code: { type: 'STRING' },
          bill_name: { type: 'STRING' },
          qty: { type: 'NUMBER' },
          bill_unit: { type: 'STRING' },
          line_total: nullable({ type: 'NUMBER' }),
          kind: { type: 'STRING', enum: ['stock', 'not_stock', 'unsure'] },
          item: nullable({ type: 'INTEGER' }),
          confidence: { type: 'NUMBER' },
          alternatives: { type: 'ARRAY', items: { type: 'INTEGER' } },
          factor: nullable({ type: 'NUMBER' }),
          note: { type: 'STRING' },
        },
        required: ['line_no', 'code', 'bill_name', 'qty', 'bill_unit', 'line_total', 'kind', 'item', 'confidence', 'alternatives', 'factor', 'note'],
      },
    },
  },
  required: ['vendor', 'bill_date', 'bill_total', 'lines'],
}

const clean = (v: unknown) => String(v ?? '').replace(/[|\n\r\t]+/g, ' ').trim()
const fmt = (n: number) => String(Math.round(n * 10000) / 10000)

/** One line per item: "12|name|category|counted unit|1 pack = 500 g|makro code". Numbers are 1-based. */
export const stockListText = (items: any[]): string => items.map((it, i) => {
  const counted = clean(it.unit || it.pack_unit)
  const usage = clean(it.usage_unit)
  const per = Number(usagePerStockUnit(it)) || 0
  const content = per > 0 && usage && (usage.toLowerCase() !== counted.toLowerCase() || per !== 1)
    ? `1 ${counted} = ${fmt(per)} ${usage}` : ''
  return [i + 1, clean(it.name), clean(it.category), counted, content, clean(it.makro_id)].join('|')
}).join('\n')

/** Remembered lines as hints: "bill text -> 12 x1" / "bill text -> not stock". */
export const hintsText = (aliases: any[], items: any[]): string => {
  const no = new Map(items.map((it, i) => [it.id, i + 1]))
  return (aliases || [])
    .filter((a) => a?.bill_name && (!a.stock_item_id || no.has(a.stock_item_id)))
    .sort((a, b) => (Number(b.confirmed_count) || 0) - (Number(a.confirmed_count) || 0))
    .slice(0, MAX_HINTS)
    .map((a) => `${a.code ? `[${clean(a.code)}] ` : ''}${clean(a.bill_name)} -> ${a.stock_item_id ? `${no.get(a.stock_item_id)} x${fmt(Number(a.factor) || 1)}` : 'not stock'}`)
    .join('\n')
}

export type BillFile = { mime_type: string; data: string }

/** Gemini-shaped generateContent body for generateWithClaude. */
export const buildBillRequest = ({ files, items, aliases = [], vendorHint = '' }: {
  files: BillFile[]; items: any[]; aliases?: any[]; vendorHint?: string
}) => {
  const hints = hintsText(aliases, items)
  const text = [
    vendorHint ? `VENDOR (from the shop's records): ${clean(vendorHint)}` : '',
    `STOCK LIST (number|name|category|counted unit|content of one counted unit|makro code):\n${stockListText(items)}`,
    hints ? `REMEMBERED (bill text -> item number x factor):\n${hints}` : '',
    `The bill: ${files.length} file(s) below.`,
  ].filter(Boolean).join('\n\n')
  return {
    system_instruction: { parts: [{ text: BILL_SYSTEM }] },
    contents: [{
      role: 'user',
      parts: [{ text }, ...files.map((f) => ({ inline_data: { mime_type: f.mime_type, data: f.data } }))],
    }],
    generationConfig: {
      response_mime_type: 'application/json',
      responseSchema: BILL_SCHEMA,
      maxOutputTokens: BILL_MAX_TOKENS,
      thinkingConfig: { thinkingLevel: BILL_EFFORT },
    },
  }
}

const toNum = (v: unknown) => {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}

/** Parse the answer text. Throws 'BAD_ANSWER' when it is not the expected object. */
export const parseBillAnswer = (text: string) => {
  let obj: any = null
  try {
    obj = JSON.parse(text)
  } catch {
    const m = String(text || '').match(/\{[\s\S]*\}/)
    if (m) { try { obj = JSON.parse(m[0]) } catch { obj = null } }
  }
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.lines)) throw new Error('BAD_ANSWER')
  const date = String(obj.bill_date || '').trim()
  return {
    vendor: String(obj.vendor || '').trim(),
    bill_date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '',
    bill_total: toNum(obj.bill_total),
    lines: obj.lines
      .filter((l: any) => l && typeof l === 'object' && String(l.bill_name || '').trim())
      .map((l: any, i: number) => ({
        line_no: Number.isInteger(l.line_no) ? l.line_no : i + 1,
        code: String(l.code ?? '').trim(),
        bill_name: String(l.bill_name ?? '').trim(),
        qty: toNum(l.qty) ?? 0,
        bill_unit: String(l.bill_unit ?? '').trim(),
        line_total: toNum(l.line_total),
        kind: ['stock', 'not_stock', 'unsure'].includes(l.kind) ? l.kind : 'unsure',
        item: Number.isInteger(l.item) ? l.item : null,
        confidence: toNum(l.confidence) ?? 0,
        alternatives: Array.isArray(l.alternatives) ? l.alternatives.filter((n: unknown) => Number.isInteger(n)) : [],
        factor: toNum(l.factor),
        note: String(l.note ?? '').trim(),
      })),
  }
}
