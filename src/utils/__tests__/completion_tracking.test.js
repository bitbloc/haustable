import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// ad_events logging goes to Supabase: capture it instead of sending anything
const insert = vi.fn(() => Promise.resolve({ error: null }))
vi.mock('../../lib/supabaseClient', () => ({ supabase: { from: () => ({ insert }) } }))

import { trackBookingComplete, trackPickupComplete } from '../analyticsHelper'
import { trackFunnel } from '../funnelTracking'
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import PublicLayout from '../../components/layout/PublicLayout'
vi.mock('../../components/layout/Header', () => ({ default: () => null }))

const ATTR = JSON.stringify({ utm_source: 'google', utm_campaign: 'nkp_dinner', gclid: 'G-123', ts: Date.now() })

describe('booking_complete / pickup_complete reach GTM before the redirect', () => {
    beforeEach(() => {
        history.replaceState(null, '', '/booking')
        sessionStorage.clear()
        window.dataLayer = []
        localStorage.setItem('onhaus_attribution', ATTR)
        vi.useFakeTimers()
    })
    afterEach(() => {
        vi.useRealTimers()
        localStorage.clear()
    })

    it('resolves only after GTM calls eventCallback (not before)', async () => {
        let done = false
        const p = trackBookingComplete({ transactionId: 'tok-1', value: 0, pax: 4 }).then(() => { done = true })
        const pushed = window.dataLayer.at(-1)
        expect(pushed.event).toBe('booking_complete')
        expect(pushed.transaction_id).toBe('tok-1')
        expect(pushed.pax).toBe(4)
        const logged = insert.mock.calls.at(-1)[0][0]
        expect(logged.metadata).toEqual({ has_google_click: true })
        expect(JSON.stringify(logged)).not.toContain('G-123')
        expect(JSON.stringify(logged)).not.toContain('tok-1')
        expect(pushed.currency).toBe('THB')
        // ad attribution travels with the conversion
        expect(pushed).toMatchObject({ utm_source: 'google', utm_campaign: 'nkp_dinner', gclid: 'G-123' })
        expect(pushed.eventTimeout).toBe(1500)

        await vi.advanceTimersByTimeAsync(500)
        expect(done).toBe(false) // a redirect awaiting this would still be waiting

        pushed.eventCallback() // what GTM does once its tags have fired
        await p
        expect(done).toBe(true)
    })

    it('never blocks the redirect when GTM is blocked or not loaded', async () => {
        history.replaceState(null, '', '/pickup')
        let done = false
        trackPickupComplete({ transactionId: 'tok-2', value: 530 }).then(() => { done = true })
        expect(window.dataLayer.at(-1)).toMatchObject({ event: 'pickup_complete', value: 530, transaction_id: 'tok-2' })
        await vi.advanceTimersByTimeAsync(1699)
        expect(done).toBe(false)
        await vi.advanceTimersByTimeAsync(1)
        expect(done).toBe(true) // eventTimeout 1500 + 200 ms safety net: the customer is never stuck
    })

    it('guards route, internal device, absent ID and repeated success callbacks', async () => {
        insert.mockClear()
        history.replaceState(null, '', '/admin/bookings')
        await trackBookingComplete({ transactionId: 'admin-id' })
        trackFunnel('booking_step_table')
        history.replaceState(null, '', '/booking')
        localStorage.setItem('haus_internal', '1')
        await trackBookingComplete({ transactionId: 'staff-id' })
        localStorage.removeItem('haus_internal')
        await trackPickupComplete({ transactionId: 'wrong-route' })
        await trackBookingComplete({})
        expect(window.dataLayer).toHaveLength(0)
        expect(insert).not.toHaveBeenCalled()
        const paid = trackBookingComplete({ transactionId: 'id-4' })
        await trackBookingComplete({ transactionId: 'id-4' })
        expect(insert).toHaveBeenCalledTimes(1)
        expect(window.dataLayer).toHaveLength(1)
        window.dataLayer[0].eventCallback()
        await paid
    })

    it('a second eventCallback call is harmless', async () => {
        const p = trackBookingComplete({ transactionId: 'tok-3', value: 0 })
        const pushed = window.dataLayer.at(-1)
        pushed.eventCallback()
        pushed.eventCallback()
        await expect(p).resolves.toBeUndefined()
    })
})

describe('funnel step events', () => {
    beforeEach(() => {
        history.replaceState(null, '', '/booking')
        sessionStorage.clear()
        window.dataLayer = []
        localStorage.setItem('onhaus_attribution', ATTR)
    })

    it('carry attribution and drop an immediate duplicate', () => {
        trackFunnel('booking_step_table')
        trackFunnel('booking_step_table')
        trackFunnel('booking_step_mode', { booking_mode: 'free' })
        expect(window.dataLayer.map(e => e.event)).toEqual(['booking_step_table', 'booking_step_mode'])
        expect(window.dataLayer[1]).toMatchObject({ booking_mode: 'free', utm_source: 'google', gclid: 'G-123' })
    })

    it('write nothing to the database (dataLayer only)', () => {
        insert.mockClear()
        trackFunnel('pickup_step_menu')
        expect(insert).not.toHaveBeenCalled()
    })
})

it('counts the shop phone only on booking and pickup, never on order tracking or Hausmade', () => {
    window.dataLayer = []
    localStorage.clear()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const container = document.createElement('div')
    const root = createRoot(container)
    act(() => root.render(createElement(PublicLayout)))
    const phone = container.querySelector('a[href^="tel:"]')
    phone.addEventListener('click', event => event.preventDefault())
    vi.useFakeTimers()
    try {
        for (const path of ['/tracking/private-token', '/hausmade', '/pickup', '/booking']) {
            history.replaceState(null, '', path)
            act(() => phone.click())
            vi.advanceTimersByTime(2100)
        }
        expect(window.dataLayer.map(e => [e.event, e.page_location])).toEqual([
            ['click_call', '/pickup'], ['click_call', '/booking']
        ])
    } finally {
        vi.useRealTimers()
        act(() => root.unmount())
        vi.unstubAllGlobals()
    }
})
