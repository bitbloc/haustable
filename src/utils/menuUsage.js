/**
 * Menu usage without a bill ("เทสช็อต", tasting, a staff drink): the wording and the small
 * decisions of the /staff/stock sheet. Pure (no Supabase); the calls live in menuUsageApi.js.
 * The database side is record_menu_usage / menu_usage_today / menu_usage_preview
 * (migration 20261129120000).
 */

export const DEFAULT_MENU_NAME = 'เทสช็อต';
export const LAST_MENU_KEY = 'stock.menuUsage.lastMenuId';
export const MAX_QTY = 100;

export const MENU_USAGE_REASONS = Object.freeze([
    { key: 'waste', label: 'เทส / ชิม (ของเสีย)' },
    { key: 'staff_meal', label: 'พนักงานกิน' }
]);
export const DEFAULT_REASON = 'waste';

export const reasonLabel = (key) => MENU_USAGE_REASONS.find(r => r.key === key)?.label || 'ของเสีย';

const DRINK_CATEGORY = /กาแฟ|ชา|มัทฉะ|โกโก้|เครื่องดื่ม|ค็อกเทล|ม็อกเทล|เบียร์|แอลกอฮอล์|coffee|tea|drink|bar|cocktail|beer/i;

/** "แก้ว" for drinks (by menu category), "ที่" for food. */
export const menuUnitWord = (menu) => (DRINK_CATEGORY.test(String(menu?.category || '')) ? 'แก้ว' : 'ที่');

/** 1, 1.5, 12 written the Thai way, at most 2 decimals. */
export const formatQty = (n) => Number((Number(n) || 0).toFixed(2)).toLocaleString('th-TH', { maximumFractionDigits: 2 });

/**
 * The menu the sheet opens with: the one used last on this device (if it still has a recipe),
 * else the menu named exactly "เทสช็อต", else null (the sheet opens the menu picker).
 */
export const pickDefaultMenu = (menus = [], lastId = null) => {
    const list = Array.isArray(menus) ? menus : [];
    if (lastId != null && lastId !== '') {
        const last = list.find(m => String(m.id) === String(lastId));
        if (last) return last;
    }
    return list.find(m => String(m?.name || '').trim() === DEFAULT_MENU_NAME) || null;
};

/** A quantity typed or stepped by staff: > 0 and <= 100, 2 decimals; null when not usable. */
export const parseQty = (raw) => {
    if (raw === null || raw === undefined || String(raw).trim() === '') return null;
    const n = Number(String(raw).replace(',', '.'));
    if (!Number.isFinite(n)) return null;
    const q = Math.round(n * 100) / 100;
    return q > 0 && q <= MAX_QTY ? q : null;
};

/** One step of the − / + buttons, never below 1 or above 100. */
export const stepQty = (raw, delta) => {
    const n = Number(String(raw ?? '').replace(',', '.'));
    const base = Number.isFinite(n) && n > 0 ? n : 0;
    const next = Math.round((base + delta) * 100) / 100;
    return String(Math.min(MAX_QTY, Math.max(1, next)));
};

/** Sum of today's entries for one menu (entries from menu_usage_today). */
export const todayTotal = (entries = [], menuId = null) => (entries || [])
    .filter(e => menuId == null || String(e.menu_item_id) === String(menuId))
    .reduce((sum, e) => sum + (Number(e.quantity) || 0), 0);

/** "วันนี้บันทึกแล้ว 2 แก้ว" or null when nothing was recorded today for this menu. */
export const todayHeadline = (entries = [], menu = null) => {
    const total = todayTotal(entries, menu?.id ?? null);
    if (!(total > 0)) return null;
    return `วันนี้บันทึกแล้ว ${formatQty(total)} ${menuUnitWord(menu)}`;
};

/** Text on the sheet's confirm button. */
export const confirmLabel = (qty, menu) => {
    const q = parseQty(qty);
    return q ? `ยืนยันตัดสต๊อก ${formatQty(q)} ${menuUnitWord(menu)}` : 'ใส่จำนวนก่อน';
};

/** The short line after a save: "บันทึกแล้ว เทสช็อต 1 แก้ว". */
export const successLine = (result, menu) =>
    `บันทึกแล้ว ${result?.menu_name || menu?.name || 'เมนู'} ${formatQty(result?.quantity)} ${menuUnitWord(menu)}`;

/** Staff activity log text (logStaffActivity reason). */
export const activityText = (result, menu) =>
    `ตัดสต๊อกตามสูตร (ไม่มีบิล): ${result?.menu_name || menu?.name || 'เมนู'} ${formatQty(result?.quantity)} ${menuUnitWord(menu)} · ${reasonLabel(result?.reason)}`;

/** Thai line for a refusal code returned by record_menu_usage / menu_usage_preview. */
export const refusalText = (code) => ({
    no_recipe: 'เมนูนี้ยังไม่มีสูตรที่ตัดวัตถุดิบได้',
    menu_not_found: 'ไม่พบเมนูนี้แล้ว เลือกเมนูใหม่',
    bad_quantity: 'จำนวนต้องมากกว่า 0 และไม่เกิน 100',
    bad_reason: 'เลือกเหตุผลก่อน'
}[code] || 'บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง');

/** Menus matching what staff typed (Thai or English name), Thai alphabetical. */
export const filterMenus = (menus = [], query = '') => {
    const q = String(query || '').trim().toLowerCase();
    return (menus || [])
        .filter(m => !q || String(m.name || '').toLowerCase().includes(q) || String(m.name_en || '').toLowerCase().includes(q))
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'th'));
};

/** Device memory of the last menu used; any storage failure reads as "none". */
export const readLastMenuId = (storage = globalThis.localStorage) => {
    try { return storage?.getItem(LAST_MENU_KEY) ?? null; } catch { return null; }
};
export const writeLastMenuId = (id, storage = globalThis.localStorage) => {
    try { storage?.setItem(LAST_MENU_KEY, String(id)); } catch { /* private mode: not remembered */ }
};
