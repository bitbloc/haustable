// stock-ai-review — two Claude jobs that SUGGEST fixes to keep stock figures close to reality
// (owner approved 2026-11-29). Nothing here writes stock, recipes or the ledger.
//
//   daily_variance  shop day that just ended: abnormal reconciliation items -> likely cause +
//                   one action each (from 05:30 Bangkok)
//   weekly_recipe   Monday from 05:30: recipes saved since the last successful audit ->
//                   implausible lines + fix; and recipe calibration: items whose real usage between
//                   two counts (14 days) differs from what recipes deducted -> scaled lines
//
// Both go through the Message Batches API (50% off). A tick (pg_cron 'stock-ai-review', every
// 20 min, migration 20261129200000) polls open batches, finishes them, then claims what is due.
// Runs are recorded in stock_ai_runs (one per kind + period). Results go to Telegram.
//
// Its own function on purpose: a failure here (Claude SDK, batch polling, a slow query) can
// never delay or break telegram-report's sales / stock messages.
//
// Events
//   tick        x-hook-secret only (pg_cron through fn_stock_ai_review_dispatch)
//   daily_now   admin / owner (JWT) or hook: "send now" from Admin -> Settings -> Telegram
//   weekly_now  same, for the recipe audit
//
// Secrets (already set for telegram-report / the Claude adapter): TELEGRAM_BOT_TOKEN,
// TELEGRAM_HOOK_SECRET, ANTHROPIC_API_KEY. AI_PROVIDER=gemini turns the jobs off (runs are
// recorded as skipped). Deploy: npx supabase functions deploy stock-ai-review --no-verify-jwt

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { cancelClaudeBatch, claudeBatchResults, claudeEnabled, createClaudeBatch, retrieveClaudeBatch } from '../_shared/claude.ts'
import { estimateCostUsd, logAiUsage } from '../_shared/aiUsage.ts'
import {
  STOCK_AI_MODEL,
  buildBusyMessage,
  buildDailyMessage,
  buildDailyRequest,
  buildFailureMessage,
  buildSkippedMessage,
  buildAuditRequests,
  buildWeeklyMessage,
  buildWeeklyRequests,
  calibrationCustomId,
  chunkRecipes,
  validateCalibrations,
  parseBatchResult,
  sumUsage,
  validateDailyFindings,
  validateWeeklyFindings,
} from './stockAiPrompts.ts'
import type { CalContext, CalibrationFinding, DailyFinding, ParsedResult, RecipeContext, VarianceContext, WeeklyFinding } from './stockAiPrompts.ts'
import { decideClaim, decidePoll, dueJobs, manualPeriod, outcomeOf, shopDayOf, shouldNotify, weeklyHasWork, weeklySince } from './scheduler.ts'
import type { Kind, RunRow } from './scheduler.ts'

const BOT_TOKEN = Deno.env.get('TELEGRAM_BOT_TOKEN') || ''
const HOOK_SECRET = Deno.env.get('TELEGRAM_HOOK_SECRET') || ''
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const APP_ORIGIN = (Deno.env.get('APP_ORIGIN') || 'https://haustable.vercel.app').replace(/\/+$/, '')

const supabase = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-hook-secret',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

const FEATURE: Record<Kind, string> = { daily_variance: 'stock_ai_daily', weekly_recipe: 'stock_ai_weekly' }
const FLAG: Record<Kind, string> = { daily_variance: 'telegram_notify_stock_ai_daily', weekly_recipe: 'telegram_notify_stock_ai_weekly' }

// ---------- settings + Telegram (tiny copy of telegram-report's sender) ----------

type Settings = Record<string, string>

async function loadSettings(): Promise<Settings> {
  const { data } = await supabase.from('app_settings').select('key, value').like('key', 'telegram_%')
  const map: Settings = {}
  for (const row of data || []) map[row.key] = row.value
  return map
}
const flag = (s: Settings, key: string, def = true) => (s[key] === undefined ? def : s[key] === 'true')

