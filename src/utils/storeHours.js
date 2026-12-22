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

// Weekly closed days (0 = Sunday, as in Date#getDay). Closed every Monday (owner, 2026-12-12).
// api/link.js keeps its own copy (link_closed_days) for the same reason as the date above.
export const CLOSED_WEEKDAYS = [1]

const WEEKDAY_NAMES = {
    th: ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'],
    en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
}

export const isClosedWeekday = (weekday) => CLOSED_WEEKDAYS.includes(weekday)

/** 'YYYY-MM-DD' (a calendar date, no time zone involved): is the shop closed on that weekday? */
export const isClosedDate = (dateStr) => {
    const d = new Date(`${dateStr}T00:00:00Z`)
    return !Number.isNaN(d.getTime()) && isClosedWeekday(d.getUTCDay())
}

/** "หยุดทุกวันจันทร์" / "Closed on Mondays"; empty when the shop opens every day. */
export const getClosedDaysLabel = (lang = 'th') => {
    if (CLOSED_WEEKDAYS.length === 0) return ''
    return lang === 'th'
        ? 'หยุดทุกวัน' + CLOSED_WEEKDAYS.map(d => WEEKDAY_NAMES.th[d]).join('และ')
        : 'Closed on ' + CLOSED_WEEKDAYS.map(d => WEEKDAY_NAMES.en[d] + 's').join(' & ')
}

const bangkokDate = (now) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(now)

export const getStoreHours = (now = new Date()) => {
    const hours = bangkokDate(now) >= HOURS_EFFECTIVE_DATE ? CURRENT_HOURS : PREVIOUS_HOURS
    const closed = getClosedDaysLabel('th')
    const times = `${hours.open} - ${hours.close} น.`
    return { ...hours, label: `${closed ? `เปิด ${times} ${closed}` : `เปิดทุกวัน ${times}`} (ปิดรับออเดอร์ ${hours.lastOrder} น.)` }
}

// Bookings made before the change for a date on/after it must already see the new slots.
export const getBookingSlotsForDate = (configuredSlots, dateStr, now = new Date()) => {
    const isBeforeChange = bangkokDate(now) < HOURS_EFFECTIVE_DATE
    return isBeforeChange && dateStr >= HOURS_EFFECTIVE_DATE ? BOOKING_SLOTS_FROM_EFFECTIVE_DATE : configuredSlots
}
