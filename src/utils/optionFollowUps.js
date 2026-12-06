/**
 * Second questions of an option choice.
 *
 * A set's drink choice ("ชาไทย") deducts the recipe of the drink's own menu. That menu has a
 * sweetness group, so picking the drink asks its sweetness level too. Which choice asks
 * which group comes from the database function menu_choice_follow_ups() (the rules live in
 * option_choice_ingredients, which only the back office can read).
 *
 * Pure helpers first (tested), then the loader the option sheet uses. Every failure ends in
 * "no second question": the sheet then behaves exactly as it did before.
 */

const CACHE_KEY = 'option_follow_ups_v1'
const FRESH_MS = 5 * 60 * 1000

const byOrder = (a, b) => (a?.display_order || 0) - (b?.display_order || 0)

/** Rows of menu_choice_follow_ups() + their groups -> Map(choice id -> follow-ups). */
export function indexFollowUps(rows = [], groups = []) {
    const groupsById = new Map((groups || []).map(g => [String(g.id), g]))
    const index = new Map()
    for (const row of rows || []) {
        const group = groupsById.get(String(row.group_id))
        if (!row?.choice_id || !group) continue
        const key = String(row.choice_id)
        if (!index.has(key)) index.set(key, [])
        index.get(key).push({
            forMenuItemId: row.for_menu_item_id ?? null,
            linkedMenuItemId: row.linked_menu_item_id ?? null,
            defaultChoiceId: row.default_choice_id || null,
            group,
        })
    }
    return index
}

/**
 * Follow-up groups of one choice on one menu item. Same precedence as stock deduction:
 * rules written for this menu replace the "every menu" rules of the choice. A group the item
 * already asks by itself is not asked twice.
 */
export function followUpsFor(index, item, choiceId) {
    const all = index?.get?.(String(choiceId))
    if (!all?.length) return []
    const specific = all.filter(f => f.forMenuItemId !== null && String(f.forMenuItemId) === String(item?.id))
    const pool = specific.length ? specific : all.filter(f => f.forMenuItemId === null)
    const own = new Set((item?.menu_item_options || []).map(rel => String(rel?.option_groups?.id ?? rel?.option_group_id ?? '')))
    const seen = new Set()
    return pool.filter(f => {
        const id = String(f.group.id)
        if (own.has(id) || seen.has(id)) return false
        seen.add(id)
        return true
    })
}

/**
 * The choice preselected in a group: the one asked for (a menu's own default) when it can
 * still be chosen, else the group's default, else the first one on sale.
 */
export function defaultChoiceId(group, preferredId = null) {
    const available = [...(group?.option_choices || [])].filter(c => c.is_available !== false).sort(byOrder)
    if (!available.length) return null
    const preferred = preferredId ? available.find(c => String(c.id) === String(preferredId)) : null
    return (preferred || available.find(c => c.is_default === true) || available[0]).id
}

/** State key of a follow-up group's selections (the same group can follow two choices). */
export const followUpKey = (choiceId, groupId) => `${choiceId}>${groupId}`

// ---------------------------------------------------------------------------
// Loader: one request per five minutes for the whole app, last answer kept for offline
// ---------------------------------------------------------------------------

let memo = null // { at, index }
let pending = null

function readCache() {
    try {
        const raw = localStorage.getItem(CACHE_KEY)
        const saved = raw ? JSON.parse(raw) : null
        return saved && Array.isArray(saved.rows) && Array.isArray(saved.groups) ? saved : null
    } catch {
        return null
    }
}

function writeCache(rows, groups) {
    try {
        localStorage.setItem(CACHE_KEY, JSON.stringify({ rows, groups }))
    } catch { /* private mode or full storage: the next load asks again */ }
}

async function fetchFollowUps(supabase) {
    const { data: rows, error } = await supabase.rpc('menu_choice_follow_ups')
    if (error) throw error
    const groupIds = [...new Set((rows || []).map(r => r.group_id).filter(Boolean))]
    if (!groupIds.length) return { rows: [], groups: [] }
    const { data: groups, error: groupError } = await supabase
        .from('option_groups')
        .select('*, option_choices(*)')
        .in('id', groupIds)
    if (groupError) throw groupError
    return { rows: rows || [], groups: groups || [] }
}

/** Resolves to the follow-up index; never rejects. */
export function loadFollowUpIndex(supabase, { now = Date.now() } = {}) {
    if (memo && now - memo.at < FRESH_MS) return Promise.resolve(memo.index)
    if (pending) return pending
    pending = fetchFollowUps(supabase)
        .then(({ rows, groups }) => {
            writeCache(rows, groups)
            memo = { at: Date.now(), index: indexFollowUps(rows, groups) }
            return memo.index
        })
        .catch(() => {
            // Offline, or the database function is not there yet: the last answer, else nothing
            if (memo) return memo.index
            const saved = readCache()
            return saved ? indexFollowUps(saved.rows, saved.groups) : new Map()
        })
        .finally(() => { pending = null })
    return pending
}

/** What is already known without waiting (memory, then the saved copy). */
export function peekFollowUpIndex() {
    if (memo) return memo.index
    const saved = readCache()
    return saved ? indexFollowUps(saved.rows, saved.groups) : new Map()
}

/** Tests only. */
export function resetFollowUpCache() {
    memo = null
    pending = null
}