type TgButton = { text: string; url: string }
const btn = (text: string, path: string): TgButton => ({ text, url: `${APP_ORIGIN}${path}` })
const BUTTONS: Record<Kind, TgButton[][]> = {
  daily_variance: [[btn('ตรวจสต๊อก (Recon)', '/admin/stock-recon')]],
  weekly_recipe: [[btn('สูตรเมนู', '/admin/costing'), btn('สูตรเบส', '/admin/lab')]],
}

async function sendTelegram(chatId: string, html: string, buttons?: TgButton[][]) {
  if (!BOT_TOKEN) throw new Error('TELEGRAM_BOT_TOKEN is not set')
  if (!chatId) throw new Error('telegram_chat_id is not set')
  const chunks: string[] = []
  let rest = html
  while (rest.length > 3900) {
    const cut = rest.lastIndexOf('\n', 3900)
    chunks.push(rest.slice(0, cut > 0 ? cut : 3900))
    rest = rest.slice(cut > 0 ? cut + 1 : 3900)
  }
  chunks.push(rest)
  for (let i = 0; i < chunks.length; i++) {
    const payload: Record<string, unknown> = {
      chat_id: chatId, text: chunks[i], parse_mode: 'HTML', disable_web_page_preview: true,
    }
    if (i === chunks.length - 1 && buttons?.length) payload.reply_markup = { inline_keyboard: buttons }
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })
    const out = await res.json()
    if (!out.ok) throw new Error(`Telegram: ${out.description || res.status}`)
  }
}

/** Never throws: a Telegram problem must not undo a finished run. */
async function notify(s: Settings, kind: Kind, html: string | null, runId?: number) {
  if (!html || !s.telegram_chat_id) return false
  try {
    await sendTelegram(s.telegram_chat_id, html, BUTTONS[kind])
    if (runId) await supabase.from('stock_ai_runs').update({ notified_at: new Date().toISOString() }).eq('id', runId)
    return true
  } catch (err) {
    console.error('[stock-ai-review] telegram failed:', (err as Error).message)
    return false
  }
}

// ---------- runs ----------

const RUN_COLUMNS = 'id, kind, period_key, status, requested_by, batch_id, model, context, findings, error, created_at, submitted_at'

async function getRun(kind: Kind, period: string): Promise<any | null> {
  const { data, error } = await supabase.from('stock_ai_runs').select(RUN_COLUMNS)
    .eq('kind', kind).eq('period_key', period).maybeSingle()
  if (error) throw error
  return data
}

/** Insert the claim row; null when another tick or press got there first. */
async function claimRun(kind: Kind, period: string, manual: boolean): Promise<any | null> {
  const { data, error } = await supabase.from('stock_ai_runs')
    .upsert({ kind, period_key: period, status: 'pending', requested_by: manual ? 'manual' : 'cron' },
      { onConflict: 'kind,period_key', ignoreDuplicates: true })
    .select(RUN_COLUMNS)
  if (error) throw error
  return data?.[0] || null
}

/** A person pressed "send now" on a skipped / failed period: start it over. */
async function reclaimRun(run: any): Promise<any | null> {
  const { data, error } = await supabase.from('stock_ai_runs')
    .update({
      status: 'pending', requested_by: 'manual', batch_id: null, context: null, findings: null, error: null,
      input_tokens: 0, output_tokens: 0, cost_usd: 0, created_at: new Date().toISOString(),
      submitted_at: null, finished_at: null, notified_at: null,
    })
    .eq('id', run.id).eq('status', run.status)
    .select(RUN_COLUMNS)
  if (error) throw error
  return data?.[0] || null
}

