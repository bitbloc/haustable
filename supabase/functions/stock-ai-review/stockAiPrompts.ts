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
export const CALIBRATION_TELEGRAM_CAP = 8
export const CALIBRATION_MAX_TOKENS = 16000
/** Rounding slack past the measured ratio: half a kitchen step (1 g, 5 ml...), else 2% of the target. */
export const CALIBRATION_MARGIN = 0.02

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
  /** Recipe calibration from real stock usage (stock_ai_calibration_context), same weekly run. */
  cal?: CalContext | null
}

export type CalItem = {
  k: number
  id?: string
  n: string
  t?: string | null
  u?: string | null
  uu?: string | null
  per?: number | null
  yld?: number | null
  uc?: number | null
  live?: boolean
  d: number
  c: number
  q1?: number
  q2?: number
  act: number
  ws?: number
  sm?: number
  po?: number
  sw?: number
  kn: number
  rec: number
  ratio: number
  gap?: number
  gb?: number
  x: boolean
  /** [menu, dishes sold, usage in count units, line g | null, via 'd' | 'b' | 'o' | null] */
  m: Array<[string, number, number, number | null, string | null]>
}
export type CalContext = {
  until?: string
  days: number
  floor?: number
  candidates?: number
  items: CalItem[]
  /** [r, 'm' | 'b', name, price | null, [batch yield, unit] | null] */
  rl: Array<[number, string, string, number | null, [number, string] | null]>
  /** [g, r, k, qty, unit] */
  ln: Array<[number, number, number, number, string]>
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

export const CALIBRATION_SYSTEM = `You calibrate the recipes of a Thai restaurant and bar against real stock usage. For each item below, the shop counted the stock at the start and the end of a period; you compare what was really used with what the recipes deducted for the dishes sold, and recommend how to adjust the recipe lines. Your output is advice for the owner; nothing you say is applied automatically.

How the numbers are made
- Stock is counted in count units (kg, bottle, bag...); recipe lines are in usage units (g, ml, piece...). "per" = usage units in one count unit; "yld" = yield % (usable share after trimming).
- act = first count + recorded movements (purchases, transfers, waste...) - last count: everything that left the shelf, in count units.
- Known uses that are not recipe usage: ws waste, sm staff meals, po used to produce a base, sw dishes made and thrown away. kn = their sum.
- rec = what the recipes deducted for the dishes sold in the same period (sales usage).
- ratio = (act - kn) / rec. 1.00 = recipes match reality; 1.20 = 20% more was used than the recipes deduct; 0.85 = 15% less.
- gap = act - kn - rec (count units), gb = the same in baht. d = days between the two counts, c = counts in the period.
- x = true when the ratio is extreme (above 3 or below 0.33): almost always a count, unit or data error, not a recipe to change.

Input (JSON, compact keys)
- days (period length), items: [{k (index), n (name), t, u (count unit), uu (usage unit), per, yld, uc (cost per count unit), live, d, c, q1, q2, act, ws, sm, po, sw, kn, rec, ratio, gap, gb, x,
  m: menus that used it [menu, dishes sold, usage in count units, g (recipe line) or null, via]}]
  via: d = the menu's own recipe line, b = a line of a base recipe the menu uses (per batch), o = an option (no recipe line to change).
- rl: recipes [r (index), "m" menu or "b" base, name, menu price, base batch yield [qty, unit] or null]
- ln: recipe lines that use these items [g (index), r, k (item), qty, unit]

What to answer, per item (verdict)
- adjust_recipe: the recipes really under- or over-state the usage. Propose changes to recipe lines.
- check_count_or_unit: the numbers point to a count, unit or conversion problem (extreme ratio, one count far off, unit mismatch between per and the lines).
- record_waste_or_production: the gap looks like unrecorded waste, staff meals or base production rather than the recipe (e.g. perishable item, base ingredient, no matching sales pattern).
- insufficient_data: too few days or counts, too little sold, or numbers that do not point anywhere. Write "ข้อมูลไม่พอ" in why_th and change nothing.

Rules for recipe changes
- Recommend adjust_recipe only when the data supports it: several days between the counts (about a week or more), enough dishes sold, ratio not extreme (x false), no sign of a unit or typo error. Otherwise choose another verdict.
- Scale per-dish (or per-batch) quantities by the measured ratio: new = current x ratio, then round to a sensible kitchen amount (grams to whole numbers, ml to 5s, pieces to halves). Never change a line by more than the ratio implies; rounding must not overshoot it. Leave a line alone when the change is too small to matter after rounding.
- Prefer the lines that account for most of the item's usage (largest usage in m). Options (via o) have no line to change. A base line (via b) is per batch: scale it the same way.
- Each change names r and g exactly as given (a line of ln that belongs to this item), with from = the line's current qty and its unit.
- changes is empty unless verdict is adjust_recipe.
- why_th: the evidence in Thai, citing recipe vs real usage and the period. note_th: anything the owner should check first (may be empty). Short, plain Thai. Names stay exactly as given.
- One entry per input item, using its index k.`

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

export const CALIBRATION_VERDICTS = ['adjust_recipe', 'check_count_or_unit', 'record_waste_or_production', 'insufficient_data'] as const

export const CALIBRATION_SCHEMA = {
  type: 'object',
  properties: {
    calibrations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          k: { type: 'integer', description: 'Index of the input item' },
          verdict: { type: 'string', enum: [...CALIBRATION_VERDICTS] },
          confidence: { type: 'string', enum: [...CONFIDENCE] },
          why_th: { type: 'string' },
          changes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                r: { type: 'integer', description: 'Recipe index (rl)' },
                g: { type: 'integer', description: 'Recipe line index (ln) that uses this item' },
                from: { type: 'number' },
                to: { type: 'number' },
                unit: { type: 'string' },
              },
              required: ['r', 'g', 'from', 'to', 'unit'],
              additionalProperties: false,
            },
          },
          note_th: { type: 'string' },
        },
        required: ['k', 'verdict', 'confidence', 'why_th', 'changes', 'note_th'],
        additionalProperties: false,
      },
    },
  },
  required: ['calibrations'],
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

