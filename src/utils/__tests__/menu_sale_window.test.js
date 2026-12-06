import { describe, it, expect, vi } from 'vitest'
import {
    toHHMM,
    hasSaleWindow,
    saleWindowLabel,
    isOutsideSaleWindow,
    saleWindowFromName,
    saleWindowError,
    msUntilNextSaleWindowRefresh,
    onRealtimeRejoin
} from '../menuSaleWindow'

describe('menu sale window helpers', () => {
    it('shortens a database time to HH:MM', () => {
        expect(toHHMM('14:00:00')).toBe('14:00')
        expect(toHHMM('09:30')).toBe('09:30')
        expect(toHHMM(null)).toBe('')
        expect(toHHMM('')).toBe('')
    })

    it('needs both ends to count as a window', () => {
        expect(hasSaleWindow({ sale_from: '14:00:00', sale_until: '17:00:00' })).toBe(true)
        expect(hasSaleWindow({ sale_from: '14:00:00', sale_until: null })).toBe(false)
        expect(hasSaleWindow({})).toBe(false)
        expect(hasSaleWindow(null)).toBe(false)
    })

    it('labels the window', () => {
        expect(saleWindowLabel({ sale_from: '14:00:00', sale_until: '17:00:00' })).toBe('14:00–17:00')
        expect(saleWindowLabel({})).toBe('')
    })

    it('tells closed-by-the-clock from sold out by hand', () => {
        const base = { sale_from: '14:00:00', sale_until: '17:00:00' }
        expect(isOutsideSaleWindow({ ...base, is_available: false, sale_window_open: false })).toBe(true)
        // marked sold out by hand while the window is open
        expect(isOutsideSaleWindow({ ...base, is_available: false, sale_window_open: true })).toBe(false)
        // opened by hand after hours
        expect(isOutsideSaleWindow({ ...base, is_available: true, sale_window_open: false })).toBe(false)
        // no window at all: a plain sold-out item
        expect(isOutsideSaleWindow({ is_available: false, sale_window_open: null })).toBe(false)
    })

    it('reads a window written in the item name', () => {
        expect(saleWindowFromName('Happy Hour🍻 14:00-17:00 น. (สุดคุ้ม)')).toEqual({ from: '14:00', until: '17:00' })
        expect(saleWindowFromName('โปรเช้า 9.30 – 11.00')).toEqual({ from: '09:30', until: '11:00' })
        expect(saleWindowFromName('สะตอผัดกุ้งจริตจัด')).toBeNull()
        expect(saleWindowFromName('โปร 25:00-26:00')).toBeNull()
        expect(saleWindowFromName('โปร 14:00-14:00')).toBeNull()
        expect(saleWindowFromName(undefined)).toBeNull()
    })

    it('explains why a window cannot be saved', () => {
        expect(saleWindowError('14:00', '17:00')).toBe('')
        expect(saleWindowError('22:00', '02:00')).toBe('')
        expect(saleWindowError('', '17:00')).not.toBe('')
        expect(saleWindowError('14:00', '')).not.toBe('')
        expect(saleWindowError('14:00', '14:00:00')).not.toBe('')
    })
})

describe('when to read the menu again', () => {
    // 2026-12-06 in Bangkok (UTC+7): HH:MM Bangkok -> epoch ms
    const at = (hhmm, sec = 0) => {
        const [h, m] = hhmm.split(':').map(Number)
        return Date.UTC(2026, 11, 6, h - 7, m, sec)
    }
    const MIN = 60 * 1000
    const happyHour = [{ sale_from: '14:00:00', sale_until: '17:00:00' }]

    it('a minute after the window opens', () => {
        expect(msUntilNextSaleWindowRefresh(happyHour, at('13:30'))).toBe(31 * MIN)
    })
    it('again after the next five-minute run, in case the first one was late', () => {
        expect(msUntilNextSaleWindowRefresh(happyHour, at('14:01'))).toBe(5 * MIN)
    })
    it('then a minute after it closes', () => {
        expect(msUntilNextSaleWindowRefresh(happyHour, at('14:06'))).toBe((2 * 60 + 55) * MIN)
    })
    it('after the last read of the day, waits for tomorrow', () => {
        expect(msUntilNextSaleWindowRefresh(happyHour, at('17:06'))).toBe((20 * 60 + 55) * MIN)
    })
    it('uses Bangkok time whatever the device time zone is', () => {
        // 06:55 UTC is 13:55 in Bangkok
        expect(msUntilNextSaleWindowRefresh(happyHour, Date.UTC(2026, 11, 6, 6, 55))).toBe(6 * MIN)
    })
    it('takes the nearest edge of every item, across midnight too', () => {
        const items = [...happyHour, { sale_from: '22:00', sale_until: '02:00' }]
        expect(msUntilNextSaleWindowRefresh(items, at('23:30'))).toBe((2 * 60 + 31) * MIN)
    })
    it('never answers zero: exactly at a read time, the next one is the following read', () => {
        expect(msUntilNextSaleWindowRefresh(happyHour, at('14:01'), [MIN])).toBe(3 * 60 * MIN)
        expect(msUntilNextSaleWindowRefresh([{ sale_from: '14:00', sale_until: '14:00' }], at('14:01'), [MIN])).toBe(24 * 60 * MIN)
    })
    it('nothing to wait for without a window', () => {
        expect(msUntilNextSaleWindowRefresh([{ sale_from: null, sale_until: null }], at('12:00'))).toBe(null)
        expect(msUntilNextSaleWindowRefresh([], at('12:00'))).toBe(null)
        expect(msUntilNextSaleWindowRefresh(null, at('12:00'))).toBe(null)
    })
})

describe('Realtime rejoin', () => {
    it('reads again on every join after the first', () => {
        const rejoin = vi.fn()
        const handle = onRealtimeRejoin(rejoin)
        handle('SUBSCRIBED')
        expect(rejoin).not.toHaveBeenCalled()
        handle('CHANNEL_ERROR', new Error('socket closed'))
        handle('SUBSCRIBED')
        handle('TIMED_OUT')
        handle('SUBSCRIBED')
        expect(rejoin).toHaveBeenCalledTimes(2)
    })
    it('reports problems, not normal joins', () => {
        const problem = vi.fn()
        const handle = onRealtimeRejoin(() => {}, problem)
        handle('SUBSCRIBED')
        handle('CLOSED')
        handle('CHANNEL_ERROR', new Error('x'))
        handle('TIMED_OUT')
        expect(problem.mock.calls.map(c => c[0])).toEqual(['CHANNEL_ERROR', 'TIMED_OUT'])
    })
})
