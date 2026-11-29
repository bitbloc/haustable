/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 · component: OnlineAdvanceOrdersHub · theme: Atelier (Thai Modern OKLCH) */
import React, { useState, useMemo } from 'react'
import { getThaiDate, formatThaiTimeOnly, formatThaiDateOnly } from '../../../utils/timeUtils'
import { linemanDisplay } from '../../../utils/linemanDisplay'
import { LinemanTag, LinemanStockOnly } from '../../shared/LinemanBillTag'

/**
 * Format relative schedule label for online bookings & pickups
 * (e.g. "วันนี้ 18:30", "พรุ่งนี้ 12:00", "ส. 10 ต.ค. 19:00")
 */
export function formatOrderScheduleLabel(isoString, todayStr = getThaiDate()) {
    if (!isoString) return '-'
    const dateObj = new Date(isoString)
    const bDate = dateObj.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' })
    const timeStr = formatThaiTimeOnly(isoString)

    // Calculate tomorrow date
    const d = new Date(todayStr + 'T12:00:00+07:00')
    d.setDate(d.getDate() + 1)
    const tomorrowStr = d.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' })

    if (bDate === todayStr) {
        return `วันนี้ ${timeStr}`
    }
    if (bDate === tomorrowStr) {
        return `พรุ่งนี้ ${timeStr}`
    }
    return `${formatThaiDateOnly(isoString)} ${timeStr}`
}

/**
 * Determine timing horizon category: 'today' | 'tomorrow' | 'upcoming' | 'past'
 */
export function getOrderTimingHorizon(isoString, todayStr = getThaiDate()) {
    if (!isoString) return 'today'
    const dateObj = new Date(isoString)
    const bDate = dateObj.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' })

    const d = new Date(todayStr + 'T12:00:00+07:00')
    d.setDate(d.getDate() + 1)
    const tomorrowStr = d.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' })

    if (bDate === todayStr) return 'today'
    if (bDate === tomorrowStr) return 'tomorrow'
    if (bDate > tomorrowStr) return 'upcoming'
    return 'past'
}

/**
 * Classify booking origin for Online Hub
 */
export function classifyOnlineOrder(booking) {
    if (!booking) return { type: 'unknown', label: 'ORDER', shortTag: 'ORDER', isOnline: false }

    const sourceLower = (booking.source || '').toLowerCase()
    const remarkLower = (booking.staff_remark || '').toLowerCase()
    const noteLower = (booking.customer_note || '').toLowerCase()
    const nameLower = (booking.customer_name || booking.pickup_contact_name || '').toLowerCase()
    const bType = (booking.booking_type || '').toLowerCase()
    const orderType = (booking.order_type || '').toLowerCase()

    // 1. LINE MAN Delivery
    if (sourceLower === 'lineman' || remarkLower.includes('lineman') || noteLower.includes('lineman') || nameLower.includes('line man') || nameLower.startsWith('lm-')) {
        return {
            type: 'lineman',
            label: 'LINE MAN DELIVERY',
            shortTag: 'LINE MAN',
            tagClass: 'bg-[var(--color-paper)] text-[var(--brand-plum)] border-[var(--brand-plum)]',
            accentClass: 'border-l-[var(--brand-plum)]'
        }
    }

    // 2. Online Pick-up / Takeaway
    const isPickup = bType === 'pickup' || orderType === 'hausmade_pickup' || remarkLower.includes('pickup') || remarkLower.includes('takeaway') || remarkLower.includes('รับกลับ') || noteLower.includes('pickup')
    if (isPickup) {
        return {
            type: 'pickup',
            label: 'ONLINE PICK-UP',
            shortTag: 'รับหน้าร้าน',
            tagClass: 'bg-[var(--color-paper-2)] text-[var(--brand-plum)] border-[var(--color-plum-border)]',
            accentClass: 'border-l-[var(--brand-plum)]'
        }
    }

    // 3. Hausmade Shop E-Commerce / Shipping
    if (bType === 'shop' || bType === 'hausmade_shipping' || orderType.startsWith('hausmade')) {
        return {
            type: 'shop',
            label: 'HAUSMADE SHOP',
            shortTag: 'พัสดุร้านค้า',
            tagClass: 'bg-[var(--color-paper-2)] text-[var(--status-ok-ink)] border-[var(--color-rule)]',
            accentClass: 'border-l-[var(--status-ok-fill)]'
        }
    }

    // 4. Online Dine-In Table Reservation
    return {
        type: 'dine_in',
        label: 'ONLINE DINE-IN',
        shortTag: booking.tables_layout?.table_name ? `โต๊ะ ${booking.tables_layout.table_name}` : 'จองโต๊ะออนไลน์',
        tagClass: 'bg-[var(--color-paper-2)] text-[var(--brand-plum)] border-[var(--color-plum-border)]',
        accentClass: 'border-l-[var(--brand-plum)]'
    }
}

