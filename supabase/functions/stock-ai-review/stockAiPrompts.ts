// Stock AI review: prompts, output schemas, batch request builders, result parsers and
// Telegram text. Pure module (no Deno APIs, no network), so the app's vitest suite loads it.
//
// The two jobs only SUGGEST. Nothing here writes stock, recipes or the ledger.
// Prompts carry no shop figures (the repo is public): the day's data goes in the user message.

import { amountText, thaiDay } from '../telegram-report/stockClosing.ts'
import type { ItemUnits } from '../telegram-report/stockClosing.ts'

// Owner decision 2026-11-29: Opus 5.5 for both jobs, Message Batches API (50% off).
export const STOCK_AI_MODEL = 'claude-opus-5-5'
// Opus 5.5 defaults to medium; set explicitly. Raise the daily one to 'high' only if real
// outputs show medium missing causes (not measured yet: no API key was available while building).
export const DAILY_EFFORT = 'medium'
export const WEEKLY_EFFORT = 'medium'
export const DAILY_MAX_TOKENS = 16000
export const WEEKLY_MAX_TOKENS = 32000
/** Recipes per weekly request: a first run (all recipes) becomes a few requests in one batch. */
export const WEEKLY_CHUNK = 40
export const DAILY_TELEGRAM_CAP = 8
export const WEEKLY_TELEGRAM_CAP = 12

export type JobKind = 'daily_variance' | 'weekly_recipe'

// ---------------------------------------------------------------------------
// Context shapes (as returned by the SQL functions in 20261129200000_stock_ai_review.sql)
// ---------------------------------------------------------------------------

export type VarianceItem = {
  i: number
  id?: string
  n: string
  cat?: string | null
  t?: string | null
  u?: string | null
  pu?: string | null
  uu?: string | null
  per?: number | null
  cf?: number | null
  yld?: number | null
  uc?: number | null
  live?: boolean
  op?: number | null
  os?: string | null
  rc?: number | null
  pr?: number | null
  up?: number | null
  ws?: number | null
  oo?: number | null
  su?: number | null
  ex?: number | null
  ct?: number | null
  v: number
  vb?: number | null
  h?: Array<[string, number, number, number, number, number]>
  m?: Array<[string, number | null, string | null, number, number]>
  b?: Array<[string, number, string]>
}

export type VarianceContext = {
  day: string
  th?: { pct: number; baht: number }
  counted: number
  abnormal: number
  sent?: number
  items: VarianceItem[]
  exp?: Array<[string, string, string, number]>
}

export type RecipeLine = [number, number, string] | [number, number, string, string]
export type Recipe = {
  i: number
  k: 'm' | 'b'
  n: string
  c?: string | null
  p?: number | null
  tc?: number | null
  y?: [number, string] | null
  l: RecipeLine[]
}
export type IngredientRow = [number, string, string, string, string, number | null, number | null, number | null, [number, string] | null]
export type RecipeContext = {
  since: string | null
  menus: number
  bases: number
  lines: number
  recipes: Recipe[]
  ing: IngredientRow[]
}

// ---------------------------------------------------------------------------
// Prompts (stable: system; the day's data: user message)
// ---------------------------------------------------------------------------

