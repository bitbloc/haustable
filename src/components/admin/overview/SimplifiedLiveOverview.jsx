/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 · macrostructure: Workbench · theme: Atelier (Thai Modern OKLCH) */
import React, { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
// eslint-disable-next-line no-unused-vars
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion'
import { supabase } from '../../../lib/supabaseClient'
import { toast } from 'sonner'
import { getThaiDate, formatThaiTimeOnly, formatThaiDateOnly, calculateDurationMinutes, formatThaiDuration, formatThaiRelativeTime } from '../../../utils/timeUtils'
import { parseTableTransferInfo, isGhostPickupBooking, isInternalBlockBooking, isDuplicateGhostBooking } from '../../../utils/tableTransferHelper'
import { formatOrderItemOptions } from '../../../utils/menuHelper'
import { isLinemanBooking } from '../../../utils/linemanHelper'
import { linemanDisplay, linePriceText } from '../../../utils/linemanDisplay'
import { LinemanTag, LinemanStockOnly } from '../../shared/LinemanBillTag'
import { groupOrderItemsIntoRounds } from '../../../utils/orderRoundHelper'
import { playAdminOrderAlert } from '../../../utils/audioHelper'
import OnlineAdvanceOrdersHub from './OnlineAdvanceOrdersHub'
import { AdminFilterChips } from '../AdminKit'
import AdminPopover, { AdminPopoverGroup } from '../AdminPopover'

// Shared live clock listener to eliminate dozens of concurrent setInterval instances across table cards
const globalClockListeners = new Set()
let globalClockInterval = null
let currentGlobalNow = Date.now()

function subscribeGlobalClock(callback) {
    globalClockListeners.add(callback)
    if (!globalClockInterval) {
        globalClockInterval = setInterval(() => {
            currentGlobalNow = Date.now()
            globalClockListeners.forEach(fn => fn(currentGlobalNow))
        }, 15000)
    }
    return () => {
        globalClockListeners.delete(callback)
        if (globalClockListeners.size === 0 && globalClockInterval) {
            clearInterval(globalClockInterval)
            globalClockInterval = null
        }
    }
}

function useSharedLiveClock() {
    const [now, setNow] = useState(() => currentGlobalNow)
    useEffect(() => {
        return subscribeGlobalClock((t) => setNow(t))
    }, [])
    return now
}

/**
 * Isolated live relative time display using shared live clock
 */
function LiveRelativeTime({ timeIso, className = '' }) {
    const now = useSharedLiveClock()
    const text = formatThaiRelativeTime(timeIso, now)
    return <span className={className}>{text}</span>
}

/**
 * Isolated live duration display using shared live clock
 */
function LiveDuration({ startTime, className = '' }) {
    const now = useSharedLiveClock()
    const elapsedMins = calculateDurationMinutes(startTime, now)
    return <span className={className}>{formatThaiDuration(elapsedMins)}</span>
}

/**
 * Isolated duration badge with progressive stay colors using shared live clock
 */
function LiveDurationBadge({ startTime }) {
    const now = useSharedLiveClock()
    const elapsedMins = calculateDurationMinutes(startTime, now)
    
    let pillStyle = 'bg-[oklch(92%_0.012_140)] text-[oklch(35%_0.08_140)]'
    if (elapsedMins >= 75) {
        pillStyle = 'bg-[var(--brand-plum)] text-[var(--color-paper)]'
    } else if (elapsedMins >= 45) {
        pillStyle = 'bg-[oklch(75%_0.18_65)] text-[var(--color-ink)]'
    } else {
        pillStyle = 'bg-[oklch(45%_0.08_140)] text-[var(--color-paper)]'
    }

    return (
        <span className={`px-2 py-0.5 text-[11px] font-bold rounded-xs tabular-nums ${pillStyle}`}>
            {formatThaiDuration(elapsedMins)}
        </span>
    )
}

/**
 * Typography and Grid Scale Presets for Simplified Overview
 * Scaled across 4 distinct levels:
 * - sm: เล็ก (High density 4-6 cols, compact typography)
 * - md: กลาง (Regular/balanced 3-4 cols, standard readable typography)
 * - lg: ใหญ่ (Large/spacious 2-3 cols, high legibility typography)
 * - xl: Extra (Extra Large 1-2 cols, TV/Dashboard high-visibility typography)
 */
export const SIZE_CONFIGS = {
    sm: {
        id: 'sm',
        label: 'เล็ก',
        enLabel: 'Compact',
        gridCols: 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6',
        gridGap: 'gap-2.5 sm:gap-3',
        cardPadding: 'p-2.5 sm:p-3',
        tableName: 'text-lg sm:text-xl font-bold',
        paxTime: 'text-xs',
        liveTag: 'text-[11px] px-1.5 py-0.5',
        headerAmount: 'text-sm sm:text-base font-bold',
        alertBox: 'text-xs py-1 px-2',
        noteBox: 'text-[11px] py-0.5 px-2',
        orderCountHeader: 'text-xs font-bold',
        roundsBadge: 'text-[11px] px-1.5 py-0.5',
        roundBanner: 'text-[11px] py-0.5 px-1.5',
        itemQty: 'text-xs font-medium',
        itemName: 'text-xs',
        itemPrice: 'text-xs',
        itemSpacing: 'space-y-1',
        listMaxHeight: 'max-h-[220px]',
        footerLabel: 'text-xs font-bold',
        footerAmount: 'text-sm font-bold',
        tableRowPadding: 'py-2 px-2.5',
        tableHeading: 'text-xs',
        tableNameList: 'text-sm font-bold',
        tableAmountList: 'text-xs sm:text-sm font-bold',
        tableActionBtn: 'px-2 py-0.5 text-[11px]'
    },
    md: {
        id: 'md',
        label: 'กลาง',
        enLabel: 'Normal',
        gridCols: 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4',
        gridGap: 'gap-3.5 sm:gap-4',
        cardPadding: 'p-3.5 sm:p-4',
        tableName: 'text-xl sm:text-2xl font-bold',
        paxTime: 'text-xs sm:text-sm',
        liveTag: 'text-[11px] sm:text-[11px] px-2 py-0.5 font-bold',
        headerAmount: 'text-base sm:text-lg font-bold',
        alertBox: 'text-xs sm:text-sm py-1.5 px-2.5 font-semibold',
        noteBox: 'text-xs py-1 px-2.5',
        orderCountHeader: 'text-sm font-bold',
        roundsBadge: 'text-[11px] px-2 py-0.5',
        roundBanner: 'text-xs py-1 px-2',
        itemQty: 'text-xs sm:text-sm font-bold',
        itemName: 'text-xs sm:text-sm font-medium',
        itemPrice: 'text-xs sm:text-sm font-semibold',
        itemSpacing: 'space-y-1.5',
        listMaxHeight: 'max-h-[380px]',
        footerLabel: 'text-xs font-bold',
        footerAmount: 'text-base sm:text-lg font-bold',
        tableRowPadding: 'py-3 px-3',
        tableHeading: 'text-xs',
        tableNameList: 'text-base font-bold',
        tableAmountList: 'text-sm sm:text-base font-bold',
        tableActionBtn: 'px-2.5 py-1 text-xs'
    },
    lg: {
        id: 'lg',
        label: 'ใหญ่',
        enLabel: 'Large',
        gridCols: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3',
        gridGap: 'gap-4 sm:gap-5',
        cardPadding: 'p-4 sm:p-5',
        tableName: 'text-2xl sm:text-3xl font-bold',
        paxTime: 'text-sm sm:text-base',
        liveTag: 'text-xs px-2.5 py-1 font-bold',
        headerAmount: 'text-xl sm:text-2xl font-bold',
        alertBox: 'text-sm sm:text-base py-2 px-3 font-bold',
        noteBox: 'text-sm py-1.5 px-3',
        orderCountHeader: 'text-base font-bold',
        roundsBadge: 'text-xs px-2.5 py-0.5 font-bold',
        roundBanner: 'text-sm py-1.5 px-2.5 font-semibold',
        itemQty: 'text-sm sm:text-base font-bold',
        itemName: 'text-sm sm:text-base font-medium',
        itemPrice: 'text-sm sm:text-base font-semibold',
        itemSpacing: 'space-y-2',
        listMaxHeight: 'max-h-[500px]',
        footerLabel: 'text-sm font-bold',
        footerAmount: 'text-xl sm:text-2xl font-bold',
        tableRowPadding: 'py-3.5 px-3.5',
        tableHeading: 'text-xs sm:text-sm',
        tableNameList: 'text-lg font-bold',
        tableAmountList: 'text-base sm:text-lg font-bold',
        tableActionBtn: 'px-3 py-1.5 text-xs'
    },
    xl: {
        id: 'xl',
        label: 'Extra',
        enLabel: 'Extra Large',
        gridCols: 'grid-cols-1 sm:grid-cols-1 lg:grid-cols-2 xl:grid-cols-2',
        gridGap: 'gap-5 sm:gap-6',
        cardPadding: 'p-5 sm:p-6',
        tableName: 'text-3xl sm:text-4xl font-extrabold',
        paxTime: 'text-base sm:text-lg font-medium',
        liveTag: 'text-sm px-3 py-1 font-extrabold',
        headerAmount: 'text-2xl sm:text-3xl font-extrabold',
        alertBox: 'text-base sm:text-lg py-2.5 px-3.5 font-bold',
        noteBox: 'text-base py-2 px-3.5',
        orderCountHeader: 'text-lg sm:text-xl font-bold',
        roundsBadge: 'text-sm px-3 py-1 font-bold',
        roundBanner: 'text-base py-2 px-3 font-bold',
        itemQty: 'text-base sm:text-lg font-extrabold',
        itemName: 'text-base sm:text-lg font-semibold',
        itemPrice: 'text-base sm:text-lg font-bold',
        itemSpacing: 'space-y-2.5',
        listMaxHeight: 'max-h-[660px]',
        footerLabel: 'text-base font-bold',
        footerAmount: 'text-2xl sm:text-3xl font-extrabold',
        tableRowPadding: 'py-4 px-4',
        tableHeading: 'text-sm sm:text-base',
        tableNameList: 'text-xl font-extrabold',
        tableAmountList: 'text-lg sm:text-xl font-extrabold',
        tableActionBtn: 'px-3.5 py-2 text-sm font-bold'
    }
}

/**
 * Editorial High-Contrast Table Card (Rams Minimalist + Thai Modern OKLCH)
 * 3 Scanning Answers within 1 Second:
 * 1. Which Table? -> H4 Upright Display Bold (Top Left)
 * 2. Urgency / Kitchen Status? -> Left Accent Bar (Terracotta <= 10m / Muted 10-15m / Calm > 15m) + Relative dot under price
 * 3. Total Bill? -> Big Tabular Amount (Top Right)
 * 
 * Order Stream: Micro-Timeline from Newest to Oldest, collapsible older rounds, zero box-inside-box.
 * Footer: Control Bar with Item Count + [ดูบิลเต็ม] Action.
 */
function OverviewTableCard({
    item,
    cfg,
    onInspect,
    onDismissAlert,
    isLatestOrderOnFloor = false,
    hasRecentAlert = false
}) {
    const isOccupied = item.state.status === 'occupied'
    const isUpcoming = item.state.status === 'upcoming'
    const isBlocked = item.state.status === 'blocked'
    const orderItems = item.orderItems || []
    const guestCount = item.booking?.guest_count || item.table.capacity || 2
    const roundsInfo = item.orderRoundsInfo
    const hasMoreThan15Items = orderItems.length > 15
    const now = useSharedLiveClock()

    // The order list grows with its content up to the view's cap and is then cut off with a fade.
    // No scrollbar inside the card: a cut-off card says so in its footer and opens the full bill on tap.
    const listRef = useRef(null)
    const [isClipped, setIsClipped] = useState(false)
    useLayoutEffect(() => {
        const el = listRef.current
        const measure = () => {
            const clipped = Boolean(el) && el.scrollHeight > el.clientHeight + 1
            setIsClipped(prev => (prev === clipped ? prev : clipped))
        }
        measure()
        if (!el || typeof ResizeObserver === 'undefined') return undefined
        const observer = new ResizeObserver(measure)
        observer.observe(el)
        return () => observer.disconnect()
    })
    const listClip = isClipped
        ? { maskImage: 'linear-gradient(to bottom, black calc(100% - 40px), transparent)', WebkitMaskImage: 'linear-gradient(to bottom, black calc(100% - 40px), transparent)' }
        : undefined

    // A line that arrives while the card is on screen folds open instead of pushing the list down in one frame.
    // Lines present when the card first rendered are stamped 0 and never animate.
    const firstSeen = useRef(null)
    const isFirstRender = firstSeen.current === null
    if (isFirstRender) firstSeen.current = new Map()
    const rowIn = (id) => {
        if (id == null) return ''
        if (!firstSeen.current.has(id)) firstSeen.current.set(id, isFirstRender ? 0 : now || Date.now())
        const seenAt = firstSeen.current.get(id)
        return seenAt > 0 && (now || Date.now()) - seenAt < 1500 ? 'admin-row-in' : ''
    }

    // Urgency calculation based on elapsed minutes from latest order:
    // <= 10m: Fresh incoming order / new round (Quiet Pulse with animate-rams-breath)
    // 10-15m: Cooling down (Warm muted accent bar, completely still)
    // > 15m: Calm dining (Normal hairline border, neutral, completely still)
    const orderDiffMins = useMemo(() => {
        if (!isOccupied || !item.latestOrderTimeMs) return null
        return (now - item.latestOrderTimeMs) / 60000
    }, [isOccupied, item.latestOrderTimeMs, now])

    const isFreshOrder = Boolean(
        isOccupied && (
            (orderDiffMins !== null && orderDiffMins >= 0 && orderDiffMins <= 10) ||
            hasRecentAlert ||
            isLatestOrderOnFloor
        )
    )

    const urgency = useMemo(() => {
        if (!isOccupied || orderDiffMins === null) return 'calm'
        if (orderDiffMins <= 10) return 'urgent'
        if (orderDiffMins <= 15) return 'cooling'
        return 'calm'
    }, [isOccupied, orderDiffMins])

    let borderClass = 'border-[var(--color-rule)]'
    let bgClass = 'bg-[var(--color-paper)]'
    let leftAccentClass = 'border-l-[var(--color-rule)]'

    if (isOccupied) {
        if (item.hasCallBill || item.hasCallStaff) {
            borderClass = 'border-[var(--brand-plum)]'
            leftAccentClass = 'border-l-4 sm:border-l-[5px] border-l-[var(--brand-plum)] '
        } else if (isFreshOrder) {
            // First 10 minutes: Beacon pulse strictly on the left terracotta strip, text and card remain 100% solid
            borderClass = 'border-[var(--color-rule)]'
            leftAccentClass = 'border-l-4 sm:border-l-[6px] border-l-[var(--brand-plum)] animate-rams-strip-pulse'
        } else if (urgency === 'cooling') {
            // 10-15m: Still, warm muted accent
            leftAccentClass = 'border-l-4 sm:border-l-[5px] border-l-[oklch(75%_0.14_45)]'
        } else {
            // > 15m: Still, normal calm border
            leftAccentClass = 'border-l border-l-[var(--color-rule)]'
        }
    } else if (isUpcoming) {
        bgClass = 'bg-[var(--color-paper-2)]'
    } else if (isBlocked) {
        bgClass = 'bg-[var(--color-paper-2)]'
    }

    // Micro-timeline: reverse rounds so newest is on top
    const reversedRounds = useMemo(() => {
        if (!roundsInfo?.rounds || roundsInfo.rounds.length === 0) return []
        return [...roundsInfo.rounds].reverse()
    }, [roundsInfo])

    return (
        <div
            onClick={isOccupied ? () => onInspect(item) : undefined}
            className={`${cfg.cardPadding} rounded-xl border transition-colors duration-150 min-w-0 w-full overflow-hidden ${
                isOccupied ? 'cursor-pointer hover:border-[var(--color-ink)]' : 'cursor-default'
            } flex flex-col justify-between ${bgClass} ${borderClass} ${leftAccentClass}`}
        >
            {/* 1. Header (Magazine Editorial Hierarchy) */}
            <div>
                <div className="flex items-start justify-between pb-2 border-b border-[var(--color-paper-3)]">
                    {/* Left Column: Table Context */}
                    <div>
                        <div className="flex items-baseline gap-2 flex-wrap">
                            <span className={`tabular-nums ${cfg.tableName} ${
                                urgency === 'urgent' ? 'text-[var(--brand-plum)] font-black' : 'text-[var(--color-ink)] font-bold'
                            }`}>
                                {item.table.table_name}
                            </span>
                            {item.transfer?.isMergedTarget && (
                                <span className="tabular-nums text-[11px] px-1.5 py-0.5 bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)] border border-[var(--status-ok-border)] rounded-md font-semibold inline-flex items-center gap-1" title={`รวมรายการอาหารมาจาก ${item.transfer.mergedFromTableDisplay || item.transfer.mergedFromTables.join(', ')}`}>
                                    <span>+ รวมโต๊ะ {item.transfer.mergedFromTables.join(', ')}</span>
                                </span>
                            )}
                            {item.transfer?.isMoved && (
                                <span className="tabular-nums text-[11px] px-1.5 py-0.5 bg-[var(--status-info-bg)] text-[var(--status-info-ink)] border border-[var(--status-info-border)] rounded-md font-semibold" title={`ย้ายมาจากโต๊ะ ${item.transfer.movedFromTable}`}>
                                    ย้ายจาก {item.transfer.movedFromTable}
                                </span>
                            )}
                            {isFreshOrder && (
                                <span className="tabular-nums text-[11px] font-bold px-1.5 py-0.5 rounded-md bg-[var(--brand-plum)] text-[var(--color-paper)] whitespace-nowrap">
                                    ออเดอร์ใหม่
                                </span>
                            )}
                        </div>
                        <div className={`tabular-nums text-[var(--color-neutral)] mt-0.5 flex items-center gap-x-2 gap-y-0.5 flex-wrap ${cfg.paxTime}`}>
                            {isOccupied ? (
                                <>
                                    <span>{guestCount} ท่าน</span>
                                    <span>{formatThaiTimeOnly(item.booking?.booking_time)}</span>
                                    <span className="text-[var(--color-muted)]">
                                        นั่ง <LiveDuration startTime={item.startTime} />
                                    </span>
                                </>
                            ) : isUpcoming ? (
                                <>
                                    <span>{guestCount} ที่นั่ง</span>
                                    <span>จอง {formatThaiTimeOnly(item.booking?.booking_time)}</span>
                                </>
                            ) : isBlocked ? (
                                <span>งดใช้งาน</span>
                            ) : (
                                <span>{item.table.capacity} ที่นั่ง</span>
                            )}
                        </div>
                    </div>

                    {/* Right Column: Amount & Urgency Time */}
                    <div className="text-right">
                        {isOccupied ? (
                            <>
                                <div className={`font-bold text-[var(--color-ink)] tabular-nums ${cfg.headerAmount}`}>
                                    ฿{item.billTotal.toLocaleString()}
                                </div>
                                <div className="flex items-center justify-end gap-1 mt-0.5 text-xs tabular-nums">
                                    <span className={
                                        urgency === 'urgent'
                                            ? 'font-bold text-[var(--brand-plum)]'
                                            : urgency === 'cooling'
                                                ? 'font-medium text-[var(--status-warn-ink)]'
                                                : 'text-[var(--color-neutral)]'
                                    }>
                                        <LiveRelativeTime timeIso={item.latestOrderIso} />
                                    </span>
                                </div>
                            </>
                        ) : isUpcoming ? (
                            <span className={`inline-block font-semibold rounded-md bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)] border border-[var(--status-warn-border)] tabular-nums ${cfg.liveTag}`}>
                                จองแล้ว
                            </span>
                        ) : isBlocked ? (
                            <span className={`inline-block font-semibold rounded-md bg-[var(--color-paper-3)] text-[var(--color-muted)] tabular-nums ${cfg.liveTag}`}>
                                งดใช้งาน
                            </span>
                        ) : (
                            <span className={`inline-block font-semibold rounded-md bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)] tabular-nums ${cfg.liveTag}`}>
                                ว่าง
                            </span>
                        )}
                    </div>
                </div>

                {/* Call Alert Badge (solid crisp border, zero pulse per Brand v2 §5) */}
                {(item.hasCallBill || item.hasCallStaff) && (
                    <div className={`mt-2 bg-[var(--color-plum-pale)] border border-[var(--error-red)] text-[var(--error-red)] font-bold rounded-lg flex items-center justify-between ${cfg.alertBox}`}>
                        <span>{item.hasCallBill ? 'ลูกค้าขอเช็คบิล' : 'ลูกค้าเรียกพนักงาน'}</span>
                        <button
                            type="button"
                            onClick={(e) => onDismissAlert(item.booking?.id, e)}
                            className="underline text-xs cursor-pointer whitespace-nowrap"
                        >
                            ปิดเตือน
                        </button>
                    </div>
                )}

                {/* Customer Note */}
                {item.booking?.customer_note && (
                    <div className="mt-2 bg-[var(--color-paper-2)] border-l-2 border-[var(--status-warn-border)] px-2 py-1 rounded-md text-[var(--color-muted)] text-xs tabular-nums truncate">
                        โน้ต: "{item.booking.customer_note}"
                    </div>
                )}

                {/* 2. Middle: Order Stream (Micro-Timeline from Newest to Oldest) */}
                {isOccupied ? (
                    <div className="mt-2 pt-1">
                        {orderItems.length === 0 ? (
                            <div className={`text-[var(--color-neutral)] tabular-nums py-3 text-center ${cfg.paxTime}`}>
                                ยังไม่มีรายการสั่งอาหาร
                            </div>
                        ) : reversedRounds.length === 1 ? (
                            // Single round: Check if table order was placed within 10 minutes
                            (() => {
                                const singleRound = reversedRounds[0]
                                const rTimeMs = singleRound.timeIso ? new Date(singleRound.timeIso).getTime() : 0
                                const isSingleRoundFresh = isFreshOrder && (rTimeMs > 0 ? (now - rTimeMs) / 60000 <= 10 : true)

                                return (
                                    <div ref={listRef} style={listClip} className={`${cfg.listMaxHeight} overflow-hidden ${cfg.itemSpacing}`}>
                                        {isSingleRoundFresh && (
                                            <div className="flex items-center justify-between pb-1 mb-1 border-b border-[var(--color-paper-3)] tabular-nums text-xs">
                                                <span className="font-bold text-[var(--brand-plum)] flex items-center gap-1.5">
                                                    <span>สั่งใหม่</span>
                                                    <span className="text-[var(--color-neutral)] font-normal">{singleRound.timeStr || formatThaiTimeOnly(item.booking?.booking_time)} น.</span>
                                                </span>
                                                <span className="font-bold text-[var(--brand-plum)] tabular-nums text-xs">
                                                    {singleRound.items.length} รายการ
                                                </span>
                                            </div>
                                        )}
                                        <div className={`${cfg.itemSpacing} divide-y divide-[var(--color-paper-2)]`}>
                                            {singleRound.items.map((it, idx) => {
                                                const itemName = it.custom_name || it.menu_items?.name || 'อาหาร'
                                                const price = Number(it.price_at_time || it.menu_items?.price || 0)
                                                const lineTotal = price * Number(it.quantity || 1)
                                                const optList = formatOrderItemOptions(it.selected_options, it.item_note || it.notes || it.special_instructions || it.remark)

                                                return (
                                                    <div key={it.id || idx} className={`${rowIn(it.id)} pt-1.5 first:pt-0 flex items-start justify-between gap-2`}>
                                                        <div className="flex items-start gap-1.5 min-w-0 flex-1">
                                                            <span className={`tabular-nums shrink-0 mt-0.5 ${
                                                                isSingleRoundFresh 
                                                                    ? 'text-[var(--brand-plum)] font-black text-xs' 
                                                                    : `text-[var(--color-ink)] font-bold ${cfg.itemQty}`
                                                            }`}>
                                                                {it.quantity}×
                                                            </span>
                                                            <div className="min-w-0 flex-1">
                                                                <span className={`block leading-snug break-words ${isSingleRoundFresh ? 'font-bold text-[var(--color-ink)]' : 'font-medium text-[var(--color-ink)]'} ${cfg.itemName}`}>
                                                                    {itemName}
                                                                </span>
                                                                {optList.length > 0 && (
                                                                    <div className="text-xs tabular-nums text-[var(--brand-plum)] mt-0.5 space-y-0.5">
                                                                        {optList.map((opt, oIdx) => (
                                                                            <span key={oIdx} className="block leading-tight text-[var(--color-plum-muted)]">
                                                                                + {opt}
                                                                            </span>
                                                                        ))}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </div>
                                                        <span className={`tabular-nums shrink-0 mt-0.5 ${isSingleRoundFresh ? 'font-bold text-[var(--color-ink)]' : 'text-[var(--color-muted)]'} ${cfg.itemPrice}`}>
                                                            ฿{lineTotal.toLocaleString()}
                                                        </span>
                                                    </div>
                                                )
                                            })}
                                        </div>
                                    </div>
                                )
                            })()
                        ) : (
                            // Multiple rounds: Micro-Timeline with Newest at Top
                            <div ref={listRef} style={listClip} className={`${cfg.listMaxHeight} overflow-hidden space-y-2.5`}>
                                {reversedRounds.map((round, rIdx) => {
                                    const isNewest = rIdx === 0

                                    // ONLY the newest round (rIdx === 0) is considered fresh when isFreshOrder is true!
                                    const roundTimeMs = round.timeIso ? new Date(round.timeIso).getTime() : 0
                                    const isThisRoundFresh = isFreshOrder && isNewest && (roundTimeMs > 0 ? ((now - roundTimeMs) / 60000 <= 10) : true)

                                    if (isThisRoundFresh) {
                                        // ACTIVE FRESH ROUND: Clean & Bold, zero boxed frames, zero looping dots
                                        return (
                                            <div key={round.roundNumber} className="space-y-1 pb-1">
                                                <div className="flex items-center justify-between pb-1 border-b border-[var(--color-paper-3)] tabular-nums text-xs">
                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        <span className="font-bold text-[var(--brand-plum)] text-xs tracking-tight">
                                                            รอบ {round.roundNumber} สั่งใหม่
                                                        </span>
                                                        <span className="text-[var(--color-neutral)] text-xs">
                                                            {round.timeStr} น.
                                                        </span>
                                                    </div>
                                                    <span className="font-bold text-[var(--brand-plum)] tabular-nums text-xs">
                                                        {round.items.length} รายการ
                                                    </span>
                                                </div>

                                                <div className={`${cfg.itemSpacing} divide-y divide-[var(--color-paper-2)]`}>
                                                    {round.items.map((it, idx) => {
                                                        const itemName = it.custom_name || it.menu_items?.name || 'อาหาร'
                                                        const price = Number(it.price_at_time || it.menu_items?.price || 0)
                                                        const lineTotal = price * Number(it.quantity || 1)
                                                        const optList = formatOrderItemOptions(it.selected_options, it.item_note || it.notes || it.special_instructions || it.remark)

                                                        return (
                                                            <div key={it.id || idx} className={`${rowIn(it.id)} pt-1.5 first:pt-1 flex items-start justify-between gap-2`}>
                                                                <div className="flex items-start gap-1.5 min-w-0 flex-1">
                                                                    <span className=" font-black text-[var(--brand-plum)] tabular-nums shrink-0 text-xs mt-0.5">
                                                                        {it.quantity}×
                                                                    </span>
                                                                    <div className="min-w-0 flex-1">
                                                                        <span className={`block leading-snug break-words font-bold text-[var(--color-ink)] ${cfg.itemName}`}>
                                                                            {itemName}
                                                                        </span>
                                                                        {optList.length > 0 && (
                                                                            <div className="text-xs tabular-nums text-[var(--brand-plum)] font-semibold mt-0.5 space-y-0.5">
                                                                                {optList.map((opt, oIdx) => (
                                                                                    <span key={oIdx} className="block leading-tight">
                                                                                        + {opt}
                                                                                    </span>
                                                                                ))}
                                                                            </div>
                                                                        )}
                                                                    </div>
                                                                </div>
                                                                <span className={` font-bold tabular-nums text-[var(--color-ink)] shrink-0 mt-0.5 ${cfg.itemPrice}`}>
                                                                    ฿{lineTotal.toLocaleString()}
                                                                </span>
                                                            </div>
                                                        )
                                                    })}
                                                </div>
                                            </div>
                                        )
                                    }

                                    // PAST COMPLETED ROUND: Settled subdued styling, separated by clean hairline divider
                                    return (
                                        <div key={round.roundNumber} className="pt-1.5 border-t border-[var(--color-paper-3)] opacity-65 hover:opacity-100 transition-opacity space-y-1">
                                            <div className="flex items-center justify-between tabular-nums text-xs pb-0.5 text-[var(--color-neutral)]">
                                                <span className="font-medium">
                                                    {round.isInitial ? 'รอบ 1 (เปิดโต๊ะ)' : `รอบ ${round.roundNumber}`} · {round.timeStr} น.
                                                </span>
                                                <span className="tabular-nums text-xs">
                                                    {round.items.length} รายการ
                                                </span>
                                            </div>

                                            <div className={`${cfg.itemSpacing} divide-y divide-[var(--color-paper-2)] pl-0.5`}>
                                                {round.items.map((it, idx) => {
                                                    const itemName = it.custom_name || it.menu_items?.name || 'อาหาร'
                                                    const price = Number(it.price_at_time || it.menu_items?.price || 0)
                                                    const lineTotal = price * Number(it.quantity || 1)
                                                    const optList = formatOrderItemOptions(it.selected_options, it.item_note || it.notes || it.special_instructions || it.remark)

                                                    return (
                                                        <div key={it.id || idx} className={`${rowIn(it.id)} pt-1.5 first:pt-0.5 flex items-start justify-between gap-2 text-[var(--color-muted)]`}>
                                                            <div className="flex items-start gap-1.5 min-w-0 flex-1">
                                                                <span className=" text-[var(--color-neutral)] font-semibold tabular-nums shrink-0 text-xs mt-0.5">
                                                                    {it.quantity}×
                                                                </span>
                                                                <div className="min-w-0 flex-1">
                                                                    <span className={`block leading-snug break-words text-[var(--color-muted)] ${cfg.itemName}`}>
                                                                        {itemName}
                                                                    </span>
                                                                    {optList.length > 0 && (
                                                                        <div className="text-xs tabular-nums text-[var(--color-neutral)] mt-0.5 space-y-0.5 opacity-80">
                                                                            {optList.map((opt, oIdx) => (
                                                                                <span key={oIdx} className="block leading-tight">
                                                                                    + {opt}
                                                                                </span>
                                                                            ))}
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            </div>
                                                            <span className=" tabular-nums text-[var(--color-neutral)] shrink-0 text-xs mt-0.5">
                                                                ฿{lineTotal.toLocaleString()}
                                                            </span>
                                                        </div>
                                                    )
                                                })}
                                            </div>
                                        </div>
                                    )
                                })}
                            </div>
                        )}
                    </div>
                ) : isUpcoming ? (
                    <div className={`mt-3 py-3 px-2 bg-[var(--color-paper-2)] rounded-xs border border-dashed border-[var(--color-rule)] text-center ${cfg.orderCountHeader}`}>
                        <span className="font-bold text-[var(--color-ink)] block">
                            จอง {formatThaiTimeOnly(item.booking?.booking_time)}
                        </span>
                        <span className={`text-[var(--color-neutral)] block ${cfg.paxTime}`}>
                            {item.booking?.customer_name || 'ลูกค้า'} ({guestCount} ท่าน)
                        </span>
                    </div>
                ) : (
                    <div className={`mt-4 py-4 text-center text-[var(--color-neutral)] ${cfg.orderCountHeader}`}>
                        โต๊ะว่าง พร้อมเปิดบริการ
                    </div>
                )}
            </div>

            {/* 3. Footer Control Bar (Single Hairline, No Redundant Total) */}
            <div className="mt-3 pt-2 border-t border-[var(--color-paper-3)] flex items-center justify-between text-xs">
                {isOccupied ? (
                    <>
                        <div className="flex items-center gap-1.5 text-[var(--color-neutral)] font-sans">
                            <span className="font-semibold text-[var(--color-ink)]">
                                รวม {orderItems.length} รายการ
                            </span>
                            {roundsInfo?.hasAdditionalOrders && (
                                <span className="tabular-nums text-xs">
                                    ({roundsInfo.totalRounds} รอบ)
                                </span>
                            )}
                        </div>
                        {(hasMoreThan15Items || isClipped) && (
                            <button
                                type="button"
                                onClick={(e) => {
                                    e.stopPropagation()
                                    onInspect(item)
                                }}
                                className="px-2.5 py-1 bg-[var(--color-paper-2)] hover:bg-[var(--color-paper-3)] border border-[var(--color-paper-3)] text-[var(--color-ink)] text-xs font-medium rounded-lg cursor-pointer transition-colors whitespace-nowrap"
                            >
                                ดูบิลเต็ม ({orderItems.length})
                            </button>
                        )}
                    </>
                ) : isUpcoming ? (
                    <div className="w-full flex items-center justify-between text-[var(--color-neutral)]">
                        <span className="font-medium text-xs">จองล่วงหน้า</span>
                        <span className="tabular-nums font-bold text-xs text-[var(--color-ink)]">
                            {formatThaiTimeOnly(item.booking?.booking_time)}
                        </span>
                    </div>
                ) : isBlocked ? (
                    <div className="w-full text-center text-[var(--color-neutral)] text-xs tabular-nums">
                        งดใช้งาน
                    </div>
                ) : (
                    <div className="w-full flex items-center justify-between text-[var(--color-neutral)]">
                        <span className="text-xs">พร้อมรับลูกค้า</span>
                        <span className="tabular-nums text-xs text-[var(--status-ok-ink)] font-bold">ว่าง</span>
                    </div>
                )}
            </div>
        </div>
    )
}

/**
 * SimplifiedLiveOverview Component
 * Focused on instant situational awareness:
 * - Realtime floor status with isolated duration counters
 * - Mobile-friendly card preview + Modal checklist (Zero scroll hijacking)
 * - Flexible font and grid scaling: เล็ก (sm) - กลาง (md) - ใหญ่ (lg) - Extra (xl)
 * - Restored 2+1 typography pairing and strict Thai Modern OKLCH aesthetics
 */
export default function SimplifiedLiveOverview({ 
    tables: parentTables = [],
    bookings: parentBookings = [], 
    omniOnlineBookings = [],
    revenueToday = 0, 
    yesterdayRevenue = 0,
    activeUnpaidRevenue = null,
    activeUnpaidCount = null,
    shifts = [], 
    selectedDate = getThaiDate(),
    loading = false, 
    hideHeroKpis = false,
    hideOnlineHub = false,
    onRefresh,
    onOpenProMode,
    onViewSlip,
    onUpdateStatus
}) {
    const [internalTables, setInternalTables] = useState([])
    const [internalBookings, setInternalBookings] = useState([])
    const [loadingInternal, setLoadingInternal] = useState(false)
    const [selectedFilter, setSelectedFilter] = useState('occupied')
    const [zoomMode, setZoomMode] = useState('card') // 'card' | 'list'
    const [inspectingTable, setInspectingTable] = useState(null)
    const reduceMotion = useReducedMotion()
    const [isFullscreen, setIsFullscreen] = useState(false)
    const containerRef = useRef(null)

    // User preference for font & grid scaling (sm | md | lg | xl)
    const [overviewSize, setOverviewSize] = useState(() => {
        try {
            return localStorage.getItem('onhaus_admin_overview_grid_size') || 'md'
        } catch {
            return 'md'
        }
    })

    const handleSetOverviewSize = (newSize) => {
        setOverviewSize(newSize)
        try {
            localStorage.setItem('onhaus_admin_overview_grid_size', newSize)
        } catch (e) {
            console.warn('Could not save overview size preference', e)
        }
    }

    // Sort preference: 'table' (A-Z) | 'recent' (Newest order first)
    const [sortBy, setSortBy] = useState(() => {
        try {
            return localStorage.getItem('onhaus_admin_overview_sort_order') || 'table'
        } catch {
            return 'table'
        }
    })

    const handleSetSortBy = (newSort) => {
        setSortBy(newSort)
        try {
            localStorage.setItem('onhaus_admin_overview_sort_order', newSort)
        } catch (e) {
            console.warn('Could not save sort order preference', e)
        }
    }

    // Live session set of table IDs that recently received an order or additional items
    const [recentAlertTableIds, setRecentAlertTableIds] = useState(() => new Set())

    const cfg = useMemo(() => SIZE_CONFIGS[overviewSize] || SIZE_CONFIGS.md, [overviewSize])

    const isToday = !selectedDate || selectedDate === getThaiDate()

    // Driver by parent if provided, avoiding redundant duplicate fetches
    const isParentDriven = parentTables.length > 0 || parentBookings.length > 0
    const tables = parentTables.length > 0 ? parentTables : internalTables
    const liveBookings = parentBookings.length > 0 ? parentBookings : internalBookings

    // Omni-Date Online & Advance Orders Feed
    const onlineOrdersFeed = useMemo(() => {
        if (omniOnlineBookings && omniOnlineBookings.length > 0) return omniOnlineBookings
        return (liveBookings || []).filter(b => {
            if (!b) return false
            const st = (b.status || '').toLowerCase()
            if (['cancelled', 'void', 'completed', 'paid', 'success'].includes(st)) return false
            const sourceLower = (b.source || '').toLowerCase()
            const remarkLower = (b.staff_remark || '').toLowerCase()
            const isLineman = sourceLower === 'lineman' || remarkLower.includes('lineman')
            const isPickup = b.booking_type === 'pickup' || b.order_type === 'hausmade_pickup' || remarkLower.includes('pickup') || remarkLower.includes('takeaway')
            const isOnline = sourceLower === 'online' || sourceLower === 'line' || Boolean(b.payment_slip_url)
            return isLineman || isPickup || isOnline
        })
    }, [omniOnlineBookings, liveBookings])

    // Snapshot tracker for triggering bell "Ting!" chime on new order or additional item orders
    const prevOrderSnapshotRef = useRef({
        isInitialized: false,
        dateKey: selectedDate,
        knownItemIds: new Set(),
        totalItemQty: 0
    })

    // Reset baseline snapshot whenever selectedDate changes
    useEffect(() => {
        prevOrderSnapshotRef.current = {
            isInitialized: false,
            dateKey: selectedDate,
            knownItemIds: new Set(),
            totalItemQty: 0
        }
    }, [selectedDate])

    // Watch liveBookings for new orders or additional item orders ("ติ๊ง!")
    useEffect(() => {
        if (!liveBookings || liveBookings.length === 0) return

        const currentItemIds = new Set()
        let currentTotalQty = 0

        liveBookings.forEach(b => {
            if (['cancelled', 'void'].includes(b.status)) return
            const items = b.order_items || []
            items.forEach(it => {
                if (it?.id) currentItemIds.add(String(it.id))
                currentTotalQty += Number(it?.quantity || 1)
            })
        })

        const snapshot = prevOrderSnapshotRef.current

        if (!snapshot.isInitialized) {
            // First load snapshot: record baseline quietly without playing sound
            prevOrderSnapshotRef.current = {
                isInitialized: true,
                dateKey: selectedDate,
                knownItemIds: currentItemIds,
                totalItemQty: currentTotalQty
            }
            return
        }

        // Check if new items were added (new item ID or overall quantity increase)
        let hasNewOrderOrItems = false

        for (const itemId of currentItemIds) {
            if (!snapshot.knownItemIds.has(itemId)) {
                hasNewOrderOrItems = true
                break
            }
        }

        if (!hasNewOrderOrItems && currentTotalQty > snapshot.totalItemQty) {
            hasNewOrderOrItems = true
        }

        if (hasNewOrderOrItems) {
            console.log('[Simplified Overview] New order / additional items detected! Triggering notiadmin.mp3')
            playAdminOrderAlert('simplified_overview_new_order', 500)
            toast.info('[NEW ORDER] มีออเดอร์ใหม่ / สั่งอาหารเพิ่ม', { duration: 3000 })

            // Track table IDs that received new items
            const newTableIds = new Set()
            liveBookings.forEach(b => {
                if (['cancelled', 'void'].includes(b.status)) return
                const items = b.order_items || []
                for (const it of items) {
                    if (it?.id && !snapshot.knownItemIds.has(String(it.id))) {
                        if (b.table_id) newTableIds.add(b.table_id)
                        break
                    }
                }
            })
            if (newTableIds.size > 0) {
                setRecentAlertTableIds(prev => new Set([...prev, ...newTableIds]))
                setTimeout(() => {
                    setRecentAlertTableIds(prev => {
                        const next = new Set(prev)
                        newTableIds.forEach(id => next.delete(id))
                        return next
                    })
                }, 180000)
            }
        }

        // Update snapshot
        prevOrderSnapshotRef.current = {
            isInitialized: true,
            dateKey: selectedDate,
            knownItemIds: currentItemIds,
            totalItemQty: currentTotalQty
        }
    }, [liveBookings, selectedDate])


    // Total guests across bookings for selected date
    const totalGuestsOnDate = useMemo(() => {
        return liveBookings.reduce((sum, b) => {
            if (['cancelled', 'void'].includes(b.status)) return sum
            if (isLinemanBooking(b)) return sum
            return sum + (Number(b.pax) || 1)
        }, 0)
    }, [liveBookings])

    // Shop orders only (LINE MAN bills are ฿0 stock-only bills, not shop orders)
    const shopOrdersOnDate = useMemo(() => liveBookings.filter(b => !isLinemanBooking(b)).length, [liveBookings])

    // Shift Awareness: Determine whether front-of-house POS shift is active or closed
    const activeShift = useMemo(() => (shifts || []).find(s => s.status === 'open'), [shifts])
    const latestClosedShift = useMemo(() => (shifts || []).filter(s => s.status === 'closed').sort((a, b) => new Date(b.closed_at || b.opened_at) - new Date(a.closed_at || a.opened_at))[0] || null, [shifts])
    const isShiftOpen = Boolean(activeShift)

    // Quiet internal fallback fetch if rendered standalone
    const fetchFloorData = async (isSilent = false) => {
        if (!isSilent) setLoadingInternal(true)
        try {
            const { data: tablesData, error: tErr } = await supabase
                .from('tables_layout')
                .select('*')

            if (tErr) throw tErr

            const sorted = (tablesData || []).slice().sort((a, b) => 
                (a.table_name || '').localeCompare(b.table_name || '', undefined, { numeric: true, sensitivity: 'base' })
            )
            setInternalTables(sorted)

            const today = getThaiDate()
            const start = `${today}T00:00:00+07:00`
            const end = `${today}T23:59:59+07:00`

            const { data: bData, error: bErr } = await supabase
                .from('bookings')
                .select(`
                    *,
                    order_items (
                        id,
                        quantity,
                        price_at_time,
                        selected_options,
                        custom_name,
                        created_at,
                        menu_items ( name, price, category_id )
                    ),
                    profiles ( id, display_name, phone_number ),
                    tables_layout ( table_name )
                `)
                .or(`and(booking_time.gte.${start},booking_time.lte.${end}),and(created_at.gte.${start},created_at.lte.${end}),status.in.(seated,ready,confirmed)`)
                .order('booking_time', { ascending: false })

            if (bErr) throw bErr
            setInternalBookings(bData || [])
        } catch (err) {
            console.error('Error in SimplifiedLiveOverview fetch:', err)
        } finally {
            setLoadingInternal(false)
        }
    }

    useEffect(() => {
        // Only run internal fetch and Realtime channel if not driven by parent sync hub
        if (isParentDriven) return

        fetchFloorData(false)

        let debounceTimer = null
        const debouncedFetch = () => {
            if (debounceTimer) clearTimeout(debounceTimer)
            debounceTimer = setTimeout(() => {
                fetchFloorData(true)
                if (onRefresh) onRefresh()
            }, 300)
        }

        const channelId = `simplified-live-floor-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`
        const channel = supabase
            .channel(channelId)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'bookings' }, debouncedFetch)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'order_items' }, debouncedFetch)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'tables_layout' }, debouncedFetch)
            .subscribe()

        return () => {
            if (debounceTimer) clearTimeout(debounceTimer)
            supabase.removeChannel(channel)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isParentDriven])

    // Fullscreen change & keyboard ESC listener with WebKit/iOS fallback
    useEffect(() => {
        const handleFullscreenChange = () => {
            const isNative = Boolean(document.fullscreenElement || document.webkitFullscreenElement)
            if (!isNative && isFullscreen) {
                // Native fullscreen was exited (e.g. user pressed Esc in browser)
                setIsFullscreen(false)
            }
        }
        const handleKeyDown = (e) => {
            if (e.key === 'Escape' && isFullscreen) {
                handleToggleFullscreen()
            }
        }
        document.addEventListener('fullscreenchange', handleFullscreenChange)
        document.addEventListener('webkitfullscreenchange', handleFullscreenChange)
        window.addEventListener('keydown', handleKeyDown)

        if (isFullscreen) {
            document.body.style.overflow = 'hidden'
        } else {
            document.body.style.overflow = ''
        }

        return () => {
            document.removeEventListener('fullscreenchange', handleFullscreenChange)
            document.removeEventListener('webkitfullscreenchange', handleFullscreenChange)
            window.removeEventListener('keydown', handleKeyDown)
            document.body.style.overflow = ''
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isFullscreen])

    // Helper: Determine table state using centralized business logic
    const getTableState = (tableId) => {
        const now = new Date()
        const tableBookings = liveBookings.filter(b => b.table_id === tableId && !isGhostPickupBooking(b) && !isDuplicateGhostBooking(b, liveBookings))

        if (tableBookings.length === 0) return { status: 'free', booking: null }

        // 1. Current active seated / dining booking
        const currentBooking = tableBookings.find(b => {
            if (['completed', 'paid', 'cancelled', 'void'].includes(b.status)) return false

            // If POS shift is currently closed, bookings from or prior to the closed shift must NOT occupy the table
            if (!isShiftOpen && latestClosedShift) {
                const bTime = new Date(b.booking_time || b.created_at)
                const closedTime = new Date(latestClosedShift.closed_at || latestClosedShift.opened_at)
                if (bTime <= closedTime) return false
            }

            if (b.status === 'seated') return true
            if (b.status === 'ready' && b.booking_type !== 'pickup') return true
            if (b.status === 'confirmed' || b.status === 'approved') {
                const start = new Date(b.booking_time)
                const endTime = b.end_time ? new Date(b.end_time) : new Date(start.getTime() + 2 * 60 * 60 * 1000)
                return now >= start && now < endTime
            }
            return false
        })

        if (currentBooking) {
            const isInternalBlock = isInternalBlockBooking(currentBooking) || currentBooking.customer_note === 'Internal Block' || currentBooking.customer_note === 'Maintenance Block'
            return {
                status: isInternalBlock ? 'blocked' : 'occupied',
                booking: currentBooking
            }
        }

        // 2. Upcoming reservation within 60 mins (only if shift is open or reservation is in future)
        const upcoming = tableBookings.find(b => {
            if (['completed', 'cancelled', 'void', 'no_show'].includes(b.status)) return false
            const start = new Date(b.booking_time)
            const diffMins = (start - now) / 60000
            return diffMins > 0 && diffMins <= 60
        })

        if (upcoming) {
            return { status: 'upcoming', booking: upcoming }
        }

        return { status: 'free', booking: null }
    }

    // Process table list with stats (currentTime decoupled to eliminate 10s re-render thrashing)
    const floorList = useMemo(() => {
        return tables.map(table => {
            const state = getTableState(table.id)
            const booking = state.booking
            const orderItems = booking?.order_items || []
            
            // Calculate bill total
            const billTotal = orderItems.length > 0 
                ? orderItems.reduce((sum, it) => sum + (Number(it.price_at_time || it.menu_items?.price || 0) * Number(it.quantity || 1)), 0)
                : Number(booking?.total_amount || 0)

            const startTime = booking?.booking_time || booking?.created_at
            const transfer = parseTableTransferInfo(booking, liveBookings)
            const orderRoundsInfo = groupOrderItemsIntoRounds(orderItems, startTime)

            // Latest order timestamp across items, falling back to startTime for occupied table
            const latestOrderIso = orderRoundsInfo?.latestOrderTime || (state.status === 'occupied' ? startTime : null)
            const latestOrderTimeMs = latestOrderIso ? new Date(latestOrderIso).getTime() : 0
            const latestOrderTimeStr = orderRoundsInfo?.latestOrderTimeStr || (latestOrderIso ? formatThaiTimeOnly(latestOrderIso) : '')
            
            const hasCallStaff = state.status === 'occupied' && Boolean(booking?.staff_remark?.includes('[CALL_STAFF]'))
            const hasCallBill = state.status === 'occupied' && Boolean(booking?.staff_remark?.includes('[CALL_BILL]'))

            return {
                table,
                state,
                booking,
                orderItems,
                orderRoundsInfo,
                billTotal,
                startTime,
                latestOrderIso,
                latestOrderTimeMs,
                latestOrderTimeStr,
                transfer,
                hasCallStaff,
                hasCallBill
            }
        })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tables, liveBookings, shifts, isShiftOpen, latestClosedShift])

    // Maximum order timestamp across the floor among occupied tables
    const maxOrderTimeAcrossFloorMs = useMemo(() => {
        let maxMs = 0
        floorList.forEach(item => {
            if (item.state.status === 'occupied' && item.latestOrderTimeMs > 0) {
                if (item.latestOrderTimeMs > maxMs) {
                    maxMs = item.latestOrderTimeMs
                }
            }
        })
        return maxMs
    }, [floorList])

    // Summary counts
    const counts = useMemo(() => {
        let occupied = 0
        let calling = 0
        let upcoming = 0
        let free = 0
        let activeRevenue = 0
        let totalGuests = 0

        floorList.forEach(item => {
            if (item.state.status === 'occupied') {
                occupied++
                activeRevenue += item.billTotal
                totalGuests += Number(item.booking?.guest_count || item.table.capacity || 2)
                if (item.hasCallBill || item.hasCallStaff) calling++
            } else if (item.state.status === 'upcoming') {
                upcoming++
            } else if (item.state.status === 'free') {
                free++
            }
        })

        return {
            total: floorList.length,
            occupied,
            calling,
            upcoming,
            free,
            activeRevenue,
            totalGuests,
            occupancyPct: floorList.length > 0 ? Math.round((occupied / floorList.length) * 100) : 0
        }
    }, [floorList])

    // Executive Trend Metric: Comparison vs yesterday's actual settled revenue
    const trendText = useMemo(() => {
        if (yesterdayRevenue > 0) {
            const diff = revenueToday - yesterdayRevenue
            const pct = Math.round((diff / yesterdayRevenue) * 100)
            const sign = pct >= 0 ? '+' : ''
            return `${sign}${pct}% vs yesterday`
        }
        if (revenueToday > 0) {
            return `+฿${revenueToday.toLocaleString()} vs yesterday`
        }
        return 'พร้อมรับออเดอร์แรก'
    }, [revenueToday, yesterdayRevenue])

    // Filtered & Sorted list
    const filteredFloor = useMemo(() => {
        let list = floorList
        if (selectedFilter === 'occupied') list = floorList.filter(i => i.state.status === 'occupied')
        else if (selectedFilter === 'calling') list = floorList.filter(i => i.hasCallBill || i.hasCallStaff)
        else if (selectedFilter === 'upcoming') list = floorList.filter(i => i.state.status === 'upcoming')
        else if (selectedFilter === 'free') list = floorList.filter(i => i.state.status === 'free')

        if (sortBy === 'recent') {
            return list.slice().sort((a, b) => {
                // Occupied tables with latest orders first
                const timeA = (a.state.status === 'occupied' ? a.latestOrderTimeMs : 0) || 0
                const timeB = (b.state.status === 'occupied' ? b.latestOrderTimeMs : 0) || 0
                if (timeA !== timeB) return timeB - timeA
                // Tie-breaker by natural table name
                return (a.table.table_name || '').localeCompare(b.table.table_name || '', undefined, { numeric: true, sensitivity: 'base' })
            })
        }
        return list
    }, [floorList, selectedFilter, sortBy])

    // Fullscreen Toggle with state-driven exit & iOS fallback safety
    const handleToggleFullscreen = () => {
        if (isFullscreen) {
            // EXIT FULLSCREEN
            const doc = document
            if (doc.fullscreenElement || doc.webkitFullscreenElement) {
                if (doc.exitFullscreen) {
                    doc.exitFullscreen().catch(() => {})
                } else if (doc.webkitExitFullscreen) {
                    doc.webkitExitFullscreen()
                }
            }
            setIsFullscreen(false)
        } else {
            // ENTER FULLSCREEN
            const el = containerRef.current
            if (el) {
                if (el.requestFullscreen) {
                    el.requestFullscreen().catch(() => {
                        // iOS/Safari or permission denied: CSS fullscreen fallback
                        setIsFullscreen(true)
                    })
                } else if (el.webkitRequestFullscreen) {
                    el.webkitRequestFullscreen()
                }
            }
            setIsFullscreen(true)
        }
    }

    // Dismiss Call Staff / Bill Alert
    const handleDismissAlert = async (bookingId, e) => {
        if (e) e.stopPropagation()
        try {
            const currentBooking = liveBookings.find(b => b.id === bookingId)
            const cleanRemark = (currentBooking?.staff_remark || '')
                .replace(/\[CALL_BILL\]/gi, '')
                .replace(/\[CALL_STAFF\]/gi, '')
                .trim()
            
            const { error } = await supabase
                .from('bookings')
                .update({ staff_remark: cleanRemark || null })
                .eq('id', bookingId)

            if (error) throw error
            toast.success('ปิดการแจ้งเตือนเรียบร้อย')
            if (onRefresh) onRefresh()
        } catch (err) {
            toast.error('ไม่สามารถอัปเดตสถานะ: ' + err.message)
        }
    }

    const isDataLoading = loading || loadingInternal

    return (
        <div
            ref={containerRef}
            className={`space-y-4 font-sans select-none ${
                isFullscreen ? 'fixed inset-0 z-50 bg-[var(--color-paper)] p-4 md:p-6 overflow-y-auto' : ''
            }`}
        >
            {/* Dedicated Floating Exit & Size Bar when in Fullscreen Mode */}
            {isFullscreen && (
                <div className="fixed top-4 right-4 z-50 flex items-center gap-2">
                    {/* Sort in Fullscreen */}
                    <div className="flex items-center border border-[var(--color-rule)] bg-[var(--color-paper)] p-0.5 rounded-lg text-xs font-sans shadow-[var(--shadow-pill)]">
                        <button
                            type="button"
                            onClick={() => handleSetSortBy('table')}
                            className={`px-2.5 py-1.5 rounded-md font-semibold text-xs cursor-pointer transition-colors ${
                                sortBy === 'table' ? 'bg-[var(--color-ink)] text-[var(--color-paper)] font-bold' : 'text-[var(--color-neutral)]'
                            }`}
                            title="เรียงตามเลขโต๊ะ"
                        >
                            เลขโต๊ะ
                        </button>
                        <button
                            type="button"
                            onClick={() => handleSetSortBy('recent')}
                            className={`px-2.5 py-1.5 rounded-md font-semibold text-xs cursor-pointer transition-colors ${
                                sortBy === 'recent' ? 'bg-[var(--brand-plum)] text-[var(--color-paper)] font-bold' : 'text-[var(--color-neutral)]'
                            }`}
                            title="เรียงตามออเดอร์ล่าสุด"
                        >
                            สั่งล่าสุด
                        </button>
                    </div>

                    {/* Size in Fullscreen */}
                    <div className="flex items-center border border-[var(--color-rule)] bg-[var(--color-paper)] p-0.5 rounded-lg text-xs font-sans shadow-[var(--shadow-pill)]">
                        <span className="tabular-nums text-[11px] text-[var(--color-muted)] px-1.5 font-bold hidden sm:inline">ขนาด:</span>
                        {[
                            { id: 'sm', label: 'เล็ก' },
                            { id: 'md', label: 'กลาง' },
                            { id: 'lg', label: 'ใหญ่' },
                            { id: 'xl', label: 'Extra' }
                        ].map((opt) => (
                            <button
                                key={opt.id}
                                type="button"
                                onClick={() => handleSetOverviewSize(opt.id)}
                                className={`px-2.5 py-1.5 rounded-md font-semibold text-xs transition-colors cursor-pointer ${
                                    overviewSize === opt.id
                                        ? 'bg-[var(--color-ink)] text-[var(--color-paper)] font-bold'
                                        : 'text-[var(--color-neutral)] hover:text-[var(--color-ink)]'
                                }`}
                                title={`ปรับขนาด: ${opt.label}`}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>
                    <button
                        type="button"
                        onClick={handleToggleFullscreen}
                        className="px-3.5 py-2 bg-[var(--color-ink)] text-[var(--color-paper)] hover:bg-[var(--action-primary-hover)] border border-[var(--color-paper-3)] tabular-nums text-xs font-semibold rounded-xl shadow-[var(--shadow-pill)] cursor-pointer flex items-center gap-1.5 transition-colors whitespace-nowrap"
                        title="ออกจากโหมดเต็มจอ (ESC)"
                    >
                        <span>ออกจากโหมดเต็มจอ</span>
                        <span className="opacity-60 text-xs hidden sm:inline">[ESC]</span>
                    </button>
                </div>
            )}

            {/* 1. Hero Pulse or Compact Floor Control Bar */}
            <div className="border border-[var(--color-paper-3)] bg-[var(--color-paper)] p-4 sm:p-5 rounded-xl">
                {!hideHeroKpis && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-6 divide-y sm:divide-y-0 sm:divide-x divide-[var(--color-paper-3)] mb-4 pb-4 border-b border-[var(--color-paper-3)]">
                        {/* KPI 1: LIVE NOW / FLOOR STATUS / DATE SUMMARY */}
                        <div className="pt-2 first:pt-0 sm:pt-0 sm:px-4 first:pl-0">
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-medium text-[var(--color-muted)]">
                                    {!isToday ? 'สรุปยอดประจำวัน' : isShiftOpen ? 'โต๊ะที่กำลังใช้บริการ' : 'สถานะหน้าร้าน'}
                                </span>
                                <span className={`px-2 py-0.5 rounded-md text-[11px] font-semibold ${
                                    !isToday
                                        ? 'bg-[var(--color-paper-2)] text-[var(--color-muted)]'
                                        : isShiftOpen
                                            ? 'bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)]'
                                            : 'bg-[var(--color-paper-2)] text-[var(--color-muted)]'
                                }`}>
                                    {!isToday ? 'ย้อนหลัง' : isShiftOpen ? 'เปิดกะ' : 'ปิดกะ'}
                                </span>
                            </div>
                            <div className="mt-1 flex items-baseline gap-2">
                                <h2 className=" text-3xl sm:text-4xl font-bold text-[var(--color-ink)] tabular-nums">
                                    {!isToday ? shopOrdersOnDate : (isShiftOpen ? counts.occupied : 0)}
                                </h2>
                                <span className="font-sans text-xs text-[var(--color-neutral)] font-medium">
                                    {!isToday 
                                        ? `ออเดอร์ที่บันทึก · ${shopOrdersOnDate} รายการ`
                                        : isShiftOpen 
                                            ? `${counts.occupied} โต๊ะ · ${counts.occupancyPct}% ของร้าน`
                                            : 'กะปิดอยู่ · ยังไม่เปิดรอบขาย'
                                    }
                                </span>
                            </div>
                        </div>

                        {/* KPI 2: PEOPLE IN STORE / GUESTS ON DATE */}
                        <div className="pt-3 sm:pt-0 sm:px-4">
                            <div className="flex items-center justify-between">
                                <span className="text-xs font-medium text-[var(--color-muted)]">
                                    {!isToday ? 'จำนวนลูกค้าทั้งหมด' : 'ลูกค้าในร้านตอนนี้'}
                                </span>
                            </div>
                            <div className="mt-1 flex items-baseline gap-2">
                                <div className=" text-3xl sm:text-4xl font-bold text-[var(--color-ink)] tabular-nums">
                                    {!isToday ? totalGuestsOnDate : (isShiftOpen ? counts.totalGuests : 0)}
                                </div>
                                <span className="font-sans text-xs text-[var(--color-neutral)] font-medium">
                                    {!isToday 
                                        ? `ท่านตลอดวัน (${formatThaiDateOnly(selectedDate)})`
                                        : isShiftOpen 
                                            ? `ท่าน (${counts.occupied}/${counts.total} โต๊ะ)`
                                            : '0 ท่าน (หน้าร้านปิดกะ)'
                                    }
                                </span>
                            </div>
                        </div>

                        {/* KPI 3: SALES TODAY / DAILY REVENUE + UNPAID ACTIVE BILLS */}
                        {(() => {
                            const resolvedUnpaidRevenue = activeUnpaidRevenue !== null ? Number(activeUnpaidRevenue || 0) : counts.activeRevenue
                            const resolvedUnpaidCount = activeUnpaidCount !== null ? Number(activeUnpaidCount || 0) : counts.occupied
                            return (
                                <div className="pt-3 sm:pt-0 sm:px-4">
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="text-xs font-medium text-[var(--color-muted)]">
                                            {!isToday ? 'ยอดขายประจำวัน (ชำระแล้ว)' : 'ยอดขายวันนี้ (ชำระแล้ว)'}
                                        </span>
                                        <span className=" text-xs font-medium text-[var(--color-neutral)] tabular-nums">
                                            {trendText}
                                        </span>
                                    </div>
                                    <div className="mt-1">
                                        <div className=" text-3xl sm:text-4xl font-bold text-[var(--color-ink)] tabular-nums">
                                            ฿{revenueToday.toLocaleString()}
                                        </div>
                                        <div className="flex items-center justify-between gap-2 mt-1.5 pt-1.5 border-t border-[var(--color-paper-3)] text-xs tabular-nums">
                                            <span className="font-sans text-[var(--color-muted)]">
                                                ยังไม่คิดเงิน ({resolvedUnpaidCount} บิล):
                                            </span>
                                            <span className={`font-semibold ${resolvedUnpaidRevenue > 0 ? 'text-[var(--brand-plum)]' : 'text-[var(--color-neutral)]'}`}>
                                                ฿{resolvedUnpaidRevenue.toLocaleString()}
                                            </span>
                                        </div>
                                        {resolvedUnpaidRevenue > 0 && (
                                            <div className="flex items-center justify-between gap-2 mt-0.5 text-xs text-[var(--color-muted)] tabular-nums">
                                                <span className="font-sans">รวมยอดคาดการณ์:</span>
                                                <span className="font-semibold text-[var(--color-ink)]">
                                                    ฿{(revenueToday + resolvedUnpaidRevenue).toLocaleString()}
                                                </span>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            )
                        })()}
                    </div>
                )}

                {/* Sub-bar: the floor's status, the card/list switch, and the rarer settings behind one control */}
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 text-[13px]">
                    <div className="flex items-center gap-2 text-[var(--color-muted)] flex-wrap">
                        <span className="font-medium text-[var(--color-ink)]">{!isToday ? 'ภาพรวมผังโต๊ะ' : 'ผังโต๊ะสด'}</span>
                        <span aria-hidden="true">·</span>
                        <span>{!isToday ? `บันทึกย้อนหลัง (${counts.total} โต๊ะ)` : isShiftOpen ? `${counts.occupied} โต๊ะกำลังทาน` : 'ปิดกะหน้าร้าน (0 โต๊ะกำลังทาน)'}</span>
                    </div>

                    <div className="flex items-center gap-2">
                        <AdminFilterChips
                            label="รูปแบบการแสดงผัง"
                            layoutId="live-zoom-chip"
                            options={[
                                { key: 'card', label: 'การ์ด' },
                                { key: 'list', label: 'รายการ' }
                            ]}
                            value={zoomMode === 'list' ? 'list' : 'card'}
                            onChange={setZoomMode}
                        />

                        <AdminPopover label="มุมมอง">
                            <AdminPopoverGroup label="เรียงโต๊ะ">
                                <AdminFilterChips
                                    label="เรียงโต๊ะ"
                                    layoutId="live-sort-chip"
                                    options={[
                                        { key: 'table', label: 'เลขโต๊ะ' },
                                        { key: 'recent', label: 'ออเดอร์ล่าสุด' }
                                    ]}
                                    value={sortBy}
                                    onChange={handleSetSortBy}
                                />
                            </AdminPopoverGroup>
                            <AdminPopoverGroup label="ขนาดตัวอักษรและผัง">
                                <AdminFilterChips
                                    label="ขนาดตัวอักษรและผัง"
                                    layoutId="live-size-chip"
                                    options={[
                                        { key: 'sm', label: 'เล็ก' },
                                        { key: 'md', label: 'กลาง' },
                                        { key: 'lg', label: 'ใหญ่' },
                                        { key: 'xl', label: 'จอทีวี' }
                                    ]}
                                    value={overviewSize}
                                    onChange={handleSetOverviewSize}
                                />
                            </AdminPopoverGroup>
                            <div className="flex gap-2 pt-1">
                                <button
                                    type="button"
                                    className="admin-btn h-9 flex-1"
                                    onClick={() => {
                                        playAdminOrderAlert('manual_test', 300)
                                        toast.success('เล่นเสียงแจ้งเตือนออเดอร์ใหม่แล้ว')
                                    }}
                                    title="ทดสอบฟังเสียงแจ้งเตือนออเดอร์ใหม่ (notiadmin.mp3)"
                                >
                                    ลองเสียงแจ้งเตือน
                                </button>
                                <button type="button" className="admin-btn h-9 flex-1" onClick={handleToggleFullscreen}>
                                    {isFullscreen ? 'ออกจากเต็มจอ' : 'เต็มจอ'}
                                </button>
                            </div>
                        </AdminPopover>
                    </div>
                </div>
            </div>

            {/* 1.5 Omni-Date Online & Advance Orders Hub (Any date online bookings & pickups) */}
            {!hideOnlineHub && (
                <OnlineAdvanceOrdersHub 
                    bookings={onlineOrdersFeed}
                    onViewSlip={onViewSlip}
                    onInspectBill={(order) => {
                        const orderItems = order.order_items || []
                        const startTime = order.booking_time || order.created_at
                        const billTotal = orderItems.length > 0 
                            ? orderItems.reduce((sum, it) => sum + (Number(it.price_at_time || it.menu_items?.price || 0) * Number(it.quantity || 1)), 0)
                            : Number(order.total_amount || 0)
                        const roundsInfo = groupOrderItemsIntoRounds(orderItems, startTime)
                        setInspectingTable({
                            table: order.tables_layout || { table_name: order.booking_type === 'pickup' ? 'PICKUP' : 'ONLINE' },
                            state: { status: order.status },
                            booking: order,
                            orderItems,
                            orderRoundsInfo: roundsInfo,
                            billTotal,
                            startTime,
                            transfer: { isTransferred: false },
                            hasCallStaff: false,
                            hasCallBill: false
                        })
                    }}
                    onUpdateStatus={onUpdateStatus}
                    onOpenProMode={onOpenProMode}
                    loading={isDataLoading}
                />
            )}

            {/* 2. Rapid Filter Chips */}
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1 text-xs font-sans">
                {[
                    { id: 'occupied', label: 'กำลังเปิดโต๊ะ', count: counts.occupied, isDefault: true },
                    ...(counts.calling > 0 ? [{ id: 'calling', label: 'เรียกพนักงาน / บิล', count: counts.calling, alert: true }] : []),
                    { id: 'all', label: 'ผังโต๊ะทั้งหมด', count: counts.total }
                ].map(chip => (
                    <button
                        key={chip.id}
                        type="button"
                        onClick={() => setSelectedFilter(chip.id)}
                        className={`min-h-[40px] px-3.5 py-2 rounded-xl font-medium transition-colors whitespace-nowrap border cursor-pointer flex items-center gap-2 ${
                            selectedFilter === chip.id
                                ? 'bg-[var(--color-ink)] text-[var(--color-paper)] border-[var(--color-ink)]'
                                : 'bg-[var(--color-paper)] text-[var(--color-muted)] border-[var(--color-paper-3)] hover:bg-[var(--color-paper-2)]'
                        } ${chip.alert ? 'ring-1 ring-[var(--error-red)] text-[var(--error-red)]' : ''}`}
                    >
                        <span>{chip.label}</span>
                        <span className={`px-1.5 py-0.5 text-[11px] font-semibold rounded-md tabular-nums ${
                            selectedFilter === chip.id ? 'bg-[var(--color-paper)]/20 text-[var(--color-paper)]' : 'bg-[var(--color-paper-3)] text-[var(--color-ink-soft)]'
                        }`}>
                            {chip.count}
                        </span>
                    </button>
                ))}
            </div>

            {/* 3. Table Views Based on Zoom Level */}
            {isDataLoading ? (
                <div className="py-16 text-center text-xs text-[var(--color-neutral)] font-sans border border-dashed border-[var(--color-paper-3)] rounded-xl">
                    กำลังดึงข้อมูลโต๊ะสดแบบเรียลไทม์…
                </div>
            ) : filteredFloor.length === 0 ? (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 font-sans border border-[var(--color-paper-3)] bg-[var(--color-paper)] rounded-xl">
                    <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-[var(--color-muted)]">
                        <span className="px-2 py-0.5 rounded-md bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)] text-xs font-semibold">พร้อมบริการ</span>
                        <span className="font-medium text-[var(--color-ink)]">
                            {selectedFilter === 'occupied' ? 'ยังไม่มีโต๊ะเปิด' : 'ไม่มีโต๊ะในหมวดนี้'}
                        </span>
                        {selectedFilter === 'occupied' && <span>ว่างทั้ง {counts.total} โต๊ะ</span>}
                    </p>
                    {selectedFilter !== 'all' && (
                        <button type="button" onClick={() => setSelectedFilter('all')} className="admin-btn h-9 px-3 self-start sm:self-auto">
                            ดูผังทั้งหมด
                        </button>
                    )}
                </div>
            ) : zoomMode === 'list' ? (
                /* -------------------------------------------------------------
                   LIST VIEW: SUMMARY TABLE
                ------------------------------------------------------------- */
                <div className="border border-[var(--color-paper-3)] bg-[var(--color-paper)] rounded-xl overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="text-[13px] w-full text-left border-collapse font-sans">
                            <thead>
                                <tr className={`bg-[var(--color-paper-2)] border-b border-[var(--color-rule)] text-[var(--color-muted)] font-bold ${cfg.tableHeading}`}>
                                    <th className={`${cfg.tableRowPadding} whitespace-nowrap`}>โต๊ะ / ความจุ</th>
                                    <th className={`${cfg.tableRowPadding} whitespace-nowrap`}>เวลา / สถานะ</th>
                                    <th className={`${cfg.tableRowPadding} whitespace-nowrap`}>รายการอาหารที่สั่ง</th>
                                    <th className={`${cfg.tableRowPadding} text-right whitespace-nowrap`}>ยอดรวมบิล</th>
                                    <th className={`${cfg.tableRowPadding} text-right whitespace-nowrap`}>รายละเอียด</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-[var(--color-paper-3)]">
                                {filteredFloor.map(item => {
                                    const isOccupied = item.state.status === 'occupied'
                                    const isUpcoming = item.state.status === 'upcoming'
                                    const isBlocked = item.state.status === 'blocked'
                                    const orderItems = item.orderItems

                                    const rowOrderDiffMins = (isOccupied && item.latestOrderTimeMs)
                                        ? (Date.now() - item.latestOrderTimeMs) / 60000
                                        : null
                                    const isRowFresh = rowOrderDiffMins !== null && rowOrderDiffMins >= 0 && rowOrderDiffMins <= 10

                                    const rounds = item.orderRoundsInfo?.rounds || []
                                    const latestRound = rounds.length > 0 ? rounds[rounds.length - 1] : null
                                    const isMultiRound = rounds.length > 1
                                    const latestRoundItems = latestRound ? latestRound.items : []
                                    const previousRoundsItemsCount = isMultiRound ? orderItems.length - latestRoundItems.length : 0

                                    const itemPreviews = orderItems.map(it => `${it.quantity}x ${it.menu_items?.name || 'อาหาร'}`)
                                    const foodText = itemPreviews.length > 0 
                                        ? itemPreviews.slice(0, 3).join(', ') + (itemPreviews.length > 3 ? ` (+${itemPreviews.length - 3})` : '')
                                        : 'ยังไม่มีรายการ'

                                    const canInspect = isOccupied && item.booking && orderItems.length > 15

                                    return (
                                        <tr
                                            key={item.table.id}
                                            onClick={canInspect ? () => setInspectingTable(item) : undefined}
                                            className={`transition-colors select-none ${
                                                canInspect ? 'cursor-pointer hover:bg-[var(--color-paper-2)]' : 'cursor-default'
                                            } ${
                                                item.hasCallBill || item.hasCallStaff ? 'bg-[var(--status-warn-bg)]' : isRowFresh ? 'bg-[var(--color-paper-2)]' : ''
                                            }`}
                                        >
                                            {/* Table & Pax */}
                                            <td className={`${cfg.tableRowPadding} whitespace-nowrap ${
                                                isRowFresh ? 'border-l-4 sm:border-l-[6px] border-l-[var(--brand-plum)]' : 'border-l-4 sm:border-l-[6px] border-l-transparent'
                                            }`}>
                                                <div className="flex items-center gap-2">
                                                    <span className={`tabular-nums ${isRowFresh ? 'font-black text-[var(--brand-plum)]' : 'text-[var(--color-ink)]'} ${cfg.tableNameList}`}>
                                                        {item.table.table_name}
                                                    </span>
                                                    <span className={`tabular-nums bg-[var(--color-paper-3)] text-[var(--color-muted)] rounded-md font-semibold ${cfg.roundsBadge}`}>
                                                        {item.table.capacity} ที่นั่ง
                                                    </span>
                                                    {item.transfer?.isMergedTarget && (
                                                        <span className="px-1.5 py-0.5 rounded-md bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)] border border-[var(--status-ok-border)] tabular-nums font-semibold text-[11px] whitespace-nowrap">
                                                            + รวม {item.transfer.mergedFromTables.join(', ')}
                                                        </span>
                                                    )}
                                                    {item.transfer?.isMoved && (
                                                        <span className="px-1.5 py-0.5 rounded-md bg-[var(--status-info-bg)] text-[var(--status-info-ink)] border border-[var(--status-info-border)] tabular-nums font-semibold text-[11px] whitespace-nowrap">
                                                            ย้ายจาก {item.transfer.movedFromTable}
                                                        </span>
                                                    )}
                                                    {isRowFresh && (
                                                        <span className="px-1.5 py-0.5 rounded-md bg-[var(--brand-plum)] text-[var(--color-paper)] tabular-nums font-bold text-[11px] whitespace-nowrap">
                                                            สั่งใหม่
                                                        </span>
                                                    )}
                                                </div>
                                            </td>

                                            {/* Time / Status (Using isolated LiveDurationBadge) */}
                                            <td className={`${cfg.tableRowPadding} whitespace-nowrap`}>
                                                <div className="flex items-center gap-2">
                                                    {isOccupied ? (
                                                        <>
                                                            <LiveDurationBadge startTime={item.startTime} />
                                                            <span className={`text-[var(--color-neutral)] hidden sm:inline tabular-nums ${cfg.paxTime}`}>
                                                                (เริ่ม {formatThaiTimeOnly(item.booking?.booking_time)})
                                                            </span>
                                                            {item.latestOrderIso && (
                                                                <span className={`tabular-nums font-bold ${
                                                                    isRowFresh 
                                                                        ? 'bg-[var(--brand-plum)] text-[var(--color-paper)]' 
                                                                        : 'bg-[var(--color-paper-2)] text-[var(--brand-plum)] border border-[var(--color-rule)]'
                                                                } rounded-md tabular-nums px-1.5 py-0.5 ${cfg.roundsBadge}`} title={`สั่งล่าสุดเวลา ${item.latestOrderTimeStr} น.`}>
                                                                    สั่งล่าสุด {item.latestOrderTimeStr} (<LiveRelativeTime timeIso={item.latestOrderIso} />)
                                                                </span>
                                                            )}
                                                        </>
                                                    ) : isUpcoming ? (
                                                        <span className={`px-2 py-0.5 font-semibold rounded-md bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)] border border-[var(--status-warn-border)] ${cfg.roundsBadge}`}>
                                                            จองล่วงหน้า
                                                        </span>
                                                    ) : isBlocked ? (
                                                        <span className={`px-2 py-0.5 font-semibold rounded-md bg-[var(--color-paper-3)] text-[var(--color-muted)] tabular-nums ${cfg.roundsBadge}`}>
                                                            งดใช้งาน
                                                        </span>
                                                    ) : (
                                                        <span className={`px-2 py-0.5 font-semibold rounded-md bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)] ${cfg.roundsBadge}`}>
                                                            โต๊ะว่าง
                                                        </span>
                                                    )}

                                                    {/* Call Alert Badge */}
                                                    {(item.hasCallBill || item.hasCallStaff) && (
                                                        <span className={`px-1.5 py-0.5 font-semibold bg-[var(--status-warn-bright)] text-[var(--color-ink)] rounded-md ${cfg.roundsBadge}`}>
                                                            {item.hasCallBill ? 'เช็คบิล' : 'เรียกพนักงาน'}
                                                        </span>
                                                    )}
                                                </div>
                                            </td>

                                            {/* Order Items Preview */}
                                            <td className={`${cfg.tableRowPadding} max-w-[320px] truncate`}>
                                                {isOccupied ? (
                                                    isRowFresh && isMultiRound && latestRound ? (
                                                        <div className="flex items-center gap-1.5 truncate">
                                                            <span className="px-1.5 py-0.5 bg-[var(--brand-plum)] text-[var(--color-paper)] tabular-nums font-bold rounded-md text-[11px] whitespace-nowrap shrink-0">
                                                                รอบ {latestRound.roundNumber} สั่งใหม่
                                                            </span>
                                                            <span className={`font-bold text-[var(--color-ink)] truncate ${cfg.paxTime}`}>
                                                                {latestRoundItems.map(it => `${it.quantity}x ${it.custom_name || it.menu_items?.name || 'อาหาร'}`).join(', ')}
                                                            </span>
                                                            {previousRoundsItemsCount > 0 && (
                                                                <span className="text-[var(--color-neutral)] font-normal whitespace-nowrap text-xs">
                                                                    (+ก่อนหน้า {previousRoundsItemsCount} รายการ)
                                                                </span>
                                                            )}
                                                            {canInspect && (
                                                                <span className="text-[var(--brand-plum)] font-bold whitespace-nowrap ml-1 underline text-xs">
                                                                    [ดูบิลเต็ม]
                                                                </span>
                                                            )}
                                                        </div>
                                                    ) : (
                                                        <div className="flex items-center gap-1.5 truncate">
                                                            <span className={`font-bold text-[var(--color-ink)] whitespace-nowrap ${cfg.paxTime}`}>
                                                                {orderItems.length} รายการ{item.orderRoundsInfo?.hasAdditionalOrders ? ` (${item.orderRoundsInfo.totalRounds} รอบ)` : ''}:
                                                            </span>
                                                            <span className={`text-[var(--color-neutral)] truncate ${cfg.paxTime}`}>
                                                                {foodText}
                                                            </span>
                                                            {canInspect && (
                                                                <span className={`text-[var(--brand-plum)] font-bold whitespace-nowrap ml-1 underline ${cfg.paxTime}`}>
                                                                    [ดูบิลเต็ม]
                                                                </span>
                                                            )}
                                                        </div>
                                                    )
                                                ) : (
                                                    <span className={`text-[var(--color-neutral)] ${cfg.paxTime}`}>-</span>
                                                )}
                                            </td>

                                            {/* Total Amount */}
                                            <td className={`${cfg.tableRowPadding} text-right whitespace-nowrap`}>
                                                <span className={` text-[var(--color-ink)] tabular-nums ${cfg.tableAmountList}`}>
                                                    {isOccupied ? `฿${item.billTotal.toLocaleString()}` : '-'}
                                                </span>
                                            </td>

                                            {/* Action */}
                                            <td className={`${cfg.tableRowPadding} text-right whitespace-nowrap`}>
                                                <div className="flex items-center justify-end">
                                                    {isOccupied && item.booking ? (
                                                        orderItems.length > 15 ? (
                                                            <button
                                                                type="button"
                                                                onClick={(e) => {
                                                                    e.stopPropagation()
                                                                    setInspectingTable(item)
                                                                }}
                                                                className={`font-semibold bg-[var(--color-paper-2)] hover:bg-[var(--color-paper-3)] border border-[var(--color-rule)] text-[var(--color-ink)] rounded-lg cursor-pointer whitespace-nowrap transition-colors ${cfg.tableActionBtn}`}
                                                                title="แตะเพื่อดูเช็คลิสต์รายการอาหารครบถ้วน"
                                                            >
                                                                ดูบิลอาหาร ({orderItems.length})
                                                            </button>
                                                        ) : (
                                                            <span className="tabular-nums text-xs text-[var(--color-neutral)] font-semibold">
                                                                {orderItems.length} รายการ
                                                            </span>
                                                        )
                                                    ) : (
                                                        <span className={`text-[var(--color-neutral)] ${cfg.paxTime}`}>โต๊ะว่าง</span>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    )
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            ) : (
                /* -------------------------------------------------------------
                   CARD VIEW: EDITORIAL HIGH-CONTRAST (Rams Minimal + Thai Modern)
                ------------------------------------------------------------- */
                <div className={`grid ${cfg.gridCols} ${cfg.gridGap} font-sans`}>
                    {filteredFloor.map(item => (
                        <OverviewTableCard
                            key={item.table.id}
                            item={item}
                            cfg={cfg}
                            onInspect={setInspectingTable}
                            onDismissAlert={handleDismissAlert}
                            isLatestOrderOnFloor={Boolean(
                                item.state.status === 'occupied' &&
                                maxOrderTimeAcrossFloorMs > 0 &&
                                item.latestOrderTimeMs === maxOrderTimeAcrossFloorMs
                            )}
                            hasRecentAlert={recentAlertTableIds.has(item.table.id)}
                        />
                    ))}
                </div>
            )}

            {/* 4. Complete Food & Drink Order Checklist Modal */}
            {/* Modal timing (transitions.dev 06): in 250ms from 0.96, out 150ms. admin-scrim opts out of the CSS scrim fade, this owns both. */}
            <AnimatePresence>
            {inspectingTable && (() => {
                const inspectingRounds = inspectingTable.orderRoundsInfo || groupOrderItemsIntoRounds(inspectingTable.orderItems, inspectingTable.startTime)
                // A LINE MAN bill opened from the online hub: stock only, so no money on screen
                const inspectLm = linemanDisplay(inspectingTable.booking)
                const inspectBill = inspectingTable.booking
                return (
                    <motion.div
                        key="inspect-table"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1, transition: { duration: 0.25, ease: [0.22, 1, 0.36, 1] } }}
                        exit={{ opacity: 0, transition: { duration: 0.15, ease: [0.22, 1, 0.36, 1] } }}
                        onClick={() => setInspectingTable(null)}
                        className="admin-scrim fixed inset-0 bg-[var(--color-veil)] z-[60] flex items-center justify-center p-3 sm:p-4"
                    >
                        <motion.div
                            initial={reduceMotion ? false : { scale: 0.96 }}
                            animate={{ scale: 1, transition: { duration: 0.25, ease: [0.22, 1, 0.36, 1] } }}
                            exit={reduceMotion ? undefined : { scale: 0.96, transition: { duration: 0.15, ease: [0.22, 1, 0.36, 1] } }}
                            onClick={(e) => e.stopPropagation()}
                            className="bg-[var(--color-paper)] rounded-xl max-w-lg w-full p-4 sm:p-6 shadow-[var(--shadow-sheet)] flex flex-col max-h-[90vh] overflow-hidden font-sans"
                        >
                            {/* Modal Header */}
                            <div className="flex items-start justify-between gap-3 pb-3 border-b border-[var(--color-rule)]">
                                <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                        {inspectLm ? (
                                            <LinemanTag booking={inspectBill} size="lg" />
                                        ) : (
                                            <>
                                                <h3 className="tabular-nums text-xl font-bold text-[var(--color-ink)]">
                                                    {inspectingTable.table.table_name}
                                                </h3>
                                                <span className="tabular-nums text-xs px-2 py-0.5 bg-[var(--color-paper-3)] rounded-md text-[var(--color-ink)] font-semibold">
                                                    {inspectingTable.table.capacity} ที่นั่ง
                                                </span>
                                            </>
                                        )}
                                    </div>
                                    <div className="text-[13px] text-[var(--color-neutral)] mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                                        {inspectLm ? (
                                            <>
                                                <span>เปิดบิล <span className="tabular-nums font-semibold text-[var(--color-ink)]">{formatThaiTimeOnly(inspectBill?.booking_time || inspectBill?.created_at)}</span></span>
                                                <span className="font-semibold text-[var(--brand-plum)]">{inspectLm.stateLabel}</span>
                                            </>
                                        ) : inspectingTable.state.status === 'occupied' ? (
                                            <>
                                                <span>เปิดโต๊ะ <span className="tabular-nums font-semibold text-[var(--color-ink)]">{formatThaiTimeOnly(inspectingTable.booking?.booking_time)}</span></span>
                                                <span>นั่งมาแล้ว <span className="font-semibold text-[var(--brand-plum)]"><LiveDuration startTime={inspectingTable.startTime} /></span></span>
                                                {inspectingTable.latestOrderIso && (() => {
                                                    const latestDiffMins = (Date.now() - new Date(inspectingTable.latestOrderIso).getTime()) / 60000
                                                    const isModalOrderFresh = latestDiffMins >= 0 && latestDiffMins <= 10
                                                    return (
                                                        <span className={`font-semibold ${isModalOrderFresh ? 'text-[var(--brand-plum)]' : 'text-[var(--color-muted)]'}`}>
                                                            สั่งล่าสุด {inspectingTable.latestOrderTimeStr} น. (<LiveRelativeTime timeIso={inspectingTable.latestOrderIso} />)
                                                        </span>
                                                    )
                                                })()}
                                                {inspectingRounds.hasAdditionalOrders && (
                                                    <span>รวม <span className="font-semibold text-[var(--color-ink)]">{inspectingRounds.totalRounds} รอบ</span></span>
                                                )}
                                            </>
                                        ) : (
                                            <span>สถานะโต๊ะ: พร้อมให้บริการ</span>
                                        )}
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setInspectingTable(null)}
                                    className="text-xs font-medium text-[var(--color-muted)] hover:text-[var(--color-ink)] px-3 py-1.5 rounded-lg bg-[var(--color-paper-2)] cursor-pointer transition-colors shrink-0"
                                >
                                    ปิด
                                </button>
                            </div>

                            {/* Merged / Combined Table Notice Banner */}
                            {inspectingTable.transfer?.isMergedTarget && (
                                <div className="mt-3 p-2.5 bg-[var(--status-ok-bg)] border border-[var(--status-ok-border)] rounded-lg flex items-center justify-between text-xs tabular-nums text-[var(--status-ok-ink)]">
                                    <div className="flex items-center gap-2">
                                        <span className="px-1.5 py-0.5 bg-[var(--status-ok-fill)] text-[var(--color-paper)] rounded-md text-[11px] font-bold">รวมโต๊ะ</span>
                                        <span>รวมรายการอาหารมาจาก <strong>{inspectingTable.transfer.mergedFromTableDisplay || `โต๊ะ ${inspectingTable.transfer.mergedFromTables.join(', ')}`}</strong></span>
                                    </div>
                                </div>
                            )}
                            {inspectingTable.transfer?.isMoved && (
                                <div className="mt-3 p-2.5 bg-[var(--status-info-bg)] border border-[var(--status-info-border)] rounded-lg flex items-center gap-2 text-xs tabular-nums text-[var(--status-info-ink)]">
                                    <span className="px-1.5 py-0.5 bg-[var(--status-info-fill)] text-[var(--color-paper)] rounded-md text-[11px] font-bold">ย้ายโต๊ะ</span>
                                    <span>ย้ายมาจาก <strong>โต๊ะ {inspectingTable.transfer.movedFromTable}</strong></span>
                                </div>
                            )}

                            {/* Customer / Transfer Note */}
                            {(inspectingTable.booking?.customer_note || inspectingTable.transfer?.cleanRemark) && (
                                <div className="mt-3 p-2 bg-[var(--color-paper-2)] border border-[var(--color-paper-3)] text-xs text-[var(--color-muted)] rounded-lg space-y-1">
                                    {inspectingTable.booking?.customer_note && <div>โน้ตลูกค้า: "{inspectingTable.booking.customer_note}"</div>}
                                    {inspectingTable.transfer?.cleanRemark && <div>หมายเหตุ: "{inspectingTable.transfer.cleanRemark}"</div>}
                                </div>
                            )}

                            {/* Full Items Checklist Area */}
                            <div className="flex-1 overflow-y-auto py-3 divide-y divide-[var(--color-paper-3)] text-xs">
                                <div className="pb-2 flex justify-between font-bold text-xs text-[var(--color-neutral)]">
                                    <span>รายการอาหารและตัวเลือก</span>
                                    <span className="tabular-nums">ยอดเงิน</span>
                                </div>

                            {inspectingTable.orderItems.length === 0 ? (
                                <div className="py-10 text-center text-[var(--color-neutral)]">
                                    ยังไม่มีรายการอาหารสำหรับโต๊ะนี้
                                </div>
                            ) : inspectingRounds.hasAdditionalOrders ? (
                                (() => {
                                    const latestRoundIdx = inspectingRounds.rounds.length - 1
                                    const hasAnyFreshRound = inspectingRounds.rounds.some((r, rIdx) => {
                                        if (rIdx !== latestRoundIdx) return false
                                        const rTimeMs = r.timeIso ? new Date(r.timeIso).getTime() : 0
                                        return rTimeMs > 0 && ((Date.now() - rTimeMs) / 60000 <= 10)
                                    })

                                    return inspectingRounds.rounds.map((round, rIdx) => {
                                        const isLatest = rIdx === latestRoundIdx
                                        const roundTimeMs = round.timeIso ? new Date(round.timeIso).getTime() : 0
                                        const roundDiffMins = roundTimeMs > 0 ? (Date.now() - roundTimeMs) / 60000 : 999
                                        // ONLY the latest round (rIdx === latestRoundIdx) can be marked fresh:
                                        const isFreshRound = isLatest && roundDiffMins >= 0 && roundDiffMins <= 10

                                        if (isFreshRound) {
                                            // ACTIVE FRESH ROUND: Clean & Bold, zero boxed frames, heartbeat red beacon
                                            return (
                                                <div key={round.roundNumber} className="py-2.5 first:pt-0 space-y-1.5">
                                                    <div className="flex items-center justify-between tabular-nums text-xs pb-1 border-b border-[var(--color-paper-3)]">
                                                        <div className="flex items-center gap-2 flex-wrap">
                                                            <span className="px-1.5 py-0.5 rounded-md bg-[var(--brand-plum)] text-[var(--color-paper)] font-bold text-[11px]">
                                                                รอบที่ {round.roundNumber} สั่งใหม่
                                                            </span>
                                                            <span className="font-bold text-[var(--brand-plum)]">
                                                                สั่งเมื่อ {round.timeStr} น.
                                                            </span>
                                                            {round.timeIso && (
                                                                <span className="text-xs font-semibold text-[var(--brand-plum)]">
                                                                    (<LiveRelativeTime timeIso={round.timeIso} />)
                                                                </span>
                                                            )}
                                                            {round.elapsedFromStartMinutes > 0 && (
                                                                <span className="text-xs font-normal text-[var(--color-muted)]">
                                                                    (+{round.elapsedFromStartMinutes} นาทีหลังเปิดโต๊ะ)
                                                                </span>
                                                            )}
                                                        </div>
                                                        <span className="font-bold text-[var(--brand-plum)] tabular-nums text-xs">
                                                            {round.items.length} รายการ{inspectLm ? '' : ` · ฿${round.totalAmount.toLocaleString()}`}
                                                        </span>
                                                    </div>

                                                    <div className="divide-y divide-[var(--color-paper-3)]">
                                                        {round.items.map((item, idx) => {
                                                            const itemName = item.custom_name || item.menu_items?.name || 'รายการอาหาร'
                                                            const price = Number(item.price_at_time || item.menu_items?.price || 0)
                                                            const lineTotal = price * Number(item.quantity || 1)
                                                            const optList = formatOrderItemOptions(item.selected_options)

                                                            return (
                                                                <div key={item.id || idx} className="py-2 first:pt-1 flex items-start justify-between gap-3">
                                                                    <div className="flex items-start gap-2.5">
                                                                        <span className=" font-black text-[var(--brand-plum)] text-base tabular-nums mt-0.5 shrink-0">
                                                                            {item.quantity}×
                                                                        </span>
                                                                        <div>
                                                                            <span className="font-sans font-bold text-sm text-[var(--color-ink)] leading-normal block">
                                                                                {itemName}
                                                                            </span>
                                                                            {optList.length > 0 && (
                                                                                <div className="text-xs text-[var(--brand-plum)] space-y-0.5 mt-1 font-semibold">
                                                                                    {optList.map((optStr, optIdx) => (
                                                                                        <span key={optIdx} className="block">
                                                                                            • {optStr}
                                                                                        </span>
                                                                                    ))}
                                                                                </div>
                                                                            )}
                                                                        </div>
                                                                    </div>
                                                                    <div className="text-right shrink-0">
                                                                        <span className=" font-bold text-[var(--color-ink)] tabular-nums text-sm">
                                                                            {linePriceText(inspectBill, lineTotal)}
                                                                        </span>
                                                                        {item.quantity > 1 && !inspectLm && (
                                                                            <span className="block text-xs text-[var(--color-neutral)] tabular-nums">
                                                                                (@ ฿{price.toLocaleString()})
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                </div>
                                                            )
                                                        })}
                                                    </div>
                                                </div>
                                            )
                                        }

                                        // PAST COMPLETED ROUND: Settled subdued styling
                                        return (
                                            <div key={round.roundNumber} className={`py-2.5 first:pt-0 ${hasAnyFreshRound ? 'opacity-70 hover:opacity-100 transition-opacity' : ''}`}>
                                                <div className="flex items-center justify-between tabular-nums text-xs pb-1 border-b border-[var(--color-paper-3)] text-[var(--color-neutral)]">
                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        <span className="font-bold">
                                                            {round.isInitial ? 'รอบที่ 1 (เปิดโต๊ะ)' : `รอบที่ ${round.roundNumber} (สั่งก่อนหน้า)`}
                                                        </span>
                                                        <span>· สั่งเมื่อ {round.timeStr} น.</span>
                                                        {round.timeIso && (
                                                            <span className="text-xs">
                                                                (<LiveRelativeTime timeIso={round.timeIso} />)
                                                            </span>
                                                        )}
                                                        {round.elapsedFromStartMinutes > 0 && (
                                                            <span className="text-xs">
                                                                (+{round.elapsedFromStartMinutes} นาทีหลังเปิดโต๊ะ)
                                                            </span>
                                                        )}
                                                    </div>
                                                    <span className="tabular-nums text-[var(--color-neutral)]">
                                                        {round.items.length} รายการ{inspectLm ? '' : ` · ฿${round.totalAmount.toLocaleString()}`}
                                                    </span>
                                                </div>

                                                <div className="divide-y divide-[var(--color-paper-2)] pl-1">
                                                    {round.items.map((item, idx) => {
                                                        const itemName = item.custom_name || item.menu_items?.name || 'รายการอาหาร'
                                                        const price = Number(item.price_at_time || item.menu_items?.price || 0)
                                                        const lineTotal = price * Number(item.quantity || 1)
                                                        const optList = formatOrderItemOptions(item.selected_options)

                                                        return (
                                                            <div key={item.id || idx} className="py-2 flex items-start justify-between gap-3 text-[var(--color-muted)]">
                                                                <div className="flex items-start gap-2.5">
                                                                    <span className=" font-medium text-[var(--color-neutral)] text-sm tabular-nums mt-0.5 shrink-0">
                                                                        {item.quantity}×
                                                                    </span>
                                                                    <div>
                                                                        <span className="font-sans font-medium text-sm text-[var(--color-ink-soft)] leading-normal block">
                                                                            {itemName}
                                                                        </span>
                                                                        {optList.length > 0 && (
                                                                            <div className="text-xs text-[var(--color-neutral)] space-y-0.5 mt-1">
                                                                                {optList.map((optStr, optIdx) => (
                                                                                    <span key={optIdx} className="block">
                                                                                        • {optStr}
                                                                                    </span>
                                                                                ))}
                                                                            </div>
                                                                        )}
                                                                    </div>
                                                                </div>
                                                                <div className="text-right shrink-0">
                                                                    <span className=" tabular-nums text-sm text-[var(--color-muted)]">
                                                                        {linePriceText(inspectBill, lineTotal)}
                                                                    </span>
                                                                    {item.quantity > 1 && !inspectLm && (
                                                                        <span className="block text-xs text-[var(--color-neutral)] tabular-nums">
                                                                            (@ ฿{price.toLocaleString()})
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        )
                                                    })}
                                                </div>
                                            </div>
                                        )
                                    })
                                })()
                            ) : (
                                inspectingTable.orderItems.map((item, idx) => {
                                    const itemName = item.custom_name || item.menu_items?.name || 'รายการอาหาร'
                                    const price = Number(item.price_at_time || item.menu_items?.price || 0)
                                    const lineTotal = price * Number(item.quantity || 1)
                                    const optList = formatOrderItemOptions(item.selected_options)
                                    const itemCreatedMs = item.created_at ? new Date(item.created_at).getTime() : 0
                                    const isItemFresh = itemCreatedMs > 0 && ((Date.now() - itemCreatedMs) / 60000 <= 10)

                                    return (
                                        <div key={item.id || idx} className="py-2.5 flex items-start justify-between gap-3">
                                            <div className="flex items-start gap-2.5">
                                                <span className={` tabular-nums mt-0.5 shrink-0 ${
                                                    isItemFresh ? 'font-black text-[var(--brand-plum)] text-base' : 'font-bold text-[var(--color-ink)] text-sm'
                                                }`}>
                                                    {item.quantity}×
                                                </span>
                                                <div>
                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                        <span className={`font-sans font-bold text-sm text-[var(--color-ink)] leading-normal ${isItemFresh ? 'font-black' : ''}`}>
                                                            {itemName}
                                                        </span>
                                                        {isItemFresh && (
                                                            <span className="px-1.5 py-0.5 rounded-md bg-[var(--color-plum-pale)] text-[var(--brand-plum)] text-[11px] font-semibold">
                                                                สั่งใหม่
                                                            </span>
                                                        )}
                                                    </div>
                                                    {optList.length > 0 && (
                                                        <div className="text-xs text-[var(--brand-plum)] space-y-0.5 mt-1">
                                                            {optList.map((optStr, optIdx) => (
                                                                <span key={optIdx} className="block font-medium">
                                                                    • {optStr}
                                                                </span>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                            <div className="text-right shrink-0">
                                                <span className=" font-bold text-[var(--color-ink)] tabular-nums text-sm">
                                                    {linePriceText(inspectBill, lineTotal)}
                                                </span>
                                                {item.quantity > 1 && !inspectLm && (
                                                    <span className="block text-xs text-[var(--color-neutral)] tabular-nums">
                                                        (@ ฿{price.toLocaleString()})
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    )
                                })
                            )}
                        </div>

                        {/* Bill Total Footer */}
                        <div className="pt-3 border-t border-[var(--color-rule)] bg-[var(--color-paper-2)] p-3 rounded-sm space-y-2 text-xs">
                            {inspectingRounds.hasAdditionalOrders && !inspectLm && (
                                <div className="flex items-center gap-1.5 flex-wrap tabular-nums text-xs text-[var(--color-muted)] pb-2 border-b border-[var(--color-paper-3)]">
                                    <span className="font-bold text-[var(--color-ink)]">สรุปยอดตามรอบ:</span>
                                    {inspectingRounds.rounds.map(r => (
                                        <span key={r.roundNumber} className="bg-[var(--color-paper-3)] px-2 py-0.5 rounded-xs">
                                            {r.isInitial ? 'รอบ 1' : `รอบ ${r.roundNumber} (สั่งเพิ่ม)`}: ฿{r.totalAmount.toLocaleString()} ({r.items.length} รายการ)
                                        </span>
                                    ))}
                                </div>
                            )}
                            {inspectLm ? (
                                <div className="flex justify-between items-baseline gap-3 text-sm font-bold text-[var(--color-ink)]">
                                    <span>{inspectingTable.orderItems.length} รายการ</span>
                                    <LinemanStockOnly booking={inspectBill} long className="text-base text-right" />
                                </div>
                            ) : (
                                <div className="flex justify-between items-center text-sm font-bold text-[var(--color-ink)]">
                                    <span>ยอดรวมค่าอาหารทั้งบิล ({inspectingTable.orderItems.length} รายการ):</span>
                                    <span className=" text-base text-[var(--brand-plum)] tabular-nums">
                                        ฿{inspectingTable.billTotal.toLocaleString()}
                                    </span>
                                </div>
                            )}
                        </div>

                        {/* Modal Footer (Read-only Remote Cockpit) */}
                        <div className="pt-3 mt-2 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 border-t border-[var(--color-rule)]">
                            <span className="text-xs tabular-nums text-[var(--color-neutral)]">
                                การเช็คบิลและเคลียร์โต๊ะดำเนินการผ่าน POS หน้าร้าน
                            </span>
                            <button
                                type="button"
                                onClick={() => setInspectingTable(null)}
                                className="px-5 py-2.5 bg-[var(--color-ink)] hover:bg-[var(--action-primary-hover)] text-[var(--color-paper)] font-semibold text-xs rounded-xl cursor-pointer whitespace-nowrap transition-colors"
                            >
                                ปิดหน้าต่าง
                            </button>
                        </div>
                    </motion.div>
                </motion.div>
            )
        })()}
            </AnimatePresence>
        </div>
    )
}
