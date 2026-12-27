import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

const { alertSpy } = vi.hoisted(() => ({ alertSpy: vi.fn() }))
vi.mock('../../../utils/audioHelper', async (importOriginal) => ({ ...(await importOriginal()), playAdminOrderAlert: alertSpy }))
vi.mock('../../../lib/supabaseClient', () => ({ supabase: {} }))

import SimplifiedLiveOverview from './SimplifiedLiveOverview'

const TODAY = '2026-12-15'
const YESTERDAY = '2026-12-14'
const TABLES = [{ id: 't1', table_name: 'T-01' }]
const bill = (id, day, itemIds) => ({
    id, status: 'completed', table_id: 't1', total_amount: 100, pax: 2, booking_type: 'walk_in',
    booking_time: `${day}T12:00:00+07:00`, created_at: `${day}T12:00:00+07:00`,
    order_items: itemIds.map(i => ({ id: i, quantity: 1, price_at_time: 100, custom_name: 'x' }))
})

describe('[NEW ORDER] alert when switching dates', () => {
    let root
    beforeEach(() => {
        globalThis.IS_REACT_ACT_ENVIRONMENT = true
        alertSpy.mockClear()
        root = createRoot(document.createElement('div'))
    })
    afterEach(() => act(() => root.unmount()))

    it('stays quiet across today -> yesterday -> today, then rings for a real order', () => {
        const ui = (selectedDate, bookingsDate, bookings) => (
            <SimplifiedLiveOverview tables={TABLES} selectedDate={selectedDate} bookingsDate={bookingsDate} bookings={bookings} />
        )
        const today = [bill('a', TODAY, [1, 2])]
        const yesterday = [bill('b', YESTERDAY, [3, 4, 5])]

        const rerender = (el) => act(() => root.render(el))
        rerender(ui(TODAY, TODAY, today))
        rerender(ui(YESTERDAY, TODAY, [...today])) // date picked, old bills still on screen
        rerender(ui(YESTERDAY, YESTERDAY, yesterday))
        rerender(ui(TODAY, YESTERDAY, [...yesterday]))
        rerender(ui(TODAY, TODAY, today))
        expect(alertSpy).not.toHaveBeenCalled()

        rerender(ui(TODAY, TODAY, [...today, bill('c', TODAY, [6])]))
        expect(alertSpy).toHaveBeenCalledTimes(1)
    })
})
