import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    pickDefaultMenu, parseQty, stepQty, todayTotal, todayHeadline, confirmLabel, successLine,
    activityText, refusalText, filterMenus, menuUnitWord, reasonLabel, readLastMenuId, writeLastMenuId,
    MENU_USAGE_REASONS, DEFAULT_REASON, LAST_MENU_KEY
} from '../menuUsage';

const rpcMock = vi.fn();
vi.mock('../../lib/supabaseClient', () => ({ supabase: { rpc: (...args) => rpcMock(...args) } }));
const { recordMenuUsage, loadMenuUsageToday, previewMenuUsage } = await import('../menuUsageApi');

// Made-up menus
const SHOT = { id: 176, name: 'เทสช็อต', category: 'กาแฟ', is_available: false };
const LATTE = { id: 5, name: 'ลาเต้', name_en: 'Latte', category: 'กาแฟ', is_available: true };
const RICE = { id: 9, name: 'ข้าวผัด', category: 'จานเดียว (ข้าวและเส้น)', is_available: true };
const MENUS = [LATTE, RICE, SHOT];

describe('pickDefaultMenu', () => {
    it('prefers the menu used last on this device', () => {
        expect(pickDefaultMenu(MENUS, '5')).toBe(LATTE);
        expect(pickDefaultMenu(MENUS, 5)).toBe(LATTE);
    });
    it('falls back to the menu named exactly เทสช็อต', () => {
        expect(pickDefaultMenu(MENUS, null)).toBe(SHOT);
        expect(pickDefaultMenu(MENUS, '404')).toBe(SHOT); // last menu lost its recipe
        expect(pickDefaultMenu([{ id: 1, name: ' เทสช็อต ' }], null)?.id).toBe(1);
    });
    it('is null when neither exists (the sheet opens the picker)', () => {
        expect(pickDefaultMenu([LATTE, RICE], null)).toBeNull();
        expect(pickDefaultMenu([{ id: 2, name: 'เทสช็อต 2' }], null)).toBeNull();
        expect(pickDefaultMenu([], '5')).toBeNull();
        expect(pickDefaultMenu(undefined)).toBeNull();
    });
});

describe('quantity', () => {
    it('parses what staff type', () => {
        expect(parseQty('1')).toBe(1);
        expect(parseQty('1,5')).toBe(1.5);
        expect(parseQty('2.345')).toBe(2.35);
        expect(parseQty('100')).toBe(100);
        for (const bad of ['', ' ', null, undefined, '0', '-1', '100.5', 'abc', '0.001']) expect(parseQty(bad)).toBeNull();
    });
    it('steps between 1 and 100', () => {
        expect(stepQty('1', 1)).toBe('2');
        expect(stepQty('1', -1)).toBe('1');
        expect(stepQty('', 1)).toBe('1');
        expect(stepQty('1.5', 1)).toBe('2.5');
        expect(stepQty('100', 1)).toBe('100');
    });
});

describe('today', () => {
    const entries = [
        { menu_item_id: 176, quantity: 1 }, { menu_item_id: 5, quantity: 2 }, { menu_item_id: 176, quantity: '1.5' }
    ];
    it('totals one menu', () => {
        expect(todayTotal(entries, 176)).toBe(2.5);
        expect(todayTotal(entries, '5')).toBe(2);
        expect(todayTotal(entries)).toBe(4.5);
        expect(todayTotal([], 176)).toBe(0);
    });
    it('says how much was recorded, or nothing', () => {
        expect(todayHeadline(entries, SHOT)).toBe('วันนี้บันทึกแล้ว 2.5 แก้ว');
        expect(todayHeadline(entries, RICE)).toBeNull();
        expect(todayHeadline([{ menu_item_id: 9, quantity: 2 }], RICE)).toBe('วันนี้บันทึกแล้ว 2 ที่');
    });
});

