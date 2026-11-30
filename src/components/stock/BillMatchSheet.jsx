/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 · macrostructure: Bill review sheet · theme: Thai Modern OKLCH */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, useReducedMotion } from 'framer-motion';
import { supabase } from '../../lib/supabaseClient';
import { displayUnit, qtyInWords } from '../../utils/stockCount';
import { packCapacity } from '../../utils/stockUtils';
import { parseReceiptUrls, compressImageFile, isPdfFile, readFileAsDataUrl, MAX_PDF_BYTES } from '../../utils/receiptImageHelper';
import {
    billTotals, billErrorText, measureFactor, rowReady, startsConfirmed, toStockQty, vendorLabel,
} from '../../utils/stockBillMatch';
import { EASE } from './stockUi';

const MAX_FILES = 6;
const baht = (n) => `฿${Number(n || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const qty = (n) => Number(Number(n || 0).toFixed(4)).toLocaleString('th-TH', { maximumFractionDigits: 4 });

const INK = 'text-[var(--color-ink)]';
const MUTED = 'text-[var(--color-muted)]';
const NEUTRAL = 'text-[var(--color-neutral)]';
const RULE = 'border-[var(--color-rule)]';
const PLUM = 'text-[var(--brand-plum)]';
const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-plum)]';
const outlineBtn = `min-h-12 px-4 rounded-md border ${RULE} bg-[var(--color-paper)] text-base font-semibold ${INK} cursor-pointer transition-colors hover:border-[var(--color-ink)] disabled:opacity-40 disabled:cursor-not-allowed ${FOCUS}`;
const primaryBtn = `min-h-12 px-5 rounded-md bg-[var(--action-primary)] text-[var(--on-action)] text-base font-semibold cursor-pointer transition-[background-color,transform] duration-150 hover:bg-[var(--action-primary-hover)] active:scale-[0.99] motion-reduce:active:scale-100 disabled:bg-[var(--color-paper-3)] disabled:text-[var(--color-neutral)] disabled:cursor-not-allowed ${FOCUS}`;
const plumBtn = `min-h-12 px-5 rounded-md bg-[var(--brand-plum)] text-[var(--cream)] text-base font-semibold cursor-pointer transition-colors duration-150 hover:bg-[var(--brand-plum-2)] disabled:opacity-40 ${FOCUS}`;

const TAGS = {
    remembered: { label: 'จำไว้แล้ว', cls: `${RULE} ${MUTED}` },
    code: { label: 'รหัสตรง', cls: `${RULE} ${MUTED}` },
    manual: { label: 'เลือกเอง', cls: `${RULE} ${MUTED}` },
    review: { label: 'ตรวจก่อน', cls: 'border-[var(--color-plum-border)] bg-[var(--color-plum-pale)] text-[var(--brand-plum)]' },
    skip: { label: 'ไม่ใช่วัตถุดิบ', cls: `${RULE} ${NEUTRAL}` },
};
const tagOf = (r) => {
    if (r.kind === 'not_stock') return r.source === 'suggested' ? TAGS.review : TAGS.skip;
    if (r.source === 'remembered') return TAGS.remembered;
    if (r.source === 'code') return TAGS.code;
    if (r.source === 'manual') return TAGS.manual;
    return TAGS.review;
};

const STAGES = [
    [0, 'กำลังส่งบิลให้ระบบอ่าน'],
    [4000, 'กำลังอ่านรายการและจับคู่กับวัตถุดิบในคลัง'],
    [25000, 'บิลยาว ยังอ่านอยู่ อีกสักครู่'],
];

/** Function error -> { code, status } (Supabase wraps the response in error.context). */
async function readFnError(error) {
    if (error?.name === 'AbortError' || /abort/i.test(error?.message || '')) return { code: 'ABORTED', status: 0 };
    const status = error?.context?.status ?? 0;
    let code = '';
    try {
        const body = await error.context?.json?.();
        code = body?.error || body?.code || '';
    } catch { /* not JSON */ }
    if (!status && /timed? ?out/i.test(error?.message || '')) code = 'TIMEOUT';
    return { code, status };
}

/**
 * Read a bill into review rows, let staff confirm or fix each one, hand the confirmed rows back.
 * onApply({ rows, bill, expense }) - rows carry confirmed / factor as staff left them.
 */
export default function BillMatchSheet({ itemsById, searchItems, expenses, vendor, onApply, onClose }) {
    const reduceMotion = useReducedMotion();
    const [step, setStep] = useState('pick'); // pick | reading | review | error
    const [stage, setStage] = useState(STAGES[0][1]);
    const [error, setError] = useState('');
    const [lastRequest, setLastRequest] = useState(null);
    const [bill, setBill] = useState(null);
    const [expense, setExpense] = useState(null);
    const [rows, setRows] = useState([]);
    const [picking, setPicking] = useState(null); // line_no whose item is being changed
    const [pickSearch, setPickSearch] = useState('');
    const abortRef = useRef(null);
    const timersRef = useRef([]);
    const fileRef = useRef(null);

    const withImages = useMemo(() => (expenses || [])
        .map(e => ({ ...e, pages: parseReceiptUrls(e.receipt_image_url).length }))
        .filter(e => e.pages > 0), [expenses]);

    const clearTimers = () => { timersRef.current.forEach(clearTimeout); timersRef.current = []; };
    useEffect(() => () => { clearTimers(); abortRef.current?.abort(); }, []);
    useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape' && step !== 'reading') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [step, onClose]);

    const read = async (request) => {
        setLastRequest(request);
        setStep('reading');
        setError('');
        setStage(STAGES[0][1]);
        clearTimers();
        timersRef.current = STAGES.slice(1).map(([ms, text]) => setTimeout(() => setStage(text), ms));
        const controller = new AbortController();
        abortRef.current = controller;
        try {
            const { data, error: fnError } = await supabase.functions.invoke('stock-bill-match', {
                body: request.body, signal: controller.signal, timeout: 150000,
            });
            if (controller.signal.aborted) return;
            if (fnError) {
                const { code, status } = await readFnError(fnError);
                if (code === 'ABORTED') return;
                throw Object.assign(new Error(code), { code, status });
            }
            if (!data?.ok || !Array.isArray(data.lines)) throw Object.assign(new Error(data?.error || 'AI_FAILED'), { code: data?.error || 'AI_FAILED' });
            setBill(data.bill || {});
            setExpense(data.expense || request.expense || null);
            setRows(data.lines.map(r => ({ ...r, confirmed: startsConfirmed(r), factorText: String(r.factor ?? 1) })));
            setStep('review');
        } catch (err) {
            if (controller.signal.aborted) return;
            setError(billErrorText(err?.code, err?.status));
            setStep('error');
        } finally {
            clearTimers();
            if (abortRef.current === controller) abortRef.current = null;
        }
    };

    const cancelReading = () => {
        abortRef.current?.abort();
        clearTimers();
        setStep('pick');
    };

    const pickExpense = (e) => read({ body: { expense_id: e.id }, expense: e });

    const onFiles = async (ev) => {
        const list = Array.from(ev.target.files || []).slice(0, MAX_FILES);
        if (ev.target) ev.target.value = '';
        if (!list.length) return;
        const tooBig = list.find(f => isPdfFile(f) && f.size > MAX_PDF_BYTES);
        if (tooBig) { setError(`ไฟล์ PDF ใหญ่เกิน ${MAX_PDF_BYTES / 1024 / 1024} MB`); setStep('error'); return; }
        try {
            const files = [];
            for (const f of list) {
                const dataUrl = isPdfFile(f) ? await readFileAsDataUrl(f, 'application/pdf') : (await compressImageFile(f, 1800, 0.85)).base64;
                const m = String(dataUrl).match(/^data:([^;]+);base64,(.+)$/);
                if (m) files.push({ mime_type: m[1], data: m[2] });
            }
            if (!files.length) throw new Error('BAD_FILE');
            read({ body: { files, vendor: vendor || '' }, expense: null });
        } catch {
            setError(billErrorText('BAD_FILE'));
            setStep('error');
        }
    };

    const update = (lineNo, patch) => setRows(prev => prev.map(r => (r.line_no === lineNo ? { ...r, ...patch } : r)));
    const setFactor = (r, text) => {
        const f = Number(String(text).replace(',', '.'));
        update(r.line_no, { factorText: text, factor: Number.isFinite(f) && f > 0 ? f : 0 });
    };
    const chooseItem = (r, item) => {
        const m = measureFactor(item, r.bill_unit, r.bill_name);
        const factor = item.id === r.stock_item_id ? r.factor : (m?.factor ?? 1);
        update(r.line_no, { kind: 'stock', stock_item_id: item.id, source: 'manual', factor, factorText: String(factor), check: false, confirmed: true });
        setPicking(null);
        setPickSearch('');
    };
    const markNotStock = (r) => {
        update(r.line_no, { kind: 'not_stock', stock_item_id: null, source: 'manual', confirmed: true, check: false });
        setPicking(null);
        setPickSearch('');
    };

    const totals = useMemo(() => billTotals(rows, bill?.total), [rows, bill]);
    const confirmedStock = rows.filter(r => r.confirmed && r.kind === 'stock' && rowReady(r));
    const confirmedCount = rows.filter(r => r.confirmed && rowReady(r)).length;
    const waiting = rows.filter(r => !r.confirmed || !rowReady(r)).length;
    const pickMatches = useMemo(() => searchItems(pickSearch), [searchItems, pickSearch]);

    const panelMotion = reduceMotion
        ? { initial: false }
        : { initial: { opacity: 0, y: 16 }, animate: { opacity: 1, y: 0, transition: { duration: 0.16, ease: EASE } } };

    return createPortal(
        <div className="fixed inset-0 z-[60] bg-[var(--color-veil)] flex items-stretch sm:items-center justify-center sm:p-4">
            <motion.div {...panelMotion} role="dialog" aria-modal="true" aria-labelledby="bill-sheet-title"
                className={`w-full sm:max-w-3xl h-[100dvh] sm:h-[92dvh] flex flex-col bg-[var(--color-paper)] sm:border ${RULE} ${INK} font-sans`}>

                {/* Header */}
                <div className={`shrink-0 grid grid-cols-[1fr_auto] divide-x divide-[var(--color-rule)] border-b ${RULE}`}>
                    <div className="px-4 py-3 min-w-0">
                        <h2 id="bill-sheet-title" className="font-semibold text-xl leading-[1.5]">
                            {step === 'review' ? 'ตรวจรายการจากบิล' : 'อ่านจากบิล'}
                        </h2>
                        {step === 'review' && bill ? (
                            <p className={`text-[14px] leading-[1.5] ${MUTED} break-words`}>
                                {vendorLabel(bill.vendor) || 'ไม่ทราบร้าน'}
                                {bill.date && <span className="font-mono"> · {bill.date}</span>}
                                <span className="font-mono"> · {rows.length}</span> บรรทัด
                            </p>
                        ) : (
                            <p className={`text-[14px] leading-[1.5] ${MUTED}`}>ระบบอ่านรายการในบิลแล้วจับคู่กับวัตถุดิบให้ ตรวจแล้วค่อยเพิ่ม</p>
                        )}
                    </div>
                    <button type="button" onClick={step === 'reading' ? cancelReading : onClose}
                        className={`px-4 min-w-16 font-semibold text-base ${MUTED} hover:bg-[var(--color-paper-2)] cursor-pointer ${FOCUS}`}>
                        {step === 'reading' ? 'ยกเลิก' : 'ปิด'}
                    </button>
                </div>

                {/* Pick a bill */}
                {step === 'pick' && (
                    <div className="flex-1 min-h-0 overflow-y-auto">
                        <section className={`p-4 border-b ${RULE} space-y-2`} aria-label="ถ่ายรูปบิลใหม่">
                            <button type="button" onClick={() => fileRef.current?.click()} className={`${plumBtn} w-full`}>
                                ถ่ายรูปบิลใหม่
                            </button>
                            <input ref={fileRef} type="file" accept="image/*,application/pdf" multiple className="sr-only" onChange={onFiles} tabIndex={-1} aria-hidden="true" />
                            <p className={`text-[14px] leading-[1.5] ${NEUTRAL}`}>บิลยาวถ่ายได้หลายรูป สูงสุด {MAX_FILES} รูป หรือเลือกไฟล์ PDF</p>
                        </section>
                        <section aria-labelledby="bill-recent-title">
                            <h3 id="bill-recent-title" className={`px-4 pt-4 pb-2 text-[14px] leading-[1.5] font-semibold ${MUTED}`}>
                                หรือเลือกบิลที่บันทึกในบัญชีแล้ว (14 วัน)
                            </h3>
                            {withImages.length === 0 ? (
                                <p className={`px-4 pb-4 text-base leading-[1.6] ${MUTED}`}>ยังไม่มีค่าใช้จ่ายที่แนบรูปบิลใน 14 วันที่ผ่านมา</p>
                            ) : (
                                <ul className={`border-t ${RULE} divide-y divide-[var(--color-paper-3)]`}>
                                    {withImages.map(e => (
                                        <li key={e.id}>
                                            <button type="button" onClick={() => pickExpense(e)}
                                                className={`w-full min-h-16 text-left px-4 py-3 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 items-baseline hover:bg-[var(--color-paper-2)] cursor-pointer ${FOCUS}`}>
                                                <span className="font-semibold text-base leading-[1.5] break-words">{vendorLabel(e.vendor_name) || e.title}</span>
                                                <span className="font-mono text-base tabular-nums text-right">{baht(e.amount)}</span>
                                                <span className={`text-[14px] leading-[1.5] ${NEUTRAL} break-words`}>{e.title}</span>
                                                <span className={`text-[14px] leading-[1.5] text-right ${NEUTRAL}`}><span className="font-mono tabular-nums">{e.expense_date} · {e.pages}</span> หน้า</span>
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </section>
                    </div>
                )}

                {/* Reading */}
                {step === 'reading' && (
                    <div className="flex-1 min-h-0 flex flex-col justify-center px-6 py-10 space-y-3" role="status" aria-live="polite">
                        <p className="font-semibold text-xl leading-[1.5]">{stage}</p>
                        <p className={`text-base leading-[1.6] ${MUTED}`}>ปกติใช้เวลา 10 ถึง 40 วินาที อย่าปิดหน้านี้ระหว่างอ่าน</p>
                        <div>
                            <button type="button" onClick={cancelReading} className={outlineBtn}>ยกเลิก</button>
                        </div>
                    </div>
                )}

                {/* Error */}
                {step === 'error' && (
                    <div className="flex-1 min-h-0 flex flex-col justify-center px-6 py-10 space-y-4" role="alert">
                        <p className="font-semibold text-xl leading-[1.5]">{error}</p>
                        <p className={`text-base leading-[1.6] ${MUTED}`}>ใส่รายการเองที่หน้ารับของเข้าได้ตามปกติ</p>
                        <div className="flex flex-wrap gap-2">
                            {lastRequest && <button type="button" onClick={() => read(lastRequest)} className={plumBtn}>ลองอีกครั้ง</button>}
                            <button type="button" onClick={() => setStep('pick')} className={outlineBtn}>เลือกบิลอื่น</button>
                        </div>
                    </div>
                )}

                {/* Review */}
                {step === 'review' && (
                    <>
                        <section aria-label="ยอดเงิน" className={`shrink-0 border-b ${RULE}`}>
                            <dl className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-[var(--color-rule)] [&>div:nth-child(n+3)]:border-t sm:[&>div:nth-child(n+3)]:border-t-0 [&>div]:border-[var(--color-rule)]">
                                {[
                                    ['ยอดบิล', totals.billTotal],
                                    ['รับเข้า', totals.received],
                                    ['ข้าม', totals.skipped],
                                    ['รอตรวจ', totals.pending],
                                ].map(([label, value]) => (
                                    <div key={label} className="px-3 py-2 min-w-0">
                                        <dt className={`text-[12px] leading-5 ${MUTED}`}>{label}</dt>
                                        <dd className="font-mono text-2xl leading-8 tabular-nums truncate">{value === null ? '—' : baht(value)}</dd>
                                    </div>
                                ))}
                            </dl>
                            {totals.linesMatchBill === false && (
                                <p className={`px-3 py-2 border-t ${RULE} bg-[var(--color-plum-pale)] text-[14px] leading-[1.5] font-semibold ${PLUM}`}>
                                    รายการที่อ่านได้รวม <span className="font-mono">{baht(totals.lines)}</span> ไม่ตรงกับยอดบิล{' '}
                                    <span className="whitespace-nowrap">(ต่าง <span className="font-mono">{baht(Math.abs(totals.diff))}</span>)</span> ดูว่าถ่ายครบทุกหน้าและอ่านครบทุกบรรทัด
                                </p>
                            )}
                        </section>

                        <ul className="flex-1 min-h-0 overflow-y-auto divide-y divide-[var(--color-rule)]" aria-label="รายการในบิล">
                            {rows.map(r => {
                                const item = r.stock_item_id ? itemsById.get(r.stock_item_id) : null;
                                const tag = tagOf(r);
                                const stockQty = toStockQty(r.qty, r.factor);
                                const factorOk = Number(r.factor) > 0;
                                const ready = rowReady(r);
                                const alts = (r.alternatives || []).map(id => itemsById.get(id)).filter(Boolean);
                                return (
                                    <li key={r.line_no} className={`px-4 py-3 space-y-3 ${r.confirmed && ready ? '' : 'bg-[var(--color-paper-2)]'}`}>
                                        <div className="grid gap-3 md:grid-cols-2 md:gap-6">
                                            {/* Bill side */}
                                            <div className="min-w-0">
                                                <p className="text-base leading-[1.6] break-words">{r.bill_name}</p>
                                                <p className={`text-[14px] leading-[1.6] ${MUTED}`}>
                                                    <span className="font-mono tabular-nums">{qty(r.qty)} ×</span> {r.bill_unit || 'ชิ้น'}
                                                    {r.line_total !== null && <span className="font-mono tabular-nums"> · {baht(r.line_total)}</span>}
                                                    {r.code && <span className={`font-mono ${NEUTRAL}`}> · {r.code}</span>}
                                                </p>
                                                {r.note && <p className={`text-[14px] leading-[1.5] ${PLUM}`}>{r.note}</p>}
                                            </div>

                                            {/* Stock side */}
                                            <div className="min-w-0 space-y-2">
                                                <div className="flex items-start gap-2">
                                                    <span className={`shrink-0 mt-0.5 px-1.5 border rounded text-[12px] leading-5 font-semibold ${tag.cls}`}>{tag.label}</span>
                                                    {r.kind === 'stock' && item ? (
                                                        <span className="font-semibold text-base leading-[1.6] break-words min-w-0">{item.name}</span>
                                                    ) : r.kind === 'not_stock' ? (
                                                        <span className={`text-base leading-[1.6] ${MUTED}`}>ข้ามบรรทัดนี้ ไม่รับเข้าสต๊อก</span>
                                                    ) : (
                                                        <span className={`text-base leading-[1.6] ${MUTED}`}>ยังไม่ได้เลือกวัตถุดิบ</span>
                                                    )}
                                                </div>
                                                {r.kind === 'stock' && item && (
                                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px] leading-[1.5]">
                                                        <label className={`flex items-center gap-1.5 ${MUTED}`}>
                                                            <span>1 {r.bill_unit || 'ชิ้น'} =</span>
                                                            <input type="text" inputMode="decimal" value={r.factorText}
                                                                onChange={e => setFactor(r, e.target.value)}
                                                                aria-label={`จำนวน${displayUnit(item.unit)}ต่อ 1 ${r.bill_unit || 'ชิ้น'}`}
                                                                aria-invalid={!factorOk}
                                                                className={`w-20 h-12 px-2 rounded-md border bg-[var(--color-paper)] font-mono text-base tabular-nums text-right outline-none transition-colors focus:border-[var(--color-ink)] ${factorOk ? RULE : 'border-[var(--brand-plum)]'}`} />
                                                            <span>{displayUnit(item.unit)}</span>
                                                        </label>
                                                        <span className={`font-semibold ${INK}`}>
                                                            รับเข้า {factorOk ? qtyInWords(item, stockQty, packCapacity(item)) : '—'}
                                                        </span>
                                                    </div>
                                                )}
                                                {r.check && r.kind === 'stock' && (
                                                    <p className={`text-[14px] leading-[1.5] font-semibold ${PLUM}`}>ตรวจจำนวนต่อหน่วยก่อน ขนาดในบิลกับหน่วยในคลังไม่ตรงกัน</p>
                                                )}
                                            </div>
                                        </div>

                                        {/* Actions */}
                                        <div className="flex flex-wrap items-center gap-2">
                                            <label className={`min-h-12 px-3 rounded-md border flex items-center gap-2 cursor-pointer select-none text-base font-semibold ${r.confirmed ? 'border-[var(--brand-plum)] text-[var(--brand-plum)]' : `${RULE} ${INK}`} ${ready ? '' : 'opacity-40 cursor-not-allowed'}`}>
                                                <input type="checkbox" checked={Boolean(r.confirmed)} disabled={!ready}
                                                    onChange={e => update(r.line_no, { confirmed: e.target.checked })}
                                                    className="w-5 h-5 accent-[var(--brand-plum)]" />
                                                {r.confirmed ? 'ยืนยันแล้ว' : 'ยืนยัน'}
                                            </label>
                                            <button type="button" aria-expanded={picking === r.line_no}
                                                onClick={() => { setPicking(picking === r.line_no ? null : r.line_no); setPickSearch(''); }}
                                                className={outlineBtn}>
                                                {r.kind === 'stock' && item ? 'เปลี่ยน' : 'เลือกวัตถุดิบ'}
                                            </button>
                                        </div>

                                        {picking === r.line_no && (
                                            <div className={`border ${RULE} rounded-md bg-[var(--color-paper)] p-3 space-y-2`}>
                                                {alts.length > 0 && (
                                                    <div className="space-y-1">
                                                        <p className={`text-[12px] leading-5 ${MUTED}`}>ระบบคิดว่าอาจเป็น</p>
                                                        <div className="flex flex-wrap gap-2">
                                                            {alts.map(a => (
                                                                <button key={a.id} type="button" onClick={() => chooseItem(r, a)} className={`${outlineBtn} text-left`}>{a.name}</button>
                                                            ))}
                                                        </div>
                                                    </div>
                                                )}
                                                <input type="search" value={pickSearch} onChange={e => setPickSearch(e.target.value)} autoFocus
                                                    placeholder="ค้นหาวัตถุดิบ..." aria-label="ค้นหาวัตถุดิบ"
                                                    className={`w-full h-12 px-3 rounded-md border ${RULE} bg-[var(--color-paper)] text-base outline-none transition-colors focus:border-[var(--color-ink)]`} />
                                                {pickSearch.trim() && (
                                                    pickMatches.length ? (
                                                        <ul className={`border ${RULE} rounded-md divide-y divide-[var(--color-paper-3)]`}>
                                                            {pickMatches.map(i => (
                                                                <li key={i.id}>
                                                                    <button type="button" onClick={() => chooseItem(r, i)}
                                                                        className={`w-full min-h-12 text-left px-3 py-2 grid grid-cols-[minmax(0,1fr)_auto] gap-3 items-baseline hover:bg-[var(--color-paper-2)] cursor-pointer ${FOCUS}`}>
                                                                        <span className="font-semibold text-base leading-[1.5] break-words">{i.name}</span>
                                                                        <span className={`text-[14px] ${NEUTRAL}`}>{displayUnit(i.unit)}</span>
                                                                    </button>
                                                                </li>
                                                            ))}
                                                        </ul>
                                                    ) : <p className={`text-[14px] leading-[1.5] ${NEUTRAL}`}>ไม่พบวัตถุดิบชื่อนี้</p>
                                                )}
                                                {r.kind !== 'not_stock' && (
                                                    <button type="button" onClick={() => markNotStock(r)} className={`${outlineBtn} w-full ${MUTED}`}>
                                                        ไม่ใช่วัตถุดิบ ข้ามบรรทัดนี้
                                                    </button>
                                                )}
                                            </div>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>

                        <div className={`shrink-0 border-t ${RULE} px-4 py-3 flex items-center gap-3`}>
                            <p className={`flex-1 min-w-0 text-[14px] leading-[1.5] ${MUTED}`}>
                                ยืนยัน <span className={`font-mono font-semibold ${INK}`}>{confirmedCount}</span>
                                {waiting > 0 && <> · รอตรวจ <span className={`font-mono font-semibold ${PLUM}`}>{waiting}</span></>}
                                <span className={`block text-[12px] leading-5 ${NEUTRAL}`}>บรรทัดที่ยืนยันจะถูกจำไว้เมื่อบันทึกรับเข้าสำเร็จ</span>
                            </p>
                            <button type="button" disabled={confirmedStock.length === 0}
                                onClick={() => onApply({ rows, bill: bill || {}, expense })} className={`${primaryBtn} shrink-0`}>
                                เพิ่ม {confirmedStock.length} รายการ
                            </button>
                        </div>
                    </>
                )}
            </motion.div>
        </div>,
        document.body
    );
}
