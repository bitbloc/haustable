/**
 * recipeGraph.js
 * Shared rules for stock items that are made from other stock items.
 *
 * Item types (stock_items.item_type)
 *   raw     bought and counted
 *   prep    made in-house; one making = 1 portion, yielding portion_yield_qty of usage_unit
 *   recipe  a recipe only (per-glass drink, template); never held as stock
 *
 * Quantity rule: current_quantity is counted in pack_unit, and
 * 1 pack_unit = conversion_factor usage_unit. Recipes are written in usage_unit.
 */

export const ITEM_TYPES = Object.freeze({ RAW: 'raw', PREP: 'prep', RECIPE: 'recipe' });
export const PREP_MODES = Object.freeze({ STOCKED: 'stocked', PASSTHROUGH: 'passthrough' });

export const ITEM_TYPE_LABELS = Object.freeze({
    raw: 'วัตถุดิบ',
    prep: 'ของเตรียม',
    recipe: 'สูตร'
});

const num = (v, fallback = 0) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : fallback;
};

/** Works before the item_type column exists: old rows only carry is_base_recipe. */
export const getItemType = (item) => {
    if (!item) return ITEM_TYPES.RAW;
    if (item.item_type === 'raw' || item.item_type === 'prep' || item.item_type === 'recipe') return item.item_type;
    return item.is_base_recipe ? ITEM_TYPES.RECIPE : ITEM_TYPES.RAW;
};

export const isMadeItem = (item) => getItemType(item) !== ITEM_TYPES.RAW;

/** True when the item itself sits on a shelf and is counted. */
export const isStockedItem = (item) => {
    const type = getItemType(item);
    if (type === ITEM_TYPES.RAW) return true;
    return type === ITEM_TYPES.PREP && (item.prep_mode || PREP_MODES.STOCKED) === PREP_MODES.STOCKED;
};

/** usage_unit produced by one making of a made item (one portion / one glass). */
export const usagePerPortion = (item) => {
    if (!item) return 1;
    // One unit of a per-glass / per-dish recipe is one serving.
    if (getItemType(item) === ITEM_TYPES.RECIPE) return 1;
    if (getItemType(item) === ITEM_TYPES.PREP && num(item.portion_yield_qty) > 0) return num(item.portion_yield_qty);
    const perPortion = num(item.pack_size, 1) * num(item.conversion_factor, 1);
    return perPortion > 0 ? perPortion : 1;
};

/** A prep is only usable in recipes once someone has measured what one portion yields. */
export const hasPortionYield = (item) =>
    getItemType(item) !== ITEM_TYPES.PREP || num(item?.portion_yield_qty) > 0;

// One code per unit name, Thai or English (same list as SQL stock_unit_code)
const UNIT_CODES = {
    g: 'g', 'กรัม': 'g', 'ก.': 'g', kg: 'kg', 'กก.': 'kg', 'กก': 'kg', 'กิโลกรัม': 'kg', mg: 'mg', 'ขีด': 'ขีด',
    ml: 'ml', 'มล.': 'ml', 'มล': 'ml', 'มิลลิลิตร': 'ml', l: 'l', 'ลิตร': 'l', 'ล.': 'l',
    gallon: 'gallon', 'แกลลอน': 'gallon', 'แกลอน': 'gallon',
    bottle: 'bottle', 'ขวด': 'bottle', can: 'can', 'กระป๋อง': 'can', pcs: 'pcs', piece: 'pcs', 'ชิ้น': 'pcs',
    pack: 'pack', 'แพ็ค': 'pack', 'แพค': 'pack', crate: 'crate', 'ลัง': 'crate', box: 'box', 'กล่อง': 'box',
    bag: 'bag', 'ถุง': 'bag', glass: 'glass', 'แก้ว': 'glass',
    portion: 'portion', potion: 'portion', 'สูตร': 'portion'
};
export const unitCode = (u) => { const k = String(u || '').trim().toLowerCase(); return UNIT_CODES[k] || k; };
// Weights and volumes in their base unit (g or ml). A "gallon" is a jug of any size in a Thai
// shop (Aro: 6 l), so it is never converted by a fixed ratio.
const MEASURE_BASE = {
    g: ['mass', 1], kg: ['mass', 1000], mg: ['mass', 0.001], 'ขีด': ['mass', 100], lb: ['mass', 453.592], oz: ['mass', 28.3495],
    ml: ['volume', 1], l: ['volume', 1000], oz_fl: ['volume', 29.5735], cup: ['volume', 240], tbsp: ['volume', 15], tsp: ['volume', 5]
};
const MEASURE_UNITS = new Set([...Object.keys(MEASURE_BASE), 'gallon', 'shot']);

