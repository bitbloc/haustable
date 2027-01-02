export const UTM_FIELDS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content']
const clickFields = ['gclid', 'gbraid', 'wbraid']
export const AD_FIELDS = [...UTM_FIELDS, ...clickFields]

// Until the additive migration reaches PostgREST, retry only a rejected column lookup.
// Never replay a write on timeout, network error or an ambiguous response.
export const BOOKING_AD_COLUMNS = [...UTM_FIELDS, 'attributed_at']
export async function insertWithAttribution(insert, row) {
    const res = await insert(row)
    const error = res.error
    if (['42703', 'PGRST204'].includes(error?.code) &&
        BOOKING_AD_COLUMNS.some(k => Object.hasOwn(row, k) && error.message?.includes(k))) {
        const legacy = { ...row }
        for (const k of BOOKING_AD_COLUMNS) delete legacy[k]
        return insert(legacy)
    }
    return res
}

// Only copy bounded text and a valid timestamp. Attribution is descriptive, never proof of payment.
export function normalizeBookingAttribution(payload) {
    const row = { ...payload }
    for (const k of [...BOOKING_AD_COLUMNS, ...clickFields, 'ad_session_id']) delete row[k]
    if (!['dine_in', 'pickup'].includes(row.booking_type) || row.source !== 'online') return row
    const ts = typeof payload.attributed_at === 'string' ? Date.parse(payload.attributed_at) : NaN
    if (!Number.isFinite(ts)) return row
    for (const k of UTM_FIELDS) {
        const value = payload[k]
        if (typeof value === 'string' && value.trim() && value.length <= 512 && !/[\r\n\t]/.test(value) && !value.includes(String.fromCharCode(0))) row[k] = value.trim()
    }
    if (!UTM_FIELDS.some(k => row[k])) return row
    row.attributed_at = new Date(ts).toISOString()
    return row
}
