/* Hallmark · shape: app screen · theme: Thai Twist Modern (Brand v2) · v2.0.0 */
/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import * as ui from './stockUi';
import { formatReconQty, shopTimeOf } from '../../utils/stockCount';
import { usagePerStockUnit } from '../../utils/recipeGraph';
import {
    MENU_USAGE_REASONS, DEFAULT_REASON, pickDefaultMenu, parseQty, stepQty, todayHeadline, confirmLabel,
    successLine, refusalText, filterMenus, menuUnitWord, formatQty, reasonLabel, readLastMenuId, writeLastMenuId
} from '../../utils/menuUsage';
import { loadRecipeMenus, previewMenuUsage, loadMenuUsageToday, recordMenuUsage } from '../../utils/menuUsageApi';

/**
 * Deduct a menu's recipe from stock without a bill: the barista's daily test shot by default,
 * any menu with a recipe otherwise (tasting, a staff drink). Daily case: open, confirm, done.
 * Nothing here creates a bill or touches the POS; record_menu_usage writes ledger rows only.
 */

const sheetMotion = (reduce) => ({
    initial: reduce ? { opacity: 0 } : { opacity: 0, y: 24 },
    animate: { opacity: 1, y: 0, transition: { duration: reduce ? 0 : 0.18, ease: ui.EASE } }
});

const ROW_BTN = `min-h-[48px] px-3 rounded-md border ${ui.RULE} ${ui.PAPER} text-base leading-6 ${ui.INK} cursor-pointer transition-colors hover:border-[var(--color-ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)] whitespace-nowrap`;
const BIG_STEP = `w-14 h-14 shrink-0 rounded-md border ${ui.RULE} ${ui.PAPER} text-2xl ${ui.INK} flex items-center justify-center cursor-pointer transition-[background-color,transform] duration-150 hover:bg-[var(--color-paper-2)] active:scale-95 motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)] disabled:opacity-40 disabled:cursor-not-allowed`;

const fmtIng = (line) => formatReconQty(line.quantity, {
    unit: line.unit || line.pack_unit,
    factor: usagePerStockUnit(line),
    usageUnit: line.usage_unit || ''
}, 2);

