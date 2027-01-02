// One last tagged visit, independent of POS source, notes and payment status.
import { AD_FIELDS, UTM_FIELDS } from '../../supabase/functions/_shared/bookingAttribution.js'
export { AD_FIELDS } from '../../supabase/functions/_shared/bookingAttribution.js'
const KEY = 'onhaus_attribution'
const SID = 'onhaus_ad_sid'
const TTL = 30 * 86400000
let memoryTouch
let transientSession

export function canTrackCustomer() {
    if (typeof window === 'undefined' || window.__hausInternal || window.location.protocol === 'capacitor:'
        || window.Capacitor?.isNativePlatform?.() || /^\/(admin|staff|pos)(\/|$)/i.test(window.location.pathname)
        || window.navigator.webdriver || /Lighthouse|Headless|PageSpeed|PTST|Google-InspectionTool|Bytespider/i.test(window.navigator.userAgent)) return false
    try { return window.localStorage.getItem('haus_internal') !== '1' }
    catch { return true } // A blocked store is not evidence of a staff device.
}

function fieldsOf(read) {
    const fields = {}
    for (const key of AD_FIELDS) {
        const value = read(key)
        if (typeof value !== 'string') continue
        const clean = value.trim().replace(/[\r\n\t]/g, '').replaceAll(String.fromCharCode(0), '')
        if (clean && clean.length <= 512) fields[key] = clean
    }
    return fields
}

// Copy only ad and language keys. Never forward login credentials or staff overrides.
export function landingDestination(path, search) {
    const incoming = new URLSearchParams(search)
    const url = new URL(path, window.location.origin)
    for (const key of [...AD_FIELDS, 'lang', 'utm_term']) {
        const value = incoming.get(key)
        if (value && !url.searchParams.has(key)) url.searchParams.set(key, value)
    }
    return url.pathname + url.search + url.hash
}

export function getStoredUtmParams() {
    if (!canTrackCustomer()) return {}
    const params = new URLSearchParams(window.location.search)
    const current = fieldsOf(k => params.get(k))
    const now = Date.now()
    let saved
    try { saved = JSON.parse(window.localStorage.getItem(KEY) || 'null') }
    catch { saved = memoryTouch }
    // setItem may fail even when getItem succeeds (quota / privacy mode).
    if (memoryTouch && (!saved || memoryTouch.ts >= saved.ts)) saved = memoryTouch
    const fresh = Number.isFinite(saved?.ts) && now >= saved.ts && now - saved.ts < TTL
    const prior = fresh ? fieldsOf(k => saved[k]) : {}
    if (!Object.keys(current).length) return fresh ? { ...prior, ts: saved.ts } : {}
    // Re-reading the URL while completing checkout must not move the attribution time.
    if (fresh && AD_FIELDS.every(k => prior[k] === current[k])) return { ...current, ts: saved.ts }
    const touch = { ...current, ts: now }
    try {
        window.localStorage.setItem(KEY, JSON.stringify(touch))
        memoryTouch = undefined
    } catch { memoryTouch = touch }
    return touch
}

export function adSessionId() {
    try {
        const existing = window.sessionStorage.getItem(SID)
        if (existing && existing.length <= 128) return existing
    } catch { /* use a per-page id */ }
    const id = transientSession || ('sid_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36))
    try { window.sessionStorage.setItem(SID, id) }
    catch { transientSession = id }
    return id
}

export function bookingAttribution(booking) {
    if (booking.source !== 'online' || !['pickup', 'dine_in'].includes(booking.booking_type)) return {}
    const utm = getStoredUtmParams()
    if (!utm.ts) return {}
    const result = fieldsOf(k => UTM_FIELDS.includes(k) ? utm[k] : null)
    if (!Object.keys(result).length) return {}
    return { ...result, attributed_at: new Date(utm.ts).toISOString() }
}
