import { supabase } from '../lib/supabaseClient';
import { fetchAllRows } from './fetchAllRows';
import { isRpcMissing } from './stockLedger';

/**
 * Calls behind the "เทสช็อต" sheet on /staff/stock (migration 20261129120000).
 * Each returns { ok, data, error, rpcMissing }; rpcMissing is true only when the database
 * does not have the function yet, so the sheet can say so calmly and write nothing.
 */
const call = async (fn, args) => {
    const { data, error } = await supabase.rpc(fn, args);
    if (error) return { ok: false, data: null, error, rpcMissing: isRpcMissing(error) };
    return { ok: true, data, error: null, rpcMissing: false };
};

export const previewMenuUsage = ({ menuItemId, quantity }) =>
    call('menu_usage_preview', { p_menu_item_id: menuItemId, p_quantity: Number(quantity) });

export const loadMenuUsageToday = (menuItemId = null) =>
    call('menu_usage_today', { p_menu_item_id: menuItemId });

export const recordMenuUsage = ({ menuItemId, quantity, reason = 'waste', performedBy = 'Staff', note = null }) =>
    call('record_menu_usage', {
        p_menu_item_id: menuItemId,
        p_quantity: Number(quantity),
        p_reason: reason,
        p_performed_by: performedBy,
        p_note: note
    });

/**
 * Menus that have a recipe, available or not (a test shot is hidden from customers on purpose).
 * Returns { ok, menus: [{ id, name, name_en, category, is_available }] }.
 */
export const loadRecipeMenus = async () => {
    const rec = await fetchAllRows(() => supabase
        .from('recipe_ingredients')
        .select('id, parent_menu_item_id')
        .not('parent_menu_item_id', 'is', null));
    if (rec.error) return { ok: false, menus: [], error: rec.error };
    const ids = [...new Set((rec.data || []).map(r => r.parent_menu_item_id))];
    if (!ids.length) return { ok: true, menus: [] };
    const { data, error } = await supabase
        .from('menu_items')
        .select('id, name, name_en, category, is_available')
        .in('id', ids);
    if (error) return { ok: false, menus: [], error };
    return { ok: true, menus: data || [] };
};
