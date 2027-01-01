// "เทียบกับเดือนที่แล้ว" in /admin/monthly-report: this month against the same dates of the
// month before (owner request 2026-12-16). Figures come from utils/monthlyComparison.js.
// Changes are signed numbers, never red or green: more cost or fewer bills is the owner's call.
// Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5

const THAI_MONTHS_SHORT = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']
const shortMonth = (ym) => THAI_MONTHS_SHORT[Number(ym.slice(5, 7)) - 1]

const num = (n, digits = 0) => Math.abs(n).toLocaleString('th-TH', { maximumFractionDigits: digits })
const sign = (n) => (n > 0 ? '+' : n < 0 ? '−' : '')
const baht = (n) => `${n < 0 ? '−' : ''}฿${num(Math.round(n))}`
const count = (n) => num(Math.round(n))
const signedBaht = (n) => (Math.round(n) === 0 ? 'เท่าเดิม' : `${sign(n)}฿${num(Math.round(n))}`)
const signedCount = (n) => (Math.round(n) === 0 ? 'เท่าเดิม' : `${sign(n)}${num(Math.round(n))}`)
const signedPct = (n) => `${sign(n)}${num(n, 1)}%`

/** "1–15 ธ.ค. เทียบ 1–15 พ.ย." for a running month, "ธ.ค. เทียบ พ.ย. ทั้งเดือน" for a finished one. */
export function windowLabel({ month, prevMonth, days, prevDays, partial }) {
    if (!partial) return `${shortMonth(month)} เทียบ ${shortMonth(prevMonth)} ทั้งเดือน`
    const range = (d) => (d > 1 ? `1–${d}` : '1')
    return `${range(days)} ${shortMonth(month)} เทียบ ${range(prevDays)} ${shortMonth(prevMonth)}`
}

/** One line under the month's sales figure. */
export function salesChangeLabel(comparison) {
    if (!comparison) return 'ยังไม่มีวันที่ปิดยอดให้เทียบ'
    if (!comparison.hasPrev) return 'ไม่มีข้อมูลเดือนก่อน'
    return `${signedPct(comparison.change.net.pct)} (${windowLabel(comparison.window)})`
}

const COLS = 'grid grid-cols-3 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] pdf:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-x-4'

/**
 * Four columns from tablet up; on a phone the label takes its own line above the three figures.
 * rows: { key, label, cur, prev, diff, curNote, prevNote, diffNote, strong }
 */
function CompareTable({ rows, window, caption, firstHeader }) {
    return (
        <div role="table" aria-label={caption}>
            <div role="row" className={`${COLS} pb-2 border-b border-[var(--color-rule)] text-sm leading-6 text-[var(--color-neutral)]`}>
                <span role="columnheader" className="sr-only sm:not-sr-only pdf:not-sr-only">{firstHeader}</span>
                <span role="columnheader" className="text-right">{shortMonth(window.month)}</span>
                <span role="columnheader" className="text-right">{shortMonth(window.prevMonth)}</span>
                <span role="columnheader" className="text-right">ต่าง</span>
            </div>
            {rows.map((r) => (
                <div role="row" key={r.key} className={`${COLS} py-2 pdf:py-1 items-start border-b last:border-b-0 ${r.strong ? 'border-t-2 border-t-[var(--color-ink)] -mt-px border-b-[var(--color-rule)]' : 'border-[var(--color-rule)]'}`}>
                    <span role="rowheader" className={`col-span-3 sm:col-span-1 pdf:col-span-1 text-base leading-6 text-[var(--color-ink)] min-w-0 ${r.strong ? 'font-semibold' : ''}`}>{r.label}</span>
                    <Figure value={r.cur} note={r.curNote} strong={r.strong} />
                    <Figure value={r.prev} note={r.prevNote} muted />
                    <Figure value={r.diff} note={r.diffNote} strong />
                </div>
            ))}
        </div>
    )
}

function Figure({ value, note, strong, muted }) {
    const isText = typeof value === 'string' && /[ก-฾เ-๛]/.test(value)
    return (
        <span role="cell" className="text-right min-w-0">
            <span className={`block leading-6 ${isText ? 'text-sm text-[var(--color-neutral)]' : `text-base font-mono tabular-nums whitespace-nowrap ${strong ? 'font-medium' : ''} ${muted ? 'text-[var(--color-muted)]' : 'text-[var(--color-ink)]'}`}`}>{value}</span>
            {note && <span className="block text-sm leading-5 tabular-nums text-[var(--color-neutral)]">{note}</span>}
        </span>
    )
}

