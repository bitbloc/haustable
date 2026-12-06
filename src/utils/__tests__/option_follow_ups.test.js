import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
    indexFollowUps, followUpsFor, defaultChoiceId, followUpKey,
    loadFollowUpIndex, resetFollowUpCache
} from '../optionFollowUps'

const sweet = {
    id: 'g-sweet', name: 'ระดับความหวาน', is_required: true, selection_type: 'single',
    option_choices: [
        { id: 'none', name: 'ไม่หวาน', display_order: 0 },
        { id: 'less', name: 'หวานน้อย', display_order: 1 },
        { id: 'normal', name: 'หวานปกติ', display_order: 2, is_default: true },
        { id: 'extra', name: 'หวานมาก', display_order: 3 },
    ]
}
const setItem = { id: 114, menu_item_options: [{ option_groups: { id: 'g-pair', option_choices: [{ id: 'tea' }, { id: 'soda' }] } }] }

describe('defaultChoiceId', () => {
    it('takes the group default over the first choice', () => {
        expect(defaultChoiceId(sweet)).toBe('normal')
    })
    it('a menu default wins over the group default', () => {
        expect(defaultChoiceId(sweet, 'none')).toBe('none')
    })
    it('falls back to the first choice on sale when nothing is marked', () => {
        const plain = { option_choices: [{ id: 'b', display_order: 1 }, { id: 'a', display_order: 0, is_available: false }] }
        expect(defaultChoiceId(plain)).toBe('b')
    })
    it('skips a default that is sold out or no longer in the group', () => {
        const soldOut = { option_choices: sweet.option_choices.map(c => (c.id === 'normal' ? { ...c, is_available: false } : c)) }
        expect(defaultChoiceId(soldOut)).toBe('none')
        expect(defaultChoiceId(sweet, 'gone')).toBe('normal')
    })
    it('has no default for an empty group', () => {
        expect(defaultChoiceId({ option_choices: [] })).toBe(null)
        expect(defaultChoiceId(null)).toBe(null)
    })
})

describe('followUpsFor', () => {
    const rows = [
        { choice_id: 'tea', for_menu_item_id: null, linked_menu_item_id: 67, group_id: 'g-sweet', default_choice_id: null },
        { choice_id: 'americano', for_menu_item_id: null, linked_menu_item_id: 55, group_id: 'g-sweet', default_choice_id: 'none' },
    ]
    const index = indexFollowUps(rows, [sweet])

    it('a set drink asks the drink\'s sweetness group, with the drink\'s own default', () => {
        const [tea] = followUpsFor(index, setItem, 'tea')
        expect(tea.group.id).toBe('g-sweet')
        expect(defaultChoiceId(tea.group, tea.defaultChoiceId)).toBe('normal')
        const [americano] = followUpsFor(index, setItem, 'americano')
        expect(defaultChoiceId(americano.group, americano.defaultChoiceId)).toBe('none')
    })
    it('a choice with no rule asks nothing', () => {
        expect(followUpsFor(index, setItem, 'soda')).toEqual([])
        expect(followUpsFor(new Map(), setItem, 'tea')).toEqual([])
        expect(followUpsFor(null, setItem, 'tea')).toEqual([])
    })
    it('a rule written for this menu replaces the every-menu rule', () => {
        const other = { ...sweet, id: 'g-other' }
        const both = indexFollowUps([
            ...rows,
            { choice_id: 'tea', for_menu_item_id: 114, linked_menu_item_id: 174, group_id: 'g-other', default_choice_id: null },
        ], [sweet, other])
        expect(followUpsFor(both, setItem, 'tea').map(f => f.group.id)).toEqual(['g-other'])
        expect(followUpsFor(both, { ...setItem, id: 115 }, 'tea').map(f => f.group.id)).toEqual(['g-sweet'])
    })
    it('does not ask a group the item already asks itself', () => {
        const withSweet = { id: 114, menu_item_options: [...setItem.menu_item_options, { option_groups: sweet }] }
        expect(followUpsFor(index, withSweet, 'tea')).toEqual([])
    })
    it('drops rows whose group could not be loaded', () => {
        expect(indexFollowUps(rows, []).size).toBe(0)
    })
    it('keys a follow-up by the choice that asked', () => {
        expect(followUpKey('tea', 'g-sweet')).not.toBe(followUpKey('americano', 'g-sweet'))
    })
})

describe('loadFollowUpIndex', () => {
    const store = new Map()
    beforeEach(() => {
        resetFollowUpCache()
        store.clear()
        vi.stubGlobal('localStorage', {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => { store.set(k, String(v)) },
        })
    })
    const client = (rpcResult, groups = [sweet]) => ({
        rpc: vi.fn(async () => rpcResult),
        from: () => ({ select: () => ({ in: async () => ({ data: groups, error: null }) }) }),
    })
    const row = { choice_id: 'tea', for_menu_item_id: null, linked_menu_item_id: 67, group_id: 'g-sweet', default_choice_id: null }

    it('loads once and reuses the answer', async () => {
        const supabase = client({ data: [row], error: null })
        const first = await loadFollowUpIndex(supabase)
        const second = await loadFollowUpIndex(supabase)
        expect(first.get('tea')).toHaveLength(1)
        expect(second).toBe(first)
        expect(supabase.rpc).toHaveBeenCalledTimes(1)
    })
    it('resolves to nothing when the database function is missing', async () => {
        const index = await loadFollowUpIndex(client({ data: null, error: { code: 'PGRST202' } }))
        expect(index.size).toBe(0)
    })
    it('offline: uses the copy saved by the last successful load', async () => {
        await loadFollowUpIndex(client({ data: [row], error: null }))
        resetFollowUpCache()
        const index = await loadFollowUpIndex({ rpc: async () => { throw new Error('Failed to fetch') } })
        expect(index.get('tea')[0].group.id).toBe('g-sweet')
    })
})