/** Move a run from one status to another; false when it was no longer in `from` (someone else did it). */
async function transition(id: number, from: string, patch: Record<string, unknown>): Promise<boolean> {
  const { data, error } = await supabase.from('stock_ai_runs').update(patch).eq('id', id).eq('status', from).select('id')
  if (error) throw error
  return (data || []).length > 0
}

async function failRun(s: Settings, run: any, from: string, error: string) {
  const ok = await transition(run.id, from, { status: 'failed', error: error.slice(0, 500), finished_at: new Date().toISOString() })
  if (ok) await notify(s, run.kind, buildFailureMessage(run.kind, run.period_key, error), run.id)
}

async function skipRun(s: Settings, run: any, reason: string, context: unknown = null) {
  const ok = await transition(run.id, 'pending', { status: 'skipped', error: reason, context, finished_at: new Date().toISOString() })
  if (ok && shouldNotify('skipped', 0, run.requested_by === 'manual')) {
    await notify(s, run.kind, buildSkippedMessage(run.kind, run.period_key, reason), run.id)
  }
  return 'skipped'
}

/** Read the context, submit the batch, or record why there is nothing to do (no API call). */
async function startRun(s: Settings, run: any): Promise<string> {
  try {
    if (!claudeEnabled()) return await skipRun(s, run, 'claude_disabled')
    let requests
    let context: VarianceContext | RecipeContext
    if (run.kind === 'daily_variance') {
      const { data, error } = await supabase.rpc('stock_ai_variance_context', { p_day: run.period_key })
      if (error) throw new Error(`context: ${error.message}`)
      const ctx = data as VarianceContext
      if (!ctx || !ctx.counted) return await skipRun(s, run, 'nothing_counted', ctx)
      if (!ctx.items?.length) return await skipRun(s, run, 'nothing_abnormal', ctx)
      context = ctx
      requests = [buildDailyRequest(ctx, run.period_key)]
    } else {
      const { data: done, error: e1 } = await supabase.from('stock_ai_runs')
        .select('kind, period_key, status, created_at').eq('kind', 'weekly_recipe').eq('status', 'done')
        .order('created_at', { ascending: false }).limit(1)
      if (e1) throw e1
      const since = weeklySince((done || []) as RunRow[])
      const { data, error } = await supabase.rpc('stock_ai_recipe_context', { p_since: since })
      if (error) throw new Error(`context: ${error.message}`)
      const ctx = data as RecipeContext
      // Recipe calibration from real stock usage over the last 14 days (owner 2026-11-29).
      const { data: cal, error: e2 } = await supabase.rpc('stock_ai_calibration_context', { p_until: new Date().toISOString(), p_days: 14 })
      if (e2) throw new Error(`calibration context: ${e2.message}`)
      ctx.cal = (cal as CalContext) || null
      if (!weeklyHasWork(ctx?.recipes?.length || 0, ctx.cal?.items?.length || 0)) return await skipRun(s, run, 'no_changes', ctx)
      context = ctx
      requests = buildWeeklyRequests(ctx, run.period_key)
    }
    const batch = await createClaudeBatch(requests)
    const ok = await transition(run.id, 'pending', {
      status: 'submitted', batch_id: batch.id, model: STOCK_AI_MODEL, context,
      findings: { requests: requests.map((r) => r.custom_id) }, submitted_at: new Date().toISOString(),
    })
    if (!ok) console.warn('[stock-ai-review] run changed while submitting', run.id, batch.id)
    return 'submitted'
  } catch (err) {
    console.error('[stock-ai-review] start failed:', run.kind, run.period_key, err)
    await failRun(s, run, 'pending', `start: ${(err as Error).message}`)
    return 'failed'
  }
}

type Parsed = ParsedResult<DailyFinding> | ParsedResult<WeeklyFinding> | ParsedResult<CalibrationFinding>

