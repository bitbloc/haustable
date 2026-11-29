// Live stock deduction for Telegram: the daily digest and the alerts. Pure (no Deno APIs), so
// the app's unit tests load it too. Input is the jsonb of stock_live_summary(p_day)
// (supabase/migrations/20261128230000_stock_live_summary.sql).

import { amountText, isAbnormal, thaiDay, BAHT_LIMIT, PERCENT_LIMIT } from './stockClosing.ts'
import type { ItemUnits, Thresholds } from './stockClosing.ts'

type Num = number | string | null | undefined

export type LiveItem = ItemUnits & {
  stock_item_id?: string
  name: string
  qty: Num
  waste_qty?: Num
  value?: Num
}

export type CountedLine = ItemUnits & {
  stock_item_id?: string
  name: string
  kind?: string
  counted_at?: string | null
  system_qty: Num
  counted_qty: Num
  diff: Num
  unit_cost?: Num
  value_diff?: Num
}

export type StockLiveSummary = {
  day: string
  live_posting: boolean
  live_items: number
  posted?: { items: number; value: Num; priced_items: number; waste_items?: number; waste_value?: Num; top: LiveItem[] }
  negative?: { count: number; items: LiveItem[] }
  pending?: { rows: number; oldest_sold_at: string | null; oldest_recorded_at?: string | null }
  errors?: { count: number; last_at: string | null; last_message: string | null }
  no_recipe?: { count: number; items: { menu_item_id?: number; name: string | null; qty: Num }[] }
  counted_live?: { count: number; items: CountedLine[] }
  last_post_at?: string | null
}

export type AlertState = {
  day: string
  negativeIds: string[]
  stalled: boolean
  errorsSeen: number
  errorsAlertedAt?: string | null
}

export type StockLiveAlert =
  | { type: 'negative'; items: LiveItem[] }
  | { type: 'stalled'; rows: number; oldestAt: string; stallMinutes: number }
  | { type: 'errors'; newCount: number; total: number; lastMessage: string | null; lastAt: string | null }

const TOP_LINES = 5
const ATTENTION_NAMES = 3
const ALERT_LINES = 5
const MESSAGE_CHARS = 160

