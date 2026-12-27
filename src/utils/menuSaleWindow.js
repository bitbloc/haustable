// Daily sale window of a menu item: menu_items.sale_from / sale_until (Bangkok time).
// The database opens and closes the item itself (see 20261204100000_menu_sale_window.sql);
// these helpers only read the window and label it.

// '14:00:00' -> '14:00'
export const toHHMM = (time) => (typeof time === 'string' && /^\d{2}:\d{2}/.test(time) ? time.slice(0, 5) : '')

export const hasSaleWindow = (item) => Boolean(item?.sale_from && item?.sale_until)

// '14:00–17:00', or '' when the item has no window
export const saleWindowLabel = (item) =>
    hasSaleWindow(item) ? `${toHHMM(item.sale_from)}–${toHHMM(item.sale_until)}` : ''

// Closed by the clock, as opposed to marked sold out by hand during the window.
export const isOutsideSaleWindow = (item) =>
    hasSaleWindow(item) && item.is_available === false && item.sale_window_open === false

// A window written in the item's name, e.g. 'Happy Hour 14:00-17:00 น.' -> { from: '14:00', until: '17:00' }
export function saleWindowFromName(name) {
    const m = /(\d{1,2})[:.](\d{2})\s*[-–—]\s*(\d{1,2})[:.](\d{2})/.exec(name || '')
    if (!m) return null
    const [h1, m1, h2, m2] = m.slice(1).map(Number)
    if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59) return null
    const pad = (n) => String(n).padStart(2, '0')
    const from = `${pad(h1)}:${pad(m1)}`
    const until = `${pad(h2)}:${pad(m2)}`
    return from === until ? null : { from, until }
}

// Why a window cannot be saved, or '' when it is fine.
export function saleWindowError(from, until) {
    if (!toHHMM(from) || !toHHMM(until)) return 'กรุณาระบุเวลาเปิดขายและเวลาปิดขายให้ครบ'
    if (toHHMM(from) === toHHMM(until)) return 'เวลาเปิดขายและเวลาปิดขายต้องไม่ตรงกัน'
    return ''
}

// ---------------------------------------------------------------------------
// When a screen that lists open items should read the menu again
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000 // Thailand keeps UTC+7 all year

// The database job runs every 5 minutes on the clock (14:00, 14:05...), so an item flips within
// seconds of its edge. Read once a minute after the edge, and again after the next run in case
// that one ran late.
export const SALE_WINDOW_REFRESH_AFTER_MS = [60 * 1000, 6 * 60 * 1000]

// '14:00:00' -> milliseconds after midnight, or null
function timeOfDayMs(time) {
    const hhmm = toHHMM(time)
    if (!hhmm) return null
    const [h, m] = hhmm.split(':').map(Number)
    if (h > 23 || m > 59) return null
    return (h * 60 + m) * 60 * 1000
}

/**
 * Milliseconds until the next moment a screen should read the menu again because a sale window
 * opened or closed: shortly after each window's start and end, Bangkok time.
 * null when no item has a window.
 */
export function msUntilNextSaleWindowRefresh(items, now = Date.now(), afterMs = SALE_WINDOW_REFRESH_AFTER_MS) {
    const nowOfDay = (((now + BANGKOK_OFFSET_MS) % DAY_MS) + DAY_MS) % DAY_MS
    let next = null
    for (const item of items || []) {
        if (!hasSaleWindow(item)) continue
        for (const edge of [timeOfDayMs(item.sale_from), timeOfDayMs(item.sale_until)]) {
            if (edge === null) continue
            for (const after of afterMs) {
                let wait = (((edge + after - nowOfDay) % DAY_MS) + DAY_MS) % DAY_MS
                if (wait === 0) wait = DAY_MS
                if (next === null || wait < next) next = wait
            }
        }
    }
    return next
}

/**
 * Status handler for a Realtime channel's subscribe(): calls onRejoin each time the channel is
 * joined again after the first time. Changes sent while the connection was down are not replayed,
 * so a screen that keeps a list in memory has to read it again then.
 */
export function onRealtimeRejoin(onRejoin, onProblem = null) {
    let joinedOnce = false
    return (status, err) => {
        if (status === 'SUBSCRIBED') {
            if (joinedOnce) onRejoin()
            joinedOnce = true
            return
        }
        if (onProblem && (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || err)) onProblem(status, err)
    }
}
