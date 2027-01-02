import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adSessionId, bookingAttribution, getStoredUtmParams, landingDestination } from '../adAttribution'
import { insertWithAttribution, normalizeBookingAttribution } from '../../../supabase/functions/_shared/bookingAttribution.js'
import { addSettledBookings, campaignRow, campaignUrl } from '../adCampaignReport'
import { extractCarryOverTags } from '../splitPaymentHelper'

const booking = { booking_type: 'dine_in', source: 'online' }
const tag = 'utm_source=google&utm_medium=cpc&utm_campaign=jan27_p'
const path = s => history.replaceState(null, '', s)
beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    path('/booking?' + tag)
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('booking attribution', () => {
    it('keeps campaign data on the bill while click and session IDs stay in the browser', () => {
        vi.useFakeTimers()
        path('/link?lang=en&' + tag + '&gclid=g-1')
        const original = getStoredUtmParams()
        sessionStorage.setItem('onhaus_ad_sid', 'sid_from_link')
        vi.advanceTimersByTime(60000)
        path('/booking?lang=en&' + tag + '&gclid=g-1')
        const row = bookingAttribution(booking)
        expect(row).toMatchObject({ utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'jan27_p',
            attributed_at: new Date(original.ts).toISOString() })
        expect(getStoredUtmParams().gclid).toBe('g-1')
        expect(adSessionId()).toBe('sid_from_link')
        expect(row.gclid).toBeUndefined()
        expect(row.ad_session_id).toBeUndefined()
        path('/pickup')
        expect(bookingAttribution({ ...booking, booking_type: 'pickup' })).toEqual(row)
        vi.advanceTimersByTime(30 * 86400000)
        expect(bookingAttribution(booking)).toEqual({})
    })

    it('a new campaign does not inherit old click IDs, nor overwrite operational source', () => {
        path('/link?' + tag + '&gclid=old')
        getStoredUtmParams()
        path('/pickup?' + tag.replace('jan27_p', 'jan27_s') + '&gbraid=new')
        const row = normalizeBookingAttribution({ ...booking, ...bookingAttribution(booking) })
        expect(row).toMatchObject({ source: 'online', utm_campaign: 'jan27_s' })
        expect(getStoredUtmParams().gbraid).toBe('new')
        expect(row.gbraid).toBeUndefined()
        expect(row.gclid).toBeUndefined()
        expect(bookingAttribution({ ...booking, source: 'staff' })).toEqual({})
        expect(bookingAttribution({ ...booking, booking_type: 'hausmade' })).toEqual({})
        localStorage.setItem('haus_internal', '1')
        expect(bookingAttribution(booking)).toEqual({})
    })

    it('reads blocked-storage URLs without making up a shared anonymous session', async () => {
        vi.resetModules()
        const attribution = await import('../adAttribution')
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('storage disabled') })
        const row = attribution.bookingAttribution(booking)
        path('/booking')
        expect(row.utm_campaign).toBe('jan27_p')
        expect(attribution.adSessionId()).toMatch(/^sid_/)
        expect(attribution.bookingAttribution(booking)).toEqual(row)
    })

    it('handles only known missing attribution columns without retrying timeouts', async () => {
        const row = { ...booking, ...bookingAttribution(booking) }
        const insert = vi.fn().mockResolvedValueOnce({ error: { code: 'PGRST204', message: 'utm_campaign column' } })
            .mockResolvedValueOnce({ data: booking, error: null })
        await insertWithAttribution(insert, row)
        expect(insert.mock.calls[1][0]).toEqual(booking)
        const rejected = vi.fn().mockResolvedValue({ error: { code: 'ETIMEDOUT', message: 'timeout' } })
        await insertWithAttribution(rejected, row)
        expect(rejected).toHaveBeenCalledOnce()
    })

    it('keeps the legacy AD tag through a moved or split bill', () => {
        const remark = 'note [AD: google · jan27_s] [MOVED: 01] [SPLIT_ROUNDS: [{"amount":50}]]'
        const moved = extractCarryOverTags(remark)
        expect(moved).toContain('[AD: google · jan27_s]')
        expect(moved).toContain('[MOVED: 01]')
        expect(extractCarryOverTags(moved)).toBe(moved)
    })

    it('separates Search from PMax, counts each paid bill once and never counts clicks as sales', () => {
        const groups = {}
        const pmax = { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'jan27_p' }
        const search = { ...pmax, utm_campaign: 'jan27_s' }
        campaignRow(groups, pmax).visits++
        const paid = { ...pmax, id: '1', total_amount: '500.50', status: 'completed' }
        const result = addSettledBookings(groups, [paid, paid, { ...paid, ...search, id: '2', total_amount: 150 },
            { ...paid, id: '3', status: 'void' }, { ...paid, id: '4', status: 'pending' }])
        expect(result).toEqual({ count: 2, revenue: 650.50 })
        expect(Object.values(groups)).toHaveLength(2)
        expect(campaignRow(groups, pmax)).toMatchObject({ visits: 1, settled: 1, revenue: 500.5 })
        expect(campaignUrl(campaignRow(groups, search))).toContain('utm_campaign=jan27_s')
        const legacy = campaignRow(groups, { source: 'online:google', staff_remark: '[AD: google · previous]' })
        expect(legacy.campaign).toBe('previous')
        expect(campaignRow(groups, { staff_remark: '[ONLINE] [AD: google · jan27_s · cpc]' })).toBe(campaignRow(groups, search))
    })
})

it('keeps English, original parameters and campaign on React fallback links without login details', () => {
    const result = landingDestination('/pickup?lang=en#menu', '?lang=th&' + tag + '&utm_campaign=other&code=sensitive&internal=off&gclid=foo')
    expect(result).toBe('/pickup?lang=en&' + tag + '&gclid=foo#menu')
    expect(landingDestination('/booking', '?lang=en&' + tag)).toBe('/booking?' + tag + '&lang=en')
})

it('removes raw click and ad session IDs from the LINE payload even when supplied explicitly', () => {
    const row = normalizeBookingAttribution({ ...booking, utm_campaign: 'jan27_s',
        gclid: 'private-1', gbraid: 'private-2', wbraid: 'private-3', ad_session_id: 'private-4',
        attributed_at: '2027-01-02T12:00:00Z' })
    expect(row.utm_campaign).toBe('jan27_s')
    expect(JSON.stringify(row)).not.toContain('private-')
})

it('a bare auto-tag never becomes a booking field', () => {
    path('/pickup?gclid=ads-only')
    expect(bookingAttribution(booking)).toEqual({})
    expect(getStoredUtmParams().gclid).toBe('ads-only')
})