export const calibrationCustomId = (periodKey: string) => safeId(`weekly-${periodKey}-cal`)

/** Calibration data for the model: ids out, empty lists out. */
export function compactCalibrationContext(cal: CalContext) {
  return {
    days: cal.days,
    items: (cal.items || []).map(({ id: _id, ...rest }) => {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(rest)) {
        if (v === null || v === undefined || (Array.isArray(v) && v.length === 0)) continue
        out[k] = v
      }
      return out
    }),
    rl: cal.rl || [],
    ln: cal.ln || [],
  }
}

export function buildCalibrationRequest(cal: CalContext, periodKey: string): BatchRequest {
  return {
    custom_id: calibrationCustomId(periodKey),
    params: {
      model: STOCK_AI_MODEL,
      max_tokens: CALIBRATION_MAX_TOKENS,
      system: [{ type: 'text', text: CALIBRATION_SYSTEM }],
      messages: [{
        role: 'user',
        content: `Calibrate these recipes against real usage over the last ${cal.days} days.\n<data>\n${JSON.stringify(compactCalibrationContext(cal))}\n</data>`,
      }],
      output_config: { effort: WEEKLY_EFFORT, format: { type: 'json_schema', schema: CALIBRATION_SCHEMA } },
    },
  }
}

/** The weekly batch: audit chunks for recipes saved since the last audit, plus one calibration request. */
export function buildWeeklyRequests(ctx: RecipeContext, periodKey: string): BatchRequest[] {
  const audit = buildAuditRequests(ctx, periodKey)
  return ctx.cal && ctx.cal.items?.length ? [...audit, buildCalibrationRequest(ctx.cal, periodKey)] : audit
}

