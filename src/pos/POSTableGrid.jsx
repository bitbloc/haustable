import React, { useState, useEffect, useRef, useMemo, useCallback, memo } from 'react';
import { supabase } from '../lib/supabaseClient';

import { 
    Users, 
    Clock, 
    AlertCircle, 
    Receipt,
    ZoomIn,
    ZoomOut,
    Maximize,
    LayoutGrid,
    Map as MapIcon,
    Search,
    RefreshCw,
    ArrowRightLeft,
    Phone,
    CheckCircle,
    X,
    Calendar
} from 'lucide-react';
import { TransformWrapper, TransformComponent } from 'react-zoom-pan-pinch';
import { toast } from 'sonner';
import { getShortBookingId } from '../utils/printerHelper';
import { safeTimestampUrl, safeCssUrl } from '../utils/urlHelper';
import { posCache, getOfflineQueue, withUnsentChanges } from '../utils/offlineHelper';
import { parseTableTransferInfo, isTableSessionActive, pickActiveTableSession } from '../utils/tableTransferHelper';
export { isTableSessionActive };
import { getBookingSplitRounds } from '../utils/splitPaymentHelper';
import { isHoldExpired, getBookingHoldMinutes, isCallConfirmOrder, formatPosDateTime } from '../utils/availabilityUtils';

export const getReservationDiffMins = (bookingTime, now = new Date()) => {
    if (!bookingTime) return 9999;
    const bTime = new Date(bookingTime).getTime();
    return Math.round((bTime - now.getTime()) / 60000);
};

export const formatReservationCountdown = (bookingTime, now = new Date()) => {
    if (!bookingTime) return '';
    const diff = getReservationDiffMins(bookingTime, now);
    // Non-breaking spaces keep "อีก" with its duration when a narrow tile wraps the label
    const NB = '\u00A0';
    if (diff < 0) {
        const overdue = Math.abs(diff);
        return overdue < 60 ? `เลย${NB}${overdue}น.` : `เลย${NB}${Math.floor(overdue / 60)}ชม.`;
    }
    if (diff <= 45) {
        return `อีก${NB}${diff}${NB}นาที`;
    }
    const hours = Math.floor(diff / 60);
    const mins = diff % 60;
    if (hours === 0) return `อีก${NB}${mins}${NB}นาที`;
    return mins === 0 ? `อีก${NB}${hours}${NB}ชม.` : `อีก${NB}${hours}ชม.${mins}น.`;
};

/** How long a table has been seated: "35 นาที", "1ชม.12น." */
export const formatSeatedDuration = (since, nowMs = Date.now()) => {
    const start = new Date(since).getTime();
    if (!Number.isFinite(start)) return '-';
    const mins = Math.max(0, Math.floor((nowMs - start) / 60000));
    if (mins < 60) return `${mins} นาที`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m === 0 ? `${h} ชม.` : `${h}ชม.${m}น.`;
};

const formatUpcomingResTime = (timeStr) => {
    if (!timeStr) return '';
    try {
        const dt = formatPosDateTime(timeStr);
        if (!dt.valid) return timeStr;
        const timeOnly = dt.timeLabel.replace(/\s*น\.$/, '');
        if (dt.isToday) return `วันนี้ ${timeOnly}`;
        if (dt.isTomorrow) return `พรุ่งนี้ (${dt.dateLabel}) ${timeOnly}`;
        return `${dt.dateLabel} ${timeOnly}`;
    } catch {
        return timeStr;
    }
};


