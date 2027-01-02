import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { createElement, createRef, useImperativeHandle, act } from 'react'
import { createRoot } from 'react-dom/client'
import { useOrderSubmission } from '../../hooks/useOrderSubmission'

const db = vi.hoisted(() => ({ member: false, check: vi.fn(), insert: vi.fn(), invoke: vi.fn() }))
vi.mock('../../lib/supabaseClient', () => ({ supabase: {
    auth: { getUser: async () => ({ data: { user: db.member ? { id: 'member' } : null } }) },
    from: table => {
        if (table === 'bookings') return { insert: db.insert, select: db.check }
        if (table === 'profiles') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }
        throw Error('Unexpected write to ' + table)
    },
    functions: { invoke: db.invoke }
} }))
vi.mock('../realtimeNotifier', () => ({ sendPOSBroadcast: async () => {} }))
vi.mock('../orderNotificationHelper', () => ({ sendOrderNotificationEmail: vi.fn() }))
vi.mock('../urlHelper', () => ({ getAppOrigin: () => 'https://example.test' }))
vi.mock('../imageOptimizer', () => ({ compressImageFile: vi.fn() }))

let root
const form = createRef()
function Screen() {
    const api = useOrderSubmission()
    useImperativeHandle(form, () => api, [api])
    return null
}
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    localStorage.clear()
    sessionStorage.clear()
    db.member = false
    db.check.mockReset().mockReturnValue({ limit: () => ({ abortSignal: async () => ({ error: null }) }) })
    db.insert.mockReset().mockReturnValue({ error: null })
    db.invoke.mockReset().mockResolvedValue({ data: { success: true, booking: { id: 'line-order' } } })
    root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(Screen)))
})
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals() })

describe('actual order submission with mocked database and notifications', () => {
    it.each(['guest', 'member', 'LINE'])('preserves attribution on %s writes and keeps operational source', async kind => {
        const pickup = kind !== 'guest'
        const campaign = pickup ? 'jan27_s' : 'jan27_p'
        history.replaceState(null, '', (pickup ? '/pickup' : '/booking') + '?lang=en&utm_source=google&utm_medium=cpc&utm_campaign=' + campaign + '&gclid=hidden-click')
        if (kind === 'member') {
            db.member = true
            db.insert.mockImplementation(row => ({ select: () => ({ single: async () => ({ data: { ...row, id: 'db-id' } }) }) }))
        }
        let result
        await act(async () => {
            result = await form.current.submitOrder({
                bookingPayload: { source: 'online', booking_type: pickup ? 'pickup' : 'dine_in', staff_remark: '[ONLINE]', total_amount: 500 },
                lineIdToken: kind === 'LINE' ? 'mock' : null, orderItemsPayload: []
            })
        })
        expect(result.success).toBe(true)
        expect(result.data.id).toBeTruthy()
        const payload = kind === 'LINE' ? db.invoke.mock.calls[0][1].body.bookingData : db.insert.mock.calls[0][0]
        expect(payload).toMatchObject({ source: 'online', utm_source: 'google', utm_campaign: campaign, utm_medium: 'cpc' })
        expect(payload.ad_session_id).toBeUndefined()
        expect(payload.gclid).toBeUndefined()
        expect(db.check).toHaveBeenCalledWith('utm_source,utm_medium,utm_campaign,utm_content,attributed_at', { head: true })
        expect(payload.attributed_at).toBeTruthy()
        expect(payload.staff_remark).toContain('[ONLINE]')
        expect(payload.staff_remark).toContain('[AD: google · ' + campaign + ' · cpc]')
    })
})

it.each(['guest', 'LINE'])('saves the campaign once with the old schema for %s', async kind => {
    history.replaceState(null, '', '/pickup?lang=en&utm_source=google&utm_medium=cpc&utm_campaign=jan27_s&wbraid=hidden-click')
    db.check.mockReturnValue({ limit: () => ({ abortSignal: async () => ({ error: { code: '42703' } }) }) })
    let result
    await act(async () => {
        result = await form.current.submitOrder({
            bookingPayload: { source: 'online', booking_type: 'pickup', staff_remark: '[ONLINE] note', total_amount: 500 },
            lineIdToken: kind === 'LINE' ? 'mock' : null, orderItemsPayload: []
        })
    })
    expect(result.success).toBe(true)
    const line = kind === 'LINE'
    expect(line ? db.invoke : db.insert).toHaveBeenCalledOnce()
    const row = line ? db.invoke.mock.calls[0][1].body.bookingData : db.insert.mock.calls[0][0]
    expect(row.staff_remark).toBe('[ONLINE] note [AD: google · jan27_s · cpc]')
    for (const field of ['utm_source', 'utm_medium', 'utm_campaign', 'attributed_at', 'wbraid']) {
        expect(row).not.toHaveProperty(field)
    }
})
