import { describe, it, expect } from 'vitest'
import { parseClosedDays } from '../link.js'

// link_closed_days setting → weekday indexes (0 = Sunday), Monday first
describe('parseClosedDays', () => {
    it('reads one day or a comma list, in any case or length', () => {
        expect(parseClosedDays('mon')).toEqual([1])
        expect(parseClosedDays('Monday, TUE')).toEqual([1, 2])
    })

    it('orders the week from Monday, so Sunday comes last', () => {
        expect(parseClosedDays('sun, mon')).toEqual([1, 0])
    })

    it('treats "none", unknown words and an all-week list as open every day', () => {
        expect(parseClosedDays('none')).toEqual([])
        expect(parseClosedDays('จันทร์')).toEqual([])
        expect(parseClosedDays('mon,tue,wed,thu,fri,sat,sun')).toEqual([])
    })
})
