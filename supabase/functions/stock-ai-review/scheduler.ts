// When the stock AI jobs run, poll, finish or fail. Pure functions (no Deno, no I/O) so the
// app's vitest suite tests them. The edge function (index.ts) does what these decide.
//
// Rules
//   - Daily: the shop day that just ended (05:00 to 05:00 Bangkok), due from 05:30 until the
//     next 05:00. A day that is never claimed in that window is skipped for good.
//   - Weekly: due on the Monday shop day from 05:30. Period = ISO week of that Monday. A missed
//     Monday is not caught up later in the week; next Monday covers every recipe saved since
//     the last successful audit, so nothing is lost.
//   - One run per (kind, period): the table's unique key makes claiming idempotent across
//     overlapping ticks. Scheduled runs never retry a failed period (no retry storm); the next
//     period runs as usual, so one failure never blocks the next day.
//   - "Send now" (manual): a finished period is re-sent from history (no API call); a skipped
//     or failed one is claimed again; a running one answers "busy".

export type Kind = 'daily_variance' | 'weekly_recipe'
export type Status = 'pending' | 'skipped' | 'submitted' | 'done' | 'failed'
export type RunRow = {
  id?: number
  kind: Kind
  period_key: string
  status: Status
  requested_by?: 'cron' | 'manual'
  batch_id?: string | null
  created_at?: string | null
  submitted_at?: string | null
}

export const RUN_AFTER_MINUTES = 30 // 05:30 Bangkok
export const STALE_PENDING_MINUTES = 30
// Batches finish within 24 h or expire; a little slack before we give up on one.
export const BATCH_GIVE_UP_HOURS = 25

const BKK_OFFSET_MS = 7 * 3600_000
const SHOP_DAY_START_MS = 5 * 3600_000
const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
const toDate = (v: Date | number | string) => (v instanceof Date ? v : new Date(v))

/** Shop day (YYYY-MM-DD) that contains the instant. */
export function shopDayOf(at: Date | number | string): string {
  return ymd(new Date(toDate(at).getTime() + BKK_OFFSET_MS - SHOP_DAY_START_MS))
}

/** Minutes since the current shop day started (05:00 Bangkok). */
export function minutesIntoShopDay(at: Date | number | string): number {
  const ms = toDate(at).getTime() + BKK_OFFSET_MS - SHOP_DAY_START_MS
  return Math.floor((((ms % 86400_000) + 86400_000) % 86400_000) / 60_000)
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return ymd(d)
}

/** 0 = Sunday ... 1 = Monday */
export function weekdayOf(day: string): number {
  return new Date(`${day}T00:00:00Z`).getUTCDay()
}

/** ISO 8601 week key 'YYYY-Www' of a calendar day. */
export function isoWeekKey(day: string): string {
  const d = new Date(`${day}T00:00:00Z`)
  const dow = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - dow) // Thursday of this week decides the year
  const year = d.getUTCFullYear()
  const jan1 = new Date(Date.UTC(year, 0, 1))
  const week = Math.ceil(((d.getTime() - jan1.getTime()) / 86400_000 + 1) / 7)
  return `${year}-W${pad(week)}`
}

export type Flags = { daily: boolean; weekly: boolean }

/** What the scheduler should try to claim at this instant. */
export function dueJobs(now: Date | number | string, flags: Flags): Array<{ kind: Kind; period: string }> {
  if (minutesIntoShopDay(now) < RUN_AFTER_MINUTES) return []
  const today = shopDayOf(now)
  const out: Array<{ kind: Kind; period: string }> = []
  if (flags.daily) out.push({ kind: 'daily_variance', period: addDays(today, -1) })
  if (flags.weekly && weekdayOf(today) === 1) out.push({ kind: 'weekly_recipe', period: isoWeekKey(today) })
  return out
}

/** Period a "send now" press refers to. Daily: tonight once it has a closing count, else last night. */
export function manualPeriod(kind: Kind, now: Date | number | string, todayHasClosingCount: boolean): string {
  const today = shopDayOf(now)
  if (kind === 'weekly_recipe') return isoWeekKey(today)
  return todayHasClosingCount ? today : addDays(today, -1)
}

export type ClaimDecision = 'claim' | 'reclaim' | 'resend' | 'busy' | 'none'

export function decideClaim(existing: RunRow | null | undefined, manual: boolean): ClaimDecision {
  if (!existing) return 'claim'
  if (!manual) return 'none'
  switch (existing.status) {
    case 'done': return 'resend'
    case 'pending':
    case 'submitted': return 'busy'
    default: return 'reclaim' // skipped or failed: a person asked again
  }
}

export type PollDecision = 'wait' | 'finish' | 'give_up' | 'stale'

const minutesSince = (iso: string | null | undefined, now: Date | number | string) =>
  iso ? (toDate(now).getTime() - new Date(iso).getTime()) / 60_000 : Infinity

/** For an open run (pending / submitted) and, if known, its batch's processing_status. */
export function decidePoll(run: RunRow, batchStatus: string | null, now: Date | number | string): PollDecision {
  if (run.status === 'pending') return minutesSince(run.created_at, now) > STALE_PENDING_MINUTES ? 'stale' : 'wait'
  if (run.status !== 'submitted') return 'wait'
  if (batchStatus === 'ended') return 'finish'
  if (minutesSince(run.submitted_at || run.created_at, now) > BATCH_GIVE_UP_HOURS * 60) return 'give_up'
  return 'wait'
}

export type ResultStatus = 'ok' | 'refusal' | 'errored' | 'expired' | 'canceled' | 'max_tokens' | 'invalid'

/** All requests of a run -> final status. Any request that did not come back cleanly fails the run. */
export function outcomeOf(results: Array<{ status: ResultStatus; error?: string | null }>, expected: number) {
  const bad = results.filter((r) => r.status !== 'ok')
  const missing = Math.max(0, expected - results.length)
  if (bad.length === 0 && missing === 0) return { status: 'done' as const, error: null, partial: null }
  const first = bad[0]?.error || bad[0]?.status || 'missing result'
  const okCount = results.length - bad.length
  return {
    status: 'failed' as const,
    error: `${bad.length + missing} of ${expected} request(s) failed: ${first}`,
    partial: okCount > 0 ? `ตรวจไม่ครบ ได้ผล ${okCount} จาก ${expected} ส่วน` : null,
  }
}

/** Whether a finished run sends a Telegram message. */
export function shouldNotify(status: 'done' | 'failed' | 'skipped', findings: number, manual: boolean): boolean {
  if (status === 'failed') return true
  if (status === 'skipped') return manual
  return findings > 0 || manual
}

/**
 * Weekly run has work when recipes were saved since the last audit OR stock usage says some
 * recipes need calibrating. Only when both are empty is there no API call.
 */
export function weeklyHasWork(changedRecipes: number, calibrationItems: number): boolean {
  return changedRecipes > 0 || calibrationItems > 0
}

/** Weekly input window: recipes saved after the last successful audit (null = all). */
export function weeklySince(runs: RunRow[]): string | null {
  const done = runs
    .filter((r) => r.kind === 'weekly_recipe' && r.status === 'done' && r.created_at)
    .map((r) => r.created_at as string)
    .sort()
  return done.length ? done[done.length - 1] : null
}
