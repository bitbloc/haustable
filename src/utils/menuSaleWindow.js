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
