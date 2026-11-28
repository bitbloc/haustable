import { describe, it, expect } from 'vitest';
import { isStockedPrep, produceOutcome, produceBlocker, productionDeductions } from '../recipeGraph';

// Made-up items only. A base yields 500 g per portion and is counted in portions.
const base = { id: 'base', name: 'ซอสทดสอบ', item_type: 'prep', prep_mode: 'stocked', unit: 'portion', usage_unit: 'g', conversion_factor: 500, portion_yield_qty: 500 };
const sugar = { id: 'sugar', name: 'น้ำตาล', item_type: 'raw', unit: 'kg', pack_unit: 'kg', usage_unit: 'g', conversion_factor: 1000 };
const milk = { id: 'milk', name: 'นม', item_type: 'raw', unit: 'bottle', pack_unit: 'bottle', usage_unit: 'ml', conversion_factor: 1000, yield_percent: 100 };
const syrup = { id: 'syrup', name: 'น้ำเชื่อม', item_type: 'prep', prep_mode: 'stocked', unit: 'portion', usage_unit: 'ml', conversion_factor: 800, portion_yield_qty: 800 };
const mix = { id: 'mix', name: 'ผงผสม', item_type: 'prep', prep_mode: 'passthrough', unit: 'portion', usage_unit: 'g', conversion_factor: 100, portion_yield_qty: 100 };

const ctxOf = (items, rows) => {
    const itemsById = new Map(items.map(i => [i.id, i]));
    const rowsByParent = new Map();
    for (const r of rows) {
        if (!rowsByParent.has(r.parent)) rowsByParent.set(r.parent, []);
        rowsByParent.get(r.parent).push({ ingredient_id: r.ing, quantity: r.qty });
    }
    return { itemsById, rowsByParent };
};

describe('stocked bases', () => {
    it('knows a stocked base from a pass-through prep and a raw item', () => {
        expect(isStockedPrep(base)).toBe(true);
        expect(isStockedPrep({ ...base, prep_mode: null })).toBe(true);
        expect(isStockedPrep(mix)).toBe(false);
        expect(isStockedPrep(sugar)).toBe(false);
    });

    it('adds the portions, or what was really made when a yield is entered', () => {
        expect(produceOutcome(base, '2').added).toBe(2);
        expect(produceOutcome(base, '1.5').added).toBe(1.5);
        const measured = produceOutcome(base, '2', '900');
        expect(measured.added).toBeCloseTo(1.8);
        expect(measured.expected).toBe(1000);
        expect(produceOutcome(base, '', null).validPortions).toBe(false);
        expect(produceOutcome(base, '2', '-1').validActual).toBe(false);
    });

    it('says why produce_prep would refuse', () => {
        expect(produceBlocker(base, [{ ingredient_id: 'sugar' }])).toBeNull();
        expect(produceBlocker(base, [])).toBe('no_recipe');
        expect(produceBlocker({ ...base, portion_yield_qty: null }, [{ ingredient_id: 'sugar' }])).toBe('no_yield');
    });
});

describe('what a production deducts', () => {
    it('raw ingredients in their counted unit, scaled by portions', () => {
        const ctx = ctxOf([base, sugar, milk], [
            { parent: 'base', ing: 'sugar', qty: 250 },
            { parent: 'base', ing: 'milk', qty: 300 }
        ]);
        const lines = productionDeductions(base, 2, ctx);
        expect(lines.map(l => [l.item.id, l.qty])).toEqual([['sugar', 0.5], ['milk', 0.6]]);
    });

    it('a stocked base inside is taken from its own stock; a pass-through prep is opened', () => {
        const ctx = ctxOf([base, sugar, syrup, mix], [
            { parent: 'base', ing: 'syrup', qty: 400 },
            { parent: 'base', ing: 'mix', qty: 50 },
            { parent: 'mix', ing: 'sugar', qty: 100 }
        ]);
        const lines = Object.fromEntries(productionDeductions(base, 1, ctx).map(l => [l.item.id, l.qty]));
        expect(lines.syrup).toBe(0.5);
        expect(lines.sugar).toBe(0.05);
        expect(lines.mix).toBeUndefined();
    });

    it('nothing for no portions or no recipe', () => {
        const ctx = ctxOf([base, sugar], []);
        expect(productionDeductions(base, 0, ctx)).toEqual([]);
        expect(productionDeductions(base, 1, ctx)).toEqual([]);
    });
});