describe('wording', () => {
    it('drinks are glasses, food is portions', () => {
        expect(menuUnitWord(SHOT)).toBe('แก้ว');
        expect(menuUnitWord({ category: 'ค็อกเทลและม็อกเทล' })).toBe('แก้ว');
        expect(menuUnitWord({ category: 'เครื่องดื่มขวดและน้ำแข็ง' })).toBe('แก้ว');
        expect(menuUnitWord(RICE)).toBe('ที่');
        expect(menuUnitWord({ category: 'กับข้าว' })).toBe('ที่');
        expect(menuUnitWord(null)).toBe('ที่');
    });
    it('two reasons, waste first and default', () => {
        expect(MENU_USAGE_REASONS.map(r => [r.key, r.label])).toEqual([['waste', 'เทส / ชิม (ของเสีย)'], ['staff_meal', 'พนักงานกิน']]);
        expect(DEFAULT_REASON).toBe('waste');
        expect(reasonLabel('staff_meal')).toBe('พนักงานกิน');
    });
    it('confirm, success and activity lines', () => {
        expect(confirmLabel('1', SHOT)).toBe('ยืนยันตัดสต๊อก 1 แก้ว');
        expect(confirmLabel('0', SHOT)).toBe('ใส่จำนวนก่อน');
        const result = { menu_name: 'เทสช็อต', quantity: 2, reason: 'waste' };
        expect(successLine(result, SHOT)).toBe('บันทึกแล้ว เทสช็อต 2 แก้ว');
        expect(activityText(result, SHOT)).toBe('ตัดสต๊อกตามสูตร (ไม่มีบิล): เทสช็อต 2 แก้ว · เทส / ชิม (ของเสีย)');
        expect(activityText({ ...result, reason: 'staff_meal' }, SHOT)).toMatch(/· พนักงานกิน$/);
    });
    it('refusals read in Thai', () => {
        expect(refusalText('no_recipe')).toBe('เมนูนี้ยังไม่มีสูตรที่ตัดวัตถุดิบได้');
        expect(refusalText('whatever')).toBe('บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง');
    });
});

describe('filterMenus', () => {
    it('matches Thai or English, sorted Thai', () => {
        expect(filterMenus(MENUS, '').map(m => m.id)).toEqual([9, 176, 5]); // Thai order ignores the leading vowel: ข, ท(เ), ล
        expect(filterMenus(MENUS, 'latte').map(m => m.id)).toEqual([5]);
        expect(filterMenus(MENUS, 'เทส').map(m => m.id)).toEqual([176]);
        expect(filterMenus(MENUS, 'zzz')).toEqual([]);
    });
});

describe('last menu memory', () => {
    it('reads and writes, and survives a storage that throws', () => {
        const store = new Map();
        const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) };
        expect(readLastMenuId(storage)).toBeNull();
        writeLastMenuId(176, storage);
        expect(store.get(LAST_MENU_KEY)).toBe('176');
        expect(readLastMenuId(storage)).toBe('176');
        const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
        expect(readLastMenuId(broken)).toBeNull();
        expect(() => writeLastMenuId(1, broken)).not.toThrow();
    });
});

describe('menuUsageApi', () => {
    beforeEach(() => rpcMock.mockReset());
    it('records with the five arguments', async () => {
        rpcMock.mockResolvedValue({ data: { success: true }, error: null });
        const res = await recordMenuUsage({ menuItemId: 176, quantity: '2', reason: 'staff_meal', performedBy: 'Tester' });
        expect(res.ok).toBe(true);
        expect(rpcMock).toHaveBeenCalledWith('record_menu_usage', {
            p_menu_item_id: 176, p_quantity: 2, p_reason: 'staff_meal', p_performed_by: 'Tester', p_note: null
        });
    });
    it('flags a database without the migration', async () => {
        rpcMock.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.menu_usage_today' } });
        const res = await loadMenuUsageToday(176);
        expect(res).toMatchObject({ ok: false, rpcMissing: true });
        expect(rpcMock).toHaveBeenCalledWith('menu_usage_today', { p_menu_item_id: 176 });
    });
    it('a refused writer is not "missing"', async () => {
        rpcMock.mockResolvedValue({ data: null, error: { code: '42501', message: 'stock: back-office staff only' } });
        const res = await previewMenuUsage({ menuItemId: 176, quantity: 1 });
        expect(res).toMatchObject({ ok: false, rpcMissing: false });
    });
});
