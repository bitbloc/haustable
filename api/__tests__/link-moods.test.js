import { describe, it, expect } from 'vitest'
import { buildMoods } from '../link.js'

const item = (id, price, image_url = `https://img/${id}.webp`) => ({ id, name: `m${id}`, price, image_url })
const MENU = [item(94, 179), item(10, 169), item(139, 139), item(9, 99), item(85, 89), item(58, 120)]

// "วันนี้อยากกินแบบไหน" doors on /link, picked by menu id in link_mood_picks
describe('buildMoods', () => {
    it('keeps the picked order and leaves out dishes that are not on the menu', () => {
        const moods = buildMoods(MENU, '10, 999, 94 | 139 | 9, 85 | 58')
        expect(moods.map(m => m.key)).toEqual(['spicy', 'mild', 'solo', 'chill'])
        expect(moods[0].items.map(i => i.id)).toEqual([10, 94])
    })
    it('drops a door with no dish left, without shifting the others', () => {
        const moods = buildMoods(MENU, '94 | 999 | 9 | 58')
        expect(moods.map(m => m.key)).toEqual(['spicy', 'solo', 'chill'])
    })
    it('uses the first dish that has a photo for the door, and drops a door with none', () => {
        const menu = [item(1, 50, ''), item(2, 60), item(3, 70, null)]
        const moods = buildMoods(menu, '1, 2 | 3')
        expect(moods).toHaveLength(1)
        expect(moods[0].photo).toBe('https://img/2.webp')
    })
    it('quotes the lowest price of the eating-alone dishes in every language', () => {
        const solo = buildMoods(MENU, '94 | 139 | 9, 85 | 58').find(m => m.key === 'solo')
        expect(solo.sub).toHaveLength(4)
        solo.sub.forEach(s => expect(s).toContain('89'))
    })
    it('adds the craft beer line to the hang-out door only', () => {
        const moods = buildMoods(MENU, '94 | 139 | 9, 85 | 58')
        expect(moods.filter(m => m.note).map(m => m.key)).toEqual(['chill'])
        expect(moods[3].note.name).toHaveLength(4)
        expect(moods[3].note.text).toHaveLength(4)
    })
    it('gives no doors for an empty setting', () => {
        expect(buildMoods(MENU, '')).toEqual([])
    })
})