/**
 * OnlineAdvanceOrdersHub
 * Rams Minimalist + Thai Modern OKLCH + Zero-Icon Tabular Queue
 * Displays all active and upcoming online bookings and pickups across any date.
 */
export default function OnlineAdvanceOrdersHub({
    bookings = [],
    onViewSlip,
    onInspectBill,
    onUpdateStatus,
    onOpenProMode,
    loading = false
}) {
    const [channelFilter, setChannelFilter] = useState('all') // 'all' | 'dine_in' | 'pickup' | 'lineman'
    const [horizonFilter, setHorizonFilter] = useState('all')  // 'all' | 'today' | 'tomorrow' | 'upcoming' | 'urgent'
    const [isCollapsed, setIsCollapsed] = useState(false)
    const [actionId, setActionId] = useState(null)

    const todayStr = useMemo(() => getThaiDate(), [])

    // Filter only active / actionable orders (exclude cancelled, void, or settled bills)
    const activeOrders = useMemo(() => {
        return (bookings || []).filter(b => {
            if (!b) return false
            const st = (b.status || '').toLowerCase()
            if (['cancelled', 'void', 'completed', 'paid', 'success'].includes(st)) return false
            // Seated tables with no advance booking are handled by floor table cards
            if (st === 'seated' && b.booking_type !== 'pickup' && (b.source || '').toLowerCase() === 'pos') return false
            return true
        })
    }, [bookings])

    // Compute Summary Counters
    const metrics = useMemo(() => {
        let total = 0
        let dineIn = 0
        let pickup = 0
        let lineman = 0
        let todayCount = 0
        let tomorrowCount = 0
        let upcomingCount = 0
        let urgentCount = 0

        activeOrders.forEach(b => {
            total++
            const classified = classifyOnlineOrder(b)
            if (classified.type === 'dine_in') dineIn++
            else if (classified.type === 'pickup') pickup++
            else if (classified.type === 'lineman') lineman++

            const horizon = getOrderTimingHorizon(b.booking_time || b.created_at, todayStr)
            if (horizon === 'today') todayCount++
            else if (horizon === 'tomorrow') tomorrowCount++
            else if (horizon === 'upcoming') upcomingCount++

            const hasUnverifiedSlip = Boolean(b.payment_slip_url) && !b.staff_remark?.includes('[SLIP_VERIFIED]')
            if (b.status === 'pending' || hasUnverifiedSlip) {
                urgentCount++
            }
        })

        return {
            total,
            dineIn,
            pickup,
            lineman,
            todayCount,
            tomorrowCount,
            upcomingCount,
            urgentCount
        }
    }, [activeOrders, todayStr])

    // Apply Filter & Smart Sorting
    const filteredOrders = useMemo(() => {
        return activeOrders
            .filter(b => {
                const classified = classifyOnlineOrder(b)
                // 1. Channel Filter
                if (channelFilter !== 'all') {
                    if (channelFilter === 'dine_in' && classified.type !== 'dine_in') return false
                    if (channelFilter === 'pickup' && classified.type !== 'pickup' && classified.type !== 'shop') return false
                    if (channelFilter === 'lineman' && classified.type !== 'lineman') return false
                }

                // 2. Horizon Filter
                const horizon = getOrderTimingHorizon(b.booking_time || b.created_at, todayStr)
                const hasUnverifiedSlip = Boolean(b.payment_slip_url) && !b.staff_remark?.includes('[SLIP_VERIFIED]')
                const isUrgent = b.status === 'pending' || hasUnverifiedSlip

                if (horizonFilter === 'today' && horizon !== 'today') return false
                if (horizonFilter === 'tomorrow' && horizon !== 'tomorrow') return false
                if (horizonFilter === 'upcoming' && horizon !== 'upcoming') return false
                if (horizonFilter === 'urgent' && !isUrgent) return false

                return true
            })
            .sort((a, b) => {
                // Tier 1: Urgency Priority (Pending or unverified slip first)
                const aUrgent = a.status === 'pending' || (Boolean(a.payment_slip_url) && !a.staff_remark?.includes('[SLIP_VERIFIED]'))
                const bUrgent = b.status === 'pending' || (Boolean(b.payment_slip_url) && !b.staff_remark?.includes('[SLIP_VERIFIED]'))
                if (aUrgent && !bUrgent) return -1
                if (!aUrgent && bUrgent) return 1

                // Tier 2: Chronological nearest booking/pickup time first
                const timeA = new Date(a.booking_time || a.created_at).getTime()
                const timeB = new Date(b.booking_time || b.created_at).getTime()
                if (timeA !== timeB) return timeA - timeB

                // Tier 3: Tie-breaker by customer name
                return (a.customer_name || '').localeCompare(b.customer_name || '')
            })
    }, [activeOrders, channelFilter, horizonFilter, todayStr])

    const handleAction = async (id, newStatus, e) => {
        if (e) e.stopPropagation()
        if (!onUpdateStatus) return
        setActionId(id)
        try {
            await onUpdateStatus(id, newStatus)
        } finally {
            setActionId(null)
        }
    }

    if (activeOrders.length === 0) {
        return null // Clean collapse when no online / advance orders exist
    }

    return (
        <div className="border border-[var(--color-paper-3)] bg-[var(--color-paper)] rounded-2xl overflow-hidden font-sans">
            {/* 1. Clean Bento Header Strip */}
            <div className="p-4 md:p-5 bg-[var(--color-paper)] border-b border-[var(--color-paper-3)] flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 flex-wrap">
                    <h3 className="font-semibold text-base text-[var(--color-ink)] tracking-tight">
                        ออเดอร์ออนไลน์และจองล่วงหน้า
                    </h3>
                    <span className=" text-xs font-medium text-[var(--color-muted)] bg-[var(--color-paper-2)] border border-[var(--color-paper-3)] px-2.5 py-0.5 rounded-full tabular-nums">
                        {metrics.total} รายการ
                    </span>
                    {metrics.urgentCount > 0 && (
                        <span className=" text-xs font-semibold text-[var(--color-paper)] bg-[var(--brand-plum)] px-2.5 py-0.5 rounded-full tabular-nums">
                            ต้องจัดการ {metrics.urgentCount}
                        </span>
                    )}
                </div>

                {/* Right controls: Collapse / Expand & Pro Mode jump */}
                <div className="flex items-center gap-2 self-start md:self-auto text-xs">
                    <button
                        type="button"
                        onClick={() => setIsCollapsed(!isCollapsed)}
                        className="px-3 py-1.5 bg-[var(--color-paper-2)] hover:bg-[var(--color-paper-3)] border border-[var(--color-paper-3)] text-[var(--color-ink)] font-medium rounded-xl cursor-pointer transition-colors"
                    >
                        {isCollapsed ? 'แสดงคิวออเดอร์' : 'ย่อแถบคิว'}
                    </button>
                    {onOpenProMode && (
                        <button
                            type="button"
                            onClick={onOpenProMode}
                            className="px-3 py-1.5 bg-[var(--color-ink)] hover:bg-[var(--action-primary-hover)] text-[var(--color-paper)] font-medium rounded-xl cursor-pointer transition-colors hidden sm:inline-flex items-center whitespace-nowrap"
                        >
                            เปิดกล่องข้อความ
                        </button>
                    )}
                </div>
            </div>

            {!isCollapsed && (
                <>
                    {/* 2. Clean Pill Filter Ribbons */}
                    <div className="px-4 md:px-5 py-2.5 bg-[var(--color-paper)] border-b border-[var(--color-paper-3)] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
                        {/* Horizon Selector (Date Horizons) */}
                        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                            <span className="text-xs text-[var(--color-neutral)] font-medium mr-0.5 shrink-0">
                                ช่วงวัน:
                            </span>
                            {[
                                { key: 'all', label: 'ทุกวัน', count: metrics.total },
                                { key: 'today', label: 'วันนี้', count: metrics.todayCount },
                                { key: 'tomorrow', label: 'พรุ่งนี้', count: metrics.tomorrowCount },
                                { key: 'upcoming', label: '7 วันหน้า', count: metrics.upcomingCount },
                                { key: 'urgent', label: 'ต้องตรวจด่วน', count: metrics.urgentCount, isUrgent: true }
                            ].map(item => {
                                const isActive = horizonFilter === item.key
                                return (
                                    <button
                                        key={item.key}
                                        type="button"
                                        onClick={() => setHorizonFilter(item.key)}
                                        className={`px-2.5 py-1 rounded-lg font-medium transition-colors cursor-pointer whitespace-nowrap text-xs border ${
                                            isActive
                                                ? item.isUrgent
                                                    ? 'bg-[var(--brand-plum)] text-[var(--color-paper)] border-[var(--brand-plum)]'
                                                    : 'bg-[var(--color-ink)] text-[var(--color-paper)] border-[var(--color-ink)]'
                                                : 'bg-[var(--color-paper)] text-[var(--color-muted)] border-[var(--color-paper-3)] hover:border-[var(--color-control-hover)]'
                                        }`}
                                    >
                                        <span>{item.label}</span>
                                        <span className="ml-1 opacity-75 tabular-nums">{item.count}</span>
                                    </button>
                                )
                            })}
                        </div>

                        {/* Channel / Type Selector */}
                        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                            <span className="text-xs text-[var(--color-neutral)] font-medium mr-0.5 shrink-0">
                                ช่องทาง:
                            </span>
                            {[
                                { key: 'all', label: 'ทั้งหมด', count: metrics.total },
                                { key: 'dine_in', label: 'จองโต๊ะ', count: metrics.dineIn },
                                { key: 'pickup', label: 'รับกลับ', count: metrics.pickup },
                                { key: 'lineman', label: 'LINE MAN', count: metrics.lineman }
                            ].map(item => {
                                const isActive = channelFilter === item.key
                                return (
                                    <button
                                        key={item.key}
                                        type="button"
                                        onClick={() => setChannelFilter(item.key)}
                                        className={`px-2.5 py-1 rounded-lg font-medium transition-colors cursor-pointer whitespace-nowrap text-xs border ${
                                            isActive
                                                ? 'bg-[var(--color-ink)] text-[var(--color-paper)] border-[var(--color-ink)]'
                                                : 'bg-[var(--color-paper)] text-[var(--color-muted)] border-[var(--color-paper-3)] hover:border-[var(--color-control-hover)]'
                                        }`}
                                    >
                                        <span>{item.label}</span>
                                        <span className="ml-1 opacity-75 tabular-nums">{item.count}</span>
                                    </button>
                                )
                            })}
                        </div>
                    </div>

                    {/* 3. Orders List (Clean Dividers) */}
                    <div className="divide-y divide-[var(--color-paper-3)] max-h-[380px] overflow-y-auto">
                        {filteredOrders.length === 0 ? (
                            <div className="p-8 text-center text-xs text-[var(--color-neutral)]">
                                ไม่มีรายการออเดอร์ออนไลน์หรือการจองตามเงื่อนไขที่เลือก
                            </div>
                        ) : (
                            filteredOrders.map(order => {
                                const classified = classifyOnlineOrder(order)
                                const scheduleLabel = formatOrderScheduleLabel(order.booking_time || order.created_at, todayStr)
                                const horizon = getOrderTimingHorizon(order.booking_time || order.created_at, todayStr)
                                const guestCount = order.guest_count || order.pax || 2
                                const amount = Number(order.total_amount || order.total_price || 0)
                                const customerName = order.pickup_contact_name || order.customer_name || order.profiles?.display_name || 'ลูกค้า'
                                const contactPhone = order.pickup_contact_phone || order.profiles?.phone_number || ''
                                const itemCount = (order.order_items || []).length
                                const hasSlip = Boolean(order.payment_slip_url)
                                const isPending = order.status === 'pending'
                                const isConfirmed = order.status === 'confirmed'
                                const isPreparing = order.status === 'preparing'
                                const isReady = order.status === 'ready'
                                const isSeated = order.status === 'seated'
                                const isUrgent = isPending || (hasSlip && !order.staff_remark?.includes('[SLIP_VERIFIED]'))
                                const lm = linemanDisplay(order)

                                return (
                                    <div
                                        key={order.id}
                                        onClick={() => onInspectBill && onInspectBill(order)}
                                        className={`p-3.5 sm:px-5 sm:py-3.5 hover:bg-[var(--color-paper-2)] transition-colors cursor-pointer flex flex-col md:flex-row md:items-center justify-between gap-3 border-l-4 ${classified.accentClass} ${
                                            isUrgent ? 'bg-[var(--color-paper)]' : 'bg-[var(--color-paper)]'
                                        }`}
                                    >
                                        {/* Left Side: Timing, Customer & Channel */}
                                        <div className="space-y-1.5 min-w-0">
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <span className={`tabular-nums text-xs font-semibold px-2 py-0.5 rounded-md ${
                                                    horizon === 'today'
                                                        ? 'bg-[var(--color-ink)] text-[var(--color-paper)]'
                                                        : horizon === 'tomorrow'
                                                            ? 'bg-[var(--color-paper-2)] text-[var(--brand-plum)] font-bold'
                                                            : 'bg-[var(--color-paper-2)] text-[var(--status-ok-ink)] font-medium'
                                                }`}>
                                                    {scheduleLabel}
                                                </span>

                                                {lm ? (
                                                    <LinemanTag booking={order} />
                                                ) : (
                                                    <span className={`tabular-nums text-[11px] font-medium px-2 py-0.5 rounded-md border ${classified.tagClass}`}>
                                                        {classified.shortTag}
                                                    </span>
                                                )}

                                                <span className={`text-[11px] font-medium px-2 py-0.5 rounded-md border ${
                                                    isPending
                                                        ? 'bg-[var(--color-plum-pale)] text-[var(--brand-plum)] border-[var(--color-plum-border)]'
                                                        : isConfirmed || isReady
                                                            ? 'bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)] border-[var(--status-ok-border)]'
                                                            : 'bg-[var(--color-paper-2)] text-[var(--color-muted)] border-[var(--color-paper-3)]'
                                                }`}>
                                                    {lm ? lm.stateLabel : isPending ? 'รอตรวจสอบ' : isConfirmed ? 'ยืนยันแล้ว' : isPreparing ? 'กำลังเตรียม' : isReady ? 'พร้อมรับ' : isSeated ? 'นั่งที่โต๊ะ' : order.status}
                                                </span>

                                                {hasSlip && (
                                                    <span className="text-[11px] font-medium bg-[var(--color-paper-2)] text-[var(--brand-plum)] px-2 py-0.5 rounded-md border border-[var(--color-plum-border)]">
                                                        มีสลิปโอน
                                                    </span>
                                                )}
                                            </div>

                                            {/* Customer Name & Notes */}
                                            <div className="flex items-baseline gap-2.5 flex-wrap text-sm">
                                                {lm ? (
                                                    <LinemanStockOnly booking={order} long className="text-sm" />
                                                ) : (
                                                    <span className="font-semibold text-[var(--color-ink)] truncate">
                                                        {customerName}
                                                    </span>
                                                )}
                                                {classified.type === 'dine_in' && (
                                                    <span className="tabular-nums text-xs text-[var(--color-neutral)]">
                                                        {guestCount} ท่าน {order.tables_layout?.table_name ? `โต๊ะ ${order.tables_layout.table_name}` : ''}
                                                    </span>
                                                )}
                                                {contactPhone && (
                                                    <span className="tabular-nums text-xs text-[var(--color-neutral)]">
                                                        {contactPhone}
                                                    </span>
                                                )}
                                                {order.customer_note && (
                                                    <span className="text-xs text-[var(--brand-plum)] truncate max-w-[280px]">
                                                        &ldquo;{order.customer_note}&rdquo;
                                                    </span>
                                                )}
                                            </div>
                                        </div>

                                        {/* Right Side: Total Amount & Action Buttons */}
                                        <div className="flex items-center justify-between md:justify-end gap-3 shrink-0 pt-2 md:pt-0 border-t md:border-t-0 border-[var(--color-paper-3)]">
                                            <div className="text-left md:text-right">
                                                {lm ? (
                                                    <LinemanStockOnly booking={order} className="block text-sm sm:text-base" />
                                                ) : (
                                                    <div className="font-bold text-sm sm:text-base text-[var(--color-ink)] tabular-nums">
                                                        ฿{amount.toLocaleString()}
                                                    </div>
                                                )}
                                                <div className="text-xs text-[var(--color-neutral)] tabular-nums">
                                                    {itemCount > 0 ? `${itemCount} รายการ` : 'ยังไม่มีรายการ'}
                                                </div>
                                            </div>

                                            {/* Action Buttons */}
                                            <div className="flex items-center gap-1.5 text-xs">
                                                {hasSlip && onViewSlip && (
                                                    <button
                                                        type="button"
                                                        onClick={(e) => {
                                                            e.stopPropagation()
                                                            onViewSlip(order.payment_slip_url)
                                                        }}
                                                        className="px-2.5 py-1.5 bg-[var(--color-paper-2)] hover:bg-[var(--color-paper-3)] border border-[var(--color-paper-3)] text-[var(--color-ink)] font-medium rounded-xl cursor-pointer transition-colors whitespace-nowrap"
                                                    >
                                                        ดูสลิป
                                                    </button>
                                                )}

                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation()
                                                        if (onInspectBill) onInspectBill(order)
                                                    }}
                                                    className="px-2.5 py-1.5 bg-[var(--color-paper-2)] hover:bg-[var(--color-paper-3)] border border-[var(--color-paper-3)] text-[var(--color-ink)] font-medium rounded-xl cursor-pointer transition-colors whitespace-nowrap"
                                                >
                                                    ดูบิล
                                                </button>

                                                {/* Status Transition Action Button */}
                                                {isPending && onUpdateStatus && (
                                                    <button
                                                        type="button"
                                                        disabled={actionId === order.id}
                                                        onClick={(e) => handleAction(order.id, 'confirmed', e)}
                                                        className="px-3 py-1.5 bg-[var(--brand-plum)] hover:bg-[var(--brand-plum-2)] text-[var(--color-paper)] font-medium rounded-xl cursor-pointer transition-colors whitespace-nowrap"
                                                    >
                                                        {actionId === order.id ? '…' : 'ยืนยัน'}
                                                    </button>
                                                )}

                                                {isConfirmed && onUpdateStatus && (
                                                    <button
                                                        type="button"
                                                        disabled={actionId === order.id}
                                                        onClick={(e) => handleAction(order.id, 'ready', e)}
                                                        className="px-3 py-1.5 bg-[var(--color-ink)] hover:bg-[var(--action-primary-hover)] text-[var(--color-paper)] font-medium rounded-xl cursor-pointer transition-colors whitespace-nowrap"
                                                    >
                                                        {actionId === order.id ? '…' : (classified.type === 'pickup' ? 'พร้อมรับ' : 'พร้อมบริการ')}
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                )
                            })
                        )}
                    </div>

                    {/* 4. Quiet Footer Summary */}
                    <div className="px-4 md:px-5 py-2.5 bg-[var(--color-paper)] border-t border-[var(--color-paper-3)] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[var(--color-neutral)]">
                        <div className="flex items-center gap-x-4 gap-y-1 flex-wrap tabular-nums">
                            <span>แสดง <strong className="text-[var(--color-ink)]">{filteredOrders.length}</strong> / {metrics.total} รายการ</span>
                            <span>วันนี้ <strong className="text-[var(--color-ink)]">{metrics.todayCount}</strong></span>
                            <span>พรุ่งนี้ <strong className="text-[var(--color-ink)]">{metrics.tomorrowCount}</strong></span>
                            <span>7 วันหน้า <strong className="text-[var(--color-ink)]">{metrics.upcomingCount}</strong></span>
                        </div>
                        <span className="tabular-nums text-xs text-[var(--color-neutral)]">
                            ซิงก์ข้อมูลเรียลไทม์
                        </span>
                    </div>
                </>
            )}
        </div>
    )
}