/**
 * usage_unit in one counted unit of stock (same rule as SQL stock_usage_per_count_unit).
 *   counted and bought in weights or volumes of one kind -> unit ratio x factor (counted in g, bought in kg: 1)
 *   counted in the pack unit itself                       -> conversion_factor (pork in kg = 1000 g)
 *   bought by weight/volume, counted in a container       -> pack_size x factor (soda bottle = 325 ml)
 *   a pack of pieces counted per pack under another name  -> pack_size x factor (crate of 12 bottles)
 *   otherwise                                             -> conversion_factor (coke counted per bottle = 1)
 */
export const usagePerStockUnit = (item) => {
    const factor = num(item?.conversion_factor, 1) || 1;
    if (getItemType(item) !== ITEM_TYPES.RAW) return factor;
    const pk = unitCode(item?.pack_unit);
    const cu = unitCode(item?.unit || item?.pack_unit);
    const uu = unitCode(item?.usage_unit);
    const packSize = num(item?.pack_size, 0);
    const pm = MEASURE_BASE[pk];
    const cm = MEASURE_BASE[cu];
    if (pm && cm && pm[0] === cm[0]) return cm[1] / pm[1] * factor;
    if (cu === pk) return factor;
    if (MEASURE_UNITS.has(pk) && packSize > 0) return packSize * factor;
    if (packSize > 0 && cu !== uu) return packSize * factor;
    return factor;
};

/** Recipe quantity (usage_unit) -> how much comes off the counted stock. */
export const usageToStockQty = (item, usageQty) => {
    const factor = usagePerStockUnit(item);
    const usable = Math.min(Math.max(num(item?.yield_percent, 100), 1), 100) / 100;
    return num(usageQty) / factor / usable;
};

/**
 * Cost resolver that always derives the cost of made items from their current
 * ingredients instead of the cost_price saved the last time the recipe was edited.
 *
 * items       stock_items rows
 * recipeRows  recipe_ingredients rows whose parent is a stock item
 *             ({ parent_stock_item_id, ingredient_id, quantity })
 *
 * Returns
 *   portionCost(id)  cost of one making of a made item (stored cost_price if it has no recipe)
 *   unitCost(id)     cost per usage_unit of any item
 *   getItem(id)      the item with cost_price replaced by the live value, for calculateRecipeCost
 *   hasLoop(id)      true when the item's recipe refers back to itself
 */
