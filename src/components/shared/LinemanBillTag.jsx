/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 · component: LinemanBillTag · theme: Brand v2 plum */
import React from 'react'
import { linemanDisplay } from '../../utils/linemanDisplay'

/**
 * The one LINE MAN mark for the back office: two cells divided by a 1px plum rule,
 * "LINE MAN" on plum and the order code on cream, both DM Mono. No icon, no green.
 * Renders nothing for a bill that is not a LINE MAN bill.
 */
export function LinemanTag({ booking, size = 'md', className = '' }) {
    const lm = linemanDisplay(booking)
    if (!lm) return null
    // md sits beside other 11-12px row tags; lg is the title of a bill detail / slip view
    const sizeClass = size === 'lg' ? 'text-sm' : 'text-xs'
    return (
        <span
            className={`inline-flex items-stretch shrink-0 rounded-md border border-[var(--brand-plum)] overflow-hidden font-mono ${sizeClass} leading-normal whitespace-nowrap ${className}`}
            title={`${lm.title} · ${lm.note}`}
        >
            <span className="px-1.5 py-0.5 bg-[var(--brand-plum)] text-[var(--color-paper)] font-medium">
                {lm.label}
            </span>
            {lm.code && (
                <span className="px-1.5 py-0.5 bg-[var(--color-paper)] text-[var(--brand-plum)] font-medium border-l border-[var(--brand-plum)]">
                    {lm.code}
                </span>
            )}
        </span>
    )
}

/**
 * What a LINE MAN bill shows in place of its amount: "ตัดสต๊อก", or with `long` the full
 * note "ไม่นับยอดร้าน ตัดสต๊อกเท่านั้น". Thai text, plum, upright. `className` sets the size.
 */
export function LinemanStockOnly({ booking, long = false, className = '' }) {
    const lm = linemanDisplay(booking)
    if (!lm) return null
    return (
        <span className={`font-sans font-semibold text-[var(--brand-plum)] leading-normal ${className}`}>
            {long ? lm.note : lm.amountLabel}
        </span>
    )
}

export default LinemanTag