const esc = (s: unknown) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const num = (v: Num) => Number(v) || 0
const baht = (n: number) => `฿${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
const sign = (n: number) => (n < 0 ? '−' : '+')
const more = (n: number) => (n > 0 ? ` +${n}` : '')
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const toMs = (d: Date | number | string) => (d instanceof Date ? d.getTime() : typeof d === 'number' ? d : new Date(d).getTime())

/** HH:MM in Bangkok (UTC+7, no daylight saving). '-' when missing. */
export const bkkTime = (at?: Date | number | string | null) => {
  if (at === null || at === undefined || at === '') return '-'
  const d = new Date(toMs(at) + 7 * 60 * 60 * 1000)
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
}

const DEFAULT_THRESHOLDS: Thresholds = { percent: PERCENT_LIMIT, baht: BAHT_LIMIT }

/** Counted live lines that are off by more than the closing report's thresholds. */
export const abnormalCounted = (summary: StockLiveSummary, t: Thresholds = DEFAULT_THRESHOLDS) =>
  (summary.counted_live?.items || []).filter((l) => isAbnormal({
    stock_item_id: l.stock_item_id || l.name,
    name: l.name,
    unit: l.unit ?? null,
    expected_close: num(l.system_qty),
    closing_qty: num(l.counted_qty),
    variance: num(l.diff),
    variance_value: num(l.value_diff),
    unit_cost: num(l.unit_cost),
  }, t))

const negAmount = (i: LiveItem) => `${esc(i.name)} −${amountText(num(i.qty), i)}`

export function buildStockLiveSummaryMessage(input: { summary: StockLiveSummary; thresholds?: Thresholds }): string {
  const s = input.summary
  const t = input.thresholds || DEFAULT_THRESHOLDS
  const posted = s.posted || { items: 0, value: 0, priced_items: 0, waste_items: 0, top: [] }
  const negative = s.negative || { count: 0, items: [] }
  const noRecipe = s.no_recipe || { count: 0, items: [] }
  const abnormal = abnormalCounted(s, t)

  const lines: string[] = [`<b>ตัดสต๊อกจริง · ${thaiDay(s.day)}</b>`]

  const attention: string[] = []
  if (negative.count > 0) {
    const shown = negative.items.slice(0, ATTENTION_NAMES)
    attention.push(`ติดลบ ${negative.count}: ${shown.map(negAmount).join(', ')}${more(negative.count - shown.length)}`)
    attention.push('<i>ลืมรับของเข้า หรือสูตรตัดเกิน</i>')
  }
  if (noRecipe.count > 0) {
    const shown = noRecipe.items.slice(0, ATTENTION_NAMES)
    attention.push(`ขายแต่ไม่ได้ตัด ${noRecipe.count} เมนู: ${shown.map((m) => esc(m.name || 'ไม่มีชื่อ')).join(', ')}${more(noRecipe.count - shown.length)}`)
  }
  if (abnormal.length > 0) {
    const shown = abnormal.slice(0, ATTENTION_NAMES).map((l) => {
      const d = num(l.diff)
      const money = num(l.unit_cost) > 0 && num(l.value_diff) !== 0 ? ` (${sign(num(l.value_diff))}${baht(num(l.value_diff))})` : ''
      return `${esc(l.name)} ${sign(d)}${amountText(d, l)}${money}`
    })
    attention.push(`นับแล้วไม่ตรง ${abnormal.length}: ${shown.join(', ')}${more(abnormal.length - shown.length)}`)
  }

  if (posted.items === 0 && !(posted.waste_items || 0) && attention.length === 0) {
    lines.push('ยังไม่มียอดตัดตามการขาย ไม่มีรายการต้องดู')
  } else {
    lines.push([
      `ตัดตามยอดขาย ${posted.items} รายการ`,
      posted.priced_items > 0 ? `มูลค่า ${baht(num(posted.value))}` : '',
      (posted.waste_items || 0) > 0 ? `ทำแล้วทิ้ง ${posted.waste_items} รายการ` : '',
    ].filter(Boolean).join(' · '))

    const top = posted.top.filter((i) => num(i.qty) > 0).slice(0, TOP_LINES)
    if (top.length) {
      lines.push('', '<b>ใช้มากสุด</b>')
      for (const i of top) lines.push(`${esc(i.name)}  ${amountText(num(i.qty), i)}`)
      if (posted.items > top.length) lines.push(`+${posted.items - top.length} รายการ`)
    }

    if (attention.length) lines.push('', '<b>ต้องดู</b>', ...attention)
  }

  lines.push('', [
    `ตัดล่าสุด ${bkkTime(s.last_post_at)}`,
    `ค้าง ${s.pending?.rows || 0}`,
    `ผิดพลาด ${s.errors?.count || 0}`,
  ].join(' · '))
  return lines.join('\n')
}

/**
 * Which alerts to send now, and the state to save. Pure.
 *   negative  items that turned negative today and were not reported yet (one message for all)
 *   stalled   the poster has left rows waiting longer than stallMinutes (once, again only after it recovered)
 *   errors    new stock_deduction_errors since the last report, at most one message per errorRepeatMinutes
 * While live deduction is off (or no item is live) nothing is sent and the state follows the
 * summary silently, so switching on later does not report what happened while it was off.
 */
export function decideStockLiveAlerts(args: {
  summary: StockLiveSummary
  state?: Partial<AlertState> | null
  now: Date | number | string
  stallMinutes?: number
  errorRepeatMinutes?: number
}): { alerts: StockLiveAlert[]; nextState: AlertState } {
  const { summary } = args
  const stallMinutes = args.stallMinutes ?? 20
  const errorRepeatMinutes = args.errorRepeatMinutes ?? 60
  const nowMs = toMs(args.now)
  const prev = args.state && args.state.day === summary.day ? args.state : null
  const state: AlertState = {
    day: summary.day,
    negativeIds: [...(prev?.negativeIds || [])],
    stalled: Boolean(prev?.stalled),
    errorsSeen: Number(prev?.errorsSeen) || 0,
    errorsAlertedAt: prev?.errorsAlertedAt ?? null,
  }

  const negatives = summary.negative?.items || []
  const idOf = (i: LiveItem) => String(i.stock_item_id || i.name)
  const errorsNow = Number(summary.errors?.count) || 0

  if (!summary.live_posting || !(summary.live_items > 0)) {
    for (const i of negatives) if (!state.negativeIds.includes(idOf(i))) state.negativeIds.push(idOf(i))
    state.stalled = false
    state.errorsSeen = Math.max(state.errorsSeen, errorsNow)
    return { alerts: [], nextState: state }
  }

  const alerts: StockLiveAlert[] = []

  const fresh = negatives.filter((i) => !state.negativeIds.includes(idOf(i)))
  if (fresh.length) {
    alerts.push({ type: 'negative', items: fresh })
    state.negativeIds.push(...fresh.map(idOf))
  }

  const p = summary.pending
  // The stall clock starts when the row was recorded, not when it was sold: an offline order
  // synced late carries an old sale time but is not a stall.
  const waitingSince = p ? (p.oldest_recorded_at || p.oldest_sold_at) : null
  const stalledNow = !!p && p.rows > 0 && !!waitingSince && nowMs - toMs(waitingSince) > stallMinutes * 60_000
  if (stalledNow && !state.stalled) {
    alerts.push({ type: 'stalled', rows: p!.rows, oldestAt: String(waitingSince), stallMinutes })
  }
  state.stalled = stalledNow

  if (errorsNow > state.errorsSeen) {
    const last = state.errorsAlertedAt ? toMs(state.errorsAlertedAt) : null
    if (last === null || nowMs - last >= errorRepeatMinutes * 60_000) {
      alerts.push({
        type: 'errors',
        newCount: errorsNow - state.errorsSeen,
        total: errorsNow,
        lastMessage: summary.errors?.last_message ?? null,
        lastAt: summary.errors?.last_at ?? null,
      })
      state.errorsSeen = errorsNow
      state.errorsAlertedAt = new Date(nowMs).toISOString()
    }
  }

  return { alerts, nextState: state }
}

export function buildStockLiveAlertMessage(alert: StockLiveAlert, _summary?: StockLiveSummary, now: Date | number | string = Date.now()): string {
  const time = bkkTime(now)
  if (alert.type === 'negative') {
    const shown = alert.items.slice(0, ALERT_LINES)
    return [
      `<b>สต๊อกติดลบ · ${time}</b>`,
      ...shown.map(negAmount),
      ...(alert.items.length > shown.length ? [`+${alert.items.length - shown.length} รายการ`] : []),
      'รับของเข้า หรือนับใหม่ เพื่อให้ยอดกลับมาตรง',
    ].join('\n')
  }
  if (alert.type === 'stalled') {
    return [
      `<b>ระบบตัดสต๊อกค้าง · ${time}</b>`,
      `มียอดขายรอตัด ${alert.rows} รายการ นานเกิน ${alert.stallMinutes} นาที`,
      'การขายหน้าร้านไม่กระทบ ยอดสต๊อกจะตามทันเมื่อระบบกลับมา',
    ].join('\n')
  }
  return [
    `<b>ตัดสต๊อกผิดพลาด · ${time}</b>`,
    `ผิดพลาดใหม่ ${alert.newCount} ครั้ง${alert.total > alert.newCount ? ` (วันนี้ ${alert.total})` : ''}`,
    ...(alert.lastMessage ? [`<code>${esc(cut(alert.lastMessage, MESSAGE_CHARS))}</code>`] : []),
  ].join('\n')
}
