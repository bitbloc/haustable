// Profit and cost for the selected day / month / year (owner request 2026-12-01):
// sales next to purchases (food cost), HR labour, other expenses and ads.
// Food cost = raw-material purchase bills (owner decision); recipe cost is a comparison only.
// Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5
import { useEffect, useRef, useState } from 'react'
import { AdminSkeletonRows } from '../AdminKit'
import { getCleanCategoryLabel } from '../../../utils/expenseConstants'
import { loadProfitCost } from '../../../utils/financialCosts'

const THAI_MONTHS_SHORT = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']
const monthLabel = (ym) => {
    const [y, m] = String(ym).split('-').map(Number)
    return `${THAI_MONTHS_SHORT[m - 1]} ${y + 543}`
}
const dayLabel = (d) => {
    const [y, m, day] = String(d).split('-').map(Number)
    return `${day} ${THAI_MONTHS_SHORT[m - 1]} ${y + 543}`
}
const baht = (n) => {
    const v = Math.round(Number(n) || 0)
    return `${v < 0 ? '−' : ''}฿${Math.abs(v).toLocaleString('th-TH')}`
}
const pctText = (n) => (n === null || n === undefined ? '—' : `${n.toLocaleString('th-TH', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`)

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-plum)]'

function periodTitle(filterMode, { selectedDate, selectedMonth, selectedYear }) {
    if (filterMode === 'day') return dayLabel(selectedDate)
    if (filterMode === 'month') return monthLabel(selectedMonth)
    return `ปี ${Number(selectedYear) + 543}`
}

/** The period as one sum, on plum: sales minus each cost equals what is left. */
function BottomLine({ col }) {
    const term = (label, value, sign = '') => (
        <div className="min-w-0">
            <span className="block text-sm leading-6 text-[var(--on-plum-2)]">{label}</span>
            <span className="block font-mono tabular-nums text-xl leading-8 text-[var(--cream)]">{sign}{value}</span>
        </div>
    )
    return (
        <section aria-label="สรุปกำไรและต้นทุน" className="bg-[var(--brand-plum)] text-[var(--cream)] p-5 sm:p-6">
            <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-x-6 gap-y-4 items-end">
                {term('ยอดขายสุทธิ', baht(col.net))}
                {term('ค่าซื้อวัตถุดิบ', baht(col.rawMaterial), '− ')}
                {term(col.laborSource === 'hr' ? 'ค่าแรง (HR)' : 'ค่าแรงที่บันทึก', col.laborSource ? baht(col.labor) : 'ไม่มีข้อมูล', col.laborSource ? '− ' : '')}
                {term('ค่าใช้จ่ายอื่นและโฆษณา', baht(col.otherTotal + col.ads), '− ')}
                <div className="min-w-0 col-span-2 md:col-span-4 lg:col-span-1 pt-4 border-t border-[var(--brand-plum-3)] lg:pt-0 lg:border-t-0 lg:border-l lg:pl-6">
                    <span className="block text-sm leading-6 text-[var(--on-plum-2)]">เหลือ</span>
                    <span className="block font-mono tabular-nums text-[32px] leading-10 font-medium text-[var(--cream)]">{baht(col.result)}</span>
                </div>
            </div>
        </section>
    )
}

/** Four ratios to sales, each with its baht amount under it. */
function Ratios({ col }) {
    const cells = [
        { key: 'food', label: 'Food cost (บิลซื้อ)', value: pctText(col.rawPct), note: baht(col.rawMaterial) },
        { key: 'labour', label: 'ค่าแรง', value: col.laborSource ? pctText(col.laborPct) : '—', note: col.laborSource ? baht(col.labor) : 'ไม่มีข้อมูล', text: !col.laborSource },
        { key: 'prime', label: 'Prime cost', value: pctText(col.primePct), note: 'วัตถุดิบรวมค่าแรง', text: true },
        { key: 'ads', label: 'ค่าโฆษณา', value: col.ads > 0 ? pctText(col.adsPct) : '—', note: col.ads > 0 ? baht(col.ads) : 'ยังไม่ได้บันทึก', text: !(col.ads > 0) },
    ]
    return (
        <dl className="grid grid-cols-2 lg:grid-cols-4 border-t border-l border-[var(--color-rule)]">
            {cells.map((c) => (
                <div key={c.key} className="border-r border-b border-[var(--color-rule)] bg-[var(--color-paper)] px-4 py-3 min-w-0">
                    <dt className="text-sm leading-6 text-[var(--color-neutral)]">{c.label}</dt>
                    <dd className="font-mono tabular-nums text-2xl leading-8 font-medium text-[var(--color-ink)]">{c.value}</dd>
                    <dd className={`text-sm leading-6 text-[var(--color-neutral)] ${c.text ? '' : 'font-mono tabular-nums'}`}>{c.note}</dd>
                </div>
            ))}
        </dl>
    )
}