export const DAILY_SYSTEM = `You review the daily stock reconciliation of a Thai restaurant and bar and explain, item by item, why a counted stock figure differs from what the system expected. Your output is advice for the owner; nothing you say is applied automatically.

How the shop records stock
- Stock is counted in count units (the unit it is bought and counted in: kg, bottle, bag...). Recipes are written in usage units (g, ml, piece...). "per" = usage units in one count unit.
- "yld" is the yield %: the usable share after trimming or squeezing. A recipe line of q usage units takes q / (yld/100) from stock.
- Every sale explodes the menu recipe into ingredient usage ("su", sales usage). Base/prep recipes (sauces, juices, syrups) are produced in batches: producing records "pr" on the base and "up" (used in production) on its raw ingredients.
- "live" = sales usage is also posted to the ledger as it happens. It does not change the formula below.
- Reconciliation for one shop day (05:00 to 05:00):
  expected close ex = op (opening) + rc (received) + pr (produced) - up (used in production) - ws (waste) - oo (other out) - su (sales usage)
  variance v = ct (counted close) - ex. Negative = shortage (less on the shelf than expected), positive = surplus. vb = v in baht.
  All of these are in count units.

Input (JSON, compact keys)
- day, th (abnormal thresholds: more than pct % of expected AND more than baht; unpriced items: % only), counted (items counted), abnormal (items over the thresholds), items (the abnormal ones, largest baht first), exp (store expenses from the day before to the day after: [MM-DD, title, category, amount]).
- Per item: i (index), n (name), cat, t (raw | prep), u (count unit), pu (pack unit), uu (usage unit), per, cf (conversion factor), yld, uc (cost per count unit), live, op, os (opening source: count | ledger | shadow_carry), rc, pr, up, ws, oo, su, ex, ct, v, vb,
  h = previous counted days [MM-DD, v, vb, su, rc, ws],
  m = menus using it [menu, qty per dish in usage units or null (used through an option or set), unit, dishes sold today, usage today in count units],
  b = base recipes using it [base, qty per batch, unit].

Likely causes and how each looks in the numbers
- recipe_under: the recipe records less than is really used. Shortages on most counted days, same sign, roughly proportional to sales usage (bigger on busy days).
- recipe_over: the recipe records more than is really used. Surpluses on most counted days, proportional to sales.
- unit_or_typo: one huge outlier, often near x10, x1000 or a count-unit / usage-unit mix-up (a count entered in g instead of kg, a pack counted as pieces). Other days look normal.
- missed_receipt: goods arrived but were not received in the system. A surplus with rc = 0, or a shortage followed by a jump at the next count; a matching purchase in exp is strong evidence.
- missed_waste: waste, spoilage or staff meals not recorded. A one-day loss with no change in sales; perishables.
- missed_production: a base was produced (or a raw item used to produce one) without recording it. Surplus on the base with shortage on its raw ingredients, or the reverse.
- count_timing: counts taken at different moments of service, or items counted in the wrong session. Signs alternate from day to day and roughly cancel out.
- loss_unexplained: real loss with no pattern that fits the above (over-portioning, spillage, theft). Say so plainly.
- insufficient_data: too few counted days or numbers that do not point anywhere. Use it rather than guess.

Rules
- Judge each item from its own numbers and history. Cite the numbers that support you (in the item's units, not internal keys).
- confidence: high only when the history clearly shows the pattern; low when it rests on one day.
- Give exactly one concrete action per item. For a recipe fix, name the menu exactly as written in m, the ingredient, the current per-dish quantity and the proposed one in usage units (proposed = current x (sales usage + |shortage|) / sales usage when the shortfall is steady, rounded to a practical amount). Suggest a recipe change only when the pattern repeats over several counted days.
- When the data cannot tell, answer cause insufficient_data, write "ข้อมูลไม่พอ" in why_th and suggest what to check or count next.
- why_th and action.text_th are in Thai, short (one or two sentences), plain words a shop owner uses. Item, menu and ingredient names stay exactly as given.
- One entry per input item, using its index i. No other output.`

