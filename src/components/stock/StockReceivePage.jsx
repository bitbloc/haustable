/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 · macrostructure: Receiving sheet · theme: Thai Modern OKLCH */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { supabase } from '../../lib/supabaseClient';
import { logStaffActivity } from '../../utils/auditLogger';
import { displayUnit, addDays, shopDayOf, normalizeStockAdds, shopTimeOf, qtyInWords, ADD_REASONS, SHOP_DAY_CUTOFF_HOUR } from '../../utils/stockCount';
import { isStockedPrep } from '../../utils/recipeGraph';
import { packCapacity } from '../../utils/stockUtils';
import { buildBarcodeIndex, resolveScan, createScanGate, normalizeBarcode } from '../../utils/stockBarcode';
import { linkBarcodeToItem } from '../../utils/stockBarcodeLink';
import { validateReceiveLines, priceChange, expenseProblem, countUnitCost } from '../../utils/stockReceiving';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { EASE } from './stockUi';
import ScanStrip from './ScanStrip';
import BarcodeLinkSheet from './BarcodeLinkSheet';
import BillMatchSheet from './BillMatchSheet';
import { rowsToReceiveLines, aliasPayload, vendorLabel } from '../../utils/stockBillMatch';

const DRAFT_KEY = 'stock_receive_draft_v1';
const newRef = () => (globalThis.crypto?.randomUUID?.() || `r_${Date.now()}_${Math.random().toString(36).slice(2)}`);
let keySeq = 0;
const nextKey = () => `l${Date.now()}_${++keySeq}`;

const readDraft = () => {
    try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch { return null; }
};
const writeDraft = (draft) => {
    try {
        if (draft.lines.length || draft.vendor) localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
        else localStorage.removeItem(DRAFT_KEY);
    } catch { /* storage unavailable */ }
};

