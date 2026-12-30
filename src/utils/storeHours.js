// Store hours for customer-facing copy that is not driven by app_settings.
// The app_settings values flip at the same moment via the pg_cron job in
// supabase/migrations/20261106120000_store_hours_nov9.sql.
// api/link.js keeps its own copy of this date because it is deployed as a standalone function.
export const HOURS_EFFECTIVE_DATE = '2026-11-08'

const PREVIOUS_HOURS = { open: '11:30', close: '23:30', lastOrder: '22:00' }
const CURRENT_HOURS = { open: '11:00', close: '21:30', lastOrder: '20:45' }

export const BOOKING_SLOTS_FROM_EFFECTIVE_DATE = [
    '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00'
]

// Weekly closed days (0 = Sunday, as in Date#getDay). Closed every Monday (owner, 2026-12-12)
// until the shop opens every day again in 2027 (owner, 2026-12-26). The last closed Monday is
// 28 Dec 2026, so the closing rule ends the day after it.
// api/link.js keeps its own copy (link_closed_days, OPEN_DAILY_FROM) for the same reason as the date above.
export const CLOSED_WEEKDAYS = [1]
export const OPEN_DAILY_FROM = '2026-12-29'
const LAST_CLOSED_DAY_LABEL = { th: 'หยุดจันทร์ 28 ธ.ค.', en: 'Closed on Monday 28 December' }

/** 'YYYY-MM-DD' (a calendar date, no time zone involved): is the shop closed that day? */
export const isClosedDate = (dateStr) => {
    const d = new Date(`${dateStr}T00:00:00Z`)
    return !Number.isNaN(d.getTime()) && dateStr < OPEN_DAILY_FROM && CLOSED_WEEKDAYS.includes(d.getUTCDay())
}

const bangkokDate = (now) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(now)

/** Names the closed day still ahead; empty once the shop opens every day. */
export const getClosedDaysLabel = (lang = 'th', now = new Date()) =>
    bangkokDate(now) < OPEN_DAILY_FROM ? LAST_CLOSED_DAY_LABEL[lang === 'th' ? 'th' : 'en'] : ''

export const getStoreHours = (now = new Date()) => {
    const today = bangkokDate(now)
    const special = SPECIAL_BOOKING_DAYS[today]
    if (special) {
        const { close, foodLastOrder, label } = special
        return { open: CURRENT_HOURS.open, close, lastOrder: foodLastOrder, isSpecialDay: true, label: `${label.th} เปิด ${CURRENT_HOURS.open} - ${close} น. (ปิดรับออเดอร์ ${foodLastOrder} น.)` }
    }
    const hours = bangkokDate(now) >= HOURS_EFFECTIVE_DATE ? CURRENT_HOURS : PREVIOUS_HOURS
    const closed = getClosedDaysLabel('th', now)
    const times = `${hours.open} - ${hours.close} น.`
    return { ...hours, label: `${closed ? `เปิด ${times} ${closed}` : `เปิดทุกวัน ${times}`} (ปิดรับออเดอร์ ${hours.lastOrder} น.)` }
}

// One-off days that close later (owner, 2026-12-30). Only the date being booked gets the extra
// slots; every other day keeps the booking_time_slots setting. On the day itself getStoreHours
// returns these hours. A past date does nothing.
// api/link.js keeps its own copy (SPECIAL_DAY), for the same reason as the dates above.
export const SPECIAL_BOOKING_DAYS = {
    '2026-12-31': { extraSlots: ['21:00', '22:00', '23:00'], foodLastOrder: '22:00', close: '00:00', label: { th: '31 ธ.ค.', en: '31 December' } }
}

/** One line about a one-off day still ahead; empty on the day itself and after it. */
export const getSpecialDayNotice = (lang = 'th', now = new Date()) => {
    const next = Object.keys(SPECIAL_BOOKING_DAYS).sort().find((d) => d > bangkokDate(now))
    if (!next) return ''
    const { label, close, foodLastOrder } = SPECIAL_BOOKING_DAYS[next]
    return lang === 'th'
        ? `${label.th} เปิดถึง ${close} น. (ปิดรับออเดอร์ ${foodLastOrder} น.)`
        : `On ${label.en} we are open until ${close} (last food order ${foodLastOrder}).`
}

/** Extra slots and food last order for a one-off day ('YYYY-MM-DD'), or null on a normal day. */
export const getSpecialBookingDay = (dateStr) => {
    const day = SPECIAL_BOOKING_DAYS[dateStr]
    return day ? { ...day, lastSlot: day.extraSlots[day.extraSlots.length - 1] } : null
}

// Bookings made before the change for a date on/after it must already see the new slots.
export const getBookingSlotsForDate = (configuredSlots, dateStr, now = new Date()) => {
    const isBeforeChange = bangkokDate(now) < HOURS_EFFECTIVE_DATE
    const slots = isBeforeChange && dateStr >= HOURS_EFFECTIVE_DATE ? BOOKING_SLOTS_FROM_EFFECTIVE_DATE : configuredSlots
    const special = getSpecialBookingDay(dateStr)
    return special ? [...new Set([...slots, ...special.extraSlots])].sort() : slots
}