export const WEEKLY_SYSTEM = `You audit the recipes of a Thai restaurant and bar for lines that cannot be right. The recipes drive stock deduction and food cost, so one wrong line quietly corrupts both. Your output is advice for the owner; nothing you say is applied automatically.

How recipes are written
- A menu recipe (k "m") lists what one serving takes. A base recipe (k "b": sauce, juice, syrup, prep) lists what one batch takes; y = [batch yield, unit] is what one batch makes.
- Quantities are in the line's unit, normally the ingredient's usage unit (g, ml, piece, bunch...). Stock is counted in the count unit; "per" = usage units in one count unit.
- yield % is the usable share after trimming or squeezing (stock taken = qty / (yield/100)).
- A line can use a base. Then its quantity is in the base's usage unit, and the base's batch yield tells how much one batch makes: a menu line equal to a large share of a batch, or several batches, for one serving is almost certainly wrong.
- Lines marked "t" apply only to takeaway orders (packaging), "d" only to dine-in.

Input (JSON, compact keys)
- recipes: [{i (index), k, n (name), c (category), p (menu price, baht), tc (recipe cost at the last save, baht), y (bases), l: lines [g, qty, unit, scope?]}]
- ing: ingredients [g (index), name, type (raw | prep | recipe), count unit, usage unit, per, yield %, cost per usage unit (baht), base batch yield [qty, unit] or null]

What to flag (issue)
- qty_too_high / qty_too_low: a quantity far outside what one serving (menu) or one batch (base) of that kind of dish plausibly takes, e.g. 5 bunches of a herb in one dish, 3 whole batches of a squeezed juice in one glass.
- scale_error: off by about x10 or x1000 (kg typed as g, decimal point slip).
- wrong_unit: the unit does not fit the ingredient (litres of a spice, pieces of a liquid) or differs from its usage unit in a way that changes the amount.
- missing_core: an ingredient the dish obviously needs is absent (a latte without milk, a fried rice without rice). Only when the name makes it unmistakable.
- duplicate_line: the same ingredient listed twice in one recipe.
- cost_outlier: recipe cost far above the price, or a single line's cost (qty / (yield/100) x cost per usage unit) dominating in a way that cannot be right.
- base_portion: a base used per serving in an amount that does not fit its batch yield.
- other: anything else that is clearly wrong.

Rules
- Flag only lines you are confident are wrong or very likely wrong. Do not flag house style (generous portions, unusual garnishes) or small differences. An empty list is a good answer.
- severity: high = stock or cost badly wrong (x10, missing core, impossible amount); medium = probably wrong, check it; low = worth a look.
- r = recipe index, g = ingredient index of the line (null when the ingredient is missing from the recipe).
- what_th: what looks wrong, citing the quantity and unit. fix_th: the proposed fix. Both in Thai, short and plain. When you propose a new quantity, also give it in "to" with its "unit" (otherwise null).
- When you cannot tell whether a line is wrong, do not flag it. Do not guess at dishes you do not recognise.
- Names stay exactly as given.`

// ---------------------------------------------------------------------------
// Output schemas (structured outputs: every object closed, every property required)
// ---------------------------------------------------------------------------

export const DAILY_CAUSES = [
  'recipe_under', 'recipe_over', 'unit_or_typo', 'missed_receipt', 'missed_waste',
  'missed_production', 'count_timing', 'loss_unexplained', 'insufficient_data',
] as const
export const DAILY_ACTIONS = [
  'fix_recipe', 'fix_unit', 'record_receipt', 'record_waste', 'record_production', 'recount', 'watch',
] as const
export const CONFIDENCE = ['high', 'medium', 'low'] as const
export const WEEKLY_ISSUES = [
  'qty_too_high', 'qty_too_low', 'scale_error', 'wrong_unit', 'missing_core', 'duplicate_line',
  'cost_outlier', 'base_portion', 'other',
] as const
export const SEVERITY = ['high', 'medium', 'low'] as const

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] })

export const DAILY_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          i: { type: 'integer', description: 'Index of the input item' },
          cause: { type: 'string', enum: [...DAILY_CAUSES] },
          confidence: { type: 'string', enum: [...CONFIDENCE] },
          why_th: { type: 'string', description: 'Thai, one or two sentences, citing the numbers' },
          action: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: [...DAILY_ACTIONS] },
              text_th: { type: 'string', description: 'One concrete action in Thai' },
              menu: nullable({ type: 'string' }),
              ingredient: nullable({ type: 'string' }),
              from: nullable({ type: 'number' }),
              to: nullable({ type: 'number' }),
              unit: nullable({ type: 'string' }),
            },
            required: ['type', 'text_th', 'menu', 'ingredient', 'from', 'to', 'unit'],
            additionalProperties: false,
          },
        },
        required: ['i', 'cause', 'confidence', 'why_th', 'action'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
}