function Box({ title, note, wide, table, children }) {
    return (
        <div data-pdf-panel className={`border border-[var(--color-rule)] bg-[var(--color-paper)] ${wide ? 'lg:col-span-2' : ''} ${wide || table ? 'pdf:col-span-2' : ''}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 px-4 pt-3 pb-2">
                {/* nowrap: the PNG export draws a wider fallback font into frozen widths and would wrap these onto the table */}
                <h3 className="text-base font-semibold leading-6 text-[var(--color-ink)] whitespace-nowrap">{title}</h3>
                {note && <span className="text-sm leading-6 text-[var(--color-neutral)] whitespace-nowrap">{note}</span>}
            </div>
            <div className="px-4 pb-4">{children}</div>
        </div>
    )
}

// From a tiny base a percentage says nothing (+2,000%): the baht figure stands alone.
const PCT_MAX = 300
const pctNote = (change) => (change && change.pct !== null && Math.abs(change.pct) <= PCT_MAX && Math.round(change.diff) !== 0 ? signedPct(change.pct) : null)

const moneyRow = (key, label, cur, prev, change, extra = {}) => ({
    key, label, cur: baht(cur), prev: baht(prev),
    diff: change ? signedBaht(change.diff) : '—',
    diffNote: pctNote(change),
    ...extra,
})

const countRow = (key, label, cur, prev, change) => ({
    key, label, cur: count(cur), prev: count(prev), diff: signedCount(change.diff),
    diffNote: pctNote(change),
})

const points = (a, b) => (a === null || b === null ? null : `${sign(a - b)}${num(a - b, 1)} จุด`)
const ofSales = (p) => (p === null ? null : `${num(p, 1)}%`)

function summaryRows(c) {
    const { cur, prev, change } = c
    const rows = [
        moneyRow('net', 'ยอดขายสุทธิ', cur.net, prev.net, change.net),
        countRow('days', 'วันที่เปิดขาย', cur.openDays, prev.openDays, { diff: cur.openDays - prev.openDays, pct: null }),
        moneyRow('perDay', 'เฉลี่ยต่อวันที่เปิด', cur.perOpenDay, prev.perOpenDay, change.perOpenDay),
    ]
    if (c.billDetail) {
        rows.push(
            countRow('bills', 'จำนวนบิล', cur.bills, prev.bills, change.bills),
            countRow('pax', 'ลูกค้า', cur.pax, prev.pax, change.pax),
            moneyRow('perBill', 'เฉลี่ยต่อบิล', cur.perBill, prev.perBill, change.perBill),
        )
    }
    rows.push(moneyRow('raw', 'วัตถุดิบที่ซื้อ', cur.rawMaterial, prev.rawMaterial, change.rawMaterial, {
        curNote: ofSales(cur.rawPct), prevNote: ofSales(prev.rawPct), diffNote: points(cur.rawPct, prev.rawPct),
    }))
    if (c.laborSource) {
        rows.push(moneyRow('labor', 'ค่าแรง', cur.labor, prev.labor, change.labor, {
            curNote: ofSales(cur.laborPct), prevNote: ofSales(prev.laborPct), diffNote: points(cur.laborPct, prev.laborPct),
        }))
    }
    // A month without its rent or bills recorded is not really cheaper: no percentage on those rows.
    const incomplete = c.categories.some((x) => x.missingCur !== x.missingPrev) ? { diffNote: 'ลงไม่ครบ' } : {}
    rows.push(
        moneyRow('other', 'ค่าใช้จ่ายอื่น', cur.otherExpenses, prev.otherExpenses, change.otherExpenses, incomplete),
        moneyRow('left', c.laborSource ? 'เหลือ' : 'เหลือก่อนหักค่าแรง', cur.left, prev.left, change.left, { ...incomplete, strong: true }),
    )
    return rows
}

function Movers({ rows, empty }) {
    if (!rows.length) return <p className="text-base leading-6 text-[var(--color-neutral)]">{empty}</p>
    return (
        <ul className="divide-y divide-[var(--color-rule)]">
            {rows.map((r) => (
                <li key={r.name} className="flex items-start justify-between gap-4 py-2">
                    <span className="min-w-0">
                        <span className="block text-base leading-6 text-[var(--color-ink)] [overflow-wrap:anywhere]">{r.name}</span>
                        <span className="block text-sm leading-5 tabular-nums text-[var(--color-neutral)]">
                            {r.prevUnits === 0 ? `เดือนก่อนไม่ได้ขาย เดือนนี้ ${count(r.units)}`
                                : r.units === 0 ? `เดือนก่อน ${count(r.prevUnits)} เดือนนี้ไม่ได้ขาย`
                                    : `จำนวน ${count(r.prevUnits)} เป็น ${count(r.units)}`}
                        </span>
                    </span>
                    <span className="shrink-0 font-mono tabular-nums text-base leading-6 font-medium text-[var(--color-ink)]">{signedBaht(r.diff)}</span>
                </li>
            ))}
        </ul>
    )
}

function notesFor(c, laborPending) {
    const notes = []
    const named = (key) => c.categories.filter((x) => x[key]).map((x) => x.label)
    const missCur = named('missingCur'), missPrev = named('missingPrev')
    if (missCur.length) notes.push(`${shortMonth(c.window.month)} ยังไม่ได้ลง${missCur.join(' และ')} ยอดเหลือจึงสูงกว่าความจริง`)
    if (missPrev.length) notes.push(`${shortMonth(c.window.prevMonth)} ยังไม่ได้ลง${missPrev.join(' และ')} ยอดเหลือของเดือนนั้นจึงสูงกว่าความจริง`)
    if (c.lateExpenses) notes.push(`เดือนก่อนมีค่าใช้จ่ายที่ลงหลังวันที่ ${c.window.prevDays} อีก ${baht(c.lateExpenses.amount)} (${c.lateExpenses.labels.join(', ')}) ยังไม่รวมในตารางนี้ทั้งสองเดือน`)
    if (!c.laborSource) notes.push(laborPending ? 'กำลังโหลดค่าแรงจากระบบ HR' : 'ยังไม่มีค่าแรงครบทั้งสองเดือน ยอดเหลือจึงยังไม่หักค่าแรง')
    if (c.laborSource === 'expense') notes.push('อ่านระบบ HR ไม่ได้ ค่าแรงมาจากหมวดเงินเดือนที่บันทึกในหลังบ้าน')
    if (!c.billDetail) notes.push('ข้อมูลบางส่วนมาจาก POS เก่าซึ่งเป็นยอดรวมต่อวัน จึงไม่เทียบจำนวนบิล ลูกค้า และเมนู')
    notes.push(`% ใต้วัตถุดิบ${c.laborSource ? 'และค่าแรง' : ''}คือสัดส่วนต่อยอดขาย`)
    notes.push('วัตถุดิบคือยอดที่ซื้อในช่วงนั้น เดือนที่ซื้อตุนจะดูสูงกว่าที่ใช้จริง')
    return notes
}

/** `comparison` is the output of withLabor(). Renders the boxes; the page supplies the group title. */
export default function MonthComparison({ comparison: c, laborPending }) {
    if (!c) return <p className="text-base leading-6 text-[var(--color-neutral)] lg:col-span-2 pdf:col-span-2">วันนี้เป็นวันแรกของเดือน พรุ่งนี้จึงจะมีวันที่ปิดยอดแล้วให้เทียบ</p>
    if (!c.hasPrev) return <p className="text-base leading-6 text-[var(--color-neutral)] lg:col-span-2 pdf:col-span-2">เดือนก่อนไม่มีข้อมูลยอดขาย จึงยังเทียบไม่ได้</p>
    const days = (n) => `${n} วัน`
    return (
        <>
            <Box title="ภาพรวม" note={windowLabel(c.window)} wide>
                <CompareTable rows={summaryRows(c)} window={c.window} caption="ภาพรวมเทียบกับเดือนที่แล้ว" firstHeader="รายการ" />
                <ul className="mt-3 text-sm leading-6 text-[var(--color-neutral)] list-disc pl-5 space-y-1">
                    {notesFor(c, laborPending).map((n) => <li key={n}>{n}</li>)}
                </ul>
            </Box>
            <Box title="ค่าใช้จ่ายตามหมวด" note="ไม่รวมค่าแรง" table>
                {c.categories.length === 0 ? <p className="text-base leading-6 text-[var(--color-neutral)]">ยังไม่มีค่าใช้จ่ายที่บันทึก</p> : (
                    <CompareTable window={c.window} caption="ค่าใช้จ่ายตามหมวดเทียบกับเดือนที่แล้ว" firstHeader="หมวด"
                        rows={c.categories.map((x) => moneyRow(x.id, x.label, x.cur, x.prev, x.change, {
                            ...(x.missingCur ? { cur: 'ยังไม่ได้ลง' } : {}), ...(x.missingPrev ? { prev: 'ยังไม่ได้ลง' } : {}),
                        }))} />
                )}
            </Box>
            <Box title="ขายตามวันในสัปดาห์" note="เฉลี่ยต่อวันที่เปิด" table>
                <CompareTable window={c.window} caption="ยอดขายตามวันในสัปดาห์เทียบกับเดือนที่แล้ว" firstHeader="วัน"
                    rows={c.weekday.map((w) => moneyRow(w.label, `วัน${w.label}`, w.cur, w.prev, w.change, {
                        ...(w.curDays ? { curNote: days(w.curDays) } : { cur: 'ไม่ได้เปิด' }),
                        ...(w.prevDays ? { prevNote: days(w.prevDays) } : { prev: 'ไม่ได้เปิด' }),
                    }))} />
            </Box>
            {c.movers && (
                <>
                    <Box title="เมนูที่ขายเพิ่มมากที่สุด"><Movers rows={c.movers.up} empty="ไม่มีเมนูที่ขายเพิ่ม" /></Box>
                    <Box title="เมนูที่ขายลดมากที่สุด"><Movers rows={c.movers.down} empty="ไม่มีเมนูที่ขายลด" /></Box>
                </>
            )}
        </>
    )
}
