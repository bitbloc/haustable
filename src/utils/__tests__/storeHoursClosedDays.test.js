import { describe, it, expect } from 'vitest'
import { CLOSED_WEEKDAYS, OPEN_DAILY_FROM, getClosedDaysLabel, getStoreHours, isClosedDate } from '../storeHours'
import { getDefaultClosedDays, parseClosedDays } from '../../../api/link.js'

const before = new Date('2026-12-28T16:59:00Z') // 28 Dec 23:59 in Bangkok
const after = new Date('2026-12-28T17:00:00Z') // 29 Dec 00:00 in Bangkok

// Closed on Mondays up to 28 Dec 2026, then open every day: booking and pickup follow the date being booked
describe('closed days', () => {
    it('closes Mondays up to 28 Dec 2026 and no other day', () => {
        expect(isClosedDate('2026-12-21')).toBe(true)
        expect(isClosedDate('2026-12-28')).toBe(true)
        expect(isClosedDate('2026-12-27')).toBe(false) // Sunday
        expect(isClosedDate('2026-12-29')).toBe(false) // Tuesday
    })

    it('opens every day in 2027, Mondays included', () => {
        expect(isClosedDate('2027-01-04')).toBe(false)
        expect(isClosedDate('2027-01-11')).toBe(false)
    })

    it('ignores values that are not dates', () => {
        expect(isClosedDate('')).toBe(false)
        expect(isClosedDate('not-a-date')).toBe(false)
    })

    it('names the last closed day for customers, then nothing', () => {
        expect(getClosedDaysLabel('th', before)).toBe('หยุดจันทร์ 28 ธ.ค.')
        expect(getClosedDaysLabel('en', before)).toBe('Closed on Monday 28 December')
        expect(getClosedDaysLabel('th', after)).toBe('')
    })

    it('says "open every day" only once no closed day is left', () => {
        expect(getStoreHours(before).label).toBe('เปิด 11:00 - 21:30 น. หยุดจันทร์ 28 ธ.ค. (ปิดรับออเดอร์ 20:45 น.)')
        expect(getStoreHours(after).label).toBe('เปิดทุกวัน 11:00 - 21:30 น. (ปิดรับออเดอร์ 20:45 น.)')
    })

    it('matches the default the /link page uses, on the same day', () => {
        expect(parseClosedDays(getDefaultClosedDays(before))).toEqual(CLOSED_WEEKDAYS)
        expect(parseClosedDays(getDefaultClosedDays(after))).toEqual([])
        expect(OPEN_DAILY_FROM).toBe('2026-12-29')
    })
})
