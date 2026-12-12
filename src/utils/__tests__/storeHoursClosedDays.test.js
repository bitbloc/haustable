import { describe, it, expect } from 'vitest'
import { CLOSED_WEEKDAYS, getClosedDaysLabel, isClosedDate, isClosedWeekday } from '../storeHours'
import { parseClosedDays } from '../../../api/link.js'

// The shop is closed every Monday: booking and pickup refuse that day
describe('weekly closed day', () => {
    it('closes Mondays and no other day', () => {
        expect(isClosedDate('2026-12-14')).toBe(true) // Monday
        expect(isClosedDate('2026-12-13')).toBe(false) // Sunday
        expect(isClosedDate('2026-12-15')).toBe(false) // Tuesday
        expect([0, 1, 2, 3, 4, 5, 6].filter(isClosedWeekday)).toEqual([1])
    })

    it('goes by the calendar date, not the clock of the device', () => {
        // 2027-01-04 is a Monday whatever time zone the phone is in
        expect(isClosedDate('2027-01-04')).toBe(true)
        expect(isClosedDate('')).toBe(false)
        expect(isClosedDate('not-a-date')).toBe(false)
    })

    it('names the day for customers', () => {
        expect(getClosedDaysLabel('th')).toBe('หยุดทุกวันจันทร์')
        expect(getClosedDaysLabel('en')).toBe('Closed on Mondays')
    })

    it('matches the default the /link page uses', () => {
        expect(parseClosedDays('mon')).toEqual(CLOSED_WEEKDAYS)
    })
})