/** Ended batch -> findings, usage, status; Telegram once. */
async function finishRun(s: Settings, run: any) {
  const lines = await claudeBatchResults(run.batch_id)
  const expectedIds: string[] = run.findings?.requests || []
  let parsed: Parsed[]
  let calibrations: CalibrationFinding[] = []
  const calId = calibrationCustomId(run.period_key)
  if (run.kind === 'daily_variance') {
    const ctx = run.context as VarianceContext
    parsed = lines.map((l) => parseBatchResult(l, (raw) => validateDailyFindings(raw, ctx)))
  } else {
    const ctx = run.context as RecipeContext
    const ids = buildAuditRequests(ctx, run.period_key).map((r) => r.custom_id)
    const chunks = chunkRecipes(ctx)
    parsed = lines.map((l) => {
      const id = String(l?.custom_id)
      if (id === calId && ctx.cal) return parseBatchResult(l, (raw) => validateCalibrations(raw, ctx.cal!))
      const chunk = chunks[ids.indexOf(id)]
      return chunk
        ? parseBatchResult(l, (raw) => validateWeeklyFindings(raw, chunk))
        : { custom_id: id, status: 'invalid', findings: [], usage: null, model: null, error: 'unknown custom_id' } as Parsed
    })
    calibrations = (parsed.find((p) => p.custom_id === calId)?.findings || []) as CalibrationFinding[]
  }
  const outcome = outcomeOf(parsed, expectedIds.length || parsed.length)
  const findings = parsed.filter((p) => p.custom_id !== calId).flatMap((p) => p.findings as any[])
  const usage = sumUsage(parsed.map((p) => p.usage))
  const model = parsed.find((p) => p.model)?.model || run.model || STOCK_AI_MODEL
  const won = await transition(run.id, 'submitted', {
    status: outcome.status,
    error: outcome.error,
    findings: { items: findings, calibrations, results: parsed.map(({ custom_id, status, error }) => ({ custom_id, status, error })) },
    model,
    input_tokens: usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens,
    output_tokens: usage.output_tokens,
    cost_usd: estimateCostUsd(model, usage, { batch: true }),
    finished_at: new Date().toISOString(),
  })
  if (!won) return 'already_finished'

  // Every answered request is billed, refusals included.
  for (const p of parsed) {
    if (p.usage) await logAiUsage({ source: 'haustable', feature: FEATURE[run.kind as Kind], model: p.model || model, usage: p.usage, batch: true })
  }

  const manual = run.requested_by === 'manual'
  const total = findings.length + calibrations.length
  if (!shouldNotify(outcome.status, total, manual)) return outcome.status
  let html: string | null
  if (outcome.status === 'failed' && !total) {
    html = buildFailureMessage(run.kind, run.period_key, outcome.error)
  } else if (run.kind === 'daily_variance') {
    html = buildDailyMessage({ ctx: run.context, findings: findings as DailyFinding[], manual: true, partial: outcome.partial })
  } else {
    html = buildWeeklyMessage({ ctx: run.context, findings: findings as WeeklyFinding[], calibrations, manual: true, partial: outcome.partial })
  }
  await notify(s, run.kind, html, run.id)
  return outcome.status
}

async function pollRun(s: Settings, run: any, now = new Date()) {
  if (run.status === 'pending') {
    if (decidePoll(run, null, now) === 'stale') await failRun(s, run, 'pending', 'stale claim (start did not finish)')
    return
  }
  const batch = await retrieveClaudeBatch(run.batch_id)
  const d = decidePoll(run, batch.processing_status, now)
  if (d === 'finish') await finishRun(s, run)
  else if (d === 'give_up') {
    await cancelClaudeBatch(run.batch_id)
    await failRun(s, run, 'submitted', 'timeout: batch did not end')
  }
}

async function pollOpen(s: Settings, kind?: Kind) {
  let q = supabase.from('stock_ai_runs').select(RUN_COLUMNS).in('status', ['pending', 'submitted'])
  if (kind) q = q.eq('kind', kind)
  const { data, error } = await q
  if (error) throw error
  for (const run of data || []) {
    try {
      await pollRun(s, run)
    } catch (err) {
      console.error('[stock-ai-review] poll failed:', run.kind, run.period_key, (err as Error).message)
    }
  }
}

