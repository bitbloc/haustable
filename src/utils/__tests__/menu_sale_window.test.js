import { describe, it, expect } from 'vitest'
import {
    toHHMM,
    hasSaleWindow,
    saleWindowLabel,
    isOutsideSaleWindow,
    saleWindowFromName,
    saleWindowError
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
