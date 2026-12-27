/* Hallmark · shape: app screen · theme: Thai Twist Modern (Brand v2) · v2.0.0 */
/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { supabase } from '../../lib/supabaseClient';
import {
    READINESS, NEGATIVE_LABEL, READY_COUNT_DAYS, READY_RATIO_MIN, READY_RATIO_MAX,
    withReadiness, filterLiveRows, summarizeLiveRows, splitSelection, summarizeGoLive,
    describeSwitchResult, classifyLiveRpcError, relativeCountTime, formatRatio,
    START_OPTIONS, DEFAULT_START, SINCE_COUNT_LABEL, IF_BACKPOST_LABEL, NEGATIVE_IF_BACKPOST_LABEL,
    afterGoLiveLine, postingConfirmLine, START_OPTION_NEEDS_UPDATE, FILTER_OPTIONS,
    summarizeWaitingUsage, dueDayTime, waitingBookingLabel,
    WAITING_TITLE, WAITING_SHORT_LABEL, WAITING_SHADOW_LABEL, WAITING_NO_RECIPE_LABEL
} from '../../utils/stockLiveDeduction';

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)] focus-visible:-outline-offset-2 active:translate-y-px motion-reduce:active:translate-y-0';
const BTN = `min-h-[48px] px-4 text-[16px] leading-6 font-bold whitespace-nowrap cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${FOCUS}`;
const BTN_PRIMARY = `${BTN} bg-[var(--action-primary)] text-[var(--on-action)] hover:bg-[var(--action-primary-hover)]`;
const BTN_PLUM = `${BTN} bg-[var(--brand-plum)] text-[var(--color-paper)] hover:bg-[var(--brand-plum-2)]`;
const BTN_OUTLINE = `${BTN} border border-[var(--color-ink)] bg-[var(--color-paper)] text-[var(--color-ink)] hover:bg-[var(--color-paper-2)]`;
const BTN_ON_PLUM = `${BTN} bg-[var(--brand-plum-2)] text-[var(--color-paper)] hover:bg-[var(--brand-plum-3)]`;

const TAG = 'inline-flex items-center min-h-[28px] px-2 border text-[14px] leading-6 font-bold whitespace-nowrap';
const tagClass = (tone) => {
    if (tone === 'ink') return `${TAG} border-[var(--color-ink)] bg-[var(--color-ink)] text-[var(--color-paper)]`;
    if (tone === 'plum') return `${TAG} border-[var(--brand-plum)] bg-[var(--color-paper)] text-[var(--brand-plum)]`;
    return `${TAG} border-[var(--color-rule)] bg-[var(--color-paper-2)] text-[var(--color-muted)] font-medium`;
};
const NEG_TAG = `${TAG} border-[var(--brand-plum)] bg-[var(--brand-plum)] text-[var(--color-paper)]`;


/**
 * "ตัดจริง" view of Stock Recon: which ingredients the live poster deducts for real, why an
 * item is or is not ready, the global switch, and the usage of orders taken ahead that waits
 * for its booking time (stock_waiting_usage()). Reads stock_live_deduction_status();
 * switches through set_stock_live_deduction / set_stock_live_posting (owner / admin only).
 * fmtQty(value, row, digits) and catLabel(id) come from the page so units match its tables.
 */
