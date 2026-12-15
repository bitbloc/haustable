import { describe, it, expect } from 'vitest'
import { detectNewOrders } from '../newOrderDetector'

const bill = (id, itemIds, extra = {}) => ({
    id, status: 'seated', table_id: `t-${id}`,
    order_items: itemIds.map(i => ({ id: i, quantity: 1 })), ...extra
})

describe('detectNewOrders', () => {
    it('stays quiet when another day is loaded, in both directions', () => {
        const today = [bill('a', [1, 2])]
        const yesterday = [bill('b', [3, 4, 5])]
        let r = detectNewOrders(null, today, 'parent:2026-12-15')
        expect(r.hasNew).toBe(false)
        r = detectNewOrders(r.snapshot, yesterday, 'parent:2026-12-14')
        expect(r.hasNew).toBe(false)
        r = detectNewOrders(r.snapshot, today, 'parent:2026-12-15')
        expect(r.hasNew).toBe(false)
    })

    it('alerts for a new bill and names its table', () => {
        const first = detectNewOrders(null, [bill('a', [1])], 'd')
        const r = detectNewOrders(first.snapshot, [bill('a', [1]), bill('b', [2])], 'd')
        expect(r.hasNew).toBe(true)
        expect([...r.newTableIds]).toEqual(['t-b'])
    })

    it('alerts for a quantity increase on the same item', () => {
        const first = detectNewOrders(null, [bill('a', [1])], 'd')
        const more = [bill('a', [], { order_items: [{ id: 1, quantity: 2 }] })]
        expect(detectNewOrders(first.snapshot, more, 'd').hasNew).toBe(true)
    })

    it('alerts for the first order of an empty day', () => {
        const first = detectNewOrders(null, [], 'd')
        expect(detectNewOrders(first.snapshot, [bill('a', [1])], 'd').hasNew).toBe(true)
    })

    it('ignores cancelled bills and unchanged refetches', () => {
        const first = detectNewOrders(null, [bill('a', [1])], 'd')
        const same = [bill('a', [1]), bill('b', [2], { status: 'void' })]
        expect(detectNewOrders(first.snapshot, same, 'd').hasNew).toBe(false)
    })
})