// ---------- events ----------

async function onTick(s: Settings) {
  await pollOpen(s)
  const out: Record<string, string> = {}
  if (s.telegram_enabled !== 'true') return out
  const jobs = dueJobs(new Date(), { daily: flag(s, FLAG.daily_variance), weekly: flag(s, FLAG.weekly_recipe) })
  for (const job of jobs) {
    try {
      if (decideClaim(await getRun(job.kind, job.period), false) !== 'claim') continue
      const run = await claimRun(job.kind, job.period, false)
      if (run) out[job.kind] = await startRun(s, run)
    } catch (err) {
      console.error('[stock-ai-review] claim failed:', job.kind, job.period, (err as Error).message)
    }
  }
  return out
}

async function onManual(s: Settings, kind: Kind) {
  await pollOpen(s, kind)
  const now = new Date()
  let hasClosing = false
  if (kind === 'daily_variance') {
    const { count } = await supabase.from('stock_count_sessions').select('id', { count: 'exact', head: true })
      .eq('shop_day', shopDayOf(now)).eq('kind', 'closing')
    hasClosing = (count || 0) > 0
  }
  const period = manualPeriod(kind, now, hasClosing)
  const existing = await getRun(kind, period)
  switch (decideClaim(existing, true)) {
    case 'resend': {
      const items = existing.findings?.items || []
      const html = kind === 'daily_variance'
        ? buildDailyMessage({ ctx: existing.context, findings: items, manual: true })
        : buildWeeklyMessage({ ctx: existing.context, findings: items, calibrations: existing.findings?.calibrations || [], manual: true })
      await notify(s, kind, html)
      return 'resent'
    }
    case 'busy':
      await notify(s, kind, buildBusyMessage(kind, period))
      return 'busy'
    case 'claim': {
      const run = await claimRun(kind, period, true)
      return run ? await startRun(s, run) : 'busy'
    }
    case 'reclaim': {
      const run = await reclaimRun(existing)
      return run ? await startRun(s, run) : 'busy'
    }
    default:
      return 'skipped'
  }
}

async function isAdminCaller(req: Request) {
  const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')
  if (!jwt) return false
  const { data } = await supabase.auth.getUser(jwt)
  if (!data?.user) return false
  const { data: profile } = await supabase.from('profiles').select('role').eq('id', data.user.id).maybeSingle()
  return ['admin', 'owner'].includes(String(profile?.role || ''))
}

const MANUAL: Record<string, Kind> = { daily_now: 'daily_variance', weekly_now: 'weekly_recipe' }

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  let payload: any = {}
  try {
    payload = await req.json()
  } catch {
    return json({ error: 'invalid json' }, 400)
  }
  const event = String(payload.event || '')
  const fromHook = !!HOOK_SECRET && req.headers.get('x-hook-secret') === HOOK_SECRET
  if (event !== 'tick' && !MANUAL[event]) return json({ error: `unknown event: ${event}` }, 400)
  if (event === 'tick' && !fromHook) return json({ error: 'unauthorized' }, 401)
  if (MANUAL[event] && !fromHook && !(await isAdminCaller(req))) return json({ error: 'unauthorized' }, 401)

  try {
    const s = await loadSettings()
    if (event === 'tick') return json({ result: await onTick(s) })
    if (payload.chat_id) s.telegram_chat_id = String(payload.chat_id)
    if (!s.telegram_chat_id) return json({ error: 'ยังไม่ได้ตั้งค่า Chat ID' }, 400)
    return json({ result: await onManual(s, MANUAL[event]) })
  } catch (error) {
    console.error(`[stock-ai-review] ${event} failed:`, error)
    return json({ error: (error as Error).message }, 500)
  }
})
