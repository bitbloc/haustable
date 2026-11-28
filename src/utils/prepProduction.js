import { supabase } from '../lib/supabaseClient';
import { getItemType, isStockedPrep, ITEM_TYPES } from './recipeGraph';
import { ADD_REASONS, normalizeStockAdds } from './stockCount';

/**
 * Data the stock screen reads fresh when a base or a raw item is opened, and the one call that
 * records a production. The arithmetic lives in recipeGraph.js (pure, tested).
 */

const ING_COLS = 'id, name, item_type, prep_mode, unit, pack_unit, pack_size, usage_unit, conversion_factor, yield_percent, portion_yield_qty';

/**
 * Recipe tree of a base, opened through recipes and pass-through preps the way produce_prep does.
 * Returns { ok, rows, ctx: { itemsById, rowsByParent } }; ok is false when it could not be read.
 */
export const loadPrepRecipe = async (base) => {
    const itemsById = new Map([[base.id, base]]);
    const rowsByParent = new Map();
    let frontier = [base.id];
    const seen = new Set(frontier);
    for (let depth = 0; frontier.length && depth < 8; depth += 1) {
        const { data, error } = await supabase
            .from('recipe_ingredients')
            .select(`parent_stock_item_id, ingredient_id, quantity, ingredient:stock_items!recipe_ingredients_ingredient_id_fkey(${ING_COLS})`)
            .in('parent_stock_item_id', frontier);
        if (error) return { ok: false, rows: [], ctx: { itemsById, rowsByParent }, error };
        const next = [];
        for (const r of data || []) {
            if (!rowsByParent.has(r.parent_stock_item_id)) rowsByParent.set(r.parent_stock_item_id, []);
            rowsByParent.get(r.parent_stock_item_id).push({ ingredient_id: r.ingredient_id, quantity: r.quantity });
            const ing = r.ingredient;
            if (!ing) continue;
            itemsById.set(ing.id, ing);
            const opens = getItemType(ing) === ITEM_TYPES.RECIPE || (getItemType(ing) === ITEM_TYPES.PREP && !isStockedPrep(ing));
            if (opens && !seen.has(ing.id)) { seen.add(ing.id); next.push(ing.id); }
        }
        frontier = next;
    }
    return { ok: true, rows: rowsByParent.get(base.id) || [], ctx: { itemsById, rowsByParent } };
};

/** Receipts and productions of one item in the last `days` days, newest first (normalizeStockAdds shape). */
export const loadRecentAdds = async (itemId, days = 7) => {
    const sinceIso = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await supabase
        .from('stock_transactions')
        .select('quantity_change, created_at, performed_by, reason')
        .eq('stock_item_id', itemId)
        .in('reason', ADD_REASONS)
        .gt('quantity_change', 0)
        .gte('created_at', sinceIso)
        .order('created_at', { ascending: false })
        .limit(30);
    if (error) return { ok: false, adds: [], error };
    return { ok: true, adds: normalizeStockAdds(data) };
};

// produce_prep refuses these; the stock screen then records the amount without deducting.
const REFUSALS = /has no recipe|has no portion yield|is not a stocked prep|could not find the function/i;

/**
 * Record a production through produce_prep (adds the base, deducts its ingredients by recipe).
 * Returns { ok, data, error, refused }; refused is true when the database says this base cannot
 * be produced by recipe (no recipe / no yield / function missing), so the caller can fall back.
 */
export const producePrep = async ({ itemId, portions, actualYield = null, performedBy = 'Staff', note = null }) => {
    const { data, error } = await supabase.rpc('produce_prep', {
        p_item_id: itemId,
        p_portions: Number(portions),
        p_actual_yield: actualYield,
        p_performed_by: performedBy,
        p_note: note
    });
    if (error) {
        return { ok: false, data: null, error, refused: error.code === 'PGRST202' || REFUSALS.test(error.message || '') };
    }
    return { ok: true, data, error: null, refused: false };
};
