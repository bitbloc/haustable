import { describe, it, expect } from 'vitest';
import {
    findStockDeleteBlockers,
    hasStockDeleteBlockers,
    describeStockDeleteBlockers,
    isForeignKeyViolation,
} from '../stockDeleteBlockers';

// A supabase stand-in: each table answers with the result given for it, whatever the filters.
const fakeSupabase = (byTable) => ({
    from: (table) => {
        const result = byTable[table] ?? { data: [], count: 0, error: null };
        const chain = {
            select: () => chain,
            eq: () => chain,
            then: (resolve) => resolve(result),
        };
        return chain;
    },
});

describe('findStockDeleteBlockers', () => {
    it('names the base recipe and the menu that still use the item', async () => {
        const supabase = fakeSupabase({
            recipe_ingredients: {
                data: [
                    { menu: null, base: { name: 'กุ้งสะตอ/กล่อง' } },
                    { menu: { name: 'ต้มยำกุ้ง' }, base: null },
                    { menu: { name: 'ต้มยำกุ้ง' }, base: null },
                ],
                error: null,
            },
        });
        const b = await findStockDeleteBlockers(supabase, 'x');
        expect(b.recipes).toEqual(['กุ้งสะตอ/กล่อง', 'ต้มยำกุ้ง']);
        expect(b.recipeCount).toBe(3);
        expect(hasStockDeleteBlockers(b)).toBe(true);
    });

    it('counts option and purchase-bill references', async () => {
        const supabase = fakeSupabase({
            option_choice_ingredients: { count: 2, error: null },
            stock_receipt_lines: { count: 5, error: null },
        });
        const b = await findStockDeleteBlockers(supabase, 'x');
        expect(b).toMatchObject({ recipeCount: 0, options: 2, receipts: 5 });
    });

    it('treats a failed lookup as nothing found, so the delete still gets tried', async () => {
        const supabase = fakeSupabase({
            recipe_ingredients: { data: null, error: { message: 'denied' } },
            option_choice_ingredients: { count: null, error: { message: 'denied' } },
            stock_receipt_lines: { count: null, error: { message: 'denied' } },
        });
        const b = await findStockDeleteBlockers(supabase, 'x');
        expect(hasStockDeleteBlockers(b)).toBe(false);
    });
});

describe('describeStockDeleteBlockers', () => {
    it('says nothing when nothing blocks', () => {
        expect(describeStockDeleteBlockers({ recipes: [], recipeCount: 0, options: 0, receipts: 0 })).toEqual([]);
        expect(describeStockDeleteBlockers(null)).toEqual([]);
    });

    it('names the recipes to edit first', () => {
        const lines = describeStockDeleteBlockers({ recipes: ['กุ้งสะตอ/กล่อง'], recipeCount: 1, options: 0, receipts: 0 });
        expect(lines).toEqual(['ยังอยู่ในสูตร: กุ้งสะตอ/กล่อง · เอาออกจากสูตรก่อน']);
    });

    it('shortens a long list of recipes', () => {
        const recipes = ['ก', 'ข', 'ค', 'ง', 'จ', 'ฉ'];
        const [line] = describeStockDeleteBlockers({ recipes, recipeCount: 6, options: 0, receipts: 0 });
        expect(line).toContain('ก, ข, ค, ง และอีก 2 สูตร');
    });

    it('falls back to a count when the recipe names could not be read', () => {
        const [line] = describeStockDeleteBlockers({ recipes: [], recipeCount: 2, options: 0, receipts: 0 });
        expect(line).toBe('ยังอยู่ในสูตร 2 รายการ · เอาออกจากสูตรก่อน');
    });

    it('says a purchase bill keeps the item for good', () => {
        const lines = describeStockDeleteBlockers({ recipes: [], recipeCount: 0, options: 1, receipts: 3 });
        expect(lines).toHaveLength(2);
        expect(lines[1]).toContain('บิลรับของ 3 รายการ');
    });
});

describe('isForeignKeyViolation', () => {
    it('matches the Postgres code only', () => {
        expect(isForeignKeyViolation({ code: '23503' })).toBe(true);
        expect(isForeignKeyViolation({ code: '42501' })).toBe(false);
        expect(isForeignKeyViolation(null)).toBe(false);
    });
});