/** Amount with its share of sales under it. */
function Cell({ amount, pct, strong = false, empty }) {
    return (
        <td className="px-3 py-2 text-right align-top whitespace-nowrap">
            {empty ? (
                <span className="text-base leading-6 text-[var(--color-neutral)]">{empty}</span>
            ) : (
                <>
                    <span className={`block font-mono tabular-nums text-base leading-6 ${strong ? 'font-medium text-[var(--color-ink)]' : 'text-[var(--color-ink)]'}`}>{baht(amount)}</span>
                    {pct !== undefined && <span className="block font-mono tabular-nums text-sm leading-5 text-[var(--color-neutral)]">{pctText(pct)}</span>}
                </>
            )}
        </td>
    )
}

/** Months as rows, so a year reads down the page; the total row closes it. */
function MonthTable({ columns, total, totalLabel }) {
    const rows = total ? [...columns, { ...total, isTotal: true }] : columns
    return (
        <div className="border border-[var(--color-rule)] bg-[var(--color-paper)] overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse">
                <caption className="sr-only">กำไรและต้นทุนรายเดือน</caption>
                <thead>
                    <tr className="border-b border-[var(--color-rule)] bg-[var(--color-paper-2)]">
                        {['เดือน', 'ยอดขาย', 'วัตถุดิบ', 'ค่าแรง', 'Prime cost', 'ค่าใช้จ่ายอื่น', 'โฆษณา', 'เหลือ'].map((h, i) => (
                            <th key={h} scope="col" className={`px-3 py-2 text-sm leading-6 font-semibold text-[var(--color-ink)] whitespace-nowrap ${i === 0 ? 'text-left sticky left-0 bg-[var(--color-paper-2)]' : 'text-right'}`}>{h}</th>
                        ))}
                    </tr>
                </thead>
                <tbody className="divide-y divide-[var(--color-rule)]">
                    {rows.map((c) => (
                        <tr key={c.key} className={c.isTotal ? 'border-t-2 border-[var(--color-ink)] bg-[var(--color-paper-2)]' : ''}>
                            <th scope="row" className={`px-3 py-2 text-left align-top text-base leading-6 font-medium text-[var(--color-ink)] whitespace-nowrap sticky left-0 ${c.isTotal ? 'bg-[var(--color-paper-2)]' : 'bg-[var(--color-paper)]'}`}>
                                {c.isTotal ? totalLabel : monthLabel(c.key)}
                            </th>
                            <Cell amount={c.net} strong />
                            <Cell amount={c.rawMaterial} pct={c.rawPct} />
                            <Cell amount={c.labor} pct={c.laborPct} empty={c.laborSource ? null : 'ไม่มีข้อมูล'} />
                            <Cell amount={c.prime} pct={c.primePct} />
                            <Cell amount={c.otherTotal} pct={c.net > 0 ? Math.round((c.otherTotal / c.net) * 1000) / 10 : null} />
                            <Cell amount={c.ads} empty={c.ads > 0 ? null : '—'} />
                            <Cell amount={c.result} pct={c.resultPct} strong />
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    )
}

function Panel({ title, note, children }) {
    return (
        <div className="border border-[var(--color-rule)] bg-[var(--color-paper)] min-w-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 px-4 pt-3 pb-2">
                <h3 className="text-base font-semibold leading-6 text-[var(--color-ink)]">{title}</h3>
                {note && <span className="text-sm leading-6 text-[var(--color-neutral)]">{note}</span>}
            </div>
            <div className="px-4 pb-4">{children}</div>
        </div>
    )
}

function OtherExpenses({ col }) {
    const rows = [...col.other, ...(col.ads > 0 ? [{ id: 'marketing', label: getCleanCategoryLabel('marketing'), amount: col.ads }] : [])]
    if (!rows.length) return <p className="text-base leading-6 text-[var(--color-neutral)]">ยังไม่มีค่าใช้จ่ายอื่นที่บันทึกในช่วงนี้</p>
    return (
        <dl className="divide-y divide-[var(--color-rule)]">
            {rows.map((r) => (
                <div key={r.id} className="flex items-baseline justify-between gap-4 py-2">
                    <dt className="text-base leading-6 text-[var(--color-ink)] min-w-0">{r.label}</dt>
                    <dd className="font-mono tabular-nums text-base leading-6 text-[var(--color-ink)] shrink-0">{baht(r.amount)}</dd>
                </div>
            ))}
        </dl>
    )
}

function RecipeCompare({ col }) {
    if (col.recipePct === null) {
        return <p className="text-base leading-6 text-[var(--color-neutral)]">ช่วงนี้ยังไม่มีรายการขายที่มีต้นทุนตามสูตร (เริ่มบันทึก 24 พ.ย. 2569)</p>
    }
    return (
        <div className="space-y-2">
            <p className="font-mono tabular-nums text-2xl leading-8 font-medium text-[var(--color-ink)]">{pctText(col.recipePct)}</p>
            <p className="text-base leading-6 text-[var(--color-ink)]">
                ต้นทุนตามสูตร {baht(col.recipeCost)} ของยอดขายเมนูที่มีสูตร
            </p>
            <p className="text-sm leading-6 text-[var(--color-neutral)]">
                ครอบคลุม {pctText(col.recipeCoveragePct)} ของยอดขายรายการ ถ้าบิลซื้อสูงกว่าตัวเลขนี้มาก ส่วนต่างคือของเสีย ของหาย หรือของที่ซื้อตุนไว้
            </p>
        </div>
    )
}

function notesFor(data, filterMode) {
    const notes = []
    const { columns, period, hrAvailable, isDay, partialMonth } = data
    const missing = new Map()
    for (const c of columns) for (const cat of c.missing) missing.set(cat, [...(missing.get(cat) || []), c.key])
    for (const [cat, months] of missing) {
        notes.push(`ยังไม่ได้ลง${getCleanCategoryLabel(cat)}: ${months.map(monthLabel).join(', ')} ผลที่เหลือของเดือนเหล่านี้จึงสูงกว่าความจริง`)
    }
    if (!hrAvailable) notes.push('อ่านระบบ HR ไม่ได้ ใช้ค่าจ้างที่บันทึกในหมวดเงินเดือนแทน (ถ้ามี)')
    if (period && !(period.ads > 0)) notes.push('ยังไม่มีค่าโฆษณาที่บันทึกในหมวดโฆษณาและการตลาด ตัวเลขนี้จึงยังไม่รวมค่าแอด')
    if (isDay) notes.push('รายวัน: บิลซื้อคือของที่ซื้อวันนั้น ไม่ใช่ของที่ใช้ และค่าแรงเป็นค่าประมาณ ดูรายเดือนเพื่อตัดสินใจ')
    else notes.push('ยังไม่ได้หักสต็อกคงเหลือ เดือนที่ซื้อตุนของ food cost จะสูง เดือนถัดไปจะต่ำ ดูค่ารวมหลายเดือนประกอบ')
    if (partialMonth && !isDay) notes.push('เดือนปัจจุบันยังไม่จบ ค่าแรงนับถึงวันนี้')
    if (filterMode !== 'day' && columns.some((c) => c.laborSource === 'hr')) notes.push('ค่าแรงเป็นยอดก่อนหักจากระบบ HR (ต้นทุนของร้าน) ไม่นับหมวดเงินเดือนที่บันทึกซ้ำ')
    notes.push('ไม่รวมบิล LINE MAN (ตัดสต็อกเท่านั้น) วัตถุดิบที่ใช้กับ LINE MAN อยู่ในบิลซื้อ')
    return notes
}

export default function ProfitCostPanel({ filterMode, selectedDate, selectedMonth, selectedYear, compact = false, onOpenFull }) {
    // The result remembers which view it was loaded for; a different view reads as loading.
    const viewKey = `${filterMode}|${selectedDate}|${selectedMonth}|${selectedYear}|${compact}`
    const [result, setResult] = useState({ key: null, data: null, error: false })
    const seq = useRef(0)

    useEffect(() => {
        const mine = ++seq.current
        loadProfitCost(filterMode, { selectedDate, selectedMonth, selectedYear }, { compact })
            .then((res) => { if (mine === seq.current) setResult({ key: viewKey, data: res, error: false }) })
            .catch((err) => {
                console.warn('[profit-cost]', err?.message || err)
                if (mine === seq.current) setResult({ key: viewKey, data: null, error: true })
            })
    }, [viewKey, filterMode, selectedDate, selectedMonth, selectedYear, compact])

    const state = result.key !== viewKey ? 'loading' : result.error ? 'error' : 'done'
    const data = state === 'done' ? result.data : null
    const title = periodTitle(filterMode, { selectedDate, selectedMonth, selectedYear })
    const col = data?.period

    return (
        <section aria-labelledby="profit-cost-title" className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2 pt-4 border-t-2 border-[var(--color-ink)]">
                <div className="min-w-0">
                    <h2 id="profit-cost-title" className="font-[family-name:var(--font-display)] font-normal text-[28px] leading-10 text-[var(--color-ink)]">กำไรและต้นทุน</h2>
                    <p className="text-base leading-6 text-[var(--color-neutral)]">{title} · ต้นทุนอาหารจากบิลซื้อวัตถุดิบ ค่าแรงจากระบบ HR</p>
                </div>
                {compact && onOpenFull && (
                    <button
                        type="button"
                        onClick={onOpenFull}
                        className={`min-h-12 px-4 border border-[var(--brand-plum)] text-[var(--brand-plum)] text-base font-semibold leading-6 hover:bg-[var(--color-paper-2)] active:opacity-80 transition-colors duration-150 ${FOCUS}`}
                    >
                        ดูตารางกำไรและต้นทุน
                    </button>
                )}
            </div>

            {state === 'loading' && <AdminSkeletonRows rows={compact ? 3 : 6} />}
            {state === 'error' && (
                <p className="text-base leading-6 text-[var(--error-red)]">โหลดตัวเลขกำไรและต้นทุนไม่สำเร็จ ลองรีเฟรชหน้าอีกครั้ง</p>
            )}
            {state === 'done' && !col && (
                <p className="text-base leading-6 text-[var(--color-neutral)]">ช่วงนี้ยังไม่มีข้อมูล</p>
            )}
            {state === 'done' && col && (
                <>
                    <BottomLine col={col} />
                    <Ratios col={col} />
                    {compact ? (
                        <p className="text-sm leading-6 text-[var(--color-neutral)]">ยอดเงินจากบิลที่ชำระแล้วและค่าใช้จ่ายที่บันทึก ดูรายละเอียดและข้อควรรู้ในแท็บกำไรและต้นทุน</p>
                    ) : (
                        <>
                            {data.columns.length > 1 && (
                                <MonthTable
                                    columns={data.columns}
                                    total={data.total}
                                    totalLabel={filterMode === 'year' ? 'ทั้งปี' : `รวม ${data.columns.length} เดือน`}
                                />
                            )}
                            <div className="grid gap-4 lg:grid-cols-2">
                                <Panel title="ค่าใช้จ่ายอื่นตามหมวด" note={title}>
                                    <OtherExpenses col={col} />
                                </Panel>
                                <Panel title="ต้นทุนตามสูตร (ตัวเทียบ)" note="ไม่ใช้คิดกำไร">
                                    <RecipeCompare col={col} />
                                </Panel>
                            </div>
                            <Panel title="ข้อควรรู้">
                                <ul className="list-disc pl-5 space-y-1">
                                    {notesFor(data, filterMode).map((n) => (
                                        <li key={n} className="text-base leading-6 text-[var(--color-ink)]">{n}</li>
                                    ))}
                                </ul>
                            </Panel>
                        </>
                    )}
                </>
            )}
        </section>
    )
}