const baht = (n) => `฿${Number(n || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const qty = (n) => Number(Number(n || 0).toFixed(3)).toLocaleString('th-TH', { maximumFractionDigits: 3 });

const INK = 'text-[var(--color-ink)]';
const MUTED = 'text-[var(--color-muted)]';
const NEUTRAL = 'text-[var(--color-neutral)]';
const RULE = 'border-[var(--color-rule)]';
const ACCENT = 'text-[var(--brand-plum)]';
const segBtn = (active) => `relative h-9 px-3 rounded text-sm whitespace-nowrap transition-colors cursor-pointer ${active ? 'text-[var(--color-ink)] font-semibold' : `${NEUTRAL} hover:text-[var(--color-ink)]`}`;
const segPill = 'absolute inset-0 rounded bg-[var(--color-paper)] shadow-[0_1px_2px_oklch(21.78%_0_0/0.12)]';

/**
 * Goods in: what arrived, how many, what the bill says. One save adds the stock,
 * updates cost prices and creates (or links) the expense, so the bill is keyed once.
 */
export default function StockReceivePage() {
    const navigate = useNavigate();
    const reduceMotion = useReducedMotion();
    const fade = reduceMotion
        ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
        : { initial: { opacity: 0, y: -6 }, animate: { opacity: 1, y: 0, transition: { duration: 0.18, ease: EASE } }, exit: { opacity: 0, transition: { duration: 0.1 } } };
    const pill = reduceMotion ? { duration: 0 } : { duration: 0.22, ease: EASE };
    const saved = useMemo(() => readDraft(), []);
    const [items, setItems] = useState([]);
    // Bases made in the shop are produced ("ผลิต" on the stock page), never bought: kept only to
    // say so when one of their labels is scanned here
    const [bases, setBases] = useState([]);
    const [addsToday, setAddsToday] = useState({});
    const [extraBarcodes, setExtraBarcodes] = useState([]);
    const [loading, setLoading] = useState(true);
    const [user, setUser] = useState(null);
    const [vendor, setVendor] = useState(saved?.vendor || '');
    const [note, setNote] = useState(saved?.note || '');
    const [lines, setLines] = useState(saved?.lines || []);
    const [expenseMode, setExpenseMode] = useState(saved?.expenseMode || 'new');
    const [payment, setPayment] = useState(saved?.payment || 'CASH');
    const [vatIncluded, setVatIncluded] = useState(saved?.vatIncluded ?? false);
    const [linkedExpenseId, setLinkedExpenseId] = useState(saved?.linkedExpenseId || null);
    // Bill read with "อ่านจากบิล": the confirmed lines, remembered once receive_stock succeeds
    const [billMemo, setBillMemo] = useState(saved?.billMemo || null);
    const [billOpen, setBillOpen] = useState(false);
    const [recentExpenses, setRecentExpenses] = useState([]);
    const [search, setSearch] = useState('');
    const [errors, setErrors] = useState({});
    const [saving, setSaving] = useState(false);
    const [result, setResult] = useState(null);
    const [clientRef, setClientRef] = useState(() => saved?.clientRef || newRef());
    // scanning
    const [scanning, setScanning] = useState(false);
    const [scanStatus, setScanStatus] = useState('');
    const [unknownCode, setUnknownCode] = useState(null);
    const [linking, setLinking] = useState(false);
    const gateRef = useRef(createScanGate(1200));
    const unknownRef = useRef(null);
    useEffect(() => { unknownRef.current = unknownCode; }, [unknownCode]);

    useEffect(() => {
        supabase.auth.getUser().then(({ data }) => setUser(data?.user || null));
        const since = addDays(shopDayOf(new Date()), -14);
        Promise.all([
            supabase.from('stock_items').select('*').order('name'),
            supabase.from('stock_item_barcodes').select('barcode, stock_item_id, units_per_scan'),
            supabase.from('store_expenses').select('id, expense_date, title, vendor_name, amount, category, receipt_image_url')
                .gte('expense_date', since).order('expense_date', { ascending: false }).limit(40)
        ]).then(([it, bc, ex]) => {
            if (it.error) throw it.error;
            const all = it.data || [];
            const raw = all.filter(i => (i.item_type ?? 'raw') === 'raw');
            const made = all.filter(isStockedPrep);
            setItems(raw);
            setBases(made);
            setExtraBarcodes(bc.error ? [] : (bc.data || []));
            setRecentExpenses(ex.error ? [] : (ex.data || []));
            // A draft saved before bases left this page may still hold one
            const madeIds = new Set(made.map(i => i.id));
            setLines(prev => {
                const kept = prev.filter(l => !madeIds.has(l.stockItemId));
                if (kept.length !== prev.length) toast.info('เอาเบสออกจากร่างแล้ว เบสบันทึกที่ปุ่ม "ผลิต" ในหน้าคลัง');
                return kept.length !== prev.length ? kept : prev;
            });
        }).catch(err => {
            console.error(err);
            toast.error('โหลดรายการสต๊อกไม่สำเร็จ');
        }).finally(() => setLoading(false));
    }, []);

    const lineIds = useMemo(() => [...new Set(lines.map(l => l.stockItemId))].sort().join(','), [lines]);
    useEffect(() => {
        if (!lineIds) return;
        let cancelled = false;
        const startIso = new Date(`${shopDayOf(new Date())}T${String(SHOP_DAY_CUTOFF_HOUR).padStart(2, '0')}:00:00+07:00`).toISOString();
        supabase.from('stock_transactions')
            .select('stock_item_id, quantity_change, created_at, performed_by, reason')
            .in('stock_item_id', lineIds.split(','))
            .in('reason', ADD_REASONS)
            .gt('quantity_change', 0)
            .gte('created_at', startIso)
            .order('created_at', { ascending: false })
            .limit(200)
            .then(({ data, error }) => {
                if (cancelled || error) return;
                const byItem = {};
                for (const r of data || []) (byItem[r.stock_item_id] ||= []).push(r);
                setAddsToday(Object.fromEntries(Object.entries(byItem).map(([id, rows]) => [id, normalizeStockAdds(rows)])));
            });
        return () => { cancelled = true; };
    }, [lineIds, result]);

    useEffect(() => {
        if (!result) writeDraft({ vendor, note, lines, expenseMode, payment, vatIncluded, clientRef, linkedExpenseId, billMemo });
    }, [vendor, note, lines, expenseMode, payment, vatIncluded, clientRef, linkedExpenseId, billMemo, result]);

    const itemsById = useMemo(() => new Map(items.map(i => [i.id, i])), [items]);
    const basesById = useMemo(() => new Map(bases.map(i => [i.id, i])), [bases]);
    const barcodeIndex = useMemo(() => buildBarcodeIndex([...items, ...bases], extraBarcodes), [items, bases, extraBarcodes]);
    const check = useMemo(() => validateReceiveLines(lines), [lines]);
    const problem = expenseProblem(expenseMode, check, linkedExpenseId);

    // One search for the list below and for changing a bill line's item
    const searchItems = useCallback((text) => {
        const q = String(text || '').trim().toLowerCase();
        if (!q) return [];
        return items.filter(i => i.name.toLowerCase().includes(q)).slice(0, 8);
    }, [items]);
    const matches = useMemo(() => searchItems(search), [searchItems, search]);
    const baseMatches = useMemo(() => {
        const q = search.trim().toLowerCase();
        if (!q) return [];
        return bases.filter(i => i.name.toLowerCase().includes(q)).slice(0, 3).map(i => i.name);
    }, [bases, search]);

    const updateLine = (key, patch) => {
        setLines(prev => prev.map(l => (l.key === key ? { ...l, ...patch } : l)));
        setErrors(prev => { if (!prev[key]) return prev; const n = { ...prev }; delete n[key]; return n; });
    };

    const addItem = useCallback((itemId, amount = 1, fromScan = false) => {
        setLines(prev => {
            const existing = prev.find(l => l.stockItemId === itemId);
            if (existing && fromScan) {
                const n = (Number(existing.quantity) || 0) + amount;
                return prev.map(l => (l === existing ? { ...l, quantity: String(Math.round(n * 10000) / 10000) } : l));
            }
            if (existing) return prev;
            return [{ key: nextKey(), stockItemId: itemId, quantity: String(amount), lineTotal: '', updateCost: true }, ...prev];
        });
    }, []);

    const handleScan = useCallback((text) => {
        const code = String(text || '').trim();
        const fresh = code && gateRef.current.accept(normalizeBarcode(code) || code);
        if (!fresh || unknownRef.current) return;
        const hit = resolveScan(barcodeIndex, code, new Set([...itemsById.keys(), ...basesById.keys()]));
        if (hit.itemId && basesById.has(hit.itemId)) {
            setScanStatus(`${basesById.get(hit.itemId).name} เป็นเบสที่ทำในร้าน บันทึกที่ปุ่ม "ผลิต" ในหน้าคลัง`);
        } else if (hit.itemId) {
            addItem(hit.itemId, hit.perScan, true);
            setScanStatus(`+${hit.perScan} ${itemsById.get(hit.itemId)?.name || ''}`);
            try { navigator.vibrate?.(35); } catch { /* iPhone */ }
        } else {
            setScanStatus(hit.isLabel ? 'ป้ายนี้เป็นของรายการที่รับเข้าไม่ได้' : `ยังไม่รู้จัก ${hit.code}`);
            if (!hit.isLabel) setUnknownCode(hit.code);
        }
    }, [barcodeIndex, itemsById, basesById, addItem]);

    const performedBy = user?.user_metadata?.full_name || user?.email || 'Staff';

    // Confirmed bill rows join the sheet as ordinary lines: validation, cost preview, expense and
    // receive_stock stay as they are. Lines from an earlier bill read are replaced, not added twice.
    const applyBill = ({ rows, bill, expense }) => {
        const fromBill = rowsToReceiveLines(rows, nextKey);
        const replaced = lines.some(l => l.fromBill);
        setLines(prev => [...fromBill, ...prev.filter(l => !l.fromBill)]);
        setBillMemo({
            vendor: bill.vendor_for_aliases || bill.vendor || '',
            rows: rows.filter(r => r.confirmed).map(r => ({
                code: r.code, bill_name: r.bill_name, kind: r.kind, stock_item_id: r.stock_item_id, factor: r.factor, confirmed: true,
            })),
        });
        if (!vendor.trim() && (bill.vendor || expense?.vendor_name)) setVendor(vendorLabel(bill.vendor || expense.vendor_name));
        if (expense?.id) { setExpenseMode('link'); setLinkedExpenseId(expense.id); }
        setBillOpen(false);
        toast.success(`เพิ่มจากบิล ${fromBill.length} รายการ${replaced ? ' แทนรายการจากบิลก่อนหน้า' : ''}`);
    };

    // Never blocks or undoes the receipt: a failure here only means the lines are not remembered
    const rememberBill = async (memo, keptIds) => {
        const p_lines = aliasPayload(memo?.rows || [], keptIds);
        if (!p_lines.length) return;
        const { error } = await supabase.rpc('save_stock_bill_aliases', { p_vendor: memo.vendor || '', p_lines });
        if (error) console.warn('[receive] bill lines not remembered:', error.message);
    };

    const linkUnknown = async (item, perScan) => {
        if (!unknownCode || linking) return;
        setLinking(true);
        const res = await linkBarcodeToItem({ item, code: unknownCode, perScan, performedBy });
        setLinking(false);
        if (!res.ok) { toast.error(res.message); return; }
        if (res.kind === 'main') setItems(prev => prev.map(i => i.id === item.id ? { ...i, barcode: unknownCode } : i));
        else setExtraBarcodes(prev => [...prev, res.row]);
        setUnknownCode(null);
        addItem(item.id, perScan, true);
        toast.success(`ผูกบาร์โค้ดกับ ${item.name} แล้ว`);
    };

    const handleSave = async () => {
        if (saving) return;
        setErrors(check.errors);
        if (Object.keys(check.errors).length) { toast.error('ยังมีรายการที่ต้องแก้'); return; }
        if (!check.lines.length) { toast.error('ยังไม่มีรายการรับเข้า'); return; }
        if (problem) { toast.error(problem); return; }
        setSaving(true);
        try {
            const { data, error } = await supabase.rpc('receive_stock', {
                p_lines: check.lines,
                p_vendor: vendor.trim() || null,
                p_expense: expenseMode === 'link'
                    ? { mode: 'link', expense_id: linkedExpenseId }
                    : expenseMode === 'new'
                        ? { mode: 'new', payment_method: payment, vat_included: vatIncluded, doc_type: vatIncluded ? 'tax_invoice' : 'cash_bill' }
                        : { mode: 'none' },
                p_performed_by: performedBy,
                p_note: note.trim() || null,
                p_client_ref: clientRef
            });
            if (error) throw error;
            logStaffActivity('stock', 'stock_receive', {
                staffName: performedBy,
                amount: Number(data?.total) || 0,
                reason: `รับของเข้า ${data?.line_count} รายการ${vendor ? ` จาก ${vendor}` : ''}${data?.total ? ` ${baht(data.total)}` : ''}`,
                metadata: { module: 'stock', receipt_id: data?.receipt_id, expense_id: data?.expense_id }
            });
            setResult(data);
            if (billMemo && !data?.duplicate) rememberBill(billMemo, new Set(check.lines.map(l => l.stock_item_id)));
            try { localStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
            toast.success(data?.duplicate ? 'บิลนี้บันทึกไปแล้ว' : `รับเข้า ${data?.line_count} รายการแล้ว`);
        } catch (err) {
            console.error(err);
            const missing = err?.code === 'PGRST202' || /could not find the function/i.test(err?.message || '');
            toast.error(missing ? 'ฐานข้อมูลยังไม่มีระบบรับของเข้า กรุณาติดตั้ง migration ก่อน' : 'บันทึกไม่สำเร็จ: ' + (err?.message || ''));
        } finally {
            setSaving(false);
        }
    };

    const startNext = () => {
        setResult(null);
        setLines([]);
        setNote('');
        setLinkedExpenseId(null);
        setBillMemo(null);
        setClientRef(newRef());
        gateRef.current.reset();
    };

    return (
        <div className={`min-h-screen bg-[var(--color-paper)] ${INK} font-sans pb-28`}>
            <header className={`sticky top-0 z-20 bg-[var(--color-paper)] border-b ${RULE}`}>
                <div className={`max-w-3xl mx-auto grid grid-cols-[auto_1fr] divide-x divide-[var(--color-rule)] border-x ${RULE}`}>
                    <button type="button" onClick={() => navigate('/staff/stock')}
                        className={`px-4 font-bold text-[14px] ${MUTED} hover:bg-[var(--color-paper-2)] cursor-pointer`}>
                        กลับ
                    </button>
                    <div className="px-4 py-2.5">
                        <h1 className="font-semibold text-xl leading-7">รับของเข้า</h1>
                        <p className={`text-[12px] leading-5 ${MUTED}`}>บันทึกครั้งเดียว ได้ทั้งสต๊อก ราคาทุนล่าสุด และค่าใช้จ่าย</p>
                    </div>
                </div>
            </header>

            <main className={`max-w-3xl mx-auto border-x ${RULE} bg-[var(--color-paper)] min-h-[60vh]`}>
                {result ? (
                    <motion.section {...fade} className="p-4 space-y-4" aria-labelledby="receive-result">
                        <div>
                            <h2 id="receive-result" className="font-bold text-base leading-7">
                                รับเข้าแล้ว {result.line_count} รายการ{result.total ? ` · ${baht(result.total)}` : ''}
                            </h2>
                            <p className={`text-[14px] leading-6 ${MUTED}`}>
                                {result.duplicate
                                    ? 'บิลนี้ถูกบันทึกไปแล้วก่อนหน้า ไม่ได้รับเข้าซ้ำ'
                                    : result.expense_id
                                        ? (expenseMode === 'link' ? 'ผูกกับค่าใช้จ่ายที่บันทึกไว้แล้ว' : 'สร้างค่าใช้จ่ายวัตถุดิบในหน้าบัญชีแล้ว')
                                        : 'ไม่ได้บันทึกค่าใช้จ่าย'}
                            </p>
                        </div>
                        {Array.isArray(result.lines) && (
                            <ol className={`border ${RULE} divide-y divide-[var(--color-paper-3)]`}>
                                {result.lines.map(l => (
                                    <li key={l.stock_item_id} className="grid grid-cols-[1fr_auto] gap-x-3 px-3 py-2">
                                        <span className="font-bold text-[14px] leading-6 min-w-0 break-words">{l.name}</span>
                                        <span className="tabular-nums text-[14px] tabular-nums text-right">+{qty(l.quantity)} {displayUnit(l.unit)}</span>
                                        <span className={`text-[12px] leading-5 ${NEUTRAL}`}>
                                            {l.new_cost_price !== null && l.new_cost_price !== undefined
                                                ? `ราคาทุนอัปเดตเป็น ฿${Number(l.unit_cost).toFixed(2)}/${displayUnit(l.unit)}`
                                                : 'ราคาทุนเดิม'}
                                        </span>
                                        <span className={`tabular-nums text-[12px] tabular-nums text-right ${NEUTRAL}`}>เหลือ {qty(l.balance_after)}</span>
                                    </li>
                                ))}
                            </ol>
                        )}
                        <div className={`grid grid-cols-2 border ${RULE} divide-x divide-[var(--color-rule)]`}>
                            <button type="button" onClick={startNext} className="py-3 font-bold text-[14px] hover:bg-[var(--color-paper-2)] cursor-pointer">รับบิลถัดไป</button>
                            <button type="button" onClick={() => navigate('/staff/stock')}
                                className="py-3 font-bold text-[14px] bg-[var(--color-ink)] text-[var(--color-paper)] hover:bg-[var(--color-ink)] cursor-pointer">กลับหน้าคลัง</button>
                        </div>
                    </motion.section>
                ) : (
                    <>
                        {/* Read from a bill */}
                        <section className={`p-3 border-b ${RULE} flex items-center gap-3`} aria-label="อ่านจากบิล">
                            <p className={`flex-1 min-w-0 text-[14px] leading-[1.5] ${MUTED}`}>
                                มีบิล Makro หรือบิลร้านค้า ให้ระบบอ่านรายการแล้วจับคู่กับวัตถุดิบ ตรวจแล้วค่อยเพิ่ม
                            </p>
                            <button type="button" onClick={() => setBillOpen(true)} disabled={loading}
                                className="h-12 px-5 shrink-0 rounded-md bg-[var(--brand-plum)] text-[var(--cream)] font-semibold text-base transition-colors duration-150 hover:bg-[var(--brand-plum-2)] disabled:opacity-40 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-plum)]">
                                อ่านจากบิล
                            </button>
                        </section>

                        {/* Bill */}
                        <section className={`p-3 border-b ${RULE} bg-[var(--color-paper)] grid gap-2 sm:grid-cols-2`} aria-label="ข้อมูลบิล">
                            <label className="block">
                                <span className={`block text-[12px] leading-5 ${MUTED} mb-1`}>ร้าน / ผู้ขาย</span>
                                <input type="text" value={vendor} onChange={e => setVendor(e.target.value)} list="receive-vendors" placeholder="เช่น Makro, ตลาด"
                                    className={`w-full h-11 px-3 rounded-md border ${RULE} bg-[var(--color-paper)] text-base outline-none transition-colors focus:border-[var(--color-ink)]`} />
                                <datalist id="receive-vendors">
                                    {[...new Set(['Makro', 'Siam Makro', 'ตลาด', ...recentExpenses.map(e => e.vendor_name).filter(Boolean)])].map(v => <option key={v} value={v} />)}
                                </datalist>
                            </label>
                            <label className="block">
                                <span className={`block text-[12px] leading-5 ${MUTED} mb-1`}>โน้ต (ไม่บังคับ)</span>
                                <input type="text" value={note} onChange={e => setNote(e.target.value)} maxLength={200} placeholder="เลขที่บิล หรือหมายเหตุ"
                                    className={`w-full h-11 px-3 rounded-md border ${RULE} bg-[var(--color-paper)] text-base outline-none transition-colors focus:border-[var(--color-ink)]`} />
                            </label>
                        </section>

                        {/* Add items */}
                        <section className={`p-3 border-b ${RULE} space-y-2`} aria-label="เพิ่มรายการ">
                            <div className="flex gap-2">
                                <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="ค้นหาวัตถุดิบที่รับเข้า..."
                                    aria-label="ค้นหาวัตถุดิบ" className={`flex-1 min-w-0 h-11 px-3 rounded-md border ${RULE} bg-[var(--color-paper)] text-base outline-none transition-colors focus:border-[var(--color-ink)]`} />
                                <button type="button" onClick={() => { setScanning(s => !s); gateRef.current.reset(); }} aria-pressed={scanning}
                                    className={`h-11 px-4 shrink-0 rounded-md border text-sm font-semibold transition-colors cursor-pointer ${scanning ? 'border-[var(--color-ink)] bg-[var(--color-ink)] text-[var(--color-paper)]' : `${RULE} bg-[var(--color-paper)] hover:border-[var(--color-ink)]`}`}>
                                    {scanning ? 'กำลังสแกน' : 'สแกน'}
                                </button>
                            </div>
                            <AnimatePresence initial={false}>
                            {matches.length > 0 && (
                                <motion.ul key="matches" {...fade} className={`rounded-md overflow-hidden border ${RULE} divide-y divide-[var(--color-paper-3)]`}>
                                    {matches.map(i => (
                                        <li key={i.id}>
                                            <button type="button" onClick={() => { addItem(i.id, 1); setSearch(''); }}
                                                className="w-full text-left px-3 py-2 grid grid-cols-[1fr_auto] gap-3 items-baseline hover:bg-[var(--color-paper-2)] cursor-pointer">
                                                <span className="font-bold text-[14px] leading-6 break-words min-w-0">{i.name}</span>
                                                <span className={`text-[12px] ${NEUTRAL}`}>{displayUnit(i.unit)}</span>
                                            </button>
                                        </li>
                                    ))}
                                </motion.ul>
                            )}
                            </AnimatePresence>
                            {baseMatches.length > 0 && (
                                <p className={`text-[14px] leading-6 ${MUTED}`}>
                                    {baseMatches.join(', ')} เป็นเบสที่ทำในร้าน ไม่ต้องรับเข้า บันทึกที่ปุ่ม "ผลิต" ในหน้าคลัง
                                </p>
                            )}
                            {search.trim() && matches.length === 0 && baseMatches.length === 0 && !loading && <p className={`text-[14px] ${NEUTRAL}`}>ไม่พบวัตถุดิบชื่อนี้</p>}
                        </section>

                        {scanning && (
                            <ScanStrip onCode={handleScan} onClose={() => setScanning(false)} status={scanStatus || 'สแกนของที่รับเข้า สแกน 1 ครั้ง = รับเพิ่ม 1'} />
                        )}

                        {/* Lines */}
                        {loading ? (
                            <p className={`p-6 text-[14px] ${NEUTRAL}`}>กำลังโหลด...</p>
                        ) : lines.length === 0 ? (
                            <p className={`p-6 text-[14px] leading-6 ${MUTED}`}>ค้นหาหรือสแกนของที่รับเข้า ใส่จำนวนตามหน่วยนับในคลัง และราคารวมตามบิล</p>
                        ) : (
                            <ul className="divide-y divide-[var(--color-paper-3)]" aria-label="รายการรับเข้า">
                                <AnimatePresence initial={false}>
                                {lines.map(l => {
                                    const item = itemsById.get(l.stockItemId);
                                    const change = item ? priceChange(item, l.quantity, l.lineTotal) : null;
                                    const err = errors[l.key];
                                    const u = displayUnit(item?.unit);
                                    return (
                                        <motion.li key={l.key} layout={!reduceMotion} {...fade} className={`px-3 py-3 space-y-2 ${err ? 'bg-[var(--color-paper)]' : ''}`}>
                                            <div className="grid grid-cols-[1fr_auto] gap-3 items-baseline">
                                                <span className="font-bold text-base leading-6 break-words min-w-0">
                                                    {item?.name || 'ไม่พบวัตถุดิบ'}
                                                    {l.billText && <span className={`block font-normal text-[12px] leading-5 ${NEUTRAL}`}>จากบิล: {l.billText}</span>}
                                                </span>
                                                <button type="button" onClick={() => setLines(prev => prev.filter(x => x.key !== l.key))}
                                                    className={`text-[12px] font-bold ${NEUTRAL} hover:text-[var(--error-red)] cursor-pointer`}>ลบ</button>
                                            </div>
                                            <div className="grid grid-cols-2 gap-2">
                                                <label className={`flex items-center h-11 rounded-md border ${RULE} bg-[var(--color-paper)] transition-colors focus-within:border-[var(--color-ink)]`}>
                                                    <input type="text" inputMode="decimal" value={l.quantity} onChange={e => updateLine(l.key, { quantity: e.target.value })}
                                                        aria-label={`จำนวน ${item?.name || ''}`} placeholder="0"
                                                        className="w-full min-w-0 p-2 bg-transparent tabular-nums font-bold text-base text-right outline-none" />
                                                    <span className={`pr-2 text-[12px] shrink-0 ${MUTED}`}>{u}</span>
                                                </label>
                                                <label className={`flex items-center h-11 rounded-md border ${RULE} bg-[var(--color-paper)] transition-colors focus-within:border-[var(--color-ink)]`}>
                                                    <span className={`pl-2 text-[12px] shrink-0 ${MUTED}`}>รวม ฿</span>
                                                    <input type="text" inputMode="decimal" value={l.lineTotal} onChange={e => updateLine(l.key, { lineTotal: e.target.value })}
                                                        aria-label={`ราคารวม ${item?.name || ''}`} placeholder="ตามบิล"
                                                        className="w-full min-w-0 p-2 bg-transparent tabular-nums font-bold text-base text-right outline-none" />
                                                </label>
                                            </div>
                                            {change && (
                                                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                                                    <span className={`text-[12px] leading-5 ${change.big ? `${ACCENT} font-bold` : NEUTRAL}`}>
                                                        ฿{change.unitNow.toFixed(2)}/{u}
                                                        {change.before > 0
                                                            ? ` · เดิม ฿${change.before.toFixed(2)} (${change.pct >= 0 ? '+' : ''}${change.pct.toFixed(0)}%)`
                                                            : ' · ยังไม่มีราคาทุน'}
                                                        {change.big ? ' ตรวจจำนวนกับราคาอีกครั้ง' : ''}
                                                    </span>
                                                    <label className={`flex items-center gap-1.5 text-[12px] leading-5 ${MUTED} cursor-pointer select-none`}>
                                                        <input type="checkbox" checked={l.updateCost !== false} onChange={e => updateLine(l.key, { updateCost: e.target.checked })}
                                                            className="w-4 h-4 accent-[var(--color-ink)]" />
                                                        อัปเดตราคาทุน
                                                    </label>
                                                </div>
                                            )}
                                            {!change && item && countUnitCost(item) > 0 && (
                                                <span className={`block text-[12px] leading-5 ${NEUTRAL}`}>ราคาทุนเดิม ฿{countUnitCost(item).toFixed(2)}/{u}</span>
                                            )}
                                            {item && addsToday[item.id]?.length > 0 && (
                                                <p className={`text-[14px] leading-6 ${MUTED}`}>
                                                    <span className={`font-semibold ${INK}`}>วันนี้รับแล้ว</span>{' '}
                                                    {addsToday[item.id].slice(0, 2).map(a => `${shopTimeOf(a.at)} · ${qtyInWords(item, a.qty, packCapacity(item))} · ${a.by || 'พนักงาน'}`).join(', ')}
                                                    {addsToday[item.id].length > 2 ? ` และอีก ${addsToday[item.id].length - 2} ครั้ง` : ''}
                                                </p>
                                            )}
                                            {err && <p className={`text-[12px] font-bold ${ACCENT}`}>{err}</p>}
                                        </motion.li>
                                    );
                                })}
                                </AnimatePresence>
                            </ul>
                        )}

                        {/* Expense */}
                        <section className={`p-3 border-t ${RULE} bg-[var(--color-paper)] space-y-2`} aria-label="ค่าใช้จ่าย">
                            <span className={`block text-[12px] leading-5 font-bold ${MUTED}`}>ค่าใช้จ่ายของบิลนี้</span>
                            <div className="grid grid-cols-3 p-1 rounded-md bg-[var(--color-paper-2)]" role="radiogroup" aria-label="ค่าใช้จ่าย">
                                {[['new', 'สร้างใหม่'], ['link', 'ผูกที่บันทึกไว้'], ['none', 'ไม่บันทึก']].map(([v, label]) => (
                                    <button key={v} type="button" role="radio" aria-checked={expenseMode === v} onClick={() => setExpenseMode(v)} className={segBtn(expenseMode === v)}>
                                        {expenseMode === v && <motion.span layoutId="receive-expense-pill" className={segPill} transition={pill} />}
                                        <span className="relative">{label}</span>
                                    </button>
                                ))}
                            </div>
                            <AnimatePresence mode="wait" initial={false}>
                            {expenseMode === 'new' && (
                                <motion.div key="new" {...fade} className="flex flex-wrap items-center gap-x-4 gap-y-2">
                                    <div className="inline-grid grid-cols-3 p-1 rounded-md bg-[var(--color-paper-2)]" role="radiogroup" aria-label="วิธีจ่าย">
                                        {[['CASH', 'เงินสด'], ['TRANSFER', 'โอน'], ['CREDIT', 'เครดิต']].map(([v, label]) => (
                                            <button key={v} type="button" role="radio" aria-checked={payment === v} onClick={() => setPayment(v)} className={segBtn(payment === v)}>
                                                {payment === v && <motion.span layoutId="receive-pay-pill" className={segPill} transition={pill} />}
                                                <span className="relative">{label}</span>
                                            </button>
                                        ))}
                                    </div>
                                    <label className={`flex items-center gap-2 text-[14px] leading-5 ${MUTED} cursor-pointer select-none`}>
                                        <input type="checkbox" checked={vatIncluded} onChange={e => setVatIncluded(e.target.checked)} className="w-4 h-4 accent-[var(--color-ink)]" />
                                        ใบกำกับภาษี (รวม VAT 7%)
                                    </label>
                                </motion.div>
                            )}
                            {expenseMode === 'link' && (
                                <motion.div key="link" {...fade}>{recentExpenses.length === 0 ? (
                                    <p className={`text-[14px] leading-6 ${MUTED}`}>ไม่มีค่าใช้จ่ายใน 14 วันที่ผ่านมา</p>
                                ) : (
                                    <ul className={`rounded-md border ${RULE} bg-[var(--color-paper)] divide-y divide-[var(--color-paper-3)] max-h-64 overflow-y-auto`} role="radiogroup" aria-label="ค่าใช้จ่ายที่บันทึกไว้">
                                        {recentExpenses.map(e => (
                                            <li key={e.id}>
                                                <button type="button" role="radio" aria-checked={linkedExpenseId === e.id} onClick={() => setLinkedExpenseId(e.id)}
                                                    className={`w-full text-left px-3 py-2 grid grid-cols-[1fr_auto] gap-x-3 cursor-pointer ${linkedExpenseId === e.id ? 'bg-[var(--color-paper-2)] shadow-[inset_3px_0_0_var(--color-ink)]' : 'hover:bg-[var(--color-paper)]'}`}>
                                                    <span className="font-bold text-[14px] leading-6 break-words min-w-0">{e.vendor_name || e.title}</span>
                                                    <span className="tabular-nums text-[14px] tabular-nums">{baht(e.amount)}</span>
                                                    <span className={`text-[12px] leading-5 break-words ${NEUTRAL}`}>{e.title}</span>
                                                    <span className={`tabular-nums text-[12px] ${NEUTRAL}`}>{e.expense_date}</span>
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                )}</motion.div>
                            )}
                            {expenseMode === 'none' && <motion.p key="none" {...fade} className={`text-[12px] leading-5 ${NEUTRAL}`}>เช่น ของที่ได้ฟรี หรือย้ายมาจากอีกสาขา สต๊อกเพิ่มแต่ไม่มีค่าใช้จ่าย</motion.p>}
                            </AnimatePresence>
                            {problem && lines.length > 0 && <p className={`text-[12px] leading-5 font-bold ${ACCENT}`}>{problem}</p>}
                        </section>
                    </>
                )}
            </main>

            {!result && (
                <footer className={`fixed bottom-0 inset-x-0 z-20 bg-[var(--color-paper)] border-t ${RULE}`}>
                    <div className={`max-w-3xl mx-auto flex items-center gap-3 px-3 py-3 border-x ${RULE}`}>
                        <span className={`flex-1 min-w-0 text-[14px] leading-5 ${MUTED}`}>
                            <span className={`tabular-nums font-bold ${INK}`}>{lines.length}</span> รายการ
                            {check.priced > 0 && <> · <span className={`tabular-nums font-bold ${INK}`}>{baht(check.total)}</span></>}
                            <span className={`block text-[12px] ${NEUTRAL}`}>ร่างเก็บไว้ในเครื่องนี้ กลับมาทำต่อได้</span>
                        </span>
                        <button type="button" onClick={handleSave} disabled={saving || !lines.length || Boolean(problem)}
                            className="h-12 px-6 shrink-0 rounded-md bg-[var(--color-ink)] text-[var(--color-paper)] font-semibold text-base transition-[background-color,opacity,transform] hover:bg-[var(--color-ink)] active:scale-[0.99] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
                            {saving ? 'กำลังบันทึก...' : 'บันทึกรับเข้า'}
                        </button>
                    </div>
                </footer>
            )}

            {billOpen && (
                <BillMatchSheet itemsById={itemsById} searchItems={searchItems} expenses={recentExpenses}
                    vendor={vendor} onApply={applyBill} onClose={() => setBillOpen(false)} />
            )}

            {unknownCode && (
                <BarcodeLinkSheet code={unknownCode} items={items} saving={linking} onLink={linkUnknown} onSkip={() => setUnknownCode(null)} />
            )}
        </div>
    );
}