export const WEEKLY_SCHEMA = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          r: { type: 'integer', description: 'Recipe index' },
          g: nullable({ type: 'integer' }),
          issue: { type: 'string', enum: [...WEEKLY_ISSUES] },
          severity: { type: 'string', enum: [...SEVERITY] },
          what_th: { type: 'string' },
          fix_th: { type: 'string' },
          to: nullable({ type: 'number' }),
          unit: nullable({ type: 'string' }),
        },
        required: ['r', 'g', 'issue', 'severity', 'what_th', 'fix_th', 'to', 'unit'],
        additionalProperties: false,
      },
    },
  },
  required: ['findings'],
  additionalProperties: false,
}

// ---------------------------------------------------------------------------
// Batch requests
// ---------------------------------------------------------------------------

export type BatchRequest = { custom_id: string; params: Record<string, unknown> }

const safeId = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64)

/** Data the model needs, nothing it does not: ids out, empty lists out, no whitespace. */
export function compactVarianceContext(ctx: VarianceContext) {
  return {
    day: ctx.day,
    th: ctx.th,
    counted: ctx.counted,
    abnormal: ctx.abnormal,
    items: (ctx.items || []).map(({ id: _id, ...rest }) => {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(rest)) {
        if (v === null || v === undefined || (Array.isArray(v) && v.length === 0)) continue
        out[k] = v
      }
      return out
    }),
    ...(ctx.exp && ctx.exp.length ? { exp: ctx.exp } : {}),
  }
}

export function buildDailyRequest(ctx: VarianceContext, periodKey: string): BatchRequest {
  const data = compactVarianceContext(ctx)
  return {
    custom_id: safeId(`daily-${periodKey}`),
    params: {
      model: STOCK_AI_MODEL,
      max_tokens: DAILY_MAX_TOKENS,
      system: [{ type: 'text', text: DAILY_SYSTEM }],
      messages: [{
        role: 'user',
        content: `Shop day ${ctx.day}. Explain each abnormal item.\n<data>\n${JSON.stringify(data)}\n</data>`,
      }],
      output_config: { effort: DAILY_EFFORT, format: { type: 'json_schema', schema: DAILY_SCHEMA } },
    },
  }
}

/** Recipes in chunks of WEEKLY_CHUNK; each chunk carries only the ingredient rows it uses. */
export function chunkRecipes(ctx: RecipeContext, size = WEEKLY_CHUNK) {
  const byG = new Map((ctx.ing || []).map((row) => [row[0], row]))
  const chunks: Array<{ recipes: Recipe[]; ing: IngredientRow[] }> = []
  const recipes = ctx.recipes || []
  for (let k = 0; k < recipes.length; k += size) {
    const part = recipes.slice(k, k + size)
    const used = new Set(part.flatMap((r) => (r.l || []).map((l) => l[0])))
    chunks.push({ recipes: part, ing: [...used].sort((a, b) => a - b).map((g) => byG.get(g)).filter(Boolean) as IngredientRow[] })
  }
  return chunks
}

