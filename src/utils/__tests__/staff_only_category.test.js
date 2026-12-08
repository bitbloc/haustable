import { describe, it, expect, vi } from 'vitest'

vi.mock('../../lib/supabaseClient', () => ({ supabase: { from: vi.fn(), channel: vi.fn() } }))
import { hideStaffOnly } from '../menuHelper'
import { classifyItem } from '../printerHelper'

const FOOD = { id: 'cat-food', name: 'กับข้าว', staff_only: false }
const DRINK = { id: 'cat-drink', name: 'กาแฟ' }
const EXTRA = { id: 'cat-extra', name: 'Extra', staff_only: true }

describe('hideStaffOnly (customer pages)', () => {
    const items = [
        { id: 1, name: 'แกงส้ม', category_id: 'cat-food' },
        { id: 2, name: 'ลาเต้', category_id: 'cat-drink' },
        { id: 3, name: 'น้ำมะนาว 20 ml', category_id: 'cat-extra' },
        { id: 4, name: 'แก้วเปล่า', category_id: null, category: 'Extra' },
        { id: 5, name: 'ไม่มีหมวด', category_id: null, category: null },
    ]

    it('drops the staff-only category and every item in it', () => {
        const out = hideStaffOnly(items, [FOOD, DRINK, EXTRA])
        expect(out.categories.map(c => c.id)).toEqual(['cat-food', 'cat-drink'])
        expect(out.menuItems.map(i => i.id)).toEqual([1, 2, 5])
    })

    it('matches an item with no category_id by its text category', () => {
        const out = hideStaffOnly([items[3]], [EXTRA])
        expect(out.menuItems).toEqual([])
    })

    it('changes nothing when no category is staff-only (column missing or false)', () => {
        const out = hideStaffOnly(items, [FOOD, DRINK])
        expect(out.menuItems).toBe(items)
        expect(out.categories).toHaveLength(2)
    })

    it('survives missing input', () => {
        expect(hideStaffOnly(undefined, undefined)).toEqual({ menuItems: [], categories: [] })
        expect(hideStaffOnly(null, [EXTRA])).toEqual({ menuItems: [], categories: [] })
    })
})

describe('slip station of a new category', () => {
    // The POS stores destination "kitchen" for a category it does not know; the printer settings decide.
    const line = { destination: 'kitchen', menu_items: { name: 'น้ำมะนาว 20 ml', category_id: 'cat-extra', menu_categories: { name: 'Extra' } } }

    it('prints at the bar once the category is in the printer settings bar list', () => {
        expect(classifyItem(line, { kitchen_categories: ['cat-food'], bar_categories: ['cat-drink', 'cat-extra'] })).toBe('bar')
    })

    it('prints at the kitchen while it is not', () => {
        expect(classifyItem(line, { kitchen_categories: ['cat-food'], bar_categories: ['cat-drink'] })).toBe('kitchen')
    })
})
