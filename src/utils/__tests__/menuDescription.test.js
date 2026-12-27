import { describe, it, expect } from 'vitest'
import { cleanMenuDescription } from '../menuDescription'

describe('cleanMenuDescription', () => {
    it('drops the star marks and keeps the note', () => {
        expect(cleanMenuDescription('***เมนูนี้มีส่วนประกอบของหมูบด ( Contains minced pork. )'))
            .toBe('เมนูนี้มีส่วนประกอบของหมูบด ( Contains minced pork. )')
        expect(cleanMenuDescription('***มีเมนูนี้มีส่วนประกอบของหมูบด*** Spicy curry.'))
            .toBe('เมนูนี้มีส่วนประกอบของหมูบด Spicy curry.')
    })
    it('gives an empty string when there is no description', () => {
        expect([cleanMenuDescription(null), cleanMenuDescription(undefined), cleanMenuDescription('***')]).toEqual(['', '', ''])
    })
})
