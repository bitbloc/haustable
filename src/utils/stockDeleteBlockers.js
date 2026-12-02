// Why a stock item cannot be deleted.
//
// Three tables hold a stock item with ON DELETE RESTRICT, so the database refuses the delete
// while any of them still points at it:
//   recipe_ingredients.ingredient_id        the item is an ingredient of a menu or a base recipe
//   option_choice_ingredients.stock_item_id the item is deducted by a menu option
//   stock_receipt_lines.stock_item_id       the item is on a saved purchase bill
// The form used to answer every such refusal with a bare "ลบไม่สำเร็จ". These helpers name the
// reason so staff know what to undo first (or that the item has to stay).

const FK_VIOLATION = '23503';

export const isForeignKeyViolation = (error) => error?.code === FK_VIOLATION;

const uniqueNames = (names) => [...new Set(names.map((n) => (n || '').trim()).filter(Boolean))];

/**
 * Looks up what still points at the item. A lookup that fails counts as "nothing found": the
 * delete then runs and the database has the last word.
 * @returns {Promise<{ recipes: string[], recipeCount: number, options: number, receipts: number }>}
 */
export async function findStockDeleteBlockers(supabase, itemId) {
    const [recipeRes, optionRes, receiptRes] = await Promise.all([
        supabase
            .from('recipe_ingredients')
            .select(
                'menu:menu_items!recipe_ingredients_parent_menu_item_id_fkey(name), ' +
                'base:stock_items!recipe_ingredients_parent_stock_item_id_fkey(name)'
            )
            .eq('ingredient_id', itemId),
        supabase
            .from('option_choice_ingredients')
            .select('id', { count: 'exact', head: true })
            .eq('stock_item_id', itemId),
        supabase
            .from('stock_receipt_lines')
            .select('id', { count: 'exact', head: true })
            .eq('stock_item_id', itemId),
    ]);

    const rows = recipeRes?.error ? [] : recipeRes?.data || [];
    return {
        recipes: uniqueNames(rows.map((r) => r.menu?.name || r.base?.name)),
        recipeCount: rows.length,
        options: optionRes?.error ? 0 : optionRes?.count || 0,
        receipts: receiptRes?.error ? 0 : receiptRes?.count || 0,
    };
}

export const hasStockDeleteBlockers = (b) =>
    Boolean(b && (b.recipeCount > 0 || b.options > 0 || b.receipts > 0));

const MAX_NAMES = 4;

/**
 * One Thai line per reason, in the order staff can act on them. Empty when nothing blocks.
 * @returns {string[]}
 */
export function describeStockDeleteBlockers(b) {
    if (!hasStockDeleteBlockers(b)) return [];
    const lines = [];
    if (b.recipeCount > 0) {
        if (b.recipes.length) {
            const shown = b.recipes.slice(0, MAX_NAMES).join(', ');
            const more = b.recipes.length - MAX_NAMES;
            lines.push(`ยังอยู่ในสูตร: ${shown}${more > 0 ? ` และอีก ${more} สูตร` : ''} · เอาออกจากสูตรก่อน`);
        } else {
            lines.push(`ยังอยู่ในสูตร ${b.recipeCount} รายการ · เอาออกจากสูตรก่อน`);
        }
    }
    if (b.options > 0) {
        lines.push(`ผูกกับตัวเลือกเมนู ${b.options} รายการ · เอาออกจากตัวเลือกก่อน`);
    }
    if (b.receipts > 0) {
        lines.push(`อยู่ในบิลรับของ ${b.receipts} รายการ · ประวัติซื้อต้องเก็บไว้ จึงลบรายการนี้ไม่ได้`);
    }
    return lines;
}