export default function MenuUsageSheet({ performedBy = 'Staff', onClose, onRecorded }) {
    const reduceMotion = useReducedMotion();
    const [menus, setMenus] = useState({ status: 'loading', list: [] });
    const [menu, setMenu] = useState(null);
    const [picking, setPicking] = useState(false);
    const [query, setQuery] = useState('');
    const [qty, setQty] = useState('1');
    const [reason, setReason] = useState(DEFAULT_REASON);
    const [preview, setPreview] = useState({ status: 'idle', lines: [], code: null });
    const [today, setToday] = useState({ status: 'loading', entries: [] });
    const [saving, setSaving] = useState(false);
    const [done, setDone] = useState(null);
    const [error, setError] = useState(null);
    const [missing, setMissing] = useState(false);
    const savingRef = useRef(false);
    const previewSeq = useRef(0);

    const q = parseQty(qty);
    const unitWord = menuUnitWord(menu);

    const reloadToday = async () => {
        const res = await loadMenuUsageToday(null);
        if (res.rpcMissing) { setMissing(true); return; }
        setToday(res.ok ? { status: 'ready', entries: res.data?.entries || [] } : { status: 'error', entries: [] });
    };

    // Menus with a recipe, then the menu used last on this device, else "เทสช็อต", else the picker
    useEffect(() => {
        let cancelled = false;
        loadRecipeMenus().then(res => {
            if (cancelled) return;
            if (!res.ok) { setMenus({ status: 'error', list: [] }); return; }
            setMenus({ status: 'ready', list: res.menus });
            const start = pickDefaultMenu(res.menus, readLastMenuId());
            if (start) setMenu(start); else setPicking(true);
        });
        reloadToday();
        return () => { cancelled = true; };
    }, []);

    // What this record would take off stock, read from the same function that records it
    useEffect(() => {
        if (!menu || !q) { setPreview({ status: 'idle', lines: [], code: null }); return; }
        const seq = ++previewSeq.current;
        setPreview(p => ({ ...p, status: 'loading' }));
        const t = setTimeout(async () => {
            const res = await previewMenuUsage({ menuItemId: menu.id, quantity: q });
            if (seq !== previewSeq.current) return;
            if (res.rpcMissing) { setMissing(true); return; }
            if (!res.ok) { setPreview({ status: 'error', lines: [], code: null }); return; }
            setPreview(res.data?.success
                ? { status: 'ready', lines: res.data.lines || [], code: null }
                : { status: 'refused', lines: [], code: res.data?.code || null });
        }, 120);
        return () => clearTimeout(t);
    }, [menu, q]);

    // Anything changed after a save: back to a new record
    useEffect(() => { setDone(null); setError(null); }, [menu, qty, reason]);

    useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    const todayEntries = useMemo(
        () => (today.entries || []).filter(e => menu && String(e.menu_item_id) === String(menu.id)),
        [today.entries, menu]
    );
    const headline = todayHeadline(todayEntries, menu);
    const shownMenus = useMemo(() => filterMenus(menus.list, query), [menus.list, query]);

    const save = async () => {
        if (done) { onClose?.(); return; }
        if (savingRef.current || !menu || !q || preview.status !== 'ready') return;
        savingRef.current = true;
        setSaving(true);
        setError(null);
        try {
            const res = await recordMenuUsage({ menuItemId: menu.id, quantity: q, reason, performedBy });
            if (!res.ok) {
                if (res.rpcMissing) setMissing(true);
                else setError(res.error?.code === '42501' ? 'บัญชีนี้บันทึกสต๊อกไม่ได้' : 'บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง');
                return;
            }
            if (!res.data?.success) { setError(refusalText(res.data?.code)); return; }
            writeLastMenuId(menu.id);
            setDone(res.data);
            reloadToday();
            onRecorded?.(res.data, menu);
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    };

    const choose = (m) => {
        setMenu(m);
        setPicking(false);
        setQuery('');
    };

    const canConfirm = !!menu && !!q && preview.status === 'ready' && !saving;
    const primaryText = saving ? 'กำลังบันทึก…' : done ? 'เสร็จ' : confirmLabel(qty, menu);

    return (
        <motion.div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-[var(--color-veil)]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { duration: reduceMotion ? 0 : 0.16 } }}
            onClick={(e) => { if (e.target === e.currentTarget) onClose?.(); }}
        >
            <motion.div
                {...sheetMotion(reduceMotion)}
                role="dialog"
                aria-modal="true"
                aria-labelledby="menu-usage-title"
                className={`${ui.PAPER} w-full sm:max-w-md border ${ui.RULE} rounded-t-xl sm:rounded-lg shadow-[var(--shadow-sheet)] flex flex-col max-h-[92dvh] overflow-hidden ${picking && !missing ? 'min-h-[min(560px,80dvh)]' : ''}`}
            >
                {/* Header: what this is, which menu */}
                {/* The name gets the full width under the buttons, so long Thai names wrap between words */}
                <div className={`px-4 pt-3 pb-3 grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 border-b ${ui.RULE}`}>
                    <p className={`text-sm leading-6 ${ui.NEUTRAL} min-w-0`}>ตัดสต๊อกตามสูตร ไม่ผ่านบิล</p>
                    <h2 id="menu-usage-title" className={`row-start-2 col-span-2 text-xl leading-8 font-semibold ${ui.INK} break-words`}>
                        {missing ? (menu?.name || 'เทสช็อต') : picking ? 'เลือกเมนู' : (menu?.name || 'เลือกเมนู')}
                    </h2>
                    <div className="row-start-1 col-start-2 flex gap-2">
                        {!missing && !picking && menus.status === 'ready' && (
                            <button type="button" onClick={() => setPicking(true)} className={ROW_BTN}>เปลี่ยนเมนู</button>
                        )}
                        {!missing && picking && menu && (
                            <button type="button" onClick={() => { setPicking(false); setQuery(''); }} className={ROW_BTN}>กลับ</button>
                        )}
                        <button type="button" onClick={onClose} className={ROW_BTN}>ปิด</button>
                    </div>
                </div>

                <div className="px-4 py-4 flex-1 overflow-y-auto">
                    {missing ? (
                        <p className={`text-base leading-7 ${ui.MUTED}`}>ยังใช้ไม่ได้ ระบบนี้ยังไม่ได้เปิดใช้</p>
                    ) : (
                        <AnimatePresence mode="wait" initial={false}>
                            {picking ? (
                                <motion.div key="pick" {...ui.panelMotion(reduceMotion)} className="space-y-3">
                                    <input
                                        type="search"
                                        value={query}
                                        onChange={(e) => setQuery(e.target.value)}
                                        placeholder="ค้นหาเมนู"
                                        aria-label="ค้นหาเมนู"
                                        className={`${ui.input} h-12`}
                                    />
                                    {menus.status === 'loading' ? (
                                        <p className={`text-base leading-6 ${ui.NEUTRAL}`}>กำลังโหลดเมนู…</p>
                                    ) : menus.status === 'error' ? (
                                        <p className={`text-base leading-6 text-[var(--error-red)]`}>โหลดเมนูไม่สำเร็จ ปิดแล้วเปิดใหม่อีกครั้ง</p>
                                    ) : shownMenus.length === 0 ? (
                                        <p className={`text-base leading-6 ${ui.NEUTRAL}`}>{query ? 'ไม่พบเมนูที่ค้นหา' : 'ยังไม่มีเมนูที่มีสูตร'}</p>
                                    ) : (
                                        <ul className={`rounded-md border ${ui.RULE} divide-y divide-[var(--color-paper-3)]`} aria-label="เมนูที่มีสูตร">
                                            {shownMenus.map(m => (
                                                <li key={m.id}>
                                                    <button
                                                        type="button"
                                                        onClick={() => choose(m)}
                                                        aria-current={menu?.id === m.id ? 'true' : undefined}
                                                        className={`w-full min-h-[56px] px-3 py-2 grid grid-cols-[1fr_auto] items-center gap-x-3 text-left cursor-pointer transition-colors hover:bg-[var(--color-paper-2)] focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)] ${menu?.id === m.id ? ui.PAPER2 : ''}`}
                                                    >
                                                        <span className="min-w-0">
                                                            <span className={`block text-base leading-6 ${ui.INK} ${menu?.id === m.id ? 'font-semibold' : ''} break-words`}>{m.name}</span>
                                                            {m.category && <span className={`block text-sm leading-6 ${ui.NEUTRAL} break-words`}>{m.category}</span>}
                                                        </span>
                                                        {m.is_available === false && (
                                                            <span className={`text-sm leading-6 ${ui.MUTED} px-2 rounded border ${ui.RULE} whitespace-nowrap`}>ปิดขาย</span>
                                                        )}
                                                    </button>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </motion.div>
                            ) : (
                                <motion.div key="record" {...ui.panelMotion(reduceMotion)} className="space-y-5">
                                    {/* Today: so a second barista does not record the same shots again */}
                                    <section aria-label="วันนี้" className="space-y-1">
                                        <p className={`text-base leading-6 font-semibold ${headline ? ui.INK : ui.NEUTRAL}`}>
                                            {today.status === 'loading' ? 'กำลังโหลดของวันนี้…' : headline || 'วันนี้ยังไม่มีบันทึก'}
                                        </p>
                                        {todayEntries.length > 0 && (
                                            <ul className="space-y-0.5">
                                                {todayEntries.slice(0, 5).map(e => (
                                                    <li key={e.ref_id} className={`text-base leading-6 ${ui.MUTED} grid grid-cols-[auto_1fr] gap-x-3`}>
                                                        <span className={`font-mono tabular-nums ${ui.NEUTRAL}`}>{shopTimeOf(e.created_at)}</span>
                                                        <span className="min-w-0 break-words">
                                                            <span className={`font-mono tabular-nums ${ui.INK}`}>{formatQty(e.quantity)}</span> {unitWord}
                                                            {' · '}{e.performed_by || 'พนักงาน'}
                                                            {e.reason === 'staff_meal' && ` · ${reasonLabel(e.reason)}`}
                                                        </span>
                                                    </li>
                                                ))}
                                                {todayEntries.length > 5 && (
                                                    <li className={`text-sm leading-6 ${ui.NEUTRAL}`}>และอีก {todayEntries.length - 5} รายการก่อนหน้า</li>
                                                )}
                                            </ul>
                                        )}
                                    </section>

                                    {/* Quantity */}
                                    <div>
                                        <label htmlFor="menu-usage-qty" className={ui.label}>จำนวน ({unitWord})</label>
                                        <div className="flex gap-2">
                                            <button type="button" onClick={() => setQty(v => stepQty(v, -1))} disabled={!q || q <= 1} className={BIG_STEP} aria-label="ลด 1">−</button>
                                            <input
                                                id="menu-usage-qty"
                                                type="number"
                                                inputMode="decimal"
                                                min="1"
                                                max="100"
                                                value={qty}
                                                onChange={(e) => setQty(e.target.value)}
                                                className={`flex-1 min-w-0 h-14 rounded-md border ${ui.RULE} ${ui.PAPER} text-center text-3xl font-mono tabular-nums ${ui.INK} outline-none transition-colors focus:border-[var(--color-ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)]`}
                                            />
                                            <button type="button" onClick={() => setQty(v => stepQty(v, 1))} disabled={q >= 100} className={BIG_STEP} aria-label="เพิ่ม 1">+</button>
                                        </div>
                                    </div>

                                    {/* Why */}
                                    <div>
                                        <span className={ui.label}>เหตุผล</span>
                                        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="เหตุผล">
                                            {MENU_USAGE_REASONS.map(r => (
                                                <button key={r.key} type="button" role="radio" aria-checked={reason === r.key}
                                                    onClick={() => setReason(r.key)}
                                                    className={`${ui.chip(reason === r.key)} min-h-[48px] px-2 text-base leading-6`}>
                                                    {r.label}
                                                </button>
                                            ))}
                                        </div>
                                    </div>

                                    {/* What comes off stock (same look as a production's deduction list) */}
                                    {preview.status === 'refused' ? (
                                        <p className={`rounded-md border ${ui.RULE} px-3 py-2 text-base leading-6 font-semibold ${ui.INK}`}>{refusalText(preview.code)}</p>
                                    ) : preview.status === 'error' ? (
                                        <p className={`text-base leading-6 text-[var(--error-red)]`}>คำนวณวัตถุดิบไม่สำเร็จ ลองเปลี่ยนจำนวนหรือเปิดใหม่</p>
                                    ) : preview.lines.length > 0 ? (
                                        <div className={`rounded-md border ${ui.RULE} transition-opacity duration-150 ${preview.status === 'loading' ? 'opacity-60' : ''}`} aria-busy={preview.status === 'loading'}>
                                            <p className={`px-3 py-2 text-base leading-6 font-semibold ${ui.INK}`}>
                                                ตัดวัตถุดิบตามสูตร <span className="font-mono tabular-nums">{q ? formatQty(q) : ''}</span> {unitWord}
                                            </p>
                                            <ul className={`border-t ${ui.RULE} divide-y divide-[var(--color-paper-3)]`}>
                                                {preview.lines.map(l => (
                                                    <li key={l.stock_item_id} className="px-3 py-2 grid grid-cols-[1fr_auto] gap-x-3 items-baseline text-base leading-6">
                                                        <span className={`${ui.INK} min-w-0 break-words`}>{l.name}</span>
                                                        <span className={`${ui.MUTED} font-mono tabular-nums whitespace-nowrap`}>-{fmtIng(l)}</span>
                                                    </li>
                                                ))}
                                            </ul>
                                        </div>
                                    ) : menu && q ? (
                                        <p className={`text-base leading-6 ${ui.NEUTRAL}`}>กำลังคำนวณวัตถุดิบ…</p>
                                    ) : null}
                                </motion.div>
                            )}
                        </AnimatePresence>
                    )}
                </div>

                {/* Footer: the sheet's one primary action */}
                {!missing && !picking && (
                    <div className={`px-4 pt-3 border-t ${ui.RULE} pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-2`}>
                        {done && (
                            <p role="status" className={`text-base leading-6 font-semibold ${ui.INK}`}>
                                {successLine(done, menu)} <span className={`font-normal ${ui.MUTED}`}>ตัดสต๊อกแล้ว</span>
                            </p>
                        )}
                        {error && <p role="alert" className="text-base leading-6 text-[var(--error-red)]">{error}</p>}
                        <button type="button" onClick={save} disabled={!done && !canConfirm} className={ui.primaryBtn}>
                            {primaryText}
                        </button>
                    </div>
                )}
            </motion.div>
        </motion.div>
    );
}
