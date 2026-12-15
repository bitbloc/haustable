const IGNORED_STATUSES = ['cancelled', 'void']

/**
 * Compare the loaded bookings with the previous snapshot to find new orders or added items.
 *
 * `key` names the data set the bookings belong to (source + date). A different key means a
 * different day was loaded, not that someone ordered, so it only records a quiet baseline.
 * An empty list is a valid baseline: the first order of the day then counts as new.
 */
export function detectNewOrders(prev, bookings, key) {
    const active = (bookings || []).filter(b => b && !IGNORED_STATUSES.includes(b.status))
    const itemIds = new Set()
    let totalQty = 0
    active.forEach(b => (b.order_items || []).forEach(it => {
        if (it?.id) itemIds.add(String(it.id))
        totalQty += Number(it?.quantity || 1)
    }))

    const snapshot = { key, itemIds, totalQty }
    if (!prev || prev.key !== key) return { snapshot, hasNew: false, newTableIds: new Set() }

    const isNewItem = it => it?.id && !prev.itemIds.has(String(it.id))
    const newTableIds = new Set(
        active.filter(b => b.table_id && (b.order_items || []).some(isNewItem)).map(b => b.table_id)
    )
    const hasNew = [...itemIds].some(id => !prev.itemIds.has(id)) || totalQty > prev.totalQty
    return { snapshot, hasNew, newTableIds }
}