const POSTableGrid = memo(function POSTableGrid({ onSelectTable, onNewWalkInPickup, onNewLinemanOrder, hasPendingOrders, refreshKey, onOpenNotifDrawer, unreadNotifCount, activeTableId = null, activeBooking = null }) {
    const [tables, setTables] = useState([]);
    const [loading, setLoading] = useState(true);
    const [floorplanUrl, setFloorplanUrl] = useState(null);
    const [viewMode, setViewMode] = useState('grid'); // 'floorplan' or 'grid'
    const [searchQuery, setSearchQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState('all'); // 'all', 'free', 'occupied', 'pending'
    const [reassignModalBooking, setReassignModalBooking] = useState(null); // Booking needing table re-assignment
    const [reassigning, setReassigning] = useState(false);

    const ackTableTimesRef = useRef({});

    // Read stored acknowledgment timestamps on mount
    useEffect(() => {
        try {
            ackTableTimesRef.current = JSON.parse(localStorage.getItem('pos_ack_table_times') || '{}');
        } catch (e) {
            ackTableTimesRef.current = {};
        }
    }, []);

    const acknowledgeTable = useCallback((tableId) => {
        if (!tableId) return;
        const now = Date.now();
        ackTableTimesRef.current[tableId] = now;
        try {
            localStorage.setItem('pos_ack_table_times', JSON.stringify(ackTableTimesRef.current));
        } catch (e) {}
        setTables(prev => prev.map(t => t.id === tableId ? { ...t, hasNewOrder: false } : t));
    }, []);

    const handleTableSelect = useCallback((table) => {
        if (table?.id) {
            acknowledgeTable(table.id);
        }
        if (onSelectTable) {
            onSelectTable(table);
        }
    }, [acknowledgeTable, onSelectTable]);

    useEffect(() => {
        const handleAckEvent = (e) => {
            const tableId = e.detail?.tableId;
            if (tableId) {
                acknowledgeTable(tableId);
            }
        };
        window.addEventListener('pos_table_acknowledged', handleAckEvent);
        return () => window.removeEventListener('pos_table_acknowledged', handleAckEvent);
    }, [acknowledgeTable]);

    useEffect(() => {
        // Immediate in-memory/local cache render for sub-100ms UI responsiveness
        try {
            const cachedTables = posCache.getTables() || [];
            const cachedBookings = posCache.getBookings() || [];
            const cachedFloorplan = localStorage.getItem('pos_cache_floorplan_url');
            if (cachedFloorplan) {
                setFloorplanUrl(safeTimestampUrl(cachedFloorplan));
            }
            if (cachedTables.length > 0) {
                const now = new Date();
                const today = new Date();
                const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0).toISOString();
                const endOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59, 999).toISOString();

                const merged = cachedTables.map(t => {
                    const tableBookings = cachedBookings.filter(b => String(b.table_id) === String(t.id) && !['completed', 'void', 'cancelled', 'no_show'].includes(b.status));
                    const booking = pickActiveTableSession(tableBookings, now);
                    // Every booking still to come today, earliest first: the next one drives the countdown/clash
                    const upcomingList = tableBookings.filter(b => {
                        if (b.id === booking?.id) return false;
                        if (['completed', 'void', 'cancelled', 'no_show', 'seated'].includes(b.status)) return false;
                        if (isHoldExpired(b, now)) return false;
                        const isToday = b.booking_time >= startOfToday && b.booking_time <= endOfToday;
                        const holdMins = getBookingHoldMinutes(b) ?? 30;
                        return isToday && (new Date(b.booking_time).getTime() > now.getTime() - holdMins * 60000);
                    }).sort((a, b) => new Date(a.booking_time) - new Date(b.booking_time));
                    const upcomingRes = upcomingList[0] || null;
                    const expiredHoldRes = tableBookings.find(b => {
                        if (b.id === booking?.id) return false;
                        const isToday = b.booking_time >= startOfToday && b.booking_time <= endOfToday;
                        return isToday && isHoldExpired(b, now);
                    });

                    const diffMins = upcomingRes ? getReservationDiffMins(upcomingRes.booking_time, now) : 9999;
                    const isUpcomingImminent = upcomingRes && diffMins <= 45;
                    const isUpcomingFar = upcomingRes && diffMins > 45;

                    let status = 'free';
                    if (booking) {
                        status = booking.status === 'pending' ? 'pending' : 'occupied';
                    } else if (isUpcomingImminent) {
                        status = 'reserved';
                    }

                    const hasRealConflict = Boolean(booking && upcomingRes && diffMins <= 60);

                    return {
                        ...t,
                        status: status,
                        hasCallStaff: tableBookings.some(b => (b.staff_remark || '').includes('[CALL_STAFF]')),
                        hasCallBill: tableBookings.some(b => (b.staff_remark || '').includes('[CALL_BILL]')),
                        booking: booking || null,
                        upcomingReservation: upcomingRes || null,
                        upcomingReservations: upcomingList,
                        expiredHoldReservation: expiredHoldRes || null,
                        isAdvanceReserved: Boolean(isUpcomingFar),
                        reservationDiffMins: diffMins,
                        upcomingConflict: hasRealConflict ? upcomingRes : null
                    };
                });
                setTables(merged);
                setLoading(false);
            }
        } catch (e) {
            console.warn('Failed to parse local tables cache:', e);
        }

        fetchTables();
        fetchFloorplan();

        // 0ms Optimistic clearance listener (dispatched on checkout or table void)
        const handleTableCleared = (e) => {
            const tableId = e.detail?.tableId;
            if (tableId) {
                setTables(prev => prev.map(t => String(t.id) === String(tableId) ? {
                    ...t,
                    status: 'free',
                    booking: null,
                    hasNewOrder: false,
                    hasCallStaff: false,
                    hasCallBill: false,
                    upcomingConflict: null
                } : t));
            }
        };
        window.addEventListener('pos_table_cleared', handleTableCleared);

        // 0ms Optimistic table listeners (dispatched by POS actions and realtime handlers)
        const handleTableOccupied = (e) => {
            const tableId = e.detail?.tableId;
            const booking = e.detail?.booking;
            if (tableId) {
                setTables(prev => prev.map(t => String(t.id) === String(tableId) ? {
                    ...t,
                    status: 'occupied',
                    booking: booking || t.booking || { id: `optimistic_${tableId}`, table_id: tableId, status: 'seated' }
                } : t));
            }
        };
        const handleTablePending = (e) => {
            const tableId = e.detail?.tableId;
            const booking = e.detail?.booking;
            if (tableId) {
                setTables(prev => prev.map(t => String(t.id) === String(tableId) ? {
                    ...t,
                    status: 'pending',
                    hasNewOrder: true,
                    booking: booking || t.booking || { id: `optimistic_${tableId}`, table_id: tableId, status: 'pending' }
                } : t));
            }
        };
        const handleTableCallStaff = (e) => {
            const tableId = e.detail?.tableId;
            if (tableId) {
                setTables(prev => prev.map(t => {
                    if (String(t.id) !== String(tableId)) return t;
                    const remark = t.booking?.staff_remark || '';
                    const updatedRemark = remark.includes('[CALL_STAFF]') ? remark : `[CALL_STAFF] ${remark}`.trim();
                    return {
                        ...t,
                        hasCallStaff: true,
                        booking: t.booking 
                            ? { ...t.booking, staff_remark: updatedRemark }
                            : { id: `call_${tableId}`, table_id: tableId, staff_remark: updatedRemark, status: t.status === 'free' ? 'occupied' : t.status }
                    };
                }));
            }
        };
        const handleStaffCallCleared = (e) => {
            const tableId = e.detail?.tableId;
            if (tableId) {
                setTables(prev => prev.map(t => {
                    if (String(t.id) !== String(tableId)) return t;
                    const remark = (t.booking?.staff_remark || '').replace('[CALL_STAFF]', '').trim();
                    return {
                        ...t,
                        hasCallStaff: false,
                        booking: t.booking ? { ...t.booking, staff_remark: remark } : t.booking
                    };
                }));
            }
        };
        const handleTableCallBill = (e) => {
            const tableId = e.detail?.tableId;
            if (tableId) {
                setTables(prev => prev.map(t => {
                    if (String(t.id) !== String(tableId)) return t;
                    const remark = t.booking?.staff_remark || '';
                    const updatedRemark = remark.includes('[CALL_BILL]') ? remark : `[CALL_BILL] ${remark}`.trim();
                    return {
                        ...t,
                        hasCallBill: true,
                        booking: t.booking 
                            ? { ...t.booking, staff_remark: updatedRemark }
                            : { id: `bill_${tableId}`, table_id: tableId, staff_remark: updatedRemark, status: t.status === 'free' ? 'occupied' : t.status }
                    };
                }));
            }
        };
        const handleTableNewOrder = (e) => {
            const tableId = e.detail?.tableId;
            const bookingId = e.detail?.bookingId;
            if (tableId) {
                setTables(prev => prev.map(t => {
                    if (String(t.id) !== String(tableId)) return t;
                    return { 
                        ...t, 
                        status: t.status === 'free' ? 'occupied' : t.status,
                        hasNewOrder: true,
                        booking: t.booking || {
                            id: bookingId || `optimistic_${tableId}`,
                            table_id: tableId,
                            status: 'seated',
                            staff_remark: '[QR]'
                        }
                    };
                }));
            }
        };

        // Instant cross-component & BroadcastChannel sync (dispatched by realtimeNotifier in 0ms)
        const handlePosSyncEvent = (e) => {
            const { event, payload } = e.detail || {};
            if (event === 'qr_order_created' && payload?.table_id) {
                const tableId = payload.table_id;
                const isApprovalNeeded = Boolean(payload?.needs_approval);
                setTables(prev => prev.map(t => {
                    if (String(t.id) !== String(tableId)) return t;
                    return {
                        ...t,
                        status: isApprovalNeeded ? 'pending' : 'occupied',
                        hasNewOrder: true,
                        booking: t.booking ? {
                            ...t.booking,
                            status: isApprovalNeeded ? 'pending' : 'seated',
                            staff_remark: isApprovalNeeded ? '[WAITING_APPROVAL] [GPS_UNVERIFIED]' : (t.booking.staff_remark || '[QR]')
                        } : {
                            id: payload?.booking_id || `optimistic_${tableId}`,
                            table_id: tableId,
                            status: isApprovalNeeded ? 'pending' : 'seated',
                            staff_remark: isApprovalNeeded ? '[WAITING_APPROVAL] [GPS_UNVERIFIED]' : '[QR]'
                        }
                    };
                }));
            } else if (event === 'call_staff' && payload?.table_id) {
                setTables(prev => prev.map(t => String(t.id) === String(payload.table_id) ? { ...t, hasCallStaff: true } : t));
            } else if (event === 'call_bill' && payload?.table_id) {
                setTables(prev => prev.map(t => String(t.id) === String(payload.table_id) ? { ...t, hasCallBill: true } : t));
            }
        };

        window.addEventListener('pos_table_occupied', handleTableOccupied);
        window.addEventListener('pos_table_pending', handleTablePending);
        window.addEventListener('pos_table_call_staff', handleTableCallStaff);
        window.addEventListener('pos_staff_call_cleared', handleStaffCallCleared);
        window.addEventListener('pos_table_call_bill', handleTableCallBill);
        window.addEventListener('pos_table_new_order', handleTableNewOrder);
        window.addEventListener('pos_sync_event', handlePosSyncEvent);

        const settingsSub = supabase.channel('pos-app-settings')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'app_settings' }, () => {
                fetchFloorplan();
            })
            .subscribe((status, err) => {
                if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || err) {
                    console.warn(`[Realtime POS Settings] Channel status: ${status}`, err || '');
                }
            });

        // 120-second background heartbeat fallback (POSDashboard master channel & broadcasts handle instant updates <50ms)
        const pollInterval = setInterval(() => {
            if (document.visibilityState === 'visible') {
                fetchTables();
            }
        }, 120000);

        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                fetchTables();
            }
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        window.addEventListener('online', fetchTables);

        return () => {
            window.removeEventListener('pos_table_cleared', handleTableCleared);
            window.removeEventListener('pos_table_occupied', handleTableOccupied);
            window.removeEventListener('pos_table_pending', handleTablePending);
            window.removeEventListener('pos_table_call_staff', handleTableCallStaff);
            window.removeEventListener('pos_staff_call_cleared', handleStaffCallCleared);
            window.removeEventListener('pos_table_call_bill', handleTableCallBill);
            window.removeEventListener('pos_table_new_order', handleTableNewOrder);
            window.removeEventListener('pos_sync_event', handlePosSyncEvent);
            supabase.removeChannel(settingsSub);
            clearInterval(pollInterval);
            if (fetchTimeoutRef.current) {
                clearTimeout(fetchTimeoutRef.current);
                fetchTimeoutRef.current = null;
            }
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            window.removeEventListener('online', fetchTables);
        };
    }, []);

    useEffect(() => {
        if (refreshKey > 0) {
            fetchTables();
        }
    }, [refreshKey]);

    const fetchFloorplan = async () => {
        try {
            const { data: settingsData } = await supabase
                .from('app_settings')
                .select('key, value')
                .in('key', ['floorplan_url', 'floorplan_image_url']);

            const floorSetting = settingsData?.find(s => s.key === 'floorplan_url')?.value 
                              || settingsData?.find(s => s.key === 'floorplan_image_url')?.value;

            if (floorSetting) {
                setFloorplanUrl(safeTimestampUrl(floorSetting));
                try {
                    localStorage.setItem('pos_cache_floorplan_url', floorSetting);
                } catch (e) {
                    console.warn('Failed to cache floorplan url:', e);
                }
            } else if (settingsData && settingsData.length > 0) {
                setFloorplanUrl(null);
                localStorage.removeItem('pos_cache_floorplan_url');
            }
        } catch (err) {
            console.error("Error fetching floorplan URL:", err);
        }
    };

    const fetchTimeoutRef = useRef(null);

    const fetchTables = useCallback(async () => {
        if (fetchTimeoutRef.current) {
            clearTimeout(fetchTimeoutRef.current);
        }
        
        fetchTimeoutRef.current = setTimeout(async () => {
            try {
                const today = new Date();
                const startOfYesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, 0, 0, 0, 0).toISOString();
                const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0).toISOString();
                const endOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59, 999).toISOString();
                const endOfTomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2, 23, 59, 59, 999).toISOString();

                const queueBefore = getOfflineQueue();

                // 10s Timeout Guard to protect against slow/hanging network connections
                const queryPromise = Promise.all([
                    supabase.from('tables_layout').select('*').order('table_name'),
                    supabase.from('bookings')
                        .select('id, table_id, status, booking_time, booking_type, pax, staff_remark, pickup_contact_name, customer_name, customer_note, payment_slip_url, tracking_token, total_amount, profiles(display_name, nickname, phone_number), order_items(id, status, is_checked, created_at, client_request_id)')
                        .in('status', ['pending', 'seated', 'confirmed', 'ready'])
                        .gte('booking_time', startOfYesterday)
                        .lte('booking_time', endOfTomorrow)
                        .order('booking_time', { ascending: false })
                ]);

                const timeoutPromise = new Promise((_, reject) => 
                    setTimeout(() => reject(new Error('Fetch tables timeout (10s)')), 10000)
                );

                const [{ data: tablesData, error: tablesErr }, { data: activeBookings, error: bookingsErr }] = await Promise.race([queryPromise, timeoutPromise]);
                if (tablesErr) throw tablesErr;
                if (bookingsErr) throw bookingsErr;

                const currentTables = tablesData || [];
                const currentBookings = withUnsentChanges(activeBookings || [], queueBefore);

                // Cache data into in-memory posCache and localStorage
                // Preserve full order_items details if already populated in posCache with rich menu_items
                const existingCachedBookings = posCache.getBookings() || [];
                const mergedWithRichCache = currentBookings.map(nb => {
                    const existing = existingCachedBookings.find(eb => eb.id === nb.id);
                    if (existing?.order_items && existing.order_items.length > 0 && existing.order_items[0].menu_items) {
                        const richMap = new Map(existing.order_items.map(oi => [oi.id, oi]));
                        const preservedItems = (nb.order_items || []).map(shallow => richMap.get(shallow.id) || shallow);
                        return { ...existing, ...nb, order_items: preservedItems };
                    }
                    return nb;
                });

                posCache.setTables(currentTables);
                posCache.setBookings(mergedWithRichCache);

                const now = new Date();

                setTables(prev => {
                    const prevMap = new Map((prev || []).map(p => [String(p.id), p]));
                    return currentTables.map(t => {
                        const tableBookings = currentBookings.filter(b => String(b.table_id) === String(t.id) && ['pending', 'seated', 'confirmed', 'ready'].includes(b.status));

                        // 1. Actively occupying in-store dining booking (strictly validated against stale/past-day sessions)
                        const isCurrentPosTable = Boolean(activeTableId && (String(t.id) === String(activeTableId)) && activeBooking);
                        const activeBookingCandidate = pickActiveTableSession(tableBookings, now);
                        const activeBookingToUse = isCurrentPosTable ? activeBooking : activeBookingCandidate;

                        // Check for unacknowledged new order items on this table (within last 5 min and after table ack)
                        const items = activeBookingToUse?.order_items || [];
                        const tableAckTime = ackTableTimesRef.current[t.id] || ackTableTimesRef.current[String(t.id)] || 0;

                        const hasUnviewedRecentItems = items.some(i => {
                            if (!i.created_at) return false;
                            const itemCreatedTime = new Date(i.created_at).getTime();
                            const isRecent = (now.getTime() - itemCreatedTime) < 5 * 60 * 1000;
                            const isAfterAck = itemCreatedTime > tableAckTime;
                            return isRecent && isAfterAck;
                        });

                        const bookingTimeMs = activeBookingToUse?.booking_time ? new Date(activeBookingToUse.booking_time).getTime() : 0;
                        const isRecentPendingBooking = activeBookingToUse?.status === 'pending' && 
                            (items.length > 0) &&
                            (now.getTime() - bookingTimeMs < 10 * 60 * 1000) && 
                            (bookingTimeMs > tableAckTime);

                        const hasNewOrder = isRecentPendingBooking || hasUnviewedRecentItems;

                        // Compute live staff and bill calls from all active bookings on this table
                        const tableHasCallStaff = tableBookings.some(b => (b.staff_remark || '').includes('[CALL_STAFF]'));
                        const tableHasCallBill = tableBookings.some(b => (b.staff_remark || '').includes('[CALL_BILL]'));

                        // 2. Upcoming advance reservation (scheduled for later today, not yet seated)
                        // Every booking still to come today, earliest first: the next one drives the countdown/clash
                        const upcomingList = tableBookings.filter(b => {
                            if (b.id === activeBookingToUse?.id) return false;
                            if (['completed', 'void', 'cancelled', 'no_show', 'seated'].includes(b.status)) return false;
                            if (isHoldExpired(b, now)) return false;
                            const bTime = new Date(b.booking_time);
                            const isToday = b.booking_time >= startOfToday && b.booking_time <= endOfToday;
                            const holdMins = getBookingHoldMinutes(b) ?? 30;
                            return isToday && (bTime.getTime() > now.getTime() - holdMins * 60000);
                        }).sort((a, b) => new Date(a.booking_time) - new Date(b.booking_time));
                        const upcomingRes = upcomingList[0] || null;
                        const expiredHoldRes = tableBookings.find(b => {
                            if (b.id === activeBookingToUse?.id) return false;
                            const isToday = b.booking_time >= startOfToday && b.booking_time <= endOfToday;
                            return isToday && isHoldExpired(b, now);
                        });

                        const diffMins = upcomingRes ? getReservationDiffMins(upcomingRes.booking_time, now) : 9999;
                        const isUpcomingImminent = upcomingRes && diffMins <= 45;
                        const isUpcomingFar = upcomingRes && diffMins > 45;

                        let status = 'free';
                        if (activeBookingToUse) {
                            status = activeBookingToUse.status === 'pending' ? 'pending' : 'occupied';
                        } else if (isUpcomingImminent) {
                            status = 'reserved';
                        } else {
                            status = 'free';
                        }

                        const hasRealConflict = Boolean(activeBookingToUse && upcomingRes && diffMins <= 60);
                        const prevTable = prevMap.get(String(t.id));
                        const isOptimisticOrderActive = Boolean(prevTable?.hasNewOrder && (now.getTime() - tableAckTime > 0));

                        return {
                            ...t,
                            status: (status === 'free' && isOptimisticOrderActive) ? 'occupied' : status,
                            hasNewOrder: Boolean(hasNewOrder || isOptimisticOrderActive),
                            hasCallStaff: Boolean(tableHasCallStaff || t.hasCallStaff || prevTable?.hasCallStaff),
                            hasCallBill: Boolean(tableHasCallBill || t.hasCallBill || prevTable?.hasCallBill),
                            booking: activeBookingToUse || prevTable?.booking || null,
                            upcomingReservation: upcomingRes || null,
                            upcomingReservations: upcomingList,
                            expiredHoldReservation: expiredHoldRes || null,
                            isAdvanceReserved: Boolean(isUpcomingFar),
                            reservationDiffMins: diffMins,
                            upcomingConflict: hasRealConflict ? upcomingRes : null
                        };
                    });
                });
            } catch (err) {
                console.warn('[Offline Mode] Failed to fetch tables online, loading cache:', err);
                try {
                    const cachedTables = posCache.getTables() || [];
                    const cachedBookings = posCache.getBookings() || [];
                    const today = new Date();
                    const now = new Date();
                    const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0).toISOString();
                    const endOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59, 999).toISOString();
                    
                    const merged = cachedTables.map(t => {
                        const tableBookings = cachedBookings.filter(b => String(b.table_id) === String(t.id) && !['completed', 'void', 'cancelled', 'no_show'].includes(b.status));
                        const booking = pickActiveTableSession(tableBookings, now);
                        // Every booking still to come today, earliest first: the next one drives the countdown/clash
                        const upcomingList = tableBookings.filter(b => {
                            if (b.id === booking?.id) return false;
                            if (['completed', 'void', 'cancelled', 'no_show', 'seated'].includes(b.status)) return false;
                            if (isHoldExpired(b, now)) return false;
                            const isToday = b.booking_time >= startOfToday && b.booking_time <= endOfToday;
                            const holdMins = getBookingHoldMinutes(b) ?? 30;
                            return isToday && (new Date(b.booking_time).getTime() > now.getTime() - holdMins * 60000);
                        }).sort((a, b) => new Date(a.booking_time) - new Date(b.booking_time));
                        const upcomingRes = upcomingList[0] || null;
                        const expiredHoldRes = tableBookings.find(b => {
                            if (b.id === booking?.id) return false;
                            const isToday = b.booking_time >= startOfToday && b.booking_time <= endOfToday;
                            return isToday && isHoldExpired(b, now);
                        });

                        const diffMins = upcomingRes ? getReservationDiffMins(upcomingRes.booking_time, now) : 9999;
                        const isUpcomingImminent = upcomingRes && diffMins <= 45;
                        const isUpcomingFar = upcomingRes && diffMins > 45;

                        let status = 'free';
                        if (booking) {
                            status = booking.status === 'pending' ? 'pending' : 'occupied';
                        } else if (isUpcomingImminent) {
                            status = 'reserved';
                        }

                        const hasRealConflict = Boolean(booking && upcomingRes && diffMins <= 60);

                        return {
                            ...t,
                            status,
                            hasCallStaff: tableBookings.some(b => (b.staff_remark || '').includes('[CALL_STAFF]')),
                            hasCallBill: tableBookings.some(b => (b.staff_remark || '').includes('[CALL_BILL]')),
                            booking: booking || null,
                            upcomingReservation: upcomingRes || null,
                            upcomingReservations: upcomingList,
                            expiredHoldReservation: expiredHoldRes || null,
                            isAdvanceReserved: Boolean(isUpcomingFar),
                            reservationDiffMins: diffMins,
                            upcomingConflict: hasRealConflict ? upcomingRes : null
                        };
                    });
                    setTables(merged);
                } catch (cacheErr) {
                    console.error('Failed to load tables cache:', cacheErr);
                }
            } finally {
                setLoading(false);
            }
        }, 120);
    }, []);

    const filteredTables = useMemo(() => {
        return tables.filter(table => {
            let matchesStatus = true;
            if (statusFilter === 'free') {
                matchesStatus = table.status === 'free';
            } else if (statusFilter === 'reserved') {
                matchesStatus = table.status === 'reserved' || Boolean(table.upcomingReservation);
            } else if (statusFilter !== 'all') {
                matchesStatus = table.status === statusFilter;
            }

            if (!matchesStatus) return false;
            if (!searchQuery.trim()) return true;

            const q = searchQuery.toLowerCase().trim().replace(/^#/, '');
            const tableName = (table.table_name || '').toLowerCase();
            const booking = table.booking;
            const shortId = booking ? getShortBookingId(booking).toLowerCase() : '';
            const tokenStr = (booking?.tracking_token || '').toLowerCase();
            const custName = (booking?.profiles?.display_name || booking?.customer_name || booking?.pickup_contact_name || booking?.customer_note || '').toLowerCase();
            const resName = (table.upcomingReservation?.pickup_contact_name || table.upcomingReservation?.customer_name || table.upcomingReservation?.profiles?.display_name || '').toLowerCase();

            return tableName.includes(q) || shortId.includes(q) || tokenStr.includes(q) || custName.includes(q) || resName.includes(q);
        });
    }, [tables, searchQuery, statusFilter]);

    if (loading) return (
        <div className="flex h-full items-center justify-center bg-[var(--color-paper)]">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[var(--color-accent)]"></div>
        </div>
    );

    return (
        <div className="h-full flex flex-col bg-[var(--color-paper)] overflow-hidden select-none font-sans text-[var(--color-ink)]">
            <style>{`
                @keyframes pos-blink-opacity {
                    0%, 100% { opacity: 1; }
                    50% { opacity: 0.78; }
                }
                .animate-pos-blink-red { background-color: #dc2626 !important; border-color: #ef4444 !important; color: #ffffff !important; animation: pos-blink-opacity 1.4s infinite ease-in-out !important; }
                .animate-pos-blink-orange { background-color: #FFF8E7 !important; border-color: #FFAA00 !important; color: #7A4100 !important; animation: pos-blink-opacity 1.4s infinite ease-in-out !important; }
                .animate-pos-blink-yellow { background-color: #FACC15 !important; border-color: #CA8A04 !important; color: #000000 !important; animation: pos-blink-opacity 1.2s infinite ease-in-out !important; }
                .animate-pos-blink-blue { background-color: #EDF7FF !important; border-color: #0099FF !important; color: #004C80 !important; animation: pos-blink-opacity 1.4s infinite ease-in-out !important; }
            `}</style>
            {/* Top Toolbar */}
            <div className="p-4 bg-[var(--color-paper-2)] border-b border-[var(--color-rule)] flex flex-wrap gap-3 items-center justify-between z-10 shrink-0 shadow-xs">
                {/* Search and Filters */}
                <div className="flex flex-wrap items-center gap-2.5 w-full md:w-auto">
                    <div className="relative w-full sm:w-64">
                        <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" size={17} />
                        <input 
                            type="search" 
                            placeholder="ค้นหาชื่อโต๊ะ / คิว..." 
                            className="w-full bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-md py-2.5 pl-10 pr-4 text-sm text-[var(--color-ink)] placeholder-[var(--color-muted)] focus:outline-none focus:border-[var(--color-accent)] font-medium transition-colors touch-manipulation min-h-[44px] shadow-xs"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                        />
                    </div>

                    <div className="flex shrink-0 bg-[var(--color-paper)] p-1 rounded-md border border-[var(--color-rule)] text-xs font-bold touch-manipulation whitespace-nowrap">
                        <button 
                            type="button"
                            onClick={() => setStatusFilter('all')}
                            className={`min-h-[38px] px-3.5 py-1.5 rounded-md transition-all cursor-pointer touch-manipulation ${statusFilter === 'all' ? 'bg-[var(--color-ink)] text-[var(--color-paper)] shadow-xs' : 'text-[var(--color-neutral)] hover:text-[var(--color-ink)]'}`}
                        >
                            ทั้งหมด
                        </button>
                        <button 
                            type="button"
                            onClick={() => setStatusFilter('free')}
                            className={`min-h-[38px] px-3.5 py-1.5 rounded-md transition-all cursor-pointer flex items-center gap-1.5 touch-manipulation ${statusFilter === 'free' ? 'bg-[oklch(92%_0.04_140)] text-[oklch(25%_0.08_140)] border border-[oklch(80%_0.06_140)] font-bold shadow-xs' : 'text-[var(--color-neutral)] hover:text-[var(--color-ink)]'}`}
                        >
                            <span className="w-2 h-2 rounded-full bg-[oklch(50%_0.12_140)]"></span>
                            ว่าง
                        </button>
                        <button 
                            type="button"
                            onClick={() => setStatusFilter('reserved')}
                            className={`min-h-[38px] px-3.5 py-1.5 rounded-md transition-all cursor-pointer flex items-center gap-1.5 touch-manipulation ${statusFilter === 'reserved' ? 'bg-amber-100 text-amber-950 border border-amber-400 font-bold shadow-xs' : 'text-[var(--color-neutral)] hover:text-[var(--color-ink)]'}`}
                        >
                            <span className="w-2 h-2 rounded-full bg-amber-500"></span>
                            จองแล้ว
                        </button>
                        <button 
                            type="button"
                            onClick={() => setStatusFilter('occupied')}
                            className={`min-h-[38px] px-3.5 py-1.5 rounded-md transition-all cursor-pointer flex items-center gap-1.5 touch-manipulation ${statusFilter === 'occupied' ? 'bg-[var(--color-accent)] text-[var(--color-paper)] font-bold shadow-xs' : 'text-[var(--color-neutral)] hover:text-[var(--color-ink)]'}`}
                        >
                            <span className="w-2 h-2 rounded-full bg-current"></span>
                            มีลูกค้า
                        </button>
                        <button 
                            type="button"
                            onClick={() => setStatusFilter('pending')}
                            className={`min-h-[38px] px-3.5 py-1.5 rounded-md transition-all cursor-pointer flex items-center gap-1.5 touch-manipulation ${statusFilter === 'pending' ? 'bg-amber-200 text-amber-950 font-bold shadow-xs' : 'text-[var(--color-neutral)] hover:text-[var(--color-ink)]'}`}
                        >
                            <span className="w-2 h-2 rounded-full bg-amber-600 animate-pulse"></span>
                            รอรับออเดอร์
                        </button>
                    </div>
                </div>

                {/* Layout Mode Toggle & Walk-in Pickup Action */}
                <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">
                    {onNewWalkInPickup && (
                        <button 
                            type="button"
                            onClick={onNewWalkInPickup} 
                            className="min-h-[38px] flex items-center gap-1.5 px-3.5 py-1.5 rounded-md transition-[background-color,transform] duration-150 cursor-pointer touch-manipulation bg-[var(--color-ink)] hover:bg-[var(--color-accent)] text-[var(--color-paper)] font-mono text-xs font-bold uppercase tracking-wider shadow-xs active:scale-95"
                        >
                            + ออเดอร์กลับบ้าน
                        </button>
                    )}
                    {onNewLinemanOrder && (
                        <button
                            type="button"
                            onClick={onNewLinemanOrder}
                            title="คีย์ออเดอร์ LINE MAN เพื่อตัดสต๊อกเท่านั้น (ไม่นับยอดร้าน ไม่พิมพ์ใบครัว)"
                            className="min-h-[38px] flex items-center px-3.5 py-1.5 rounded-md transition-[background-color,transform] duration-150 cursor-pointer touch-manipulation bg-plum hover:bg-plum-2 text-cream font-mono text-xs font-bold uppercase tracking-wider shadow-xs active:scale-95"
                        >
                            + LINE MAN
                        </button>
                    )}
                    <div className="flex bg-[var(--color-paper)] p-1 rounded-md border border-[var(--color-rule)] shrink-0 font-mono text-xs font-bold uppercase tracking-wider touch-manipulation">
                    <button 
                        type="button"
                        onClick={() => setViewMode('floorplan')} 
                        className={`min-h-[38px] flex items-center gap-1.5 px-3.5 py-1.5 rounded-md transition-all cursor-pointer touch-manipulation ${
                            viewMode === 'floorplan' 
                                ? 'bg-[var(--color-ink)] text-[var(--color-paper)] shadow-xs' 
                                : 'text-[var(--color-neutral)] hover:text-[var(--color-ink)]'
                        } ${hasPendingOrders ? 'animate-pulse bg-amber-100 text-amber-900 border border-amber-300 font-bold shadow-xs' : ''}`}
                    >
                        <MapIcon size={14} /> FLOORPLAN
                    </button>
                    <button 
                        type="button"
                        onClick={() => setViewMode('grid')} 
                        className={`min-h-[38px] flex items-center gap-1.5 px-3.5 py-1.5 rounded-md transition-all cursor-pointer touch-manipulation ${
                            viewMode === 'grid' 
                                ? 'bg-[var(--color-ink)] text-[var(--color-paper)] shadow-xs' 
                                : 'text-[var(--color-neutral)] hover:text-[var(--color-ink)]'
                        } ${hasPendingOrders ? 'animate-pulse bg-amber-100 text-amber-900 border border-amber-300 font-bold shadow-xs' : ''}`}
                    >
                        <LayoutGrid size={14} /> REGISTRY LIST
                    </button>
                    {onOpenNotifDrawer && (
                        <button 
                            type="button"
                            onClick={onOpenNotifDrawer} 
                            className="min-h-[38px] flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-all cursor-pointer touch-manipulation bg-[var(--color-paper-2)] text-[var(--color-ink)] border border-[var(--color-rule)] hover:bg-[var(--color-paper)] font-mono text-xs font-bold uppercase tracking-wider relative ml-1"
                        >
                            NOTIFS
                            {unreadNotifCount > 0 && (
                                <span className="bg-[var(--color-accent)] text-white text-[9px] font-mono font-bold px-1.5 py-0.5 rounded-full leading-none animate-pulse">
                                    {unreadNotifCount}
                                </span>
                            )}
                        </button>
                    )}
                    </div>
                </div>
            </div>

            {/* Main Interactive Screen */}
            <div className="flex-1 relative overflow-hidden flex flex-col">
                {viewMode === 'floorplan' ? (
                    <div className="flex-1 w-full h-full relative">
                        {/* Status Legend Overlay */}
                        <div className="absolute bottom-4 left-4 z-20 bg-[var(--color-paper)] border border-[var(--color-rule)] p-3.5 rounded-xl shadow-md flex flex-col gap-2 text-[10px] font-mono font-bold uppercase tracking-wider text-[var(--color-neutral)] select-none">
                            <span className="text-[var(--color-ink)] border-b border-[var(--color-rule)] pb-1.5 mb-0.5">คำอธิบายสถานะโต๊ะ (TABLE STATUS)</span>
                            <div className="flex items-center gap-2">
                                <span className="w-2.5 h-2.5 rounded-full bg-[oklch(50%_0.12_140)] border border-black/10"></span>
                                <span>ว่าง (VACANT)</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <span className="w-2.5 h-2.5 rounded-full bg-amber-500 border border-black/10"></span>
                                <span>จองแล้ว (RESERVED)</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <span className="w-2.5 h-2.5 rounded-full bg-[var(--color-accent)] border border-black/10"></span>
                                <span>มีลูกค้า (OCCUPIED)</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <span className="w-2.5 h-2.5 rounded-full bg-amber-600 animate-pulse border border-black/10"></span>
                                <span>รอรับออเดอร์ (PENDING)</span>
                            </div>
                            <div className="border-t border-[var(--color-rule)] pt-2 mt-1 flex items-center gap-2">
                                <span className="bg-[var(--color-ink)] text-[var(--color-paper)] text-[8px] font-mono font-black px-1.5 py-0.5 rounded tracking-normal">SLIP</span>
                                <span>แนบสลิปแล้ว</span>
                            </div>
                        </div>

                        <TransformWrapper
                            initialScale={0.85}
                            minScale={0.2}
                            maxScale={4}
                            centerOnInit={true}
                            limitToBounds={false}
                            panning={{ excluded: ['pos-floorplan-table-btn'], velocityDisabled: true }}
                            doubleClick={{ disabled: true }}
                        >
                            {({ zoomIn, zoomOut, resetTransform }) => (
                                <>
                                    {/* Floating Zoom Controls */}
                                    <div className="absolute top-4 right-4 z-20 flex flex-col gap-1 bg-[var(--color-paper)] border border-[var(--color-rule)] p-1 rounded-lg shadow-md">
                                        <button type="button" onClick={() => zoomIn()} className="p-2 hover:bg-[var(--color-paper-2)] rounded transition-colors text-[var(--color-ink)] cursor-pointer" title="Zoom In"><ZoomIn size={14} /></button>
                                        <button type="button" onClick={() => zoomOut()} className="p-2 hover:bg-[var(--color-paper-2)] rounded transition-colors text-[var(--color-ink)] cursor-pointer" title="Zoom Out"><ZoomOut size={14} /></button>
                                        <button type="button" onClick={() => resetTransform()} className="p-2 hover:bg-[var(--color-paper-2)] rounded transition-colors text-[var(--color-ink)] cursor-pointer" title="Reset View"><Maximize size={14} /></button>
                                    </div>
                                    
                                    <TransformComponent wrapperClass="w-full h-full cursor-grab active:cursor-grabbing flex items-center justify-center" contentClass="w-full h-full flex items-center justify-center">
                                        <div
                                            className="relative transition-shadow duration-300 shadow-md border border-[var(--color-rule)] rounded-[24px] overflow-hidden bg-[var(--color-paper-2)]"
                                            style={{
                                                width: '1000px',
                                                height: '750px',
                                                backgroundImage: safeCssUrl(floorplanUrl),
                                                backgroundSize: '100% 100%',
                                                backgroundRepeat: 'no-repeat',
                                                backgroundPosition: 'center',
                                            }}
                                        >
                                            {!floorplanUrl && (
                                                <div className="absolute inset-0 flex flex-col items-center justify-center text-[var(--color-neutral)] font-mono font-bold uppercase tracking-widest opacity-40 select-none">
                                                    <MapIcon size={36} className="mb-2 text-[var(--color-neutral)]" />
                                                    <span>NO FLOORPLAN SCHEMATIC</span>
                                                </div>
                                            )}
                                            
                                            {/* Render positioned tables */}
                                            {filteredTables.map((table) => (
                                                <FloorplanTableButton 
                                                    key={table.id}
                                                    table={table}
                                                    onSelectTable={handleTableSelect}
                                                    onReassign={setReassignModalBooking}
                                                />
                                            ))}
                                        </div>
                                    </TransformComponent>
                                </>
                            )}
                        </TransformWrapper>
                    </div>
                ) : (
                    // Regular grid layout (highly stable list fallback)
                    <div className="flex-1 p-6 overflow-y-auto scrollbar-none pos-table-grid-scroll">
                        {filteredTables.length === 0 ? (
                            <div className="flex flex-col h-full items-center justify-center text-[var(--color-neutral)] gap-2 font-mono text-xs font-bold uppercase tracking-wider">
                                <AlertCircle size={24} />
                                <span>No tables found matching registry query</span>
                            </div>
                        ) : (
                            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-3.5">
                                {filteredTables.map((table) => (
                                    <GridTableButton 
                                        key={table.id}
                                        table={table}
                                        onSelectTable={handleTableSelect}
                                    />
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>
            {/* Smart Re-assignment Modal (Dieter Rams + Thai Modern OKLCH) */}
            {reassignModalBooking && (
                <div className="fixed inset-0 z-[100] bg-black/60 flex items-center justify-center p-4">
                    <div className="bg-[var(--color-paper)] rounded-sm max-w-md w-full p-5 shadow-2xl border border-[var(--color-rule)] font-sans text-[var(--color-ink)] animate-in fade-in duration-150">
                        <div className="flex items-center gap-3 mb-4 pb-3 border-b border-[var(--color-rule)]">
                            <div>
                                <h3 className="font-mono font-bold text-sm uppercase tracking-wider text-[var(--color-ink)]">
                                    ย้ายคิวจองไปโต๊ะอื่น (Re-assign Table)
                                </h3>
                                <p className="text-xs text-[var(--color-neutral)] mt-0.5">
                                    โต๊ะเดิมมีลูกค้านั่งอยู่ สามารถย้ายคิวไปโต๊ะว่างอื่นได้ทันที
                                </p>
                            </div>
                        </div>

                        <div className="bg-[var(--color-paper-2)] p-3 rounded-sm border border-[var(--color-rule)] mb-4 text-xs font-mono space-y-1">
                            <p className="font-bold text-[var(--color-ink)]">
                                [GUEST] {reassignModalBooking.pickup_contact_name || reassignModalBooking.customer_name || 'ลูกค้าออนไลน์'}
                            </p>
                            <p className="text-[var(--color-neutral)]">
                                [DATE & TIME] {formatPosDateTime(reassignModalBooking.booking_time).shortText}
                            </p>
                        </div>

                        <p className="text-xs font-mono font-bold text-[var(--color-ink)] uppercase mb-2">เลือกโต๊ะว่างที่จะย้ายไป:</p>
                        <div className="grid grid-cols-3 gap-2 max-h-48 overflow-y-auto mb-5">
                            {tables.filter(t => t.status === 'free').map(freeT => (
                                <button
                                    key={freeT.id}
                                    type="button"
                                    disabled={reassigning}
                                    onClick={async () => {
                                        setReassigning(true);
                                        try {
                                            const { error } = await supabase
                                                .from('bookings')
                                                .update({ table_id: freeT.id })
                                                .eq('id', reassignModalBooking.id);

                                            if (error) throw error;

                                            toast.success(`ย้ายคิวจองไป ${freeT.table_name} สำเร็จ!`);
                                            setReassignModalBooking(null);
                                            fetchTables();
                                        } catch (err) {
                                            console.error(err);
                                            toast.error('ไม่สามารถย้ายโต๊ะได้');
                                        } finally {
                                            setReassigning(false);
                                        }
                                    }}
                                    className="p-3 rounded-sm border border-[var(--color-rule)] hover:border-[var(--color-ink)] bg-[var(--color-paper-2)] hover:bg-[var(--color-paper)] text-[var(--color-ink)] font-mono font-bold text-xs flex flex-col items-center justify-center gap-1 transition-all cursor-pointer active:scale-95 shadow-xs"
                                >
                                    <span className="text-sm font-black">{freeT.table_name}</span>
                                    <span className="text-[9px] text-[var(--color-neutral)] font-normal">ว่าง (Free)</span>
                                </button>
                            ))}
                            {tables.filter(t => t.status === 'free').length === 0 && (
                                <div className="col-span-3 text-center text-[var(--color-neutral)] font-mono text-xs py-6">ไม่มีโต๊ะว่างในขณะนี้</div>
                            )}
                        </div>

                        <button
                            type="button"
                            onClick={() => setReassignModalBooking(null)}
                            className="w-full py-2.5 bg-[var(--color-paper-2)] hover:bg-[var(--color-rule)] border border-[var(--color-rule)] text-[var(--color-ink)] font-mono font-bold text-xs uppercase tracking-wider rounded-sm transition-colors cursor-pointer"
                        >
                            ยกเลิก
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
});

export default POSTableGrid;

const FloorplanTableButton = memo(function FloorplanTableButton({ table, onSelectTable, onReassign }) {
    const isCircle = table.shape === 'circle';
    const rotation = table.rotation || 0;
    
    const isOccupied = table.status === 'occupied';
    const isPending = table.status === 'pending' || table.booking?.status === 'pending';
    const isReserved = table.status === 'reserved';
    const isWaitingApproval = isPending && ((table.booking?.staff_remark || '').includes('WAITING_APPROVAL') || (table.booking?.staff_remark || '').includes('GPS_UNVERIFIED') || table.status === 'pending' || table.booking?.status === 'pending');
    const hasOrder = Boolean(table.hasNewOrder);
    const hasCallStaff = Boolean(table.hasCallStaff || table.booking?.staff_remark?.includes('[CALL_STAFF]'));
    const hasCallBill = Boolean(table.hasCallBill || table.booking?.staff_remark?.includes('[CALL_BILL]'));
    const hasSlip = !!table.booking?.payment_slip_url;
    const transfer = parseTableTransferInfo(table.booking);

    let tableBgClass = 'bg-[var(--color-paper)] border-[var(--color-rule)] text-[var(--color-ink)]';
    let ledColor = 'bg-[oklch(45%_0.08_140)]';
    
    if (isReserved && !hasOrder) {
        tableBgClass = 'bg-amber-50 border-2 border-amber-500 text-amber-950 shadow-xs';
        ledColor = 'bg-amber-500';
    } else if (isOccupied || isPending || hasOrder) {
        tableBgClass = 'bg-[var(--color-accent)] border-[var(--color-accent)] text-white shadow-sm';
        ledColor = 'bg-white';
        
        if (hasCallStaff) {
            tableBgClass = 'animate-pos-blink-yellow border-2 border-yellow-500 text-yellow-950 font-black shadow-md';
            ledColor = 'bg-yellow-400 animate-ping';
        } else if (hasCallBill) {
            tableBgClass = 'animate-pos-blink-orange border-2';
            ledColor = 'bg-[#FFAA00] animate-pulse';
        } else if (hasOrder) {
            tableBgClass = 'bg-[var(--color-accent)] animate-pos-blink-red border-2 border-red-500 text-white shadow-sm';
            ledColor = 'bg-red-500 animate-pulse';
        }
    } else if (hasCallStaff) {
        tableBgClass = 'animate-pos-blink-yellow border-2 border-yellow-500 text-yellow-950 font-black shadow-md';
        ledColor = 'bg-yellow-400 animate-ping';
    } else if (hasCallBill) {
        tableBgClass = 'animate-pos-blink-orange border-2';
        ledColor = 'bg-[#FFAA00] animate-pulse';
    }

    return (
        <button
            key={table.id}
            type="button"
            onClick={() => onSelectTable(table)}
            className={`pos-floorplan-table-btn absolute select-none flex flex-col items-center justify-center p-1 cursor-pointer overflow-hidden border ${isCircle ? 'rounded-full' : 'rounded-lg'} ${tableBgClass} hover:z-[30] transition-colors duration-100 touch-manipulation`}
            style={{
                left: `${table.pos_x}%`,
                top: `${table.pos_y}%`,
                width: `${table.width}%`,
                height: `${table.height}%`,
                transform: `rotate(${rotation}deg)`
            }}
        >
            {/* Counter-rotate content */}
            <div 
                className="flex flex-col items-center justify-center w-full h-full text-center pointer-events-none p-1 relative"
                style={{ transform: `rotate(${-rotation}deg)` }}
            >
                {/* LED indicator light in top-right */}
                <div className="absolute top-1 right-1 flex items-center justify-center gap-1 flex-wrap max-w-[85%] justify-end">
                    {hasOrder && !isWaitingApproval && (
                        <span className="bg-red-600 text-white text-[7px] font-mono font-bold px-1 py-0.5 rounded leading-none animate-pulse shadow-xs">
                            ออเดอร์ใหม่
                        </span>
                    )}
                    {isWaitingApproval && (
                        <span className="bg-amber-400 text-black text-[7px] font-mono font-bold px-1 py-0.5 rounded leading-none animate-pulse">
                            {(table.booking?.staff_remark || '').includes('GPS_UNVERIFIED') ? 'รออนุมัติ GPS' : 'รออนุมัติ'}
                        </span>
                    )}
                    {table.upcomingConflict && (
                        <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); onReassign(table.upcomingConflict); }}
                            className="bg-amber-500 text-black text-[7px] font-mono font-black px-1.5 py-0.5 rounded leading-none animate-pulse shadow cursor-pointer pointer-events-auto"
                            title="ใกล้ถึงเวลาจอง คลิกเพื่อย้ายคิวจองไปโต๊ะอื่น"
                        >
                            ชนคิว {formatUpcomingResTime(table.upcomingConflict.booking_time)}
                        </button>
                    )}
                    {isReserved && (
                        <span className="bg-amber-500 text-black text-[7px] font-mono font-bold px-1 py-0.5 rounded leading-none shadow-xs">
                            จอง
                        </span>
                    )}
                    {table.isAdvanceReserved && !isOccupied && !isPending && (
                        <span className="bg-[oklch(92%_0.04_140)] text-[oklch(30%_0.08_140)] border border-[oklch(80%_0.06_140)] text-[7px] font-mono font-bold px-1 py-0.5 rounded leading-none">
                            ว่าง
                        </span>
                    )}
                    {transfer.isMergedTarget && (
                        <span className="bg-[oklch(45%_0.08_140)] text-white text-[7px] font-mono font-black px-1 py-0.5 rounded leading-none shadow-xs">
                            +{transfer.mergedFromTables.join(',')}
                        </span>
                    )}
                    {transfer.isMoved && (
                        <span className="bg-blue-600 text-white text-[7px] font-mono font-bold px-1 py-0.5 rounded leading-none shadow-xs">
                            ย้าย
                        </span>
                    )}
                    {table.booking && getBookingSplitRounds(table.booking).length > 0 && (
                        <span className="bg-emerald-700 text-white text-[7px] font-mono font-bold px-1 py-0.5 rounded leading-none shadow-xs">
                            R{getBookingSplitRounds(table.booking).length}
                        </span>
                    )}
                    {hasOrder && (
                        <span className="bg-red-600 text-white text-[7px] font-mono font-bold px-1 py-0.5 rounded leading-none animate-pulse">
                            ORDER
                        </span>
                    )}
                    {hasCallStaff && (
                        <span className="bg-yellow-400 text-black text-[7px] font-mono font-black px-1.5 py-0.5 rounded leading-none animate-pulse shadow-xs border border-yellow-600">
                            เรียกพนักงาน
                        </span>
                    )}
                    {hasCallBill && (
                        <span className="bg-[#FFAA00] text-black text-[7px] font-mono font-bold px-1 py-0.5 rounded leading-none animate-pulse">
                            BILL
                        </span>
                    )}
                    {hasSlip && (
                        <span className="bg-[oklch(45%_0.08_140)] text-white text-[7px] font-mono font-bold px-1 py-0.5 rounded leading-none">
                            SLIP
                        </span>
                    )}
                    <span className={`w-1.5 h-1.5 rounded-full border border-black/10 ${ledColor}`}></span>
                </div>
                
                {/* Table Name */}
                <span className="font-mono font-bold text-xs md:text-sm tracking-tight leading-tight">
                    {table.table_name}
                </span>
                
                {/* Capacity / Guest count */}
                <span className="text-[8px] font-mono font-bold tracking-tight opacity-60 mt-0.5 uppercase">
                    {(isOccupied || isPending) && table.booking?.pax ? `PAX: ${table.booking.pax}` : `${table.capacity}p`}
                </span>

                {/* Upcoming Advance Reservation on Free or Reserved Table */}
                {table.upcomingReservation && !isOccupied && !isPending && (
                    <div className="flex flex-col items-center mt-0.5 max-w-[95%]">
                        <span className={`text-[7px] font-mono font-bold px-1 py-0.2 rounded leading-tight truncate max-w-full ${
                            isReserved 
                                ? 'bg-amber-100 text-amber-900 border border-amber-300' 
                                : table.reservationDiffMins < 90
                                ? 'bg-amber-100 text-amber-950 border border-amber-400'
                                : 'bg-[oklch(92%_0.04_140)] text-[oklch(30%_0.08_140)] border border-[oklch(80%_0.06_140)]'
                        }`}>
                            {table.reservationDiffMins < 90 && !isReserved ? 'รอบด่วน ' : 'RES '}
                            {formatUpcomingResTime(table.upcomingReservation.booking_time)} ({formatReservationCountdown(table.upcomingReservation.booking_time)})
                        </span>
                        {(table.upcomingReservation.pickup_contact_name || table.upcomingReservation.customer_name || table.upcomingReservation.profiles?.display_name) && (
                            <span className="text-[7px] font-mono font-bold truncate max-w-full mt-0.5 opacity-80">
                                {table.upcomingReservation.pickup_contact_name || table.upcomingReservation.customer_name || table.upcomingReservation.profiles?.display_name}
                            </span>
                        )}
                    </div>
                )}
                
                {/* Booking / Seated time & Dwell Counter */}
                {table.booking?.booking_time && (isOccupied || isPending) && (() => {
                    const startMins = Math.max(0, Math.floor((Date.now() - new Date(table.booking.booking_time).getTime()) / 60000));
                    const isStale = startMins >= 2880; // >48h (2 days)
                    const isLongDwell = startMins >= 120; // >2h
                    return (
                        <div className="flex flex-col items-center mt-0.5">
                            <div className="flex items-center gap-0.5 text-[8px] font-mono font-bold opacity-80">
                                <Clock size={8} />
                                <span>{new Date(table.booking.booking_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                            </div>
                            {isStale ? (
                                <span className="mt-0.5 bg-red-600 text-white text-[7px] font-mono font-bold px-1 py-0.5 rounded leading-none animate-pulse">
                                    STALE &gt;48H
                                </span>
                            ) : isPending && startMins >= 10 ? (
                                <span className="mt-0.5 bg-red-600 text-white text-[7px] font-mono font-bold px-1 py-0.5 rounded leading-none animate-pulse">
                                    OVERDUE {startMins}M
                                </span>
                            ) : isLongDwell ? (
                                <span className="mt-0.5 bg-amber-500 text-black text-[7px] font-mono font-bold px-1 py-0.5 rounded leading-none">
                                    DWELL {Math.floor(startMins / 60)}h{startMins % 60}m
                                </span>
                            ) : (
                                <span className="mt-0.5 text-[7px] font-mono opacity-70">
                                    {startMins < 60 ? `${startMins}m` : `${Math.floor(startMins / 60)}h${startMins % 60}m`}
                                </span>
                            )}
                        </div>
                    );
                })()}
            </div>
        </button>
    );
});

const GridTableButton = memo(function GridTableButton({ table, onSelectTable }) {
    // Re-render once a minute so "นั่งมา" counts up while the tile is on screen
    const [minuteTick, setMinuteTick] = useState(() => Date.now());
    const isSeatedTile = table.status === 'occupied' || table.status === 'pending';
    useEffect(() => {
        if (!isSeatedTile) return undefined;
        const id = setInterval(() => setMinuteTick(Date.now()), 60000);
        return () => clearInterval(id);
    }, [isSeatedTile]);
    const isOccupied = table.status === 'occupied';
    const isPending = table.status === 'pending' || table.booking?.status === 'pending';
    const isReserved = table.status === 'reserved';
    const isAdvanceReserved = table.isAdvanceReserved && !isOccupied && !isPending;
    const isWaitingApproval = isPending && ((table.booking?.staff_remark || '').includes('WAITING_APPROVAL') || (table.booking?.staff_remark || '').includes('GPS_UNVERIFIED') || table.status === 'pending' || table.booking?.status === 'pending');
    
    const hasOrder = Boolean(table.hasNewOrder);
    const hasCallStaff = Boolean(table.hasCallStaff || table.booking?.staff_remark?.includes('[CALL_STAFF]'));
    const hasCallBill = Boolean(table.hasCallBill || table.booking?.staff_remark?.includes('[CALL_BILL]'));
    const hasSlip = !!table.booking?.payment_slip_url;
    const transfer = parseTableTransferInfo(table.booking);

    let cellBgClass = 'bg-[var(--color-paper)] border-[var(--color-rule)] text-[var(--color-ink)] hover:border-[var(--color-accent)] shadow-xs';
    let ledColor = 'bg-[oklch(45%_0.08_140)]';
    
    if (isReserved && !hasOrder) {
        cellBgClass = 'bg-amber-50/90 border-2 border-amber-500 text-amber-950 shadow-xs hover:border-amber-600';
        ledColor = 'bg-amber-500';
    } else if (isOccupied || isPending || hasOrder) {
        cellBgClass = 'bg-[var(--color-accent)] border-[var(--color-accent)] text-white shadow-xs';
        ledColor = 'bg-white';
        
        if (hasCallStaff) {
            cellBgClass = 'animate-pos-blink-yellow border-2 border-yellow-500 text-yellow-950 font-black shadow-md';
            ledColor = 'bg-yellow-400 animate-ping';
        } else if (hasCallBill) {
            cellBgClass = 'animate-pos-blink-orange border-2';
            ledColor = 'bg-[#FFAA00] animate-pulse';
        } else if (hasOrder) {
            cellBgClass = 'bg-[var(--color-accent)] animate-pos-blink-red border-2 border-red-500 text-white shadow-xs';
            ledColor = 'bg-red-500 animate-pulse';
        }
    } else if (hasCallStaff) {
        cellBgClass = 'animate-pos-blink-yellow border-2 border-yellow-500 text-yellow-950 font-black shadow-md';
        ledColor = 'bg-yellow-400 animate-ping';
    } else if (hasCallBill) {
        cellBgClass = 'animate-pos-blink-orange border-2';
        ledColor = 'bg-[#FFAA00] animate-pulse';
    }

    // Status line (centered) and the detail rows under it
    const upcoming = table.upcomingReservation;
    const upcomingGuest = upcoming ? (upcoming.pickup_contact_name || upcoming.customer_name || upcoming.profiles?.display_name || '') : '';
    const isShortTurn = isAdvanceReserved && table.reservationDiffMins < 90;
    let statusText = 'ว่าง';
    let statusToneClass = 'text-[var(--color-neutral)]';
    if (isOccupied || isPending) {
        statusText = table.booking ? `มีลูกค้า · #${getShortBookingId(table.booking)}` : 'มีลูกค้า';
        statusToneClass = 'text-white/85';
    } else if (isReserved) {
        statusText = upcoming?.status === 'pending' && isCallConfirmOrder(upcoming) ? 'จองแล้ว · รอโทรยืนยัน' : 'จองแล้ว · รอลูกค้า';
        statusToneClass = 'text-amber-800';
    } else if (isAdvanceReserved) {
        statusText = isShortTurn ? 'ว่าง · รอบด่วน' : 'ว่าง · มีจอง';
        statusToneClass = isShortTurn ? 'text-[var(--color-accent)]' : 'text-[oklch(35%_0.08_140)]';
    }

    const detailRows = [];
    if (isOccupied || isPending) {
        if (table.booking?.pax) detailRows.push(['ลูกค้า', `${table.booking.pax} คน`]);
        if (table.booking?.booking_time) detailRows.push(['เข้า', new Date(table.booking.booking_time).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })]);
        if (table.booking?.booking_time) detailRows.push(['นั่งมา', formatSeatedDuration(table.booking.booking_time, minuteTick)]);
    } else if (upcoming) {
        detailRows.push(['จอง', formatUpcomingResTime(upcoming.booking_time)]);
        if (upcomingGuest) detailRows.push(['ชื่อ', upcomingGuest]);
        const countdown = formatReservationCountdown(upcoming.booking_time);
        const isLate = countdown.startsWith('เลย');
        detailRows.push([isLate ? 'เลยเวลา' : 'อีก', countdown.replace(/^(อีก|เลย)\u00A0/, '')]);
        // More bookings later the same day: show the next one, and how many come after it
        const laterToday = (table.upcomingReservations || []).slice(1);
        if (laterToday.length > 0) {
            const next = laterToday[0];
            const nextName = next.pickup_contact_name || next.customer_name || next.profiles?.display_name || '';
            const nextTime = formatUpcomingResTime(next.booking_time).replace(/^วันนี้s*/, '');
            const more = laterToday.length > 1 ? ` +${laterToday.length - 1}` : '';
            detailRows.push(['ถัดไป', `${nextTime}${nextName ? ` ${nextName}` : ''}${more}`]);
        }
    }

    return (
        <button
            key={table.id}
            type="button"
            onClick={() => onSelectTable(table)}
            className={`min-h-[135px] rounded-md p-3.5 flex flex-col items-stretch justify-between border cursor-pointer relative overflow-hidden transition-colors duration-100 touch-manipulation ${cellBgClass}`}
        >
            {/* Top row: Status LEDs */}
            <div className="flex justify-between items-center w-full">
                <div className="flex gap-1 items-center flex-wrap">
                     {hasOrder && !isWaitingApproval && (
                         <span className="bg-red-600 text-white text-[8px] font-mono font-bold px-1.5 py-0.5 rounded-xs tracking-wider leading-none uppercase animate-pulse shadow-xs">
                             ออเดอร์ใหม่ · NEW ORDER
                         </span>
                     )}
                     {isWaitingApproval && (
                         <span className="bg-amber-400 text-black text-[8px] font-mono font-bold px-1.5 py-0.5 rounded-xs tracking-wider leading-none uppercase animate-pulse">
                             {(table.booking?.staff_remark || '').includes('GPS_UNVERIFIED') ? 'รออนุมัติ GPS' : 'รออนุมัติ'}
                         </span>
                     )}
                     {table.upcomingConflict && (
                         <span className="bg-amber-500 text-black text-[8px] font-mono font-black px-1.5 py-0.5 rounded-xs tracking-wider leading-none uppercase animate-pulse shadow-xs">
                             ชนคิว {formatUpcomingResTime(table.upcomingConflict.booking_time)}
                         </span>
                     )}
                     {isReserved && (
                         <span className="bg-amber-500 text-black text-[8px] font-mono font-bold px-1.5 py-0.5 rounded-xs tracking-wider leading-none uppercase shadow-xs">
                             {isReserved && table.upcomingReservation?.status === 'pending' && isCallConfirmOrder(table.upcomingReservation) ? 'จองแล้ว · รอโทรยืนยัน' : 'จองแล้ว · RESERVED'}
                         </span>
                     )}
                     {transfer.isMergedTarget && (
                         <span className="bg-[oklch(45%_0.08_140)] text-white text-[8px] font-mono font-black px-1.5 py-0.5 rounded-xs tracking-wider leading-none uppercase">
                             +{transfer.mergedFromTables.join(',')}
                         </span>
                     )}
                     {transfer.isMoved && (
                         <span className="bg-blue-600 text-white text-[8px] font-mono font-bold px-1.5 py-0.5 rounded-xs tracking-wider leading-none uppercase">
                             ย้ายจาก {transfer.movedFromTable}
                         </span>
                     )}
                     {table.booking && getBookingSplitRounds(table.booking).length > 0 && (
                         <span className="bg-emerald-700 text-white text-[8px] font-mono font-bold px-1.5 py-0.5 rounded-xs tracking-wider leading-none uppercase shadow-xs">
                             แบ่งจ่าย R{getBookingSplitRounds(table.booking).length}
                         </span>
                     )}
                     {hasOrder && (
                         <span className="bg-red-600 text-white text-[8px] font-mono font-bold px-1.5 py-0.5 rounded-xs tracking-wider leading-none uppercase animate-pulse">ORDER</span>
                     )}
                     {isPending && table.booking?.booking_time && (Math.floor((Date.now() - new Date(table.booking.booking_time).getTime()) / 60000) >= 10) && (
                         <span className="bg-red-800 text-white text-[8px] font-mono font-bold px-1.5 py-0.5 rounded-xs tracking-wider leading-none uppercase animate-pulse">OVERDUE</span>
                     )}
                     {hasCallStaff && (
                         <span className="bg-yellow-400 text-black text-[8px] font-mono font-black px-1.5 py-0.5 rounded-xs tracking-wider leading-none uppercase animate-pulse shadow-xs border border-yellow-600">
                             เรียกพนักงาน
                         </span>
                     )}
                     {hasCallBill && (
                         <span className="bg-[#FFAA00] text-black text-[8px] font-mono font-bold px-1.5 py-0.5 rounded-xs tracking-wider leading-none uppercase animate-pulse">BILL</span>
                     )}
                     {hasSlip && (
                         <span className="bg-emerald-600 text-white text-[8px] font-mono font-bold px-1.5 py-0.5 rounded-xs tracking-wider leading-none uppercase">SLIP</span>
                     )}
                 </div>
                <span className={`w-2 h-2 rounded-full border border-black/10 ${ledColor}`} />
            </div>
            
            {/* Center: table name, then its status centered under it */}
            <div className="flex flex-col items-center gap-1 my-2 select-none">
                <span className="font-mono font-bold text-2xl tracking-tight leading-none">{table.table_name}</span>
                <span className={`text-[11px] font-bold leading-[1.5] text-center whitespace-nowrap ${statusToneClass}`}>
                    {statusText}
                </span>
            </div>

            {/* Bottom: label | value rows divided by 1px rules (one fact per row, nothing repeated) */}
            {detailRows.length > 0 && (
            <dl className="w-full border-t border-current/15 text-[10px] leading-[1.5] select-none">
                {detailRows.map(([label, value]) => (
                    <div key={label} className="grid grid-cols-[auto_1fr] gap-2 py-1 border-b border-current/10 last:border-b-0">
                        <dt className="opacity-70 whitespace-nowrap">{label}</dt>
                        <dd className="font-mono font-bold text-right whitespace-nowrap truncate">{value}</dd>
                    </div>
                ))}
            </dl>
            )}
        </button>
    );
});