export function buildWeeklyRequests(ctx: RecipeContext, periodKey: string): BatchRequest[] {
  const chunks = chunkRecipes(ctx)
  return chunks.map((chunk, n) => ({
    custom_id: safeId(`weekly-${periodKey}-${n + 1}`),
    params: {
      model: STOCK_AI_MODEL,
      max_tokens: WEEKLY_MAX_TOKENS,
      system: [{ type: 'text', text: WEEKLY_SYSTEM }],
      messages: [{
        role: 'user',
        content: `Audit these recipes (part ${n + 1} of ${chunks.length}).\n<data>\n${JSON.stringify(chunk)}\n</data>`,
      }],
      output_config: { effort: WEEKLY_EFFORT, format: { type: 'json_schema', schema: WEEKLY_SCHEMA } },
    },
  }))
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type Usage = {
  input_tokens?: number | null
  output_tokens?: number | null
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
}

export type DailyFinding = {
  i: number
  cause: typeof DAILY_CAUSES[number]
  confidence: typeof CONFIDENCE[number]
  why_th: string
  action: {
    type: typeof DAILY_ACTIONS[number]
    text_th: string
    menu: string | null
    ingredient: string | null
    from: number | null
    to: number | null
    unit: string | null
  }
}

export type WeeklyFinding = {
  r: number
  g: number | null
  issue: typeof WEEKLY_ISSUES[number]
  severity: typeof SEVERITY[number]
  what_th: string
  fix_th: string
  to: number | null
  unit: string | null
}

export type ParsedResult<F> = {
  custom_id: string
  status: 'ok' | 'refusal' | 'errored' | 'expired' | 'canceled' | 'max_tokens' | 'invalid'
  findings: F[]
  usage: Usage | null
  model: string | null
  error: string | null
}

const text = (v: unknown, max = 400) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const finiteOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const strOrNull = (v: unknown, max = 80) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | null => (list.includes(v as T) ? (v as T) : null)

/** Keep only well-formed entries for known items, one per item, names checked against the input. */
export function validateDailyFindings(raw: unknown, ctx: VarianceContext): DailyFinding[] {
  const items = new Map((ctx.items || []).map((it) => [it.i, it]))
  const list = Array.isArray((raw as any)?.items) ? (raw as any).items : []
  const seen = new Set<number>()
  const out: DailyFinding[] = []
  for (const e of list) {
    const i = Number(e?.i)
    const item = items.get(i)
    if (!item || seen.has(i)) continue
    const cause = oneOf(e?.cause, DAILY_CAUSES)
    const confidence = oneOf(e?.confidence, CONFIDENCE)
    const type = oneOf(e?.action?.type, DAILY_ACTIONS)
    const why = text(e?.why_th)
    const act = text(e?.action?.text_th)
    if (!cause || !confidence || !type || !why || !act) continue
    seen.add(i)
    // A recipe fix must name a menu that really uses the item; otherwise only the free text is kept.
    const menus = new Set((item.m || []).map((m) => m[0]))
    const menu = strOrNull(e.action.menu, 120)
    const menuOk = !!menu && menus.has(menu)
    out.push({
      i,
      cause,
      confidence,
      why_th: why,
      action: {
        type,
        text_th: act,
        menu: menuOk ? menu : null,
        ingredient: menuOk ? (strOrNull(e.action.ingredient, 120) || item.n) : null,
        from: menuOk ? finiteOrNull(e.action.from) : null,
        to: menuOk ? finiteOrNull(e.action.to) : null,
        unit: menuOk ? strOrNull(e.action.unit, 20) : null,
      },
    })
  }
  return out
}

export function validateWeeklyFindings(raw: unknown, chunk: { recipes: Recipe[]; ing: IngredientRow[] }): WeeklyFinding[] {
  const recipes = new Map(chunk.recipes.map((r) => [r.i, r]))
  const list = Array.isArray((raw as any)?.findings) ? (raw as any).findings : []
  const seen = new Set<string>()
  const out: WeeklyFinding[] = []
  for (const e of list) {
    const r = Number(e?.r)
    const recipe = recipes.get(r)
    if (!recipe) continue
    const gRaw = e?.g
    const g = gRaw === null || gRaw === undefined ? null : Number(gRaw)
    // A finding about a line must point at an ingredient of that recipe (null = missing one).
    if (g !== null && !recipe.l.some((l) => l[0] === g)) continue
    const issue = oneOf(e?.issue, WEEKLY_ISSUES)
    const severity = oneOf(e?.severity, SEVERITY)
    const what = text(e?.what_th)
    const fix = text(e?.fix_th)
    if (!issue || !severity || !what || !fix) continue
    const key = `${r}:${g}:${issue}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ r, g, issue, severity, what_th: what, fix_th: fix, to: finiteOrNull(e.to), unit: strOrNull(e.unit, 20) })
  }
  return out
}

/**
 * One batch result -> status + findings. `result` is a Message Batches result line
 * ({ custom_id, result: { type, message | error } }).
 */
export function parseBatchResult<F>(
  line: any,
  validate: (raw: unknown) => F[],
): ParsedResult<F> {
  const custom_id = String(line?.custom_id || '')
  const r = line?.result || {}
  const base = { custom_id, findings: [] as F[], usage: null as Usage | null, model: null as string | null }
  if (r.type === 'errored') {
    const err = r.error?.error || r.error || {}
    return { ...base, status: 'errored', error: text(`${err.type || 'error'}: ${err.message || ''}`, 300) }
  }
  if (r.type === 'expired' || r.type === 'canceled') return { ...base, status: r.type, error: r.type }
  if (r.type !== 'succeeded' || !r.message) return { ...base, status: 'invalid', error: `unknown result type ${r.type}` }

  const msg = r.message
  const withUsage = { ...base, usage: msg.usage || null, model: msg.model || null }
  if (msg.stop_reason === 'refusal') {
    return { ...withUsage, status: 'refusal', error: `refusal${msg.stop_details?.category ? `: ${msg.stop_details.category}` : ''}` }
  }
  if (msg.stop_reason === 'max_tokens') return { ...withUsage, status: 'max_tokens', error: 'max_tokens' }
  const body = (msg.content || []).filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('')
  let raw: unknown
  try {
    raw = JSON.parse(body)
  } catch {
    return { ...withUsage, status: 'invalid', error: 'unparseable JSON' }
  }
  return { ...withUsage, status: 'ok', findings: validate(raw), error: null }
}

export function sumUsage(list: Array<Usage | null>): Required<{ [K in keyof Usage]: number }> {
  const n = (v: unknown) => Math.max(0, Math.round(Number(v) || 0))
  return list.reduce<Required<{ [K in keyof Usage]: number }>>((acc, u) => ({
    input_tokens: acc.input_tokens + n(u?.input_tokens),
    output_tokens: acc.output_tokens + n(u?.output_tokens),
    cache_read_input_tokens: acc.cache_read_input_tokens + n(u?.cache_read_input_tokens),
    cache_creation_input_tokens: acc.cache_creation_input_tokens + n(u?.cache_creation_input_tokens),
  }), { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })
}

// ---------------------------------------------------------------------------
// Telegram text (Thai, short, no emoji, HTML-escaped)
// ---------------------------------------------------------------------------

export const esc = (s: unknown) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const bahtText = (n: number) => `฿${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`

export const CAUSE_TH: Record<string, string> = {
  recipe_under: 'สูตรตั้งไว้น้อยกว่าที่ใช้จริง',
  recipe_over: 'สูตรตั้งไว้มากกว่าที่ใช้จริง',
  unit_or_typo: 'หน่วยหรือตัวเลขผิด',
  missed_receipt: 'รับของแล้วไม่ได้บันทึก',
  missed_waste: 'ของเสียไม่ได้บันทึก',
  missed_production: 'ผลิตเบสแล้วไม่ได้บันทึก',
  count_timing: 'จังหวะการนับ',
  loss_unexplained: 'ของหายไม่ทราบสาเหตุ',
  insufficient_data: 'ข้อมูลไม่พอ',
}
export const CONFIDENCE_TH: Record<string, string> = { high: 'มั่นใจสูง', medium: 'มั่นใจปานกลาง', low: 'มั่นใจต่ำ' }
export const SEVERITY_TH: Record<string, string> = { high: 'ควรแก้ก่อน', medium: 'ควรตรวจ', low: 'ดูเพิ่มเติม' }
const SEVERITY_ORDER: Record<string, number> = { high: 0, medium: 1, low: 2 }
const CONFIDENCE_ORDER: Record<string, number> = { high: 0, medium: 1, low: 2 }

const itemUnits = (it: VarianceItem): ItemUnits => ({ unit: it.u, pack_unit: it.pu, usage_unit: it.uu, conversion_factor: it.cf })
const signed = (n: number) => (n < 0 ? '−' : '+')

export function dailyTitle(day: string) {
  return `<b>ตรวจผลต่างสต๊อก · ${thaiDay(day)}</b>`
}

function actionLine(f: DailyFinding): string {
  const a = f.action
  if (a.type === 'fix_recipe' && a.menu && a.ingredient && a.from !== null && a.to !== null) {
    const u = { unit: a.unit }
    return `เสนอแก้สูตร ${esc(a.menu)}: ${esc(a.ingredient)} ${amountText(a.from, u)} → ${amountText(a.to, u)}`
  }
  return `เสนอ: ${esc(a.text_th)}`
}

/**
 * Daily message. Returns null when there is nothing to say and nobody asked (scheduled run
 * with zero findings sends nothing).
 */
export function buildDailyMessage(input: {
  ctx: VarianceContext
  findings: DailyFinding[]
  manual?: boolean
  partial?: string | null
}): string | null {
  const { ctx, findings } = input
  const items = new Map((ctx.items || []).map((it) => [it.i, it]))
  const rows = findings
    .filter((f) => items.has(f.i))
    .sort((a, b) =>
      Math.abs(Number(items.get(b.i)!.vb) || 0) - Math.abs(Number(items.get(a.i)!.vb) || 0)
      || (CONFIDENCE_ORDER[a.confidence] - CONFIDENCE_ORDER[b.confidence]) || a.i - b.i)
  if (rows.length === 0) {
    if (!input.manual) return null
    return [dailyTitle(ctx.day), input.partial ? esc(input.partial) : 'AI ตรวจแล้ว ไม่พบสาเหตุที่ต้องแก้'].join('\n')
  }
  const lines = [dailyTitle(ctx.day)]
  lines.push(`ผิดปกติ ${ctx.abnormal} รายการ · ข้อเสนอจาก AI ยังไม่ได้แก้อะไรในระบบ`)
  if (input.partial) lines.push(esc(input.partial))
  const blocks = rows.slice(0, DAILY_TELEGRAM_CAP).map((f) => {
    const it = items.get(f.i)!
    const v = Number(it.v) || 0
    const money = Number(it.uc) > 0 && Number(it.vb) ? `  <code>${signed(Number(it.vb))}${bahtText(Number(it.vb))}</code>` : ''
    return [
      `<b>${esc(it.n)}</b>  ${signed(v)}${amountText(v, itemUnits(it))}${money}`,
      `${CAUSE_TH[f.cause] || esc(f.cause)} · ${CONFIDENCE_TH[f.confidence] || ''}`,
      esc(f.why_th),
      actionLine(f),
    ].join('\n')
  })
  if (rows.length > DAILY_TELEGRAM_CAP) blocks.push(`+${rows.length - DAILY_TELEGRAM_CAP} รายการ`)
  lines.push(`<blockquote expandable>${blocks.join('\n\n')}</blockquote>`)
  return lines.join('\n')
}

export const WEEKLY_TITLE = '<b>ตรวจสูตรประจำสัปดาห์</b>'

export function buildWeeklyMessage(input: {
  ctx: RecipeContext
  findings: WeeklyFinding[]
  manual?: boolean
  partial?: string | null
}): string | null {
  const { ctx, findings } = input
  const recipes = new Map((ctx.recipes || []).map((r) => [r.i, r]))
  const ing = new Map((ctx.ing || []).map((g) => [g[0], g]))
  const scope = ctx.since
    ? `ตรวจ ${ctx.recipes.length} สูตรที่บันทึกตั้งแต่ ${thaiDay(String(ctx.since).slice(0, 10))}`
    : `ตรวจทุกสูตร ${ctx.recipes.length} สูตร`
  const rows = findings
    .filter((f) => recipes.has(f.r))
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.r - b.r || (a.g ?? -1) - (b.g ?? -1))
  if (rows.length === 0) {
    if (!input.manual) return null
    return [WEEKLY_TITLE, `${scope} · ${input.partial ? esc(input.partial) : 'ไม่พบจุดที่ผิดปกติ'}`].join('\n')
  }
  const lines = [WEEKLY_TITLE, `${scope} · พบ ${rows.length} จุด · ข้อเสนอจาก AI ยังไม่ได้แก้สูตร`]
  if (input.partial) lines.push(esc(input.partial))
  const shown = rows.slice(0, WEEKLY_TELEGRAM_CAP)
  const blocks: string[] = []
  let group = ''
  for (const f of shown) {
    const r = recipes.get(f.r)!
    const g = f.g === null ? null : ing.get(f.g)
    const where = g ? esc(g[1]) : 'วัตถุดิบหลักหายไป'
    const body = `${esc(r.n)} · ${where}\n${esc(f.what_th)}\nเสนอ: ${esc(f.fix_th)}`
    // A severity heading sits right above the first finding of its group.
    const head = f.severity !== group ? `<b>${SEVERITY_TH[f.severity]}</b>\n` : ''
    group = f.severity
    blocks.push(`${head}${body}`)
  }
  if (rows.length > shown.length) blocks.push(`+${rows.length - shown.length} จุด`)
  lines.push(`<blockquote expandable>${blocks.join('\n\n')}</blockquote>`)
  return lines.join('\n')
}

/** Scheduled or manual run with nothing to send to the AI (only manual runs say so). */
export function buildSkippedMessage(kind: JobKind, period: string, reason: string): string {
  const title = kind === 'daily_variance' ? dailyTitle(period) : WEEKLY_TITLE
  const why: Record<string, string> = {
    nothing_counted: 'ยังไม่มีการนับปิดร้าน ไม่ได้ส่งให้ AI ตรวจ',
    nothing_abnormal: 'ไม่มีรายการผิดปกติ ไม่ได้ส่งให้ AI ตรวจ',
    no_changes: 'ไม่มีสูตรที่บันทึกใหม่ตั้งแต่ครั้งก่อน ไม่ได้ส่งให้ AI ตรวจ',
    claude_disabled: 'AI ปิดอยู่ (ตั้งค่าเป็น Gemini หรือยังไม่มีคีย์) ไม่ได้ตรวจ',
  }
  return [title, why[reason] || 'ไม่ได้ส่งให้ AI ตรวจ'].join('\n')
}

export function buildFailureMessage(kind: JobKind, period: string, error: string | null): string {
  const title = kind === 'daily_variance' ? dailyTitle(period) : WEEKLY_TITLE
  const e = String(error || '')
  const why = /refusal/.test(e) ? 'AI ปฏิเสธคำขอ'
    : /expired|timeout/.test(e) ? 'AI ตรวจไม่ทันเวลา'
    : /max_tokens/.test(e) ? 'คำตอบยาวเกิน'
    : 'ระบบผิดพลาด'
  return [title, `ตรวจไม่สำเร็จ: ${why} · จะตรวจใหม่รอบถัดไป`].join('\n')
}

export function buildBusyMessage(kind: JobKind, period: string): string {
  const title = kind === 'daily_variance' ? dailyTitle(period) : WEEKLY_TITLE
  return [title, 'AI กำลังตรวจอยู่ ผลจะส่งมาที่นี่เมื่อเสร็จ'].join('\n')
}