export function buildAuditRequests(ctx: RecipeContext, periodKey: string): BatchRequest[] {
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

export type CalibrationFinding = {
  k: number
  verdict: typeof CALIBRATION_VERDICTS[number]
  confidence: typeof CONFIDENCE[number]
  why_th: string
  changes: Array<{ r: number; g: number; from: number; to: number; unit: string }>
  note_th: string
}

// Rounding step a cook would use, per usage unit (half a step is allowed past the exact ratio).
const KITCHEN_STEP: Record<string, number> = { g: 1, ml: 5, gram: 1, กรัม: 1, 'ก.': 1, มล: 5, 'มล.': 5, pcs: 0.5, piece: 0.5, ชิ้น: 0.5 }

/**
 * Keep only changes that are real lines of the item, move the quantity the way the measured
 * ratio says, and by no more than it (plus rounding). Extreme items never get recipe changes.
 */
export function validateCalibrations(raw: unknown, cal: CalContext): CalibrationFinding[] {
  const items = new Map((cal.items || []).map((it) => [it.k, it]))
  const lines = new Map((cal.ln || []).map((l) => [l[0], l]))
  const list = Array.isArray((raw as any)?.calibrations) ? (raw as any).calibrations : []
  const seen = new Set<number>()
  const out: CalibrationFinding[] = []
  for (const e of list) {
    const k = Number(e?.k)
    const item = items.get(k)
    if (!item || seen.has(k)) continue
    const verdict = oneOf(e?.verdict, CALIBRATION_VERDICTS)
    const confidence = oneOf(e?.confidence, CONFIDENCE)
    const why = text(e?.why_th)
    if (!verdict || !confidence || !why) continue
    seen.add(k)
    const ratio = Number(item.ratio)
    const changes: CalibrationFinding['changes'] = []
    const usedG = new Set<number>()
    if (verdict === 'adjust_recipe' && !item.x && Number.isFinite(ratio) && ratio > 0 && Array.isArray(e.changes)) {
      for (const ch of e.changes) {
        const g = Number(ch?.g)
        const line = lines.get(g)
        if (!line || line[1] !== Number(ch?.r) || line[2] !== k || usedG.has(g)) continue
        const from = Number(line[3])
        const to = finiteOrNull(ch?.to)
        if (!(from > 0) || to === null || !(to > 0) || to === from) continue
        const step = KITCHEN_STEP[String(line[4] || '').toLowerCase()] ?? 0
        const margin = step > 0 ? step / 2 : from * ratio * CALIBRATION_MARGIN
        const target = from * ratio
        const ok = ratio > 1 ? to > from && to <= target + margin : to < from && to >= target - margin
        if (!ok) continue
        usedG.add(g)
        changes.push({ r: line[1], g, from, to, unit: String(line[4] || '') })
      }
    }
    out.push({ k, verdict, confidence, why_th: why, changes, note_th: text(e?.note_th) })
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
export const VERDICT_TH: Record<string, string> = {
  adjust_recipe: 'ควรปรับสูตร',
  check_count_or_unit: 'ตรวจการนับหรือหน่วยก่อน',
  record_waste_or_production: 'บันทึกของเสียหรือการผลิตให้ครบ',
  insufficient_data: 'ข้อมูลไม่พอ',
}
const VERDICT_ORDER: Record<string, number> = { adjust_recipe: 0, check_count_or_unit: 1, record_waste_or_production: 2, insufficient_data: 3 }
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

const pctText = (ratio: number) => {
  const p = Math.round((ratio - 1) * 100)
  return `${p >= 0 ? '+' : '−'}${Math.abs(p)}%`
}

/** One calibration block: name, recipe vs real use, gap, verdict, line changes. */
function calibrationBlock(c: CalibrationFinding, cal: CalContext): string {
  const it = cal.items.find((x) => x.k === c.k)!
  const units: ItemUnits = { unit: it.u, usage_unit: it.uu, conversion_factor: it.per }
  const used = Number(it.act) - Number(it.kn)
  const gb = Number(it.gb) || 0
  const money = gb ? `  <code>ส่วนต่าง ${bahtText(gb)}</code>` : ''
  const out = [
    `<b>${esc(it.n)}</b>  สูตรตัด ${amountText(Number(it.rec), units)} · ใช้จริง ${amountText(used, units)} (${pctText(Number(it.ratio))})${money}`,
  ]
  if (Number(it.kn) > 0) out.push(`ไม่นับของเสียและที่ใช้ผลิต ${amountText(Number(it.kn), units)}`)
  out.push(`${VERDICT_TH[c.verdict] || esc(c.verdict)} · ${CONFIDENCE_TH[c.confidence] || ''}`)
  out.push(esc(c.why_th))
  const rl = new Map((cal.rl || []).map((r) => [r[0], r]))
  for (const ch of c.changes) {
    const u = { unit: ch.unit }
    out.push(`${esc(rl.get(ch.r)?.[2] ?? '')}: ${esc(it.n)} ${amountText(ch.from, u)} → ${amountText(ch.to, u)}`)
  }
  if (c.note_th) out.push(esc(c.note_th))
  return out.join('\n')
}

export function buildWeeklyMessage(input: {
  ctx: RecipeContext
  findings: WeeklyFinding[]
  calibrations?: CalibrationFinding[]
  manual?: boolean
  partial?: string | null
}): string | null {
  const { ctx, findings } = input
  const cal = ctx.cal && ctx.cal.items?.length ? ctx.cal : null
  const recipes = new Map((ctx.recipes || []).map((r) => [r.i, r]))
  const ing = new Map((ctx.ing || []).map((g) => [g[0], g]))
  const audited = (ctx.recipes || []).length
  const scopeParts = [
    audited === 0 ? 'ไม่มีสูตรที่บันทึกใหม่'
      : ctx.since ? `ตรวจ ${audited} สูตรที่บันทึกตั้งแต่ ${thaiDay(String(ctx.since).slice(0, 10))}`
      : `ตรวจทุกสูตร ${audited} สูตร`,
  ]
  if (cal) scopeParts.push(`เทียบการตัดสต๊อก ${cal.items.length} รายการ`)
  const scope = scopeParts.join(' · ')
  const rows = findings
    .filter((f) => recipes.has(f.r))
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.r - b.r || (a.g ?? -1) - (b.g ?? -1))
  const calRows = cal
    ? (input.calibrations || [])
      .filter((c) => cal.items.some((x) => x.k === c.k))
      .sort((a, b) =>
        Number(b.changes.length > 0) - Number(a.changes.length > 0)
        || VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict]
        || Math.abs(Number(cal.items.find((x) => x.k === b.k)!.gb) || 0) - Math.abs(Number(cal.items.find((x) => x.k === a.k)!.gb) || 0)
        || a.k - b.k)
    : []
  if (rows.length === 0 && calRows.length === 0) {
    if (!input.manual) return null
    return [WEEKLY_TITLE, `${scope} · ${input.partial ? esc(input.partial) : 'ไม่พบจุดที่ผิดปกติ'}`].join('\n')
  }
  const lines = [WEEKLY_TITLE, `${scope}${audited ? ` · พบ ${rows.length} จุด` : ''} · ข้อเสนอจาก AI ยังไม่ได้แก้สูตร`]
  if (input.partial) lines.push(esc(input.partial))

  if (calRows.length) {
    const shownCal = calRows.slice(0, CALIBRATION_TELEGRAM_CAP)
    const blocks = shownCal.map((c) => calibrationBlock(c, cal!))
    if (calRows.length > shownCal.length) blocks.push(`+${calRows.length - shownCal.length} รายการ`)
    lines.push(`<b>ปรับสูตรจากการตัดสต๊อกจริง (${cal!.days} วัน)</b>`)
    lines.push(`<blockquote expandable>${blocks.join('\n\n')}</blockquote>`)
  }
  if (rows.length === 0) return lines.join('\n')
  if (calRows.length) lines.push('<b>สูตรที่ดูผิดปกติ</b>')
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
    no_changes: 'ไม่มีสูตรที่บันทึกใหม่ และการตัดสต๊อกไม่มีรายการที่ต้องปรับ ไม่ได้ส่งให้ AI ตรวจ',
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
