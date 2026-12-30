import { describe, it, expect } from 'vitest'
import { getBookingSlotsForDate, getSpecialBookingDay, getSpecialDayNotice, getStoreHours } from '../storeHours'
import { getStoreHoursLabel } from '../../../api/link.js'
import { getLastOrderTime } from '../bangkokTime'

const configured = ['11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00']

// 31 Dec 2026 only: tables until 23:00, food until 22:00 (owner, 2026-12-30)
describe('late booking on 31 Dec 2026', () => {
    it('adds 21:00 to 23:00 on that date', () => {
        expect(getBookingSlotsForDate(configured, '2026-12-31')).toEqual([...configured, '21:00', '22:00', '23:00'])
        expect(getSpecialBookingDay('2026-12-31')).toMatchObject({ lastSlot: '23:00', foodLastOrder: '22:00' })
    })

    it('leaves the days around it, and no date picked, as configured', () => {
        for (const date of ['2026-12-30', '2027-01-01', '2027-12-31', '', undefined]) {
            expect(getBookingSlotsForDate(configured, date)).toEqual(configured)
            expect(getSpecialBookingDay(date)).toBeNull()
        }
    })

    it('does not repeat a slot the shop already configured', () => {
        expect(getBookingSlotsForDate([...configured, '21:00'], '2026-12-31').filter((s) => s === '21:00')).toHaveLength(1)
    })
})

describe('closing at midnight on 31 Dec 2026', () => {
    const at = (iso) => new Date(iso)
    const dayBefore = at('2026-12-30T23:59:00+07:00')
    const first = at('2026-12-31T00:00:00+07:00')
    const last = at('2026-12-31T23:59:00+07:00')
    const newYear = at('2027-01-01T00:00:00+07:00')
    const regular = 'เปิดทุกวัน 11:00 - 21:30 น. (ปิดรับออเดอร์ 20:45 น.)'

    it('shows the late hours for the whole day, in Bangkok time, and only then', () => {
        for (const now of [first, last]) {
            expect(getStoreHours(now)).toMatchObject({ open: '11:00', close: '00:00', lastOrder: '22:00', isSpecialDay: true })
            expect(getStoreHours(now).label).toBe('31 ธ.ค. เปิด 11:00 - 00:00 น. (ปิดรับออเดอร์ 22:00 น.)')
        }
        for (const now of [dayBefore, newYear]) expect(getStoreHours(now).label).toBe(regular)
    })

    it('announces it beforehand and stops once the day starts', () => {
        expect(getSpecialDayNotice('th', dayBefore)).toBe('31 ธ.ค. เปิดถึง 00:00 น. (ปิดรับออเดอร์ 22:00 น.)')
        for (const now of [first, last, newYear]) expect(getSpecialDayNotice('th', now)).toBe('')
    })

    it('gives the /link page the same times', () => {
        for (const now of [first, last]) {
            const { open, close, lastOrder } = getStoreHours(now)
            expect(getStoreHoursLabel(now)).toBe(`เปิดทุกวัน ${open} - ${close} น. (ปิดรับออเดอร์ ${lastOrder} น.)`)
        }
        expect(getStoreHoursLabel(dayBefore)).toBe(regular)
        expect(getStoreHoursLabel(newYear)).toBe(regular)
    })

    it('leaves the pickup cut-off on the admin settings', () => {
        expect(getLastOrderTime({ kitchenCloseTime: '22:00', closingTime: '21:30' }, last)).toBe('21:30')
    })
})