export const buildLiveCostResolver = (items = [], recipeRows = []) => {
    const byId = new Map((items || []).filter(Boolean).map(i => [i.id, i]));
    const rowsByParent = new Map();
    for (const row of recipeRows || []) {
        if (!row?.parent_stock_item_id || !row.ingredient_id) continue;
        if (!rowsByParent.has(row.parent_stock_item_id)) rowsByParent.set(row.parent_stock_item_id, []);
        rowsByParent.get(row.parent_stock_item_id).push(row);
    }

    const portionMemo = new Map();
    const loops = new Set();

    const rawUnitCost = (item) => {
        const price = num(item.cost_price);
        const units = num(item.pack_size, 1) * num(item.conversion_factor, 1) * (num(item.yield_percent, 100) / 100);
        return units > 0 ? price / units : 0;
    };

    const portionCost = (id, trail = new Set()) => {
        if (portionMemo.has(id)) return portionMemo.get(id);
        const item = byId.get(id);
        if (!item) return 0;
        const rows = rowsByParent.get(id);
        if (!isMadeItem(item) || !rows || rows.length === 0) return num(item.cost_price);
        if (trail.has(id)) {
            loops.add(id);
            return 0;
        }
        const nextTrail = new Set(trail).add(id);
        let total = 0;
        for (const row of rows) {
            total += unitCost(row.ingredient_id, nextTrail) * num(row.quantity);
        }
        if (!trail.size) portionMemo.set(id, total);
        return total;
    };

    const unitCost = (id, trail = new Set()) => {
        const item = byId.get(id);
        if (!item) return 0;
        if (!isMadeItem(item)) return rawUnitCost(item);
        const usable = num(item.yield_percent, 100) / 100;
        const perPortion = usagePerPortion(item) * (usable > 0 ? usable : 1);
        return perPortion > 0 ? portionCost(id, trail) / perPortion : 0;
    };

    const getItem = (id) => {
        const item = byId.get(id);
        if (!item || !isMadeItem(item)) return item;
        return {
            ...item,
            cost_price: portionCost(id),
            pack_size: 1,
            conversion_factor: usagePerPortion(item)
        };
    };

    return { portionCost, unitCost, getItem, hasLoop: (id) => { portionCost(id); return loops.has(id); } };
};

/**
 * Things that would make automatic stock deduction or costing wrong for one made item.
 * Returns [{ code, message }]; empty means ready.
 */
export const getRecipeIssues = (item, rows = [], itemsById = new Map()) => {
    const issues = [];
    const type = getItemType(item);
    if (type === ITEM_TYPES.PREP && !hasPortionYield(item)) {
        issues.push({ code: 'no_portion_yield', message: 'ยังไม่ได้ระบุปริมาณที่ได้ต่อสูตร' });
    }
    if (type !== ITEM_TYPES.RAW && rows.length === 0) {
        issues.push({ code: 'no_ingredients', message: 'ยังไม่มีส่วนผสม' });
    }
    for (const row of rows) {
        const ing = row.ingredient || itemsById.get?.(row.ingredient_id);
        if (!ing) continue;
        if (getItemType(ing) === ITEM_TYPES.RAW && num(ing.cost_price) <= 0) {
            issues.push({ code: 'no_cost', message: `${ing.name}: ยังไม่มีราคาทุน` });
        }
        if (type !== ITEM_TYPES.RAW && getItemType(ing) === ITEM_TYPES.RECIPE) {
            issues.push({ code: 'recipe_inside', message: `${ing.name}: เป็นสูตรต่อแก้ว/จาน ใช้เป็นส่วนผสมไม่ได้` });
        }
        if (getItemType(ing) === ITEM_TYPES.PREP && !hasPortionYield(ing)) {
            issues.push({ code: 'ingredient_no_yield', message: `${ing.name}: ยังไม่ได้ระบุปริมาณต่อสูตร` });
        }
        if (row.unit && ing.usage_unit && row.unit !== 'unit' && row.unit !== ing.usage_unit) {
            issues.push({ code: 'unit_mismatch', message: `${ing.name}: สูตรใช้ ${row.unit} แต่หน่วยใช้คือ ${ing.usage_unit}` });
        }
    }
    return issues;
};

/* ── Producing a stocked base ───────────────────────────────────────────────────────────────
 * Same arithmetic as SQL produce_prep / stock_recipe_requirements, so the screen can say what
 * will be deducted before the staff confirm.
 */

/** True for a base that is made in the shop and held as stock ("เบส"). */
export const isStockedPrep = (item) =>
    getItemType(item) === ITEM_TYPES.PREP && (item?.prep_mode || PREP_MODES.STOCKED) === PREP_MODES.STOCKED;

/**
 * What one production of `portions` adds, as RecipeLab's produce dialog words it.
 * actualYield: what was really weighed / poured, in the base's usage unit ('' or null = as the recipe says).
 * Returns { validPortions, validActual, perPortion, expected, added } (added in stock units = portions).
 */
