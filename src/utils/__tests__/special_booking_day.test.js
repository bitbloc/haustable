import { describe, it, expect } from 'vitest'
import { getBookingSlotsForDate, getSpecialBookingDay } from '../storeHours'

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
