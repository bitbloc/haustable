import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { buildSetRow, fullMenuPayload, tidyDescriptions } from '../link.js'

const SPICE = [{ key: 'ต้มจิ๋ว', level: 0 }, { key: 'ผัดใบเหลียง', level: 0 }, { key: 'แกงไตปลา', level: 3 }]

describe('menu descriptions on /link', () => {
    it('drops the *** marks and the English copy from the Thai text', () => {
        const out = tidyDescriptions({
            description: '***มีเมนูนี้มีส่วนประกอบของหมูบด***\nSpicy Fermented Fish Entrails Curry. ( Contains minced pork. )\n',
            description_en: 'A bold southern Thai curry.',
            description_zh: '泰南重口味咖喱。',
            description_lo: 'ແກງປັກໃຕ້.'
        })
        expect(out.description).toBe('เมนูนี้มีส่วนประกอบของหมูบด')
    })

    it('carries the pork note over to the languages that lack it', () => {
        const out = tidyDescriptions({
            description: '***เมนูนี้มีส่วนประกอบของหมูบด\n( Contains minced pork. )',
            description_en: 'Stink beans and shrimp.',
            description_zh: '臭豆和虾。',
            description_lo: 'ໝາກສະຕໍ.'
        })
        expect(out.description_en).toBe('Stink beans and shrimp.\nContains minced pork.')
        expect(out.description_zh).toContain('含猪肉末')
        expect(out.description_lo).toContain('ໝູສັບ')
        // The page data is cached between requests: a second pass must not add it again
        expect(tidyDescriptions(out)).toEqual(out)
    })

    it('also tidies the full menu, which the page fetches on its own', () => {
        const { menuItems } = fullMenuPayload({ menuItems: [{ id: 1, name: 'ไข่เจียว', price: 79, description: '***ไข่ไก่ 2 ฟอง' }] })
        expect(menuItems[0].description).toBe('ไข่ไก่ 2 ฟอง')
    })

    it('keeps what only the Thai text says', () => {
        const drink = { description: 'Cocktail +100\nเครื่องดื่มสดชื่น', description_en: 'Refreshing.' }
        expect(tidyDescriptions(drink).description).toBe(drink.description)
        const oak = { description: 'Mocktail แก้วใหม่\nAlcohol 0%', description_en: 'Our newest mocktail.' }
        expect(tidyDescriptions(oak).description).toBe(oak.description)
        // No English description to fall back on, or no Thai at all: nothing is removed
        const noEn = { description: 'กดเล่น\nClick away as much as you want.', description_en: null }
        expect(tidyDescriptions(noEn).description).toBe(noEn.description)
        const enOnly = { description: 'Thai Grilled Pork Neck', description_en: 'Pork neck.' }
        expect(tidyDescriptions(enOnly).description).toBe(enOnly.description)
    })
})

describe('set titles on /link', () => {
    const mild = buildSetRow({
        id: 1, price: 399,
        name: 'Set Size L สำหรับ 2-4 ท่าน ต้มจิ๋ว • ผัดใบเหลียง',
        name_en: 'Set L for 2-4: House Set',
        name_zh: 'L 套餐（2-4 人）：清汤 • 炒良叶',
        name_lo: 'ຊຸດ L ສຳລັບ 2-4 ຄົນ: ຕົ້ມຈິ໋ວ'
    }, SPICE)
    const south = buildSetRow({
        id: 2, price: 499,
        name: 'Set Size L สำหรับ 2-4 ท่าน เซตจริตใต้ แกงไตปลา',
        name_en: 'Set L for 2-4: Southern Jarit Set',
        name_zh: 'L 套餐（2-4 人）泰南风味套餐：鱼内脏咖喱',
        name_lo: 'ຊຸດ L ສຳລັບ 2-4 ຄົນ ຊຸດລົດຊາດປັກໃຕ້: ແກງໄຕປາ'
    }, SPICE)

    it('leads with the taste, not with the size both sets share', () => {
        expect([mild.title, south.title]).toEqual(['ชุดไม่เผ็ด (L)', 'ชุดจริตจัด (L)'])
        expect([mild.titleEn, south.titleEn]).toEqual(['House Set (L)', 'Bold Set (L)'])
        expect([mild.titleZh, south.titleZh]).toEqual(['不辣套餐 (L)', '重口味套餐 (L)'])
        expect([mild.titleLo, south.titleLo]).toEqual(['ຊຸດບໍ່ເຜັດ (L)', 'ຊຸດລົດຊາດຈັດຈ້ານ (L)'])
    })

    it('names a set by its taste, never by its region', () => {
        const xl = buildSetRow({
            id: 5, price: 999,
            name: 'Set Size XL เซตรสชัดใต้ สำหรับ 4-6 ท่าน สะตอผัดกุ้ง',
            name_en: 'Set XL for 4-6: Bold Southern Set',
            name_zh: 'XL 套餐（4-6 人）泰南重口味套餐：臭豆炒虾',
            name_lo: 'ຊຸດ XL ສຳລັບ 4-6 ຄົນ ຊຸດລົດຈັດປັກໃຕ້: ສະຕໍຂົ້ວກຸ້ງ'
        }, SPICE)
        expect([xl.title, xl.titleEn, xl.titleZh, xl.titleLo])
            .toEqual(['ชุดรสชัดเจน (XL)', 'Big Bold Set (XL)', '重口味套餐 (XL)', 'ຊຸດລົດຈັດຈ້ານ (XL)'])
    })

    it('never calls a set mild when its spice level is unknown', () => {
        expect(buildSetRow({ id: 3, price: 1, name: 'Set Size L สำหรับ 2-4 ท่าน แกงใหม่' }, SPICE).title).not.toContain('ไม่เผ็ด')
    })

    it('leaves the one-person sets as they are', () => {
        const solo = buildSetRow({
            id: 4, price: 149, name: 'SET : ข้าวหมูย่างในบ้าน + เครื่องดื่ม',
            name_en: 'SET: Grilled Pork Neck Rice + Drink', name_zh: '套餐：招牌烤猪颈肉饭 + 饮品'
        }, SPICE)
        expect(solo.title).toBe('ข้าวหมูย่างในบ้าน + เครื่องดื่ม')
        expect(solo.titleEn).toBe('Grilled Pork Neck Rice + Drink')
        expect(solo.titleZh).toBe('招牌烤猪颈肉饭 + 饮品')
    })
})

describe('click tracking on /link and /cafe', () => {
    it('counts dish photos apart from place photos, and sends the real page path', () => {
        const src = readFileSync('api/link.js', 'utf8')
        expect(src).toContain("logAdEvent(eventName || 'view_food_photo')")
        expect(src.match(/openLightbox\([^\n]*'view_atmosphere'\)/g)).toHaveLength(2)
        expect(src).not.toMatch(/page_path: '\/link'/)
    })
})