export default function StockLiveDeductionPanel({ fmtQty, catLabel, categories = [] }) {
    const [state, setState] = useState({ loading: true, rows: [], livePosting: false, problem: null, error: null });
    const [waitingRaw, setWaitingRaw] = useState(null); // stock_waiting_usage(); null = not available
    const [canSwitch, setCanSwitch] = useState(null); // null = unknown, the RPC decides
    const [filter, setFilter] = useState('all');
    const [category, setCategory] = useState('all');
    const [selected, setSelected] = useState(() => new Set());
    const [busy, setBusy] = useState(false);
    const [confirm, setConfirm] = useState(null); // { kind: 'live' | 'shadow', rows, needsUpdate? }
    const [postingConfirm, setPostingConfirm] = useState(null); // true = turn on, false = turn off
    const [result, setResult] = useState(null);
    const [now, setNow] = useState(() => new Date());

    const load = useCallback(async () => {
        setState(s => ({ ...s, loading: true, error: null }));
        const [{ data, error }, waitingRes] = await Promise.all([
            supabase.rpc('stock_live_deduction_status'),
            supabase.rpc('stock_waiting_usage')
        ]);
        setNow(new Date());
        // The waiting list is an extra: on a database without its function the section is left out.
        if (waitingRes.error && classifyLiveRpcError(waitingRes.error) !== 'missing') console.error(waitingRes.error);
        setWaitingRaw(waitingRes.error ? null : waitingRes.data);
        if (error) {
            const problem = classifyLiveRpcError(error);
            if (problem !== 'missing') console.error(error);
            setState({ loading: false, rows: [], livePosting: false, problem, error });
            return;
        }
        const rows = Array.isArray(data) ? data : [];
        let livePosting = rows.length ? !!rows[0].live_posting : false;
        if (!rows.length) {
            const flag = await supabase.rpc('stock_live_posting_enabled');
            livePosting = !flag.error && flag.data === true;
        }
        setState({ loading: false, rows, livePosting, problem: null, error: null });
    }, []);

    useEffect(() => { load(); }, [load]);

    useEffect(() => {
        let cancelled = false;
        supabase.rpc('is_admin').then(({ data, error }) => {
            if (!cancelled && !error && typeof data === 'boolean') setCanSwitch(data);
        });
        return () => { cancelled = true; };
    }, []);

    const rows = useMemo(() => withReadiness(state.rows, now), [state.rows, now]);
    const summary = useMemo(() => summarizeLiveRows(rows), [rows]);
    const visible = useMemo(() => filterLiveRows(rows, { filter, category }), [rows, filter, category]);
    // Filter counts follow the chosen category, so each button says what pressing it shows.
    const filterCounts = useMemo(() => Object.fromEntries(FILTER_OPTIONS.map(({ key }) =>
        [key, filterLiveRows(rows, { filter: key, category }).length])), [rows, category]);
    const namesById = useMemo(() => Object.fromEntries(rows.map(r => [r.stock_item_id, r.name])), [rows]);
    const waiting = useMemo(() => summarizeWaitingUsage(waitingRaw, state.rows), [waitingRaw, state.rows]);

    const presentCategories = useMemo(() => {
        const present = new Set(rows.map(r => r.category || ''));
        const ordered = categories.filter(c => present.has(c.id));
        for (const id of present) if (!ordered.some(c => c.id === id)) ordered.push({ id, label: catLabel(id) });
        return ordered;
    }, [rows, categories, catLabel]);


    const { toLive, toShadow } = useMemo(() => splitSelection(rows, selected), [rows, selected]);
    const allShownSelected = visible.length > 0 && visible.every(r => selected.has(r.stock_item_id));
    const locked = canSwitch === false || busy;

    // A new filter starts a new selection: actions only ever touch rows the owner can see.
    const pickFilter = (next) => { setFilter(next); setSelected(new Set()); };
    const pickCategory = (next) => { setCategory(next); setSelected(new Set()); };

    const toggle = (id) => setSelected(prev => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });
    const toggleAllShown = () => setSelected(allShownSelected ? new Set() : new Set(visible.map(r => r.stock_item_id)));

    const refused = (error) => {
        const kind = classifyLiveRpcError(error);
        if (kind === 'not_admin') {
            setCanSwitch(false);
            toast.error('เฉพาะเจ้าของหรือแอดมินเปิดปิดการตัดจริงได้');
        } else if (kind === 'missing') {
            setState(s => ({ ...s, problem: 'missing', error }));
        } else {
            toast.error('บันทึกไม่สำเร็จ: ' + (error?.message || ''));
        }
    };

    const runSwitch = async (kind, list, start = DEFAULT_START) => {
        if (busy || !list.length) return;
        const live = kind === 'live';
        const fromLastCount = !!START_OPTIONS[start]?.fromLastCount;
        setBusy(true);
        // Going live always names its start. Switching off keeps the two-argument shape, which
        // means the same on every database version.
        const args = { p_item_ids: list.map(r => r.stock_item_id), p_live: live };
        if (live) args.p_from_last_count = fromLastCount;
        const { data, error } = await supabase.rpc('set_stock_live_deduction', args);
        setBusy(false);
        if (error && live && classifyLiveRpcError(error) === 'missing') {
            // Database without the start option: no fallback to the two-argument call (on an
            // old database it back-posts from the last count). Nothing was changed.
            setConfirm(c => (c ? { ...c, needsUpdate: true } : c));
            return;
        }
        setConfirm(null);
        if (error) { refused(error); return; }
        if (data?.success === false) {
            toast.error('ไม่มีรายการที่เลือก');
            return;
        }
        setResult({ kind, fromLastCount: live ? (data?.from_last_count ?? fromLastCount) : false, ...describeSwitchResult(data, namesById) });
        setSelected(new Set());
        load();
    };

    const runPosting = async (enabled) => {
        if (busy) return;
        setBusy(true);
        const { data, error } = await supabase.rpc('set_stock_live_posting', { p_enabled: enabled });
        setBusy(false);
        setPostingConfirm(null);
        if (error) { refused(error); return; }
        if (!data?.success) { toast.error('บันทึกไม่สำเร็จ'); return; }
        toast.success(enabled ? 'เปิดระบบตัดจริงแล้ว' : 'ปิดระบบตัดจริงแล้ว');
        load();
    };

    // ── Unavailable states ──────────────────────────────────────────────
    if (state.problem === 'missing') {
        return (
            <div className="p-4 border border-[var(--color-rule)] bg-[var(--color-paper)]">
                <p className="text-[16px] leading-7 text-[var(--color-muted)]">
                    ฐานข้อมูลยังไม่มีระบบตัดจริง ทุกรายการยังอยู่ในโหมดเงา (เทียบสูตรอย่างเดียว ไม่ตัดสต๊อก)
                </p>
            </div>
        );
    }
    if (state.problem === 'not_admin') {
        return (
            <div className="p-4 border border-[var(--color-rule)] bg-[var(--color-paper)]">
                <p className="text-[16px] leading-7 text-[var(--color-muted)]">หน้านี้สำหรับเจ้าของและแอดมินเท่านั้น</p>
            </div>
        );
    }
    if (state.error) {
        return (
            <div className="p-4 border border-[var(--color-rule)] bg-[var(--color-paper)] space-y-3">
                <p className="text-[16px] leading-7 font-bold text-[var(--error-red)]">โหลดสถานะการตัดจริงไม่สำเร็จ</p>
                <p className="text-[14px] leading-6 text-[var(--color-muted)] break-words">{state.error.message}</p>
                <button type="button" onClick={load} className={BTN_OUTLINE}>ลองอีกครั้ง</button>
            </div>
        );
    }

    const posting = state.livePosting;
    const flaggedNoPosting = !posting && summary.live > 0;
    const loud = posting || flaggedNoPosting;

    return (
        <div className="space-y-4 min-w-0 text-[var(--color-ink)]">
            {/* ── Global switch ── */}
            <section className="border border-[var(--color-rule)] bg-[var(--color-paper)]" aria-label="ระบบตัดสต๊อกจริง">
                <div className={`grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto] ${loud ? 'bg-[var(--brand-plum)] text-[var(--color-paper)]' : 'bg-[var(--color-paper-2)]'}`}>
                    <div className="px-4 py-3 min-w-0">
                        <p className="font-bold text-[18px] leading-7">
                            {posting ? 'ระบบตัดจริง: เปิดอยู่' : 'ระบบตัดจริง: ปิดอยู่'}
                        </p>
                        <p className={`text-[16px] leading-7 ${loud ? 'text-[var(--on-plum-2)]' : 'text-[var(--color-muted)]'}`}>
                            {state.loading
                                ? 'กำลังโหลด...'
                                : posting
                                    ? summary.live > 0
                                        ? `ตัดสต๊อก ${summary.live} รายการตามยอดขายทุก 5 นาที รายการอื่นยังอยู่ในโหมดเงา`
                                        : 'ยังไม่มีรายการที่เปิดตัดจริง ทุกรายการยังอยู่ในโหมดเงา'
                                    : flaggedNoPosting
                                        ? `เลือกไว้ ${summary.live} รายการ แต่ยังไม่มีการตัดสต๊อกจริงจนกว่าจะเปิดระบบ`
                                        : 'ทุกรายการอยู่ในโหมดเงา เทียบสูตรกับยอดนับ ยังไม่ตัดสต๊อก'}
                        </p>
                    </div>
                    <div className={`px-4 py-3 flex items-center border-t sm:border-t-0 sm:border-l ${loud ? 'border-[var(--brand-plum-3)]' : 'border-[var(--color-rule)]'}`}>
                        <button
                            type="button"
                            disabled={locked || state.loading}
                            onClick={() => setPostingConfirm(p => (p === null ? !posting : null))}
                            aria-expanded={postingConfirm !== null}
                            className={`w-full sm:w-auto ${loud ? BTN_ON_PLUM : BTN_PLUM}`}
                        >
                            {posting ? 'ปิดระบบตัดจริง' : 'เปิดระบบตัดจริง'}
                        </button>
                    </div>
                </div>

                {postingConfirm !== null && (
                    <div className="px-4 py-3 border-t border-[var(--color-rule)] bg-[var(--color-paper)] flex flex-col md:flex-row md:items-center gap-3">
                        <p className="text-[16px] leading-7 min-w-0 md:flex-1">
                            {postingConfirmLine(postingConfirm, summary.live)}
                        </p>
                        <div className="flex gap-2 shrink-0">
                            <button type="button" disabled={busy} onClick={() => runPosting(postingConfirm)} className={`flex-1 md:flex-none ${BTN_PLUM}`}>
                                {postingConfirm ? 'ยืนยันเปิด' : 'ยืนยันปิด'}
                            </button>
                            <button type="button" onClick={() => setPostingConfirm(null)} className={`flex-1 md:flex-none ${BTN_OUTLINE}`}>
                                ยกเลิก
                            </button>
                        </div>
                    </div>
                )}
            </section>

            {/* ── Summary strip ── */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-px border border-[var(--color-rule)] bg-[var(--color-rule)]">
                {[
                    ['วัตถุดิบในสต๊อก', summary.total, false],
                    ['ตัดจริงอยู่', summary.live, false],
                    ['ยังไม่ได้เลือก', summary.notLive, false],
                    ['พร้อมเปิด', summary.ready, false],
                    [NEGATIVE_LABEL, summary.negative, true]
                ].map(([label, n, warn], i) => (
                    <div key={label} className={`px-4 py-3 min-w-0 bg-[var(--color-paper)] ${i === 4 ? 'col-span-2 md:col-span-1' : ''}`}>
                        <span className="block text-[14px] leading-6 text-[var(--color-neutral)]">{label}</span>
                        <span className={`block font-mono tabular-nums text-[24px] leading-8 font-medium ${warn && n > 0 ? 'text-[var(--brand-plum)]' : ''}`}>
                            {state.loading ? '–' : n.toLocaleString('th-TH')}
                        </span>
                    </div>
                ))}
            </div>

            {/* ── Orders taken ahead: usage waiting for its booking time ── */}
            {waiting && !state.loading && <WaitingUsage waiting={waiting} fmtQty={fmtQty} now={now} />}

            {/* ── Per-item results of the last switch ── */}
            {result && (
                <section className="border border-[var(--color-rule)] bg-[var(--color-paper)]" aria-live="polite" aria-label="ผลการเปลี่ยน">
                    <div className="grid grid-cols-[minmax(0,1fr)_auto] border-b border-[var(--color-rule)]">
                        <p className="px-4 py-3 font-bold text-[16px] leading-7">
                            {result.kind === 'live' ? 'ผลการเปิดตัดจริง' : 'ผลการกลับเป็นโหมดเงา'}
                            <span className="ml-2 font-normal text-[var(--color-muted)]">เปลี่ยน {result.changed} รายการ</span>
                        </p>
                        <button type="button" onClick={() => setResult(null)} className={`border-l border-[var(--color-rule)] ${BTN} text-[var(--color-muted)] hover:bg-[var(--color-paper-2)]`}>
                            ปิด
                        </button>
                    </div>
                    <ul className="divide-y divide-[var(--color-paper-3)]">
                        {result.groups.map(g => (
                            <li key={g.status} className="px-4 py-3">
                                <p className={`text-[16px] leading-7 font-bold ${g.ok ? '' : 'text-[var(--brand-plum)]'}`}>
                                    {g.label} <span className="font-mono tabular-nums font-medium">({g.items.length})</span>
                                </p>
                                <p className="text-[14px] leading-6 text-[var(--color-muted)] break-words">
                                    {g.items.map(i => i.name).join(', ')}
                                </p>
                            </li>
                        ))}
                    </ul>
                    {result.kind === 'live' && result.changed > 0 && (
                        <p className="px-4 py-3 border-t border-[var(--color-rule)] text-[14px] leading-6 text-[var(--color-muted)]">
                            {afterGoLiveLine({ posting, fromLastCount: result.fromLastCount })}
                        </p>
                    )}
                </section>
            )}

            {/* ── Filters, selection, actions, rows ── */}
            <section className="border border-[var(--color-rule)] bg-[var(--color-paper)]" aria-label="รายการวัตถุดิบ">
                <div className="px-4 py-3 border-b border-[var(--color-rule)] bg-[var(--color-paper-2)] flex flex-wrap items-center gap-2">
                    <div className="w-full sm:w-auto grid grid-cols-2 sm:flex sm:flex-wrap gap-px border border-[var(--color-rule)] bg-[var(--color-rule)]" role="group" aria-label="กรองตามสถานะ">
                        {FILTER_OPTIONS.map(({ key, label }, i) => {
                            const n = filterCounts[key];
                            const active = filter === key;
                            return (
                                <button
                                    key={key}
                                    type="button"
                                    aria-pressed={active}
                                    onClick={() => pickFilter(key)}
                                    className={`${BTN} px-3 ${i === 0 ? 'col-span-2 sm:col-span-1' : ''} ${active ? 'bg-[var(--color-ink)] text-[var(--color-paper)]' : 'bg-[var(--color-paper)] text-[var(--color-muted)] hover:bg-[var(--color-paper-2)] hover:text-[var(--color-ink)]'}`}
                                >
                                    {label} <span className="font-mono tabular-nums font-medium">{n}</span>
                                </button>
                            );
                        })}
                    </div>
                    <select
                        value={category}
                        onChange={e => pickCategory(e.target.value)}
                        aria-label="กรองตามหมวดหมู่"
                        className={`min-h-[48px] px-3 border border-[var(--color-rule)] bg-[var(--color-paper)] text-[16px] text-[var(--color-ink)] cursor-pointer ${FOCUS}`}
                    >
                        <option value="all">หมวดหมู่ทั้งหมด</option>
                        {presentCategories.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                    </select>
                    <label className={`inline-flex items-center gap-2 min-h-[48px] px-3 border border-[var(--color-rule)] bg-[var(--color-paper)] text-[16px] ${locked || !visible.length ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}>
                        <input
                            type="checkbox"
                            checked={allShownSelected}
                            disabled={locked || !visible.length}
                            onChange={toggleAllShown}
                            className="w-5 h-5 accent-[var(--color-ink)] cursor-pointer"
                        />
                        เลือกทั้งหมดที่แสดง
                    </label>
                    <span className="text-[14px] leading-6 text-[var(--color-neutral)] ml-auto tabular-nums">
                        แสดง {visible.length} รายการ
                    </span>
                </div>

                <p className="px-4 py-2 border-b border-[var(--color-rule)] text-[14px] leading-6 text-[var(--color-muted)]">
                    พร้อม = นับภายใน {READY_COUNT_DAYS} วัน, สูตรใช้ {Math.round(READY_RATIO_MIN * 100)}–{Math.round(READY_RATIO_MAX * 100)}% ของที่ใช้จริงระหว่างสองรอบนับล่าสุด และมีต้นทุน
                    {summary.noSalesPath > 0 && <> · <span className="whitespace-nowrap">ยอดขายไม่ตัด</span> = ไม่มีเมนูใช้ หรือใช้เฉพาะในสูตรเบส <span className="whitespace-nowrap">(ตัดตอนกดผลิต)</span> เปิดตัดจริงแล้วไม่เปลี่ยนอะไร</>}
                </p>

                {state.loading ? (
                    <div className="p-4 space-y-2" aria-busy="true" aria-label="กำลังโหลด">
                        {Array.from({ length: 5 }, (_, i) => (
                            <div key={i} className="h-16 bg-[var(--color-paper-2)]/70 border border-[var(--color-paper-3)]" />
                        ))}
                    </div>
                ) : rows.length === 0 ? (
                    <p className="p-6 text-[16px] leading-7 text-[var(--color-muted)]">ยังไม่มีวัตถุดิบที่นับในคลัง</p>
                ) : visible.length === 0 ? (
                    <div className="p-6 space-y-3">
                        <p className="text-[16px] leading-7 text-[var(--color-muted)]">ไม่มีรายการในตัวกรองนี้</p>
                        <button type="button" onClick={() => { pickFilter('all'); pickCategory('all'); }} className={BTN_OUTLINE}>ดูทั้งหมด</button>
                    </div>
                ) : (
                    <>
                        <LiveTable rows={visible} selected={selected} toggle={toggle} locked={locked}
                            allShownSelected={allShownSelected} toggleAllShown={toggleAllShown}
                            fmtQty={fmtQty} catLabel={catLabel} now={now} />
                        <LiveCards rows={visible} selected={selected} toggle={toggle} locked={locked}
                            fmtQty={fmtQty} catLabel={catLabel} now={now} />
                    </>
                )}

                {/* Action bar: one primary on the screen */}
                <div className="sticky bottom-0 z-10 border-t border-[var(--color-rule)] bg-[var(--color-paper)] px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2">
                    <p className={`text-[14px] leading-6 text-[var(--color-muted)] min-w-0 sm:flex-1 ${canSwitch === false || selected.size ? '' : 'hidden sm:block'}`}>
                        {canSwitch === false
                            ? 'เฉพาะเจ้าของหรือแอดมินเปิดปิดการตัดจริงได้'
                            : selected.size
                                ? `เลือก ${selected.size} รายการ`
                                : 'เลือกรายการเพื่อเปิดตัดจริงหรือกลับเป็นโหมดเงา'}
                    </p>
                    <div className="flex flex-col-reverse sm:flex-row gap-2">
                        <button type="button" disabled={locked || !toShadow.length}
                            onClick={() => setConfirm({ kind: 'shadow', rows: toShadow })} className={BTN_OUTLINE}>
                            กลับเป็นโหมดเงา ({toShadow.length})
                        </button>
                        <button type="button" disabled={locked || !toLive.length}
                            onClick={() => setConfirm({ kind: 'live', rows: toLive })} className={BTN_PRIMARY}>
                            เปิดตัดจริง ({toLive.length})
                        </button>
                    </div>
                </div>
            </section>

            {confirm && (
                <ConfirmDialog
                    confirm={confirm}
                    posting={posting}
                    busy={busy}
                    fmtQty={fmtQty}
                    onCancel={() => setConfirm(null)}
                    onConfirm={(start) => runSwitch(confirm.kind, confirm.rows, start)}
                />
            )}
        </div>
    );
}

/** A quantity: digits in DM Mono, Thai units in the body face (no wide mono spaces). */
function Q({ children }) {
    const text = String(children ?? '');
    return text.split(/([-+]?[<]?[0-9][0-9.,]*)/).filter(Boolean).map((part, i) => (
        /[0-9]/.test(part)
            ? <span key={i} className="font-mono tabular-nums">{part}</span>
            : <React.Fragment key={i}>{part}</React.Fragment>
    ));
}

/**
 * Orders taken ahead. Their usage is in no balance until the booking time, so this says what
 * is spoken for: which orders, when, what they take, and whether the shelf covers it.
 * Read only. Items that would run short are always listed; the rest open on request.
 */
function WaitingUsage({ waiting, fmtQty, now }) {
    const [open, setOpen] = useState(false);
    const { bookings, items, counts } = waiting;

    if (!counts.bookings) {
        return (
            <section className="border border-[var(--color-rule)] bg-[var(--color-paper)] px-4 py-3 flex flex-wrap items-baseline gap-x-3" aria-label={WAITING_TITLE}>
                <h3 className="font-bold text-[16px] leading-7">{WAITING_TITLE}</h3>
                <p className="text-[16px] leading-7 text-[var(--color-muted)]">ไม่มีออเดอร์ล่วงหน้า</p>
            </section>
        );
    }

    const shown = open ? items : items.filter(i => i.short);
    const tiles = [['ออเดอร์', counts.bookings, false], ['วัตถุดิบ', counts.items, false], [WAITING_SHORT_LABEL, counts.short, true]];
    return (
        <section className="border border-[var(--color-rule)] bg-[var(--color-paper)]" aria-label={WAITING_TITLE}>
            <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_auto] bg-[var(--color-paper-2)] border-b border-[var(--color-rule)]">
                <div className="px-4 py-3 min-w-0">
                    <h3 className="font-bold text-[18px] leading-7">{WAITING_TITLE}</h3>
                    <p className="text-[16px] leading-7 text-[var(--color-muted)]">
                        ออเดอร์ล่วงหน้ายังไม่ถูกตัดจากสต๊อก ระบบตัดเองเมื่อถึงเวลานัด
                    </p>
                </div>
                <dl className="grid grid-cols-3 divide-x divide-[var(--color-rule)] border-t md:border-t-0 md:border-l border-[var(--color-rule)] bg-[var(--color-paper)]">
                    {tiles.map(([label, n, warn]) => (
                        <div key={label} className="px-4 py-3 min-w-0 md:min-w-[7rem]">
                            <dt className="block text-[14px] leading-6 text-[var(--color-neutral)]">{label}</dt>
                            <dd className={`block font-mono tabular-nums text-[24px] leading-8 font-medium ${warn && n > 0 ? 'text-[var(--brand-plum)]' : ''}`}>
                                {n.toLocaleString('th-TH')}
                            </dd>
                        </div>
                    ))}
                </dl>
            </div>

            <ul className="divide-y divide-[var(--color-rule)]">
                {bookings.map(b => {
                    const due = dueDayTime(b.due_at, now);
                    return (
                        <li key={b.booking_id} className="grid grid-cols-1 md:grid-cols-[15rem_minmax(0,1fr)]">
                            <div className="px-4 py-3 min-w-0 md:border-r border-[var(--color-rule)]">
                                <p className="text-[16px] leading-7 font-bold">
                                    {due ? <>{due.day} <span className="font-mono tabular-nums font-medium">{due.time}</span></> : 'ไม่ระบุเวลา'}
                                    {due?.away && <span className="ml-2 font-normal text-[14px] leading-6 text-[var(--color-muted)]">{due.away}</span>}
                                </p>
                                <p className="text-[14px] leading-6 text-[var(--color-muted)]">{waitingBookingLabel(b)}</p>
                                {b.customer && <p className="text-[14px] leading-6 text-[var(--color-neutral)] break-words">{b.customer}</p>}
                            </div>
                            <ul className="px-4 pb-3 md:py-3 min-w-0">
                                {b.lines.map(l => (
                                    <li key={l.order_item_id} className="grid grid-cols-[3rem_minmax(0,1fr)] gap-x-2 text-[16px] leading-7">
                                        <span className="font-mono tabular-nums whitespace-nowrap text-[var(--color-muted)]">{Number(l.qty).toLocaleString('th-TH')}×</span>
                                        <span className="min-w-0">
                                            {l.name || 'เมนูที่ถูกลบ'}
                                            {l.waiting === false && <span className={`ml-2 align-middle ${tagClass()}`}>{WAITING_NO_RECIPE_LABEL}</span>}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </li>
                    );
                })}
            </ul>

            <div className="px-4 py-3 border-t border-[var(--color-rule)] flex flex-col sm:flex-row sm:items-center gap-2">
                <p className="text-[16px] leading-7 min-w-0 sm:flex-1">
                    <span className="font-bold">วัตถุดิบที่จะถูกตัด</span>
                    <span className={`block sm:inline sm:ml-2 ${counts.short > 0 ? 'font-bold text-[var(--brand-plum)]' : 'text-[var(--color-muted)]'}`}>
                        {counts.short > 0
                            ? <>ของในสต๊อกไม่พอ <span className="font-mono tabular-nums font-medium">{counts.short.toLocaleString('th-TH')}</span> รายการ</>
                            : 'ของในสต๊อกพอทุกรายการ'}
                    </span>
                </p>
                {counts.items > counts.short && (
                    <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} className={BTN_OUTLINE}>
                        {open ? (counts.short > 0 ? 'ดูเฉพาะที่ไม่พอ' : 'ซ่อนรายการ') :`ดูทั้งหมด (${counts.items.toLocaleString('th-TH')})`}
                    </button>
                )}
            </div>

            {shown.length > 0 && (
                <div className="overflow-hidden border-t border-[var(--color-rule)]">
                    <ul className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 -mr-px -mb-px">
                        {shown.map(i => (
                            <li key={i.stock_item_id} className="px-4 py-2 border-r border-b border-[var(--color-paper-3)]">
                                <div className="flex items-baseline justify-between gap-x-3 text-[16px] leading-7">
                                    <span className="min-w-0 font-bold">{i.name}</span>
                                    <span className="whitespace-nowrap"><Q>{`${i.waiting > 0 ? '-' : '+'}${fmtQty(Math.abs(i.waiting), i)}`}</Q></span>
                                </div>
                                {/* Tags left, balance right; on a narrow card the balance drops to its own line. */}
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-1">
                                    {i.short && <span className={NEG_TAG}>{WAITING_SHORT_LABEL}</span>}
                                    {!i.live && <span className={tagClass()}>{WAITING_SHADOW_LABEL}</span>}
                                    <span className="ml-auto text-[14px] leading-6 text-[var(--color-muted)] whitespace-nowrap">
                                        <Q>{fmtQty(i.balance, i)}</Q> <span className="text-[var(--color-neutral)]">→</span>{' '}
                                        <span className={i.short ? 'font-bold text-[var(--brand-plum)]' : ''}><Q>{fmtQty(i.after, i)}</Q></span>
                                    </span>
                                </div>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </section>
    );
}

function CountCell({ row, now }) {
    const rel = relativeCountTime(row.last_count_at, now);
    if (!rel) return <span className="text-[var(--color-neutral)]">ยังไม่เคยนับ</span>;
    return (
        <span className="whitespace-nowrap">
            {rel.day} <span className="font-mono tabular-nums text-[var(--color-muted)]">{rel.time}</span>
        </span>
    );
}

function AccuracyCell({ row, fmtQty }) {
    const acc = row.readiness.accuracy;
    if (!acc) return <span className="text-[var(--color-neutral)]">ยังไม่มีข้อมูลเทียบ</span>;
    const off = row.readiness.state === 'recipe_off';
    return (
        <span className="block">
            <span className={`block font-mono tabular-nums font-medium ${off ? 'text-[var(--brand-plum)]' : ''}`}>{formatRatio(acc.ratio)}</span>
            <span className="block text-[14px] leading-6 text-[var(--color-muted)] xl:whitespace-nowrap">
                สูตร <Q>{fmtQty(acc.recipe, row)}</Q>
            </span>
            <span className="block text-[14px] leading-6 text-[var(--color-muted)] xl:whitespace-nowrap">
                จริง <Q>{fmtQty(acc.actual, row)}</Q>
            </span>
        </span>
    );
}

const hasPending = (row) => Math.abs(Number(row.pending_qty) || 0) >= 0.00005;

/**
 * Live item: balance → balance after what is waiting to be posted.
 * Not live yet: projected_qty is the balance only if the owner chooses to back-post, so it
 * is labelled that way (and left out when there is nothing to back-post).
 */
function BalanceCell({ row, fmtQty }) {
    const after = Number(row.projected_qty);
    const neg = after < -0.00005;
    const live = !!row.deduct_live_since;
    return (
        <span className="block">
            <span className="block"><Q>{fmtQty(row.current_quantity, row)}</Q></span>
            {live ? (
                <span className="block xl:whitespace-nowrap">
                    <span className="text-[var(--color-neutral)]">→ </span>
                    <span className={`${neg ? 'font-bold text-[var(--brand-plum)]' : 'font-medium'}`}><Q>{fmtQty(row.projected_qty, row)}</Q></span>
                </span>
            ) : hasPending(row) && (
                <span className="block text-[14px] leading-6 text-[var(--color-muted)] xl:whitespace-nowrap">
                    {IF_BACKPOST_LABEL} <span className={neg ? 'font-bold text-[var(--brand-plum)]' : ''}><Q>{fmtQty(row.projected_qty, row)}</Q></span>
                </span>
            )}
        </span>
    );
}

const pendingText = (row, fmtQty) => {
    const p = Number(row.pending_qty) || 0;
    if (Math.abs(p) < 0.00005) return '0';
    return `${p > 0 ? '-' : '+'}${fmtQty(Math.abs(p), row)}`;
};

/** Live: what is waiting to be posted. Not live: sales since the last count, not deducted. */
function PendingCell({ row, fmtQty }) {
    return (
        <span className="block">
            <span className="block"><Q>{pendingText(row, fmtQty)}</Q></span>
            {!row.deduct_live_since && (
                <span className="block text-[14px] leading-6 text-[var(--color-muted)]">{SINCE_COUNT_LABEL}</span>
            )}
        </span>
    );
}

function StateCell({ row }) {
    const meta = READINESS[row.readiness.state];
    const live = !!row.deduct_live_since;
    return (
        <span className="flex flex-col items-start gap-1">
            <span className="flex flex-wrap gap-1">
                <span className={tagClass(meta.tone)}>{meta.label}</span>
                {row.readiness.willGoNegative && (live
                    ? <span className={NEG_TAG}>{NEGATIVE_LABEL}</span>
                    : <span className={tagClass('plum')}>{NEGATIVE_IF_BACKPOST_LABEL}</span>)}
            </span>
            <span className="text-[14px] leading-6 text-[var(--color-muted)]">{row.readiness.reason}</span>
        </span>
    );
}

function SelectBox({ row, selected, toggle, locked }) {
    return (
        <label className={`flex items-center justify-center w-12 h-12 shrink-0 ${locked ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'}`}>
            <span className="sr-only">เลือก {row.name}</span>
            <input
                type="checkbox"
                checked={selected.has(row.stock_item_id)}
                disabled={locked}
                onChange={() => toggle(row.stock_item_id)}
                className="w-5 h-5 accent-[var(--color-ink)] cursor-pointer"
            />
        </label>
    );
}

function LiveTable({ rows, selected, toggle, locked, allShownSelected, toggleAllShown, fmtQty, catLabel, now }) {
    const th = 'px-3 py-2 text-left text-[14px] leading-6 font-bold text-[var(--color-muted)] whitespace-nowrap align-bottom';
    const td = 'px-3 py-3 text-left text-[16px] leading-7 align-top';
    return (
        <div className="hidden xl:block overflow-x-auto">
            <table className="w-full border-collapse">
                <thead className="bg-[var(--color-paper-2)] border-b border-[var(--color-rule)]">
                    <tr>
                        <th className="w-12 p-0">
                            <label className={`flex items-center justify-center w-12 h-12 ${locked ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}>
                                <span className="sr-only">เลือกทั้งหมดที่แสดง</span>
                                <input type="checkbox" checked={allShownSelected} disabled={locked} onChange={toggleAllShown}
                                    className="w-5 h-5 accent-[var(--color-ink)] cursor-pointer" />
                            </label>
                        </th>
                        <th className={th}>วัตถุดิบ</th>
                        <th className={th}>นับล่าสุด</th>
                        <th className={`${th} text-right`}>ใช้ตามสูตร 14 วัน</th>
                        <th className={th}>ความแม่นสูตร</th>
                        <th className={`${th} text-right`}>รอตัด</th>
                        <th className={th}>คงเหลือ → หลังตัด</th>
                        <th className={th}>สถานะ</th>
                    </tr>
                </thead>
                <tbody className="divide-y divide-[var(--color-paper-3)]">
                    {rows.map(r => (
                        <tr key={r.stock_item_id} className={selected.has(r.stock_item_id) ? 'bg-[var(--color-paper-2)]' : ''}>
                            <td className="p-0 align-top"><SelectBox row={r} selected={selected} toggle={toggle} locked={locked} /></td>
                            <td className={`${td} min-w-[12rem]`}>
                                <span className="block font-bold">{r.name}</span>
                                <span className="block text-[14px] leading-6 text-[var(--color-neutral)]">{catLabel(r.category)}</span>
                            </td>
                            <td className={td}><CountCell row={r} now={now} /></td>
                            <td className={`${td} text-right whitespace-nowrap`}><Q>{fmtQty(r.usage_14d, r)}</Q></td>
                            <td className={td}><AccuracyCell row={r} fmtQty={fmtQty} /></td>
                            <td className={`${td} text-right whitespace-nowrap`}><PendingCell row={r} fmtQty={fmtQty} /></td>
                            <td className={td}><BalanceCell row={r} fmtQty={fmtQty} /></td>
                            <td className={`${td} min-w-[11rem]`}><StateCell row={r} /></td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function LiveCards({ rows, selected, toggle, locked, fmtQty, catLabel, now }) {
    const label = 'block text-[14px] leading-6 text-[var(--color-neutral)]';
    const value = 'block text-[16px] leading-7';
    return (
        <ul className="xl:hidden divide-y divide-[var(--color-rule)]">
            {rows.map(r => (
                <li key={r.stock_item_id} className={`py-2 pr-4 ${selected.has(r.stock_item_id) ? 'bg-[var(--color-paper-2)]' : ''}`}>
                    <div className="flex items-start gap-1">
                        <SelectBox row={r} selected={selected} toggle={toggle} locked={locked} />
                        <div className="min-w-0 flex-1 pt-2.5">
                            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                                <div className="min-w-0">
                                    <p className="font-bold text-[16px] leading-7">{r.name}</p>
                                    <p className="text-[14px] leading-6 text-[var(--color-neutral)]">{catLabel(r.category)}</p>
                                </div>
                                <StateCell row={r} />
                            </div>
                            <dl className="mt-2 grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-2 pt-2 border-t border-[var(--color-paper-3)]">
                                <div>
                                    <dt className={label}>นับล่าสุด</dt>
                                    <dd className={value}><CountCell row={r} now={now} /></dd>
                                </div>
                                <div>
                                    <dt className={label}>ใช้ตามสูตร 14 วัน</dt>
                                    <dd className={value}><Q>{fmtQty(r.usage_14d, r)}</Q></dd>
                                </div>
                                <div>
                                    <dt className={label}>ความแม่นสูตร</dt>
                                    <dd className={value}><AccuracyCell row={r} fmtQty={fmtQty} /></dd>
                                </div>
                                <div>
                                    <dt className={label}>{r.deduct_live_since ? 'รอตัด · คงเหลือ' : `${SINCE_COUNT_LABEL} · คงเหลือ`}</dt>
                                    <dd className={value}>
                                        <span className="block"><Q>{pendingText(r, fmtQty)}</Q></span>
                                        <BalanceCell row={r} fmtQty={fmtQty} />
                                    </dd>
                                </div>
                            </dl>
                        </div>
                    </div>
                </li>
            ))}
        </ul>
    );
}

function StartOption({ id, value, checked, onChange, disabled }) {
    const opt = START_OPTIONS[value];
    return (
        <label htmlFor={id} className={`flex items-start gap-3 min-h-[48px] px-4 py-3 ${checked ? 'bg-[var(--color-paper-2)]' : 'bg-[var(--color-paper)] hover:bg-[var(--color-paper-2)]'} ${disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'}`}>
            <input
                id={id}
                type="radio"
                name="live-start"
                value={value}
                checked={checked}
                disabled={disabled}
                onChange={() => onChange(value)}
                className={`mt-1 w-5 h-5 shrink-0 accent-[var(--color-ink)] cursor-pointer ${FOCUS}`}
            />
            <span className="min-w-0">
                <span className="block font-bold text-[16px] leading-7">{opt.label}</span>
                <span className="block text-[14px] leading-6 text-[var(--color-muted)]">{opt.note}</span>
            </span>
        </label>
    );
}

function ConfirmDialog({ confirm, posting, busy, fmtQty, onCancel, onConfirm }) {
    const live = confirm.kind === 'live';
    const [start, setStart] = useState(DEFAULT_START);
    const fromLastCount = live && START_OPTIONS[start].fromLastCount;
    const s = summarizeGoLive(confirm.rows, { fromLastCount });
    const needsUpdate = !!confirm.needsUpdate;
    const tiles = fromLastCount
        ? [['รายการ', s.count, false], ['ยังไม่พร้อม', s.notReady, s.notReady > 0], [NEGATIVE_LABEL, s.negative, s.negative > 0]]
        : [['รายการ', s.count, false], ['ยังไม่พร้อม', s.notReady, s.notReady > 0]];

    useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape' && !busy) onCancel(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [busy, onCancel]);

    return createPortal(
        <div className="fixed inset-0 z-[60] bg-[oklch(21.78%_0_0/0.45)] flex items-end sm:items-center justify-center sm:p-4" onClick={() => !busy && onCancel()}>
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="live-confirm-title"
                onClick={e => e.stopPropagation()}
                className="w-full sm:max-w-xl max-h-[92dvh] flex flex-col bg-[var(--color-paper)] border border-[var(--color-rule)] text-[var(--color-ink)] font-sans"
            >
                <header className="shrink-0 px-4 py-3 border-b border-[var(--color-rule)]">
                    <h2 id="live-confirm-title" className="font-bold text-[20px] leading-8">
                        {live ? `เปิดตัดจริง ${s.count} รายการ` : `กลับเป็นโหมดเงา ${s.count} รายการ`}
                    </h2>
                </header>

                {/* One scroll area between header and footer: on a phone the start options and
                    notes would otherwise leave the item list one row high. */}
                <div className="flex-1 min-h-0 overflow-y-auto">
                {live && (
                    <fieldset className="shrink-0 border-b border-[var(--color-rule)] divide-y divide-[var(--color-rule)]">
                        <legend className="sr-only">เริ่มตัดจากไหน</legend>
                        {Object.keys(START_OPTIONS).map(key => (
                            <StartOption key={key} id={`live-start-${key}`} value={key} checked={start === key}
                                onChange={setStart} disabled={busy} />
                        ))}
                    </fieldset>
                )}

                {live && (
                    <div className={`shrink-0 grid ${tiles.length === 3 ? 'grid-cols-3' : 'grid-cols-2'} border-b border-[var(--color-rule)] divide-x divide-[var(--color-rule)]`}>
                        {tiles.map(([l, n, warn]) => (
                            <div key={l} className="px-4 py-3 min-w-0">
                                <span className="block text-[14px] leading-6 text-[var(--color-neutral)]">{l}</span>
                                <span className={`block font-mono tabular-nums text-[24px] leading-8 font-medium ${warn ? 'text-[var(--brand-plum)]' : ''}`}>{n}</span>
                            </div>
                        ))}
                    </div>
                )}

                <div className="shrink-0 px-4 py-3 border-b border-[var(--color-rule)] space-y-2 text-[16px] leading-7">
                    {live ? (
                        <>
                            <p>
                                {fromLastCount
                                    ? 'ยอดคงเหลือของแต่ละรายการจะลดลงเท่ายอดขายหลังนับในรอบถัดไป ภายใน 5 นาที จากนั้นขยับตามยอดขาย'
                                    : 'ยอดขายก่อนหน้านี้ไม่ถูกตัด ยอดขายหลังยืนยันจะถูกตัดจากสต๊อกทุก 5 นาที'}
                            </p>
                            {!posting && <p className="font-bold text-[var(--brand-plum)]">ระบบตัดจริงยังปิดอยู่ ยังไม่มีอะไรถูกตัดจนกว่าจะเปิดระบบ</p>}
                            {s.notReady > 0 && (
                                <p className="text-[var(--color-muted)]">
                                    {fromLastCount
                                        ? `${s.notReady} รายการยังไม่พร้อม ยอดหลังตัดอาจไม่ตรงของจริง ควรนับก่อน`
                                        : `${s.notReady} รายการยังไม่พร้อม ยอดที่ตัดต่อจากนี้อาจไม่ตรงของจริง ควรนับก่อน`}
                                </p>
                            )}
                            {s.noSalesPath > 0 && (
                                <p className="text-[var(--color-muted)]">{`${s.noSalesPath} รายการยอดขายไม่ตัด (ไม่มีเมนูใช้ หรือใช้เฉพาะในสูตรเบส) เปิดแล้วยอดไม่ขยับตามการขาย`}</p>
                            )}
                            {needsUpdate && <p role="status" className="font-bold">{START_OPTION_NEEDS_UPDATE}</p>}
                        </>
                    ) : (
                        <p>หยุดตัดรายการเหล่านี้ ยอดที่ตัดไปแล้วไม่คืน ยอดคงเหลือจะกลับมาขยับเฉพาะตอนรับของ เบิก และนับ</p>
                    )}
                </div>

                <ul className="divide-y divide-[var(--color-paper-3)]">
                    {confirm.rows.map(r => {
                        const meta = READINESS[r.readiness.state];
                        return (
                            <li key={r.stock_item_id} className="px-4 py-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 items-start">
                                <span className="min-w-0">
                                    <span className="block font-bold text-[16px] leading-7">{r.name}</span>
                                    {live && (r.readiness.state !== 'ready' || (fromLastCount && r.readiness.willGoNegative)) && (
                                        <span className="block text-[14px] leading-6 text-[var(--color-muted)]">
                                            {[r.readiness.state !== 'ready' ? meta.label : null, fromLastCount && r.readiness.willGoNegative ? NEGATIVE_LABEL : null].filter(Boolean).join(' · ')}
                                        </span>
                                    )}
                                </span>
                                {live && !fromLastCount ? (
                                    <span className="text-right text-[16px] leading-7">
                                        <span className="block"><Q>{fmtQty(r.current_quantity, r)}</Q></span>
                                        <span className="block text-[14px] leading-6 text-[var(--color-muted)]">ไม่เปลี่ยน</span>
                                    </span>
                                ) : live ? (
                                    <span className="text-right text-[16px] leading-7">
                                        <span className="block"><Q>{pendingText(r, fmtQty)}</Q></span>
                                        <span className="block text-[14px] leading-6 text-[var(--color-muted)]">
                                            เหลือ <span className={`${r.readiness.willGoNegative ? 'font-bold text-[var(--brand-plum)]' : ''}`}><Q>{fmtQty(r.projected_qty, r)}</Q></span>
                                        </span>
                                    </span>
                                ) : (
                                    <span className="text-right text-[16px] leading-7"><Q>{fmtQty(r.current_quantity, r)}</Q></span>
                                )}
                            </li>
                        );
                    })}
                </ul>
                </div>

                <footer className="shrink-0 grid grid-cols-2 gap-2 px-4 py-3 border-t border-[var(--color-rule)]">
                    <button type="button" onClick={onCancel} disabled={busy} className={BTN_OUTLINE}>ยกเลิก</button>
                    <button type="button" onClick={() => onConfirm(start)} disabled={busy || needsUpdate} className={live ? BTN_PRIMARY : BTN_PLUM}>
                        {busy ? 'กำลังบันทึก...' : live ? 'ยืนยันเปิดตัดจริง' : 'ยืนยันกลับเป็นโหมดเงา'}
                    </button>
                </footer>
            </div>
        </div>,
        document.body
    );
}
