/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 · macrostructure: Workbench · theme: Atelier (Thai Modern OKLCH) */
import React, { useState, useMemo, useEffect } from 'react'
import { 
    Search, 
    Filter, 
    ChefHat, 
    Wine, 
    FileText, 
    Image as ImageIcon, 
    ChevronDown, 
    ChevronUp, 
    CheckCircle2, 
    Clock, 
    Users, 
    CreditCard, 
    QrCode, 
    Banknote, 
    AlertCircle, 
    Receipt, 
    ArrowUpRight, 
    Layers,
    Utensils,
    ShoppingBag,
    X,
    ExternalLink,
    Timer,
    LayoutGrid,
    Columns,
    List
} from 'lucide-react'
import { formatThaiTimeOnly, getThaiDate, calculateDurationMinutes, formatThaiDuration } from '../../../utils/timeUtils'
import { getShortBookingId } from '../../../utils/printerHelper'
import { getBookingPaymentBreakdown } from '../../../utils/shiftHelper'
import { formatOrderItemOptions } from '../../../utils/menuHelper'
import { parseTableTransferInfo, isGhostPickupBooking, isInternalBlockBooking, isDuplicateGhostBooking } from '../../../utils/tableTransferHelper'
import { supabase } from '../../../lib/supabaseClient'
import { toast } from 'sonner'
import { AdminSkeletonRows } from '../AdminKit'
import { linemanDisplay, linePriceText, stripLinemanMarkers } from '../../../utils/linemanDisplay'
import { LinemanTag, LinemanStockOnly } from '../../shared/LinemanBillTag'

// Real-time Service Duration Badge Component
function LiveServiceDurationBadge({ booking }) {
    const [now, setNow] = useState(() => Date.now())
    const status = (booking?.status || '').toLowerCase()
    const isSeated = status === 'seated' || status === 'ready'
    const isCompleted = status === 'completed' || status === 'paid' || status === 'success'
    const isPending = status === 'pending'

    useEffect(() => {
        if (!isSeated && !isPending) return
        const interval = setInterval(() => {
            setNow(Date.now())
        }, 10000) // Update every 10 seconds for real-time live ticking
        return () => clearInterval(interval)
    }, [isSeated, isPending])

    const startTime = booking?.booking_time || booking?.created_at
    if (!startTime) return null

    if (isSeated) {
        const start = new Date(startTime).getTime()
        const elapsedMins = Math.max(0, Math.floor((now - start) / (1000 * 60)))
        const formatted = formatThaiDuration(elapsedMins)

        let colorClasses = 'bg-[var(--color-paper-2)] text-[var(--color-ink)] border-[var(--color-rule)] font-semibold'

        if (elapsedMins >= 90) {
            colorClasses = 'bg-[var(--color-plum-pale)] text-[var(--brand-plum)] border-[var(--color-plum-border)] font-semibold'
        } else if (elapsedMins >= 60) {
            colorClasses = 'bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)] border-[var(--status-warn-border)] font-semibold'
        }

        return (
            <span 
                className={`inline-flex items-center px-2 py-0.5 rounded-md tabular-nums text-[11px] border ${colorClasses}`}
                title={`เริ่มใช้บริการ: ${formatThaiTimeOnly(startTime)} (${elapsedMins} นาทีที่แล้ว)`}
            >
                <span>ทานไปแล้ว {formatted}</span>
            </span>
        )
    }

    if (isCompleted) {
        const endTime = booking?.end_time || booking?.updated_at
        const start = new Date(startTime).getTime()
        const end = endTime ? new Date(endTime).getTime() : start
        const totalMins = Math.max(0, Math.floor((end - start) / (1000 * 60)))

        if (totalMins <= 0) return null

        return (
            <span 
                className="inline-flex items-center px-2 py-0.5 rounded-md tabular-nums text-[11px] font-semibold bg-[var(--color-paper-2)] text-[var(--color-muted)] border border-[var(--color-paper-3)]"
                title={`เริ่ม: ${formatThaiTimeOnly(startTime)} ปิดบิล: ${formatThaiTimeOnly(endTime)}`}
            >
                <span>ใช้บริการ {formatThaiDuration(totalMins)}</span>
            </span>
        )
    }

    if (isPending) {
        const start = new Date(startTime).getTime()
        const waitMins = Math.max(0, Math.floor((now - start) / (1000 * 60)))
        if (waitMins <= 0) return null

        return (
            <span className="inline-flex items-center px-2 py-0.5 rounded-md tabular-nums text-[11px] bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)] border border-[var(--status-warn-border)] font-semibold">
                <span>รอตรวจ {waitMins} น.</span>
            </span>
        )
    }

    return null
}