export const produceOutcome = (item, portions, actualYield = null) => {
    const portionsNum = parseFloat(portions);
    const validPortions = Number.isFinite(portionsNum) && portionsNum > 0;
    const perPortion = usagePerPortion(item);
    const expected = validPortions ? perPortion * portionsNum : 0;
    const actualNum = actualYield === '' || actualYield === null || actualYield === undefined ? null : parseFloat(actualYield);
    const validActual = actualNum === null || (Number.isFinite(actualNum) && actualNum >= 0);
    const added = validPortions ? (actualNum !== null && validActual ? actualNum / perPortion : portionsNum) : 0;
    return { portions: validPortions ? portionsNum : 0, validPortions, actualYield: validActual ? actualNum : null, validActual, perPortion, expected, added };
};

/**
 * Why produce_prep would refuse this base, or null when it can run:
 * 'no_yield' (portion_yield_qty not set) or 'no_recipe' (no recipe rows).
 */
export const produceBlocker = (item, recipeRows = []) => {
    if (!(num(item?.portion_yield_qty) > 0)) return 'no_yield';
    if (!(recipeRows || []).some(r => r?.ingredient_id)) return 'no_recipe';
    return null;
};

/**
 * Stock taken off each shelf item for `usageQty` (usage unit) of `itemId`: raw items and stocked
 * bases are taken directly, recipes and pass-through preps are opened into their ingredients.
 * ctx: { itemsById: Map, rowsByParent: Map(parentId -> [{ ingredient_id, quantity }]) }
 * Adds into `out` (Map id -> stock qty) and returns it.
 */
export const recipeRequirements = (itemId, usageQty, ctx, out = new Map(), depth = 0) => {
    if (depth > 8) return out;
    const item = ctx.itemsById.get(itemId);
    const qty = num(usageQty);
    if (!item || qty === 0) return out;
    const type = getItemType(item);
    if (type === ITEM_TYPES.RAW || isStockedPrep(item)) {
        if (type === ITEM_TYPES.PREP && !(num(item.portion_yield_qty) > 0)) return out;
        out.set(item.id, (out.get(item.id) || 0) + usageToStockQty(item, qty));
        return out;
    }
    const perPortion = usagePerPortion(item) || 1;
    for (const row of ctx.rowsByParent.get(item.id) || []) {
        if (!row?.ingredient_id) continue;
        recipeRequirements(row.ingredient_id, num(row.quantity) * qty / perPortion, ctx, out, depth + 1);
    }
    return out;
};

/**
 * Raw ingredients (and stocked bases) a production of `portions` of `base` deducts:
 * [{ item, qty }] in each item's counted unit, in recipe order.
 */
export const productionDeductions = (base, portions, ctx) => {
    const p = num(portions);
    if (!base || !(p > 0)) return [];
    const out = new Map();
    for (const row of ctx.rowsByParent.get(base.id) || []) {
        if (!row?.ingredient_id) continue;
        recipeRequirements(row.ingredient_id, num(row.quantity) * p, ctx, out, 1);
    }
    return [...out.entries()]
        .filter(([id]) => id !== base.id)
        .map(([id, qty]) => ({ item: ctx.itemsById.get(id), qty: Math.round(qty * 10000) / 10000 }))
        .filter(l => l.item && l.qty > 0);
};

const CAPACITY_UNITS = new Set(['ml', 'g', 'l', 'kg']);

/**
 * How much one full counted unit holds (e.g. a 700 ml bottle), taken from the recipe unit
 * setting. Returns { amount, unit } or null when unknown (count by % instead).
 */
export const fullUnitCapacity = (item) => {
    const usage = String(item?.usage_unit || '').toLowerCase();
    if (CAPACITY_UNITS.has(usage)) {
        const per = usagePerStockUnit(item);
        if (per > 1) return { amount: per, unit: usage };
    }
    if (Number(item?.capacity_per_unit) > 0) return { amount: Number(item.capacity_per_unit), unit: 'ml' };
    return null;
};