export default function AllDailyBillsHub({ 
    bookings = [], 
    loading = false, 
    onPrintSlip, 
    onViewSlip, 
    onOpenTaxInvoice, 
    selectedDate = getThaiDate()
}) {
    const [searchQuery, setSearchQuery] = useState('')
    const [statusFilter, setStatusFilter] = useState('all') // all, completed, seated, pending, confirmed, cancelled
    const [paymentFilter, setPaymentFilter] = useState('all') // all, cash, qr, credit, split
    const [channelFilter, setChannelFilter] = useState('all') // all, dine_in, pickup
    const [expandedBillIds, setExpandedBillIds] = useState(new Set())
    const [dismissedCallBillIds, setDismissedCallBillIds] = useState(new Set())

    const handleDismissCallBill = async (booking) => {
        if (!booking?.id) return
        try {
            const cleanRemark = (booking.staff_remark || '')
                .replace(/\[CALL_BILL\]/gi, '')
                .replace(/\[CALL_STAFF\]/gi, '')
                .trim()
            const { error } = await supabase
                .from('bookings')
                .update({ staff_remark: cleanRemark || null })
                .eq('id', booking.id)
            if (error) throw error
            booking.staff_remark = cleanRemark
            setDismissedCallBillIds(prev => new Set(prev).add(booking.id))
            toast.success('เคลียร์สถานะเรียกเช็คบิลเรียบร้อยแล้ว')
        } catch (err) {
            console.error('Failed to dismiss call bill:', err)
            toast.error('ไม่สามารถเคลียร์แจ้งเตือนได้: ' + err.message)
        }
    }

    const [viewMode, setViewMode] = useState(() => {
        try {
            return localStorage.getItem('onhaus_bills_view_mode') || 'grid'
        } catch {
            return 'grid'
        }
    })

    const handleViewModeChange = (mode) => {
        setViewMode(mode)
        try {
            localStorage.setItem('onhaus_bills_view_mode', mode)
        } catch {
            // ignore localStorage quota errors
        }
    }

    // Toggle expand/collapse for a specific bill
    const toggleExpand = (id) => {
        setExpandedBillIds(prev => {
            const next = new Set(prev)
            if (next.has(id)) next.delete(id)
            else next.add(id)
            return next
        })
    }

    const expandAll = () => {
        setExpandedBillIds(new Set(filteredBookings.map(b => b.id)))
    }

    const collapseAll = () => {
        setExpandedBillIds(new Set())
    }

    // Filter & Priority Search Logic
    const filteredBookings = useMemo(() => {
        return (bookings || []).filter(b => {
            // Exclude internal floor blocks, empty ghost pickups, and duplicate ghost table sessions
            if (isInternalBlockBooking(b)) return false
            if (isGhostPickupBooking(b)) return false
            if (isDuplicateGhostBooking(b, bookings)) return false

            const transfer = parseTableTransferInfo(b)

            // 1. Status Filter
            if (statusFilter === 'completed' && !(b.status === 'completed' || b.status === 'paid' || b.status === 'success')) return false
            if (statusFilter === 'seated' && b.status !== 'seated') return false
            if (statusFilter === 'pending' && b.status !== 'pending') return false
            if (statusFilter === 'confirmed' && b.status !== 'confirmed') return false
            if (statusFilter === 'merged' && !transfer.isMergedSource) return false
            if (statusFilter === 'cancelled' && (!(b.status === 'cancelled' || b.status === 'void') || transfer.isMergedSource)) return false

            // 2. Channel Filter
            const bType = (b.booking_type || 'dine_in').toLowerCase()
            if (channelFilter === 'dine_in' && !(bType === 'dine_in' || bType === 'walk_in')) return false

            if (channelFilter === 'pickup' && !(bType.includes('pickup') || bType.includes('takeaway'))) return false

            // 3. Payment Filter
            if (paymentFilter !== 'all') {
                if (transfer.isMergedSource) return false
                const isPaid = b.status === 'completed' || b.status === 'paid' || b.status === 'success'
                if (!isPaid) return false
                const breakdown = getBookingPaymentBreakdown(b)
                if (paymentFilter === 'cash' && breakdown.cash <= 0) return false
                if (paymentFilter === 'qr' && breakdown.qr <= 0) return false
                if (paymentFilter === 'credit' && breakdown.credit <= 0) return false
                if (paymentFilter === 'split' && !breakdown.isSplit) return false
            }

            // 4. Search Query
            if (searchQuery.trim()) {
                const q = searchQuery.toLowerCase().trim()
                const shortId = getShortBookingId(b).toLowerCase()
                const rawId = String(b.id || '').toLowerCase()
                const tableName = (b.tables_layout?.table_name || '').toLowerCase()
                const guestName = (b.profiles?.display_name || b.pickup_contact_name || b.customer_name || '').toLowerCase()
                const phone = (b.profiles?.phone_number || b.pickup_contact_phone || '').toLowerCase()
                const remark = (b.staff_remark || '').toLowerCase()
                const note = (b.customer_note || '').toLowerCase()
                const token = (b.tracking_token || '').toLowerCase()
                
                // Match menu item names
                const matchItem = (b.order_items || []).some(item => 
                    (item.menu_items?.name || '').toLowerCase().includes(q)
                )

                return shortId.includes(q) || rawId.includes(q) || tableName.includes(q) || 
                       guestName.includes(q) || phone.includes(q) || remark.includes(q) || 
                       note.includes(q) || token.includes(q) || matchItem
            }

            return true
        }).sort((a, b) => {
            // Priority Order:
            // 1. Seated (กำลังทาน - highest operational attention)
            // 2. Pending (รอตรวจ - new unverified orders / slips)
            // 3. Confirmed / Ready (ยืนยัน/พร้อมส่ง)
            // 4. Completed / Paid (ชำระแล้ว)
            // 5. Cancelled / Merged (ยกเลิก/รวมโต๊ะ)
            const getPriorityRank = (item) => {
                const tr = parseTableTransferInfo(item)
                if (tr.isMergedSource) return 6
                const st = (item.status || '').toLowerCase()
                if (st === 'seated') return 1
                if (st === 'pending') return 2
                if (st === 'confirmed' || st === 'ready') return 3
                if (st === 'completed' || st === 'paid' || st === 'success') return 4
                return 5
            }
            const rankA = getPriorityRank(a)
            const rankB = getPriorityRank(b)
            if (rankA !== rankB) return rankA - rankB
            return new Date(b.booking_time || b.created_at) - new Date(a.booking_time || a.created_at)
        })
    }, [bookings, statusFilter, channelFilter, paymentFilter, searchQuery])

    // Kanban Lanes partitioned by operational priority
    const kanbanLanes = useMemo(() => {
        const seated = []
        const pending = []
        const paid = []
        const pickup = []
        const other = []

        filteredBookings.forEach(b => {
            const tr = parseTableTransferInfo(b, bookings)
            const st = (b.status || '').toLowerCase()
            const isPick = b.booking_type === 'pickup' || (b.order_type || '').includes('hausmade')
            const isOpenLineman = Boolean(linemanDisplay(b)) && linemanDisplay(b).state === 'open'

            if (tr.isMergedSource || st === 'cancelled' || st === 'void') {
                other.push(b)
            } else if (isOpenLineman) {
                pickup.push(b)
            } else if (st === 'seated') {
                seated.push(b)
            } else if (st === 'pending') {
                pending.push(b)
            } else if (isPick && st !== 'completed' && st !== 'paid' && st !== 'success') {
                pickup.push(b)
            } else if (st === 'completed' || st === 'paid' || st === 'success') {
                paid.push(b)
            } else {
                seated.push(b)
            }
        })

        return { seated, pending, paid, pickup, other }
    }, [filteredBookings, bookings])

    // Derived counts & sums for quick badges
    const metrics = useMemo(() => {
        let totalRev = 0
        let completedCount = 0
        let seatedCount = 0
        let pendingCount = 0
        let pureCancelledCount = 0
        let mergedCount = 0
        let totalCompletedDurationMins = 0
        let countWithDuration = 0

        ;(bookings || []).forEach(b => {
            if (isInternalBlockBooking(b)) return
            if (isGhostPickupBooking(b)) return
            if (isDuplicateGhostBooking(b, bookings)) return

            const transfer = parseTableTransferInfo(b)
            const amt = parseFloat(b.total_amount || b.total_price || 0)
            
            if (transfer.isMergedSource) {
                mergedCount++
            } else if (b.status === 'completed' || b.status === 'paid' || b.status === 'success') {
                totalRev += amt
                completedCount++
                const start = b.booking_time || b.created_at
                const end = b.end_time || b.updated_at
                if (start && end) {
                    const dur = calculateDurationMinutes(start, end)
                    if (dur > 0 && dur < 480) { // filter outliers > 8 hours
                        totalCompletedDurationMins += dur
                        countWithDuration++
                    }
                }
            } else if (b.status === 'seated') {
                seatedCount++
            } else if (b.status === 'pending') {
                pendingCount++
            } else if (b.status === 'cancelled' || b.status === 'void') {
                pureCancelledCount++
            }
        })

        const avgDurationMins = countWithDuration > 0 ? Math.round(totalCompletedDurationMins / countWithDuration) : 0
        const filteredSum = filteredBookings.reduce((sum, b) => sum + parseFloat(b.total_amount || b.total_price || 0), 0)

        return {
            totalRev,
            completedCount,
            seatedCount,
            pendingCount,
            pureCancelledCount,
            mergedCount,
            cancelledCount: pureCancelledCount + mergedCount,
            filteredCount: filteredBookings.length,
            filteredSum,
            avgDurationMins
        }
    }, [bookings, filteredBookings])

    const getStatusBadge = (booking) => {
        const transfer = parseTableTransferInfo(booking, bookings)
        
        // Distinct highlight for Source Merged Bills (Clean Rams UI - Zero duplicate clutter)
        if (transfer.isMergedSource) {
            return (
                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] tabular-nums font-semibold bg-[var(--color-plum-pale)] text-[var(--brand-plum)] border border-[var(--color-plum-border)]" title={`รวมรายการอาหารเข้ากับ ${transfer.targetTableDisplay || `โต๊ะ ${transfer.mergedToTable}`}`}>
                    รวมไป {transfer.targetTableDisplay || `โต๊ะ ${transfer.mergedToTable || 'บิลหลัก'}`}
                </span>
            )
        }

        const lm = linemanDisplay(booking)
        if (lm && lm.state !== 'void') {
            return (
                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold bg-[var(--color-paper)] text-[var(--brand-plum)] border border-[var(--color-plum-border)]">
                    {lm.stateLabel}
                </span>
            )
        }

        const s = (booking?.status || '').toLowerCase()
        if (s === 'completed' || s === 'paid' || s === 'success') {
            return (
                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] tabular-nums font-semibold bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)] border border-[var(--status-ok-border)]">
                    ชำระแล้ว
                </span>
            )
        }
        if (s === 'seated') {
            return (
                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] tabular-nums font-semibold bg-[var(--status-info-bg)] text-[var(--status-info-ink)] border border-[var(--status-info-border)]">
                    กำลังทาน
                </span>
            )
        }
        if (s === 'pending') {
            return (
                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] tabular-nums font-semibold bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)] border border-[var(--status-warn-border)]">
                    รอตรวจ
                </span>
            )
        }
        if (s === 'confirmed' || s === 'ready') {
            return (
                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] tabular-nums font-semibold bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)] border border-[var(--status-ok-border)]">
                    ยืนยันแล้ว
                </span>
            )
        }
        return (
            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] tabular-nums font-semibold bg-[var(--color-paper-2)] text-[var(--color-muted)] border border-[var(--color-rule)]">
                {s === 'cancelled' || s === 'void' ? 'ยกเลิก' : (s || 'ยกเลิก')}
            </span>
        )
    }

    const getPaymentBadge = (booking) => {
        const transfer = parseTableTransferInfo(booking, bookings)
        // If this is a source merged bill, status badge already indicates the transfer cleanly (avoid duplicate badge)
        if (transfer.isMergedSource) {
            return null
        }
        // A LINE MAN bill takes no shop payment (stock only): no payment method to show
        if (linemanDisplay(booking)) {
            return null
        }

        const s = (booking?.status || '').toLowerCase()
        const isPaid = s === 'completed' || s === 'paid' || s === 'success'

        // ออเดอร์ที่เปิดโต๊ะมาใหม่ หรือกำลังทานอยู่ (seated) หรือยังไม่ได้ชำระเงิน จะไม่แสดงวิธีชำระเงิน
        if (!isPaid) {
            return null
        }

        const breakdown = getBookingPaymentBreakdown(booking)
        if (breakdown.isSplit) {
            return (
                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] tabular-nums font-semibold bg-[var(--color-plum-pale)] text-[var(--brand-plum)] border border-[var(--color-plum-border)]">
                    แบ่งจ่าย
                </span>
            )
        }
        if (breakdown.methodLabel === 'Credit Card') {
            return (
                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] tabular-nums font-semibold bg-[var(--status-info-bg)] text-[var(--status-info-ink)] border border-[var(--status-info-border)]">
                    บัตรเครดิต
                </span>
            )
        }
        if (breakdown.methodLabel === 'QR Transfer' || booking.payment_slip_url) {
            return (
                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] tabular-nums font-semibold bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)] border border-[var(--status-ok-border)]">
                    PromptPay QR
                </span>
            )
        }
        return (
            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] tabular-nums font-semibold bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)] border border-[var(--status-warn-border)]">
                เงินสด
            </span>
        )
    }

    const getAdSourceBadge = (booking) => {
        if (!booking) return null
        const remark = booking.staff_remark || ''
        const source = (booking.source || '').toLowerCase()
        const match = remark.match(/\[AD:\s*([^\]]+)\]/i)
        let adTag = match ? match[1].trim() : null
        if (!adTag && (source.startsWith('online:') || source.startsWith('ad:'))) {
            adTag = source.split(':')[1].trim()
        }
        if (!adTag) return null

        return (
            <span 
                className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] tabular-nums font-semibold bg-[var(--status-info-bg)] text-[var(--status-info-ink)] border border-[var(--status-info-border)]"
                title={`ที่มาจากแคมเปญโฆษณา: ${adTag}`}
            >
                โฆษณา: {adTag}
            </span>
        )
    }

    // Visual Database Card Component (Dieter Rams + Thai Modern OKLCH)
    const renderVisualCard = (b) => {
        const isExpanded = expandedBillIds.has(b.id)
        const shortId = getShortBookingId(b)
        const isDineIn = b.booking_type === 'dine_in' || b.booking_type === 'walk_in'
        const guestName = b.profiles?.display_name || b.pickup_contact_name || b.customer_name || 'Walk-in Guest'
        const phone = b.profiles?.phone_number || b.pickup_contact_phone || b.phone_number || ''
        const tier = b.profiles?.current_tier || ''
        const totalAmt = parseFloat(b.total_amount || b.total_price || 0)
        const isSplitBill = (b.staff_remark || '').toLowerCase().includes('split')
        const rawItems = b.order_items || []
        const items = rawItems.length > 0
            ? rawItems
            : (isSplitBill && totalAmt > 0 ? [{
                id: `split_item_${b.id}`,
                custom_name: `แบ่งชำระ (${b.staff_remark})`,
                quantity: 1,
                price_at_time: totalAmt
            }] : [])
        const itemsCount = items.length > 0 ? items.reduce((sum, item) => sum + (item.quantity || 1), 0) : (isSplitBill && totalAmt > 0 ? 1 : 0)
        const status = (b.status || '').toLowerCase()
        const isSeated = status === 'seated'
        const isPending = status === 'pending'
        const isPaid = status === 'completed' || status === 'paid' || status === 'success'
        const isCancelled = status === 'cancelled' || status === 'void'
        const hasCallBill = Boolean(
            b.staff_remark && 
            b.staff_remark.includes('[CALL_BILL]') && 
            !isPaid && 
            !isCancelled && 
            !dismissedCallBillIds.has(b.id)
        )
        const transfer = parseTableTransferInfo(b, bookings)
        const lm = linemanDisplay(b)

        // Distinct border styling based on operational priority (Brand v2 tokens)
        let cardStyle = 'border border-[var(--color-rule)] bg-[var(--color-paper)] hover:border-[var(--brand-plum)]'
        if (lm) {
            cardStyle = 'border border-[var(--color-plum-border)] bg-[var(--color-paper)] hover:border-[var(--brand-plum)]'
        } else if (transfer.isMergedSource) {
            cardStyle = 'border border-dashed border-[var(--brand-plum)]/60 bg-[var(--color-paper)] opacity-75'
        } else if (hasCallBill) {
            cardStyle = 'border-2 border-[var(--status-warn-border)] bg-[var(--status-warn-bg)]'
        } else if (isSeated) {
            cardStyle = 'border-2 border-[var(--brand-plum)]/80 bg-[var(--color-paper)]'
        } else if (isPending) {
            cardStyle = 'border-2 border-[var(--status-warn-border)] bg-[var(--color-paper)]'
        } else if (isPaid) {
            cardStyle = 'border border-[var(--status-ok-border)] bg-[var(--color-paper)] hover:border-[var(--status-ok-fill)]'
        }

        return (
            <div 
                key={b.id} 
                className={`rounded-xl p-3.5 flex flex-col justify-between transition-colors duration-150 ${cardStyle}`}
            >
                {/* Top Alert if Call Bill or Table Merged */}
                <div>
                    {hasCallBill && (
                        <div className="mb-2 px-2.5 py-1.5 bg-[var(--status-warn-bright)] text-[var(--color-ink)] tabular-nums text-xs font-bold rounded-lg flex items-center justify-between gap-2">
                            <span>ลูกค้าเรียกเช็คบิล</span>
                            <div className="flex items-center gap-1.5">
                                <span className="text-[11px] font-semibold">ด่วน</span>
                                <button
                                    type="button"
                                    onClick={async (e) => {
                                        e.stopPropagation()
                                        await handleDismissCallBill(b)
                                    }}
                                    className="px-2 py-0.5 bg-[var(--color-ink)] hover:bg-[var(--action-primary-hover)] text-[var(--color-paper)] text-[11px] rounded-md tabular-nums font-semibold transition-colors cursor-pointer"
                                    title="เคลียร์แจ้งเตือนเรียกเช็คบิล"
                                >
                                    เคลียร์
                                </button>
                            </div>
                        </div>
                    )}
                    {/* Top Row: Table Tag, Time & Short ID */}
                    <div className="flex items-center justify-between gap-1.5 pb-2 border-b border-[var(--color-paper-3)]">
                        <div className="flex items-center gap-1.5 min-w-0">
                            {lm ? (
                                <LinemanTag booking={b} />
                            ) : isDineIn ? (
                                <span className={`inline-flex items-center gap-1 px-2 py-0.5 border tabular-nums text-xs font-bold rounded-md truncate ${
                                    transfer.isMergedSource
                                        ? 'bg-[var(--color-plum-pale)] text-[var(--brand-plum)] border-[var(--color-plum-border)]'
                                        : 'bg-[var(--color-paper-2)] text-[var(--color-ink)] border-[var(--color-rule)]'
                                }`}>
                                    <span>{b.tables_layout?.table_name || 'โต๊ะ'} ({b.pax || 2} ท่าน)</span>
                                </span>
                            ) : (
                                <span className="inline-flex items-center px-2 py-0.5 bg-[var(--status-info-bg)] text-[var(--status-info-ink)] border border-[var(--status-info-border)] tabular-nums text-xs font-bold rounded-md">
                                    รับกลับบ้าน
                                </span>
                            )}
                            {transfer.isMergedTarget && (
                                <span className="px-1.5 py-0.5 bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)] border border-[var(--status-ok-border)] rounded-md text-[11px] tabular-nums font-semibold shrink-0 truncate max-w-[130px]" title={`รวมจาก ${transfer.mergedFromTableDisplay || transfer.mergedFromTables.join(', ')}`}>
                                    +รวม {transfer.mergedFromTableDisplay || transfer.mergedFromTables.join(', ')}
                                </span>
                            )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0 tabular-nums text-xs">
                            <span className="text-[var(--color-muted)] font-semibold text-xs tabular-nums">
                                {formatThaiTimeOnly(b.booking_time || b.created_at)}
                            </span>
                            <span className="px-1.5 py-0.5 bg-[var(--color-ink)] text-[var(--color-paper)] text-[11px] font-bold rounded-md tabular-nums">
                                #{shortId}
                            </span>
                        </div>
                    </div>

                    {/* Status & Live Duration Row */}
                    <div className="flex items-center gap-1.5 flex-wrap my-2">
                        {getStatusBadge(b)}
                        {getPaymentBadge(b)}
                        {getAdSourceBadge(b)}
                        {!lm && <LiveServiceDurationBadge booking={b} />}
                    </div>

                    {/* Customer Info */}
                    <div className="flex items-center justify-between text-xs tabular-nums py-1">
                        <div className={lm ? 'min-w-0 pr-1' : 'truncate pr-1'}>
                            {lm ? (
                                <LinemanStockOnly booking={b} long className="text-sm block" />
                            ) : (
                                <span className="font-bold text-[var(--color-ink)] truncate block">
                                    {guestName}
                                </span>
                            )}
                            {phone && (
                                <span className="text-xs text-[var(--color-muted)] tracking-tight tabular-nums">
                                    โทร {phone}
                                </span>
                            )}
                        </div>
                        {tier && (
                            <span className="px-1.5 py-0.5 rounded-md text-[11px] tabular-nums font-semibold bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)] border border-[var(--status-warn-border)] shrink-0">
                                {tier}
                            </span>
                        )}
                    </div>

                    {/* Items List Preview (Clean Hairline Division - Anti Card-in-Card) */}
                    <div className="my-2 pt-2 border-t border-[var(--color-paper-3)] tabular-nums text-xs space-y-1">
                        {items.slice(0, isExpanded ? items.length : 3).map((item, idx) => {
                            const mName = item.custom_name || item.menu_items?.name || item.name || 'Custom Item'
                            const price = parseFloat(item.price_at_time || item.menu_items?.price || item.price || 0)
                            const qty = item.quantity || 1
                            const optList = formatOrderItemOptions(
                                item.selected_options, 
                                item.item_note || item.special_instructions || item.notes || item.remark
                            )
                            return (
                                <div key={idx} className="space-y-0.5">
                                    <div className="flex items-start justify-between text-xs gap-2">
                                        <span className="min-w-0 flex-1 break-words leading-normal text-[var(--color-ink)]">
                                            <strong className="text-[var(--brand-plum)] font-bold mr-1 tabular-nums">{qty}x</strong>
                                            {mName}
                                        </span>
                                        <span className="text-[var(--color-muted)] shrink-0 text-xs tabular-nums">
                                            {linePriceText(b, price * qty)}
                                        </span>
                                    </div>
                                    {optList.length > 0 && (
                                        <div className="text-xs tabular-nums text-[var(--brand-plum)] font-semibold pl-4 space-y-0.5">
                                            {optList.map((opt, oIdx) => (
                                                <span key={oIdx} className="block leading-normal break-words">
                                                    + {opt}
                                                </span>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )
                        })}
                        {items.length === 0 && (
                            transfer.isMergedSource ? (
                                <div className="py-2 px-1 text-[11px] tabular-nums text-[var(--color-muted)] flex items-center justify-between border-t border-[var(--color-paper-3)]">
                                    <span>โอนรายการไปที่ {transfer.targetTableDisplay || `โต๊ะ ${transfer.mergedToTable}`}</span>
                                    {transfer.originalTotal > 0 && (
                                        <span className="text-xs text-[var(--brand-plum)] font-bold tabular-nums">
                                            ฿{transfer.originalTotal.toLocaleString()}
                                        </span>
                                    )}
                                </div>
                            ) : (
                                <div className="text-xs text-[var(--color-neutral)] tabular-nums text-center py-1">
                                    ไม่มีรายการอาหารย่อย
                                </div>
                            )
                        )}
                        {items.length > 3 && (
                            <button
                                type="button"
                                onClick={() => toggleExpand(b.id)}
                                className="w-full text-center text-xs font-bold text-[var(--brand-plum)] hover:underline pt-1 cursor-pointer"
                            >
                                {isExpanded ? '▲ ย่อรายการ' : `+ อีก ${items.length - 3} รายการ (คลิกดูครบ)`}
                            </button>
                        )}
                    </div>
                </div>

                {/* Bottom Total & Actions */}
                <div className="pt-2 border-t border-[var(--color-paper-3)] mt-1">
                    <div className="flex items-baseline justify-between tabular-nums mb-2">
                        {transfer.isMergedSource ? (
                            <>
                                <span className="text-xs text-[var(--color-muted)] tabular-nums">
                                    ยอดที่โอน
                                </span>
                                <div className="text-right tabular-nums">
                                    {transfer.originalTotal > 0 && (
                                        <span className="text-xs text-[var(--color-neutral)] line-through tabular-nums mr-1.5 opacity-70">
                                            ฿{transfer.originalTotal.toLocaleString()}
                                        </span>
                                    )}
                                    <span className="text-xs font-bold text-[var(--brand-plum)] tabular-nums">
                                        ฿0 (โอนแล้ว)
                                    </span>
                                </div>
                            </>
                        ) : (
                            <>
                                <span className="text-xs text-[var(--color-muted)] font-bold tabular-nums">
                                    {itemsCount} รายการ
                                </span>
                                {lm ? (
                                    <LinemanStockOnly booking={b} className="text-base" />
                                ) : (
                                    <span className="text-base font-black text-[var(--color-ink)] tabular-nums">
                                        ฿{totalAmt.toLocaleString()}
                                    </span>
                                )}
                            </>
                        )}
                    </div>

                    {/* Action Buttons (Non-wrapping Clickable Affordances) */}
                    <div className="flex items-center gap-1.5 tabular-nums text-xs">
                        {b.payment_slip_url && (
                            <button
                                type="button"
                                onClick={() => onViewSlip && onViewSlip(b.payment_slip_url)}
                                className="flex-1 py-1.5 bg-[var(--status-ok-bg)] hover:bg-[var(--status-ok-bg-soft)] text-[var(--status-ok-ink)] border border-[var(--status-ok-border)] rounded-lg font-semibold text-xs flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                                title="ดูสลิปโอนเงิน"
                            >
                                <ImageIcon size={12} />
                                <span>ดูสลิป</span>
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => onPrintSlip && onPrintSlip(b, b.status === 'completed' ? 'receipt' : 'billing')}
                            className="flex-1 py-1.5 bg-[var(--color-paper-2)] hover:bg-[var(--color-paper-3)] text-[var(--color-ink)] border border-[var(--color-rule)] rounded-lg font-semibold text-xs flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                            title="เปิดดูภาพสลิปดิจิทัล (PNG / ส่ง LINE / PDF)"
                        >
                            <Receipt size={12} />
                            <span>สลิป PNG</span>
                        </button>
                        {!lm && <button
                            type="button"
                            onClick={() => onOpenTaxInvoice && onOpenTaxInvoice(b)}
                            className="flex-1 py-1.5 bg-[var(--brand-plum)] hover:bg-[var(--brand-plum-2)] text-[var(--color-paper)] rounded-lg font-semibold text-xs flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                            title="ออกใบกำกับภาษี"
                        >
                            <FileText size={12} />
                            <span>ใบกำกับ</span>
                        </button>}
                    </div>
                </div>
            </div>
        )
    }

    return (
        <div className="space-y-4">
            {/* Header & Filter Toolbar */}
            <div className="bg-[var(--color-paper)] border-2 border-[var(--color-rule)] rounded-xl p-4 md:p-5 space-y-4 ">
                
                {/* Title & Quick Stats */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[var(--color-rule)]">
                    <div>
                        <h2 className="tabular-nums text-base md:text-lg font-bold text-[var(--color-ink)]">
                            ศูนย์รวมบิลทั้งหมดประจำวัน ({selectedDate})
                        </h2>
                        <p className="text-[13px] text-[var(--color-muted)] mt-0.5">
                            ตรวจสอบบิลทั้งหมดของวัน รายการอาหาร การชำระเงิน สลิปโอนเงิน และการออกใบกำกับภาษี
                        </p>
                    </div>

                    <div className="flex items-center gap-2 tabular-nums text-xs self-start sm:self-auto flex-wrap">
                        <div className="px-3 py-1.5 bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xs font-bold">
                            <span className="text-[var(--color-muted)]">ยอดขายบิลปิด: </span>
                            <span className="font-black text-[var(--brand-plum)] text-sm">฿{metrics.totalRev.toLocaleString()}</span>
                        </div>
                        {metrics.avgDurationMins > 0 && (
                            <div className="px-3 py-1.5 bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xs font-bold">
                                <span className="text-[var(--color-muted)]">เวลาเฉลี่ย/โต๊ะ: </span>
                                <span className="font-black text-[var(--color-ink)] text-sm">{formatThaiDuration(metrics.avgDurationMins)}</span>
                            </div>
                        )}
                        <div className="px-3 py-1.5 bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xs font-bold">
                            <span className="text-[var(--color-muted)]">บิลทั้งหมด: </span>
                            <span className="font-black text-[var(--color-ink)] text-sm">{bookings.length}</span>
                        </div>
                    </div>
                </div>

                {/* Filter Chips Bar */}
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                    {/* Status Filter Chips */}
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar tabular-nums text-xs">
                        {[
                            { key: 'all', label: `ทั้งหมด (${bookings.length})` },
                            { key: 'completed', label: `ชำระแล้ว (${metrics.completedCount})` },
                            { key: 'seated', label: `กำลังทาน (${metrics.seatedCount})` },
                            { key: 'pending', label: `รอตรวจ (${metrics.pendingCount})` },
                            { key: 'merged', label: `รวมโต๊ะ (${metrics.mergedCount})` },
                            { key: 'cancelled', label: `ยกเลิก (${metrics.pureCancelledCount})` },
                        ].map(tab => (
                            <button
                                key={tab.key}
                                onClick={() => setStatusFilter(tab.key)}
                                className={`px-3 py-1.5 rounded-xs whitespace-nowrap transition-colors duration-150 border font-bold cursor-pointer ${
                                    statusFilter === tab.key
                                        ? 'bg-[var(--color-ink)] text-[var(--color-paper)] border-[var(--color-ink)] '
                                        : 'bg-[var(--color-paper)] text-[var(--color-muted)] border-[var(--color-rule)] hover:bg-[var(--color-paper-2)]'
                                }`}
                            >
                                {tab.label}
                            </button>
                        ))}
                    </div>

                    {/* Secondary Filters: Channel & Payment Method */}
                    <div className="flex items-center gap-2 tabular-nums text-xs flex-wrap">
                        {/* Channel Select */}
                        <select
                            value={channelFilter}
                            onChange={(e) => setChannelFilter(e.target.value)}
                            className="px-2.5 py-1.5 bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xs font-bold text-[var(--color-ink)] focus:outline-none cursor-pointer"
                        >
                            <option value="all">ทุกประเภท (Dine-in/Pickup)</option>
                            <option value="dine_in">ทานที่ร้าน (Dine-In)</option>
                            <option value="pickup">รับกลับบ้าน (Pickup)</option>
                        </select>

                        {/* Payment Select */}
                        <select
                            value={paymentFilter}
                            onChange={(e) => setPaymentFilter(e.target.value)}
                            className="px-2.5 py-1.5 bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xs font-bold text-[var(--color-ink)] focus:outline-none cursor-pointer"
                        >
                            <option value="all">ทุกช่องทางชำระ</option>
                            <option value="cash">เงินสด (Cash)</option>
                            <option value="qr">PromptPay QR</option>
                            <option value="credit">บัตรเครดิต</option>
                            <option value="split">บิลผสม (Split)</option>
                        </select>
                    </div>
                </div>

                {/* Search Bar & Expand/Collapse All */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2 border-t border-[var(--color-rule)]">
                    <div className="relative flex-1">
                        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--brand-plum)]" />
                        <input
                            type="text"
                            placeholder="ค้นหาตาม #เลขบิล, ชื่อโต๊ะ, ชื่อลูกค้า, เบอร์โทร, เมนูอาหาร หรือหมายเหตุ…"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            className="w-full pl-9 pr-8 py-2 bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xs tabular-nums text-xs text-[var(--color-ink)] placeholder:text-[var(--color-neutral)] focus:outline-none focus:border-[var(--brand-plum)]"
                        />
                        {searchQuery && (
                            <button
                                onClick={() => setSearchQuery('')}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--color-neutral)] hover:text-[var(--color-ink)]"
                            >
                                <X size={14} />
                            </button>
                        )}
                    </div>

                    <div className="flex items-center gap-1.5 tabular-nums text-xs shrink-0">
                        <button
                            onClick={expandAll}
                            className="px-2.5 py-1.5 bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xs text-[var(--color-muted)] hover:text-[var(--color-ink)] font-bold transition-colors cursor-pointer"
                        >
                            ขยายทั้งหมด
                        </button>
                        <button
                            onClick={collapseAll}
                            className="px-2.5 py-1.5 bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xs text-[var(--color-muted)] hover:text-[var(--color-ink)] font-bold transition-colors cursor-pointer"
                        >
                            ย่อทั้งหมด
                        </button>
                    </div>
                </div>
            </div>

            {/* Results Counter Strip & View Mode Switcher (Neo-Brutalist Tabular Layout) */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 tabular-nums text-xs px-1 text-[var(--color-muted)] font-bold">
                <div className="flex items-center gap-3 flex-wrap">
                    <span>แสดง <strong className="text-[var(--color-ink)] tabular-nums">{filteredBookings.length}</strong> จาก {bookings.length} บิล</span>
                    {filteredBookings.length > 0 && (
                        <span>ยอดรวม: <strong className="text-[var(--color-ink)] tabular-nums">฿{metrics.filteredSum.toLocaleString()}</strong></span>
                    )}
                </div>

                {/* Visual View Mode Switcher (Solid Rectangular Cells) */}
                <div className="inline-flex items-stretch border border-[var(--color-rule)] bg-[var(--color-paper-2)] rounded-xs overflow-hidden shrink-0 divide-x divide-[var(--color-rule)]">
                    <button
                        type="button"
                        onClick={() => handleViewModeChange('grid')}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs tabular-nums font-black transition-colors duration-150 cursor-pointer ${
                            viewMode === 'grid'
                                ? 'bg-[var(--color-ink)] text-[var(--color-paper)]'
                                : 'text-[var(--color-muted)] hover:text-[var(--color-ink)] hover:bg-[var(--color-paper-3)]'
                        }`}
                        title="มุมมองการ์ด Visual Database — กวาดสายตาดูได้พร้อมกันหลายบิล"
                    >
                        <LayoutGrid size={12} />
                        <span className="whitespace-nowrap">การ์ดฐานข้อมูล</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => handleViewModeChange('kanban')}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs tabular-nums font-black transition-colors duration-150 cursor-pointer ${
                            viewMode === 'kanban'
                                ? 'bg-[var(--color-ink)] text-[var(--color-paper)]'
                                : 'text-[var(--color-muted)] hover:text-[var(--color-ink)] hover:bg-[var(--color-paper-3)]'
                        }`}
                        title="มุมมองแยกตามลำดับความสำคัญ — กำลังทาน / รอตรวจ / ชำระแล้ว / รับกลับ"
                    >
                        <Columns size={12} />
                        <span className="whitespace-nowrap">ลำดับความสำคัญ</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => handleViewModeChange('list')}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs tabular-nums font-black transition-colors duration-150 cursor-pointer ${
                            viewMode === 'list'
                                ? 'bg-[var(--color-ink)] text-[var(--color-paper)]'
                                : 'text-[var(--color-muted)] hover:text-[var(--color-ink)] hover:bg-[var(--color-paper-3)]'
                        }`}
                        title="มุมมองรายการละเอียด"
                    >
                        <List size={12} />
                        <span className="whitespace-nowrap">รายการ</span>
                    </button>
                </div>
            </div>

            {/* Bills Display Area */}
            {loading ? (
                <AdminSkeletonRows rows={8} />
            ) : filteredBookings.length === 0 ? (
                <div className="bg-[var(--color-paper)] border-2 border-dashed border-[var(--color-rule)] p-12 rounded-sm text-center space-y-2">
                    <AlertCircle size={32} className="mx-auto text-[var(--error-red)] opacity-60" />
                    <h3 className="tabular-nums font-bold text-sm text-[var(--color-ink)]  ">ไม่พบบิลตามเงื่อนไขที่เลือก</h3>
                    <p className="tabular-nums text-[13px] text-[var(--color-neutral)]">
                        ลองปรับตัวกรองสถานะหรือค้นหาด้วยคำค้นอื่น
                    </p>
                </div>
            ) : viewMode === 'grid' ? (
                /* 1. Visual Database Multi-Column Card Grid (Default) */
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-3">
                    {filteredBookings.map(b => renderVisualCard(b))}
                </div>
            ) : viewMode === 'kanban' ? (
                /* 2. Priority Lanes */
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3.5 items-start">
                    {/* Lane 1: Seated (กำลังทาน) */}
                    <div className="flex flex-col bg-[var(--color-paper)] border border-[var(--color-plum-border)] rounded-xl p-3 space-y-2.5 min-h-[400px]">
                        <div className="flex items-center justify-between pb-2 border-b border-[var(--color-paper-3)] tabular-nums">
                            <span className="font-bold text-xs text-[var(--brand-plum)]">
                                กำลังทาน
                            </span>
                            <span className="px-2 py-0.5 bg-[var(--brand-plum)] text-[var(--color-paper)] text-[11px] font-bold rounded-md tabular-nums">
                                {kanbanLanes.seated.length}
                            </span>
                        </div>
                        <div className="space-y-2.5 overflow-y-auto max-h-[70vh] pr-0.5 scrollbar-none">
                            {kanbanLanes.seated.map(b => renderVisualCard(b))}
                            {kanbanLanes.seated.length === 0 && (
                                <div className="text-center py-10 tabular-nums text-xs text-[var(--color-neutral)]">
                                    ไม่มีโต๊ะกำลังทาน
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Lane 2: Pending (รอตรวจ) */}
                    <div className="flex flex-col bg-[var(--color-paper)] border border-[var(--status-warn-border)] rounded-xl p-3 space-y-2.5 min-h-[400px]">
                        <div className="flex items-center justify-between pb-2 border-b border-[var(--color-paper-3)] tabular-nums">
                            <span className="font-bold text-xs text-[var(--status-warn-ink)]">
                                รอตรวจ
                            </span>
                            <span className="px-2 py-0.5 bg-[var(--status-warn-bright)] text-[var(--color-ink)] text-[11px] font-bold rounded-md tabular-nums">
                                {kanbanLanes.pending.length}
                            </span>
                        </div>
                        <div className="space-y-2.5 overflow-y-auto max-h-[70vh] pr-0.5 scrollbar-none">
                            {kanbanLanes.pending.map(b => renderVisualCard(b))}
                            {kanbanLanes.pending.length === 0 && (
                                <div className="text-center py-10 tabular-nums text-xs text-[var(--color-neutral)]">
                                    ไม่มีออเดอร์รอตรวจ
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Lane 3: Completed (ชำระแล้ว) */}
                    <div className="flex flex-col bg-[var(--color-paper)] border border-[var(--status-ok-border)] rounded-xl p-3 space-y-2.5 min-h-[400px]">
                        <div className="flex items-center justify-between pb-2 border-b border-[var(--color-paper-3)] tabular-nums">
                            <span className="font-bold text-xs text-[var(--status-ok-ink)]">
                                ชำระแล้ว
                            </span>
                            <span className="px-2 py-0.5 bg-[var(--status-ok-fill)] text-[var(--color-paper)] text-[11px] font-bold rounded-md tabular-nums">
                                {kanbanLanes.paid.length}
                            </span>
                        </div>
                        <div className="space-y-2.5 overflow-y-auto max-h-[70vh] pr-0.5 scrollbar-none">
                            {kanbanLanes.paid.map(b => renderVisualCard(b))}
                            {kanbanLanes.paid.length === 0 && (
                                <div className="text-center py-10 tabular-nums text-xs text-[var(--color-neutral)]">
                                    ยังไม่มีบิลชำระ
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Lane 4: Pickup (รับกลับ/พัสดุ) */}
                    <div className="flex flex-col bg-[var(--color-paper)] border border-[var(--status-info-border)] rounded-xl p-3 space-y-2.5 min-h-[400px]">
                        <div className="flex items-center justify-between pb-2 border-b border-[var(--color-paper-3)] tabular-nums">
                            <span className="font-bold text-xs text-[var(--status-info-ink)]">
                                รับกลับ / พัสดุ
                            </span>
                            <span className="px-2 py-0.5 bg-[var(--status-info-fill)] text-[var(--color-paper)] text-[11px] font-bold rounded-md tabular-nums">
                                {kanbanLanes.pickup.length}
                            </span>
                        </div>
                        <div className="space-y-2.5 overflow-y-auto max-h-[70vh] pr-0.5 scrollbar-none">
                            {kanbanLanes.pickup.map(b => renderVisualCard(b))}
                            {kanbanLanes.pickup.length === 0 && (
                                <div className="text-center py-10 tabular-nums text-xs text-[var(--color-neutral)]">
                                    ไม่มีรายการรับกลับ
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Lane 5: Merged & Cancelled */}
                    <div className="flex flex-col bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xl p-3 space-y-2.5 min-h-[400px] opacity-85">
                        <div className="flex items-center justify-between pb-2 border-b border-[var(--color-paper-3)] tabular-nums">
                            <span className="font-bold text-xs text-[var(--color-muted)]">
                                โต๊ะรวม / ยกเลิก
                            </span>
                            <span className="px-2 py-0.5 bg-[var(--color-muted)] text-[var(--color-paper)] text-[11px] font-bold rounded-md tabular-nums">
                                {kanbanLanes.other.length}
                            </span>
                        </div>
                        <div className="space-y-2.5 overflow-y-auto max-h-[70vh] pr-0.5 scrollbar-none">
                            {kanbanLanes.other.map(b => renderVisualCard(b))}
                            {kanbanLanes.other.length === 0 && (
                                <div className="text-center py-10 tabular-nums text-xs text-[var(--color-neutral)]">
                                    ไม่มีบิลยกเลิก/โต๊ะรวม
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            ) : (
                /* 3. Compact List View (Classic Accordion) */
                <div className="space-y-3">
                    {filteredBookings.map((b) => {
                        const isExpanded = expandedBillIds.has(b.id)
                        const shortId = getShortBookingId(b)
                        const isDineIn = b.booking_type === 'dine_in' || b.booking_type === 'walk_in'
                        const guestName = b.profiles?.display_name || b.pickup_contact_name || b.customer_name || 'Guest'
                        const phone = b.profiles?.phone_number || b.pickup_contact_phone || b.phone_number || ''
                        const tier = b.profiles?.current_tier || ''
                        const totalAmt = parseFloat(b.total_amount || b.total_price || 0)
                        const itemsCount = (b.order_items || []).reduce((sum, item) => sum + (item.quantity || 1), 0)
                        const transfer = parseTableTransferInfo(b, bookings)
                        const lm = linemanDisplay(b)
                        const shownRemark = lm ? stripLinemanMarkers(transfer.cleanRemark) : transfer.cleanRemark

                        return (
                            <div 
                                key={b.id} 
                                className={`bg-[var(--color-paper)] border rounded-xs overflow-hidden transition-colors duration-150 ${
                                    transfer.isMergedSource 
                                        ? 'border-[var(--brand-plum)]/50 bg-[var(--color-paper)]' 
                                        : 'border-[var(--color-rule)] hover:border-[var(--brand-plum)]'
                                }`}
                            >
                                {/* Main Bill Row */}
                                <div className="p-3.5 md:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-[var(--color-paper)]">
                                    {/* Left: Time, Short ID, Table/Channel */}
                                    <div className="flex items-center gap-3 flex-wrap">
                                        <button
                                            onClick={() => toggleExpand(b.id)}
                                            className="p-1 rounded bg-[var(--color-paper-2)] hover:bg-[var(--color-paper-3)] text-[var(--color-ink)] tabular-nums text-xs transition-colors"
                                            title={isExpanded ? 'ย่อรายละเอียด' : 'ขยายดูรายการอาหาร'}
                                        >
                                            {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                                        </button>

                                        <div className="tabular-nums text-sm font-black text-[var(--color-ink)]">
                                            {formatThaiTimeOnly(b.booking_time || b.created_at)}
                                        </div>

                                        <div className="px-2 py-0.5 bg-[var(--color-ink)] text-[var(--color-paper)] tabular-nums text-xs font-bold rounded-md">
                                            #{shortId}
                                        </div>

                                        {lm ? (
                                            <LinemanTag booking={b} />
                                        ) : isDineIn ? (
                                            <div className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 border tabular-nums text-xs font-bold rounded-md ${
                                                transfer.isMergedSource
                                                    ? 'bg-[var(--color-plum-pale)] text-[var(--brand-plum)] border-[var(--color-plum-border)]'
                                                    : 'bg-[var(--color-paper-2)] text-[var(--color-ink)] border-[var(--color-rule)]'
                                            }`}>
                                                <span>{b.tables_layout?.table_name || 'โต๊ะ'} ({b.pax || 2} ท่าน)</span>
                                                {transfer.isMergedSource && (
                                                    <span className="px-1.5 py-0.5 bg-[var(--color-paper)] text-[var(--brand-plum)] border border-[var(--color-plum-border)] rounded-md text-[11px] tabular-nums font-semibold">
                                                        รวมไปโต๊ะ {transfer.mergedToTable}
                                                    </span>
                                                )}
                                                {transfer.isMergedTarget && (
                                                    <span className="px-1.5 py-0.5 bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)] border border-[var(--status-ok-border)] rounded-md text-[11px] tabular-nums font-semibold">
                                                        + รวมจาก {transfer.mergedFromTableDisplay || transfer.mergedFromTables.join(', ')}
                                                    </span>
                                                )}
                                                {transfer.isMoved && (
                                                    <span className="px-1.5 py-0.5 bg-[var(--status-info-bg)] text-[var(--status-info-ink)] border border-[var(--status-info-border)] rounded-md text-[11px] tabular-nums font-semibold">
                                                        ย้ายจาก {transfer.movedFromTable}
                                                    </span>
                                                )}
                                            </div>
                                        ) : (
                                            <div className="inline-flex items-center px-2.5 py-0.5 bg-[var(--status-info-bg)] text-[var(--status-info-ink)] border border-[var(--status-info-border)] tabular-nums text-xs font-bold rounded-md">
                                                รับกลับบ้าน
                                            </div>
                                        )}

                                        {/* Real-time Service Duration Badge */}
                                        {!lm && <LiveServiceDurationBadge booking={b} />}

                                        {/* Status Badge */}
                                        {getStatusBadge(b)}

                                        {/* Payment Badge */}
                                        {getPaymentBadge(b)}

                                        {/* Ad Attribution Badge */}
                                        {getAdSourceBadge(b)}

                                        {/* Call Bill Badge if active and unpaid */}
                                        {Boolean(
                                            b.staff_remark && 
                                            b.staff_remark.includes('[CALL_BILL]') && 
                                            !(b.status === 'completed' || b.status === 'paid' || b.status === 'success' || b.status === 'cancelled' || b.status === 'void') && 
                                            !dismissedCallBillIds.has(b.id)
                                        ) && (
                                            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 bg-[var(--status-warn-bright)] text-[var(--color-ink)] tabular-nums text-[11px] font-bold rounded-md">
                                                <span>เรียกเช็คบิล</span>
                                                <button
                                                    type="button"
                                                    onClick={async (e) => {
                                                        e.stopPropagation()
                                                        await handleDismissCallBill(b)
                                                    }}
                                                    className="px-1.5 bg-[var(--color-ink)] hover:bg-[var(--action-primary-hover)] text-[var(--color-paper)] text-[11px] rounded-md tabular-nums font-semibold cursor-pointer"
                                                >
                                                    เคลียร์
                                                </button>
                                            </span>
                                        )}
                                    </div>

                                    {/* Middle: Customer & Value */}
                                    <div className="flex items-center justify-between lg:justify-end gap-4">
                                        <div className="text-left lg:text-right">
                                            <div className="flex items-center lg:justify-end gap-1.5">
                                                {lm ? (
                                                    <LinemanStockOnly booking={b} long className="text-sm" />
                                                ) : (
                                                    <span className="font-sans font-bold text-sm text-[var(--color-ink)]">
                                                        {guestName}
                                                    </span>
                                                )}
                                                {tier && (
                                                    <span className="px-1.5 py-0.5 rounded-md text-[11px] tabular-nums font-semibold bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)] border border-[var(--status-warn-border)]">
                                                        {tier}
                                                    </span>
                                                )}
                                            </div>
                                            {phone && (
                                                <div className="tabular-nums text-xs text-[var(--color-muted)] font-semibold">
                                                    {phone}
                                                </div>
                                            )}
                                        </div>

                                        <div className="text-right pl-3 border-l border-[var(--color-rule)]">
                                            {transfer.isMergedSource ? (
                                                <div>
                                                    <div className="tabular-nums text-sm md:text-base font-bold text-[var(--brand-plum)] leading-tight">
                                                        ฿0 (โอนแล้ว)
                                                    </div>
                                                    <div className="tabular-nums text-xs text-[var(--color-neutral)]">
                                                        {transfer.originalTotal > 0 ? `(เดิม ฿${transfer.originalTotal.toLocaleString()})` : `➔ ${transfer.targetTableDisplay || 'บิลหลัก'}`}
                                                    </div>
                                                </div>
                                            ) : (
                                                <div>
                                                    {lm ? (
                                                        <LinemanStockOnly booking={b} className="block text-base md:text-lg" />
                                                    ) : (
                                                        <div className="tabular-nums text-base md:text-lg font-black text-[var(--color-ink)] leading-tight">
                                                            ฿{totalAmt.toLocaleString()}
                                                        </div>
                                                    )}
                                                    <div className="tabular-nums text-xs text-[var(--color-muted)] font-bold">
                                                        {itemsCount} รายการ
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                {/* Table Transfer High-Contrast Banner Strip */}
                                {transfer.isMergedSource && (
                                    <div className="px-3.5 py-1.5 bg-[var(--color-paper)] border-t border-[var(--color-rule)] flex items-center justify-between text-xs tabular-nums text-[var(--brand-plum)] flex-wrap gap-2">
                                        <div className="flex items-center gap-2">
                                            <span className="px-1.5 py-0.2 bg-[var(--brand-plum)] text-[var(--color-paper)] rounded-xs text-[11px] tabular-nums font-bold">
                                                รวมบิล
                                            </span>
                                            <span>ย้ายรายการไปที่ <strong>{transfer.targetTableDisplay || `โต๊ะ ${transfer.mergedToTable}`}</strong> แล้ว</span>
                                        </div>
                                        {transfer.cleanRemark && (
                                            <span className="text-[var(--color-muted)]">โน้ต: {transfer.cleanRemark}</span>
                                        )}
                                    </div>
                                )}

                                {transfer.isMergedTarget && (
                                    <div className="px-3.5 py-1.5 bg-[var(--status-ok-bg)] border-t border-[var(--status-ok-border)] flex items-center gap-2 text-xs tabular-nums text-[var(--status-ok-ink)]">
                                        <span className="px-1.5 py-0.5 bg-[var(--status-ok-fill)] text-[var(--color-paper)] rounded-md text-[11px] font-bold">
                                            รวมโต๊ะ
                                        </span>
                                        <span className="font-semibold">บิลนี้ได้รับรายการอาหารรวมมาจาก <strong>{transfer.mergedFromTableDisplay || `โต๊ะ ${transfer.mergedFromTables.join(', ')}`}</strong></span>
                                    </div>
                                )}

                                {transfer.isMoved && (
                                    <div className="px-3.5 py-1.5 bg-[var(--status-info-bg)] border-t border-[var(--status-info-border)] flex items-center gap-2 text-xs tabular-nums text-[var(--status-info-ink)]">
                                        <span className="px-1.5 py-0.5 bg-[var(--status-info-fill)] text-[var(--color-paper)] rounded-md text-[11px] font-bold">
                                            ย้ายโต๊ะ
                                        </span>
                                        <span className="font-semibold">ลูกค้าย้ายโต๊ะจาก <strong>โต๊ะ {transfer.movedFromTable}</strong> ไป <strong>โต๊ะ {transfer.movedToTable || b.tables_layout?.table_name}</strong> {transfer.moveTimestamp && `(${transfer.moveTimestamp})`}</span>
                                    </div>
                                )}

                                {/* Quick Action Bar */}
                                <div className="px-3.5 py-2 bg-[var(--color-paper)] border-t border-[var(--color-rule)] flex flex-wrap items-center justify-between gap-2 tabular-nums text-xs">
                                    <div className="flex items-center gap-1.5 text-xs text-[var(--color-muted)] truncate max-w-[280px]">
                                        {shownRemark && (
                                            <span className="truncate">หมายเหตุ: <strong className="text-[var(--color-ink)]">{shownRemark}</strong></span>
                                        )}
                                        {b.customer_note && !shownRemark && (
                                            <span className="truncate">โน้ตลูกค้า: <strong className="text-[var(--color-ink)]">{b.customer_note}</strong></span>
                                        )}
                                    </div>

                                    {/* Action Buttons Group */}
                                    <div className="flex items-center gap-1.5 ml-auto">
                                        {/* View Payment Slip (if attached) */}
                                        {b.payment_slip_url && (
                                            <button
                                                type="button"
                                                onClick={() => onViewSlip && onViewSlip(b.payment_slip_url)}
                                                className="px-2.5 py-1.5 bg-[var(--status-ok-bg)] hover:bg-[var(--status-ok-bg-soft)] text-[var(--status-ok-ink)] border border-[var(--status-ok-border)] rounded-lg font-semibold flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                                                title="ดูสลิปโอนเงิน"
                                            >
                                                <ImageIcon size={13} />
                                                <span>ดูสลิป</span>
                                            </button>
                                        )}

                                        {/* View / Copy Slip as PNG */}
                                        <button
                                            type="button"
                                            onClick={() => onPrintSlip && onPrintSlip(b, b.status === 'completed' ? 'receipt' : 'billing')}
                                            className="px-2.5 py-1.5 bg-[var(--color-paper-2)] hover:bg-[var(--color-paper-3)] text-[var(--color-ink)] border border-[var(--color-rule)] rounded-lg font-semibold flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                                            title="เปิดดูภาพสลิปดิจิทัลใบแจ้งยอด/ใบเสร็จ (คัดลอกรูปส่งลูกค้า LINE หรือ Save PNG)"
                                        >
                                            <Receipt size={13} />
                                            <span>ภาพสลิป PNG</span>
                                        </button>

                                        {/* Tax Invoice Modal Trigger (never for a LINE MAN bill) */}
                                        {!lm && <button
                                            type="button"
                                            onClick={() => onOpenTaxInvoice && onOpenTaxInvoice(b)}
                                            className="px-2.5 py-1.5 bg-[var(--brand-plum)] hover:bg-[var(--brand-plum-2)] text-[var(--color-paper)] rounded-lg font-semibold flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                                            title="ออกใบกำกับภาษีเต็มรูปสำหรับบิลนี้"
                                        >
                                            <FileText size={13} />
                                            <span>ใบกำกับ</span>
                                        </button>}
                                    </div>
                                </div>

                                {/* Expanded Order Items Breakdown */}
                                {isExpanded && (
                                    <div className="p-4 bg-[var(--color-paper)] border-t border-[var(--color-rule)] space-y-3 animate-in fade-in duration-200">
                                        <div className="flex items-center justify-between border-b border-[var(--color-rule)] pb-2 tabular-nums text-xs">
                                            <span className="font-black text-[var(--color-ink)]  ">
                                                ORDER ITEMS BREAKDOWN · รายการสินค้าในบิล
                                            </span>
                                            <span className="text-[var(--color-muted)] font-bold">
                                                Order ID: {b.id}
                                            </span>
                                        </div>

                                        {(() => {
                                            const isSplit = (b.staff_remark || '').toLowerCase().includes('split');
                                            const tableItems = (b.order_items && b.order_items.length > 0)
                                                ? b.order_items
                                                : (isSplit && totalAmt > 0 ? [{
                                                    custom_name: `แบ่งชำระ (${b.staff_remark})`,
                                                    price_at_time: totalAmt,
                                                    quantity: 1
                                                }] : []);
                                            return tableItems.length > 0 ? (
                                            <div className="divide-y divide-[var(--color-paper-3)] tabular-nums text-xs">
                                                {tableItems.map((item, idx) => {
                                                    const mName = item.custom_name || item.menu_items?.name || item.name || 'Custom Item'
                                                    const price = parseFloat(item.price_at_time || item.menu_items?.price || item.price || 0)
                                                    const qty = item.quantity || 1
                                                    const subtotal = price * qty
                                                    const optList = formatOrderItemOptions(
                                                        item.selected_options, 
                                                        item.item_note || item.special_instructions || item.notes || item.remark
                                                    )

                                                    return (
                                                        <div key={idx} className="py-2 flex items-start justify-between gap-4">
                                                            <div className="flex items-start gap-2.5">
                                                                <span className="font-black text-[var(--brand-plum)] bg-[var(--color-paper-2)] px-1.5 py-0.5 rounded-xs border border-[var(--color-rule)] min-w-[24px] text-center">
                                                                    {qty}x
                                                                </span>
                                                                <div>
                                                                    <div className="font-bold text-[var(--color-ink)]">
                                                                        {mName}
                                                                    </div>
                                                                    {optList.length > 0 && (
                                                                        <div className="flex flex-wrap gap-1 mt-1">
                                                                            {optList.map((opt, oIdx) => (
                                                                                <span key={oIdx} className="bg-[var(--color-paper-2)] border border-[var(--color-paper-3)] text-[11px] text-[var(--color-muted)] px-1.5 py-0.5 rounded-md">
                                                                                    + {opt}
                                                                                </span>
                                                                            ))}
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            </div>

                                                            <div className="text-right shrink-0">
                                                                <div className="font-black text-[var(--color-ink)]">
                                                                    {linePriceText(b, subtotal)}
                                                                </div>
                                                                {!lm && (
                                                                    <div className="text-xs text-[var(--color-muted)]">
                                                                        @฿{price.toLocaleString()}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </div>
                                                    )
                                                })}
                                            </div>
                                        ) : (
                                            <div className="py-3 text-center text-[var(--color-muted)] tabular-nums text-xs">
                                                บิลนี้เป็นการจองโต๊ะหรือยังไม่มีรายการอาหารย่อยระบุ
                                            </div>
                                        );
                                        })()}

                                        {/* Bill Totals Summary */}
                                        <div className="pt-2 border-t-2 border-[var(--color-rule)] flex justify-between items-baseline tabular-nums">
                                            <span className="text-xs font-bold text-[var(--color-muted)]">
                                                ยอดสุทธิทั้งสิ้น (TOTAL PAYABLE):
                                            </span>
                                            {lm ? (
                                                <LinemanStockOnly booking={b} className="text-lg" />
                                            ) : (
                                                <span className="text-lg font-black text-[var(--brand-plum)]">
                                                    ฿{totalAmt.toLocaleString()}
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>
                        )
                    })}
                </div>
            )}
        </div>
    )
}
