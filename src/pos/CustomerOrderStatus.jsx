/* Hallmark · component: CustomerOrderStatus · genre: modern-minimal · theme: Atelier (Dieter Rams + Thai Modern OKLCH)
 * states: default · hover · focus · active · loading · error · success
 * contrast: pass (APCA / WCAG compliant)
 * Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5
 */

import React, { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate, useSearchParams, Link } from 'react-router-dom';
import { supabase } from '../lib/supabaseClient';
import { 
    Clock, CheckCircle, Receipt, ArrowLeft, Smartphone, 
    Edit, Check, X, Gamepad2, Crown, ArrowRight, Plus, Sparkles
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { Toaster, toast } from 'sonner';
import { getShortBookingId } from '../utils/printerHelper';
import { sendPOSBroadcast, prewarmPOSBroadcastChannel } from '../utils/realtimeNotifier';
import { isValidUuid } from '../utils/urlHelper';
import { resolveTableIdentifier } from '../utils/tableResolver';
import CustomerBillScreen from './CustomerBillScreen';
import { billClosedAt, billStage, clearPaidBill, isBookingActiveAndFresh, isPaidBillVisible, readPaidBill, savePaidBill } from './billPageState';
import { useTableStrings } from './customerOrderStrings';

export default function CustomerOrderStatus() {
    const { tableId } = useParams();
    const { lang, tt, loc } = useTableStrings();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();

    // UI States
    const [showPaxModal, setShowPaxModal] = useState(false);
    const [editPaxInput, setEditPaxInput] = useState('1');
    const [loading, setLoading] = useState(true);
    const [requestingBill, setRequestingBill] = useState(false);
    const [booking, setBooking] = useState(null);
    const [orderItems, setOrderItems] = useState([]);
    const [paymentQrUrl, setPaymentQrUrl] = useState(null);
    const [googleReviewUrl, setGoogleReviewUrl] = useState('https://g.page/r/CXmnpQhwM5MYEBM/review');
    const [resolvedTableInfo, setResolvedTableInfo] = useState(null);
    const [showOrderSuccessBanner, setShowOrderSuccessBanner] = useState(false);

    // The bill page takes over once the guest asks for the bill. Right after sending an order the
    // order page comes first, even if an earlier request is still marked on the bill.
    const [askedBillId, setAskedBillId] = useState(null);
    const [showOrder, setShowOrder] = useState(searchParams.get('ordered') === '1');

    const activeBookingIdRef = useRef(null);
    const isFetchingRef = useRef(false);
    const pendingFetchRef = useRef(false);
    const fetchDebounceRef = useRef(null);

    const scheduleFetchActiveOrder = () => {
        if (fetchDebounceRef.current) clearTimeout(fetchDebounceRef.current);
        fetchDebounceRef.current = setTimeout(() => {
            fetchActiveOrder(true);
        }, 250);
    };

    useEffect(() => {
        if (searchParams.get('ordered') === '1') {
            setShowOrderSuccessBanner(true);
        }
    }, [searchParams]);

    useEffect(() => {
        let channelSub = null;
        let settingsSub = null;
        let isMounted = true;

        prewarmPOSBroadcastChannel();

        const initStatus = async () => {
            if (tableId) {
                localStorage.setItem('active_customer_table_id', tableId);
            }
            const numericId = await fetchActiveOrder();

            if (!isMounted) return;

            if (numericId) {
                // Setup realtime subscription with resolved numeric ID (listen to all changes)
                channelSub = supabase.channel(`customer-order-status-${numericId}`)
                    .on('postgres_changes', { 
                        event: '*', 
                        schema: 'public', 
                        table: 'bookings',
                        filter: `table_id=eq.${numericId}` 
                    }, () => {
                        if (isMounted) scheduleFetchActiveOrder();
                    })
                    .on('postgres_changes', {
                        event: '*',
                        schema: 'public',
                        table: 'order_items'
                    }, (payload) => {
                        if (!isMounted) return;
                        const itemBookingId = payload?.new?.booking_id || payload?.old?.booking_id;
                        // Only refetch if the order_item belongs to this table's active booking (or if DELETE has no booking_id)
                        if (itemBookingId && activeBookingIdRef.current && String(itemBookingId) !== String(activeBookingIdRef.current)) {
                            return;
                        }
                        scheduleFetchActiveOrder();
                    })
                    .on('postgres_changes', {
                        event: '*',
                        schema: 'public',
                        table: 'tables_layout',
                        filter: `id=eq.${numericId}`
                    }, (payload) => {
                        if (isMounted) {
                            if (payload.eventType === 'DELETE') {
                                setResolvedTableInfo(null);
                                setBooking(null);
                                activeBookingIdRef.current = null;
                            } else if (payload.new) {
                                setResolvedTableInfo(payload.new);
                                localStorage.setItem('active_customer_table_name', payload.new.table_name || `Table ${payload.new.id}`);
                            }
                        }
                    })
                    .subscribe((status, err) => {
                        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || err) {
                            console.warn(`[Realtime Status] Channel status: ${status}`, err || '');
                        }
                    });

                // App settings realtime listener
                settingsSub = supabase.channel(`customer-status-settings-${numericId}`)
                    .on('postgres_changes', {
                        event: '*',
                        schema: 'public',
                        table: 'app_settings'
                    }, () => {
                        if (isMounted) fetchSettings();
                    })
                    .subscribe();
            }
        };

        initStatus();

        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible' && isMounted) {
                prewarmPOSBroadcastChannel();
                scheduleFetchActiveOrder();
                fetchSettings();
            }
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        window.addEventListener('focus', handleVisibilityChange);

        return () => {
            isMounted = false;
            if (fetchDebounceRef.current) clearTimeout(fetchDebounceRef.current);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            window.removeEventListener('focus', handleVisibilityChange);
            if (channelSub) supabase.removeChannel(channelSub);
            if (settingsSub) supabase.removeChannel(settingsSub);
        };
    }, [tableId]);

    const fetchSettings = async () => {
        try {
            const { data: settingsData } = await supabase
                .from('app_settings')
                .select('key, value')
                .in('key', ['payment_qr_url', 'google_review_url']);

            if (settingsData && settingsData.length > 0) {
                const qrSetting = settingsData.find(s => s.key === 'payment_qr_url');
                if (qrSetting?.value) setPaymentQrUrl(qrSetting.value);

                const reviewSetting = settingsData.find(s => s.key === 'google_review_url');
                if (reviewSetting?.value) setGoogleReviewUrl(reviewSetting.value);
            }
        } catch (e) {
            console.warn('Failed to fetch settings:', e);
        }
    };

    const fetchActiveOrder = async (silent = false) => {
        if (isFetchingRef.current) {
            pendingFetchRef.current = true;
            return resolvedTableInfo?.id || null;
        }
        isFetchingRef.current = true;
        if (!silent) setLoading(true);
        try {
            // Resolve table layout using smart table resolver
            const cleanParam = (tableId || '').trim();
            const resolvedTable = await resolveTableIdentifier(tableId, supabase);

            if (resolvedTable) {
                setResolvedTableInfo(resolvedTable);
                localStorage.setItem('active_customer_table_id', resolvedTable.id.toString());
                localStorage.setItem('active_customer_table_name', resolvedTable.table_name || `Table ${resolvedTable.id}`);

                if (resolvedTable.table_name && resolvedTable.table_name.toLowerCase() !== cleanParam.toLowerCase()) {
                    navigate(`/table/${encodeURIComponent(resolvedTable.table_name)}/status`, { replace: true });
                }
            }

            const numericTableId = resolvedTable?.id || (/^\d+$/.test(cleanParam) ? parseInt(cleanParam) : null);
            if (!numericTableId) {
                setBooking(null);
                activeBookingIdRef.current = null;
                setLoading(false);
                return null;
            }

            // Find active token from local storage first to query exact booking
            const rawToken = localStorage.getItem(`table_${tableId}_token`) || localStorage.getItem(`table_${numericTableId}_token`);
            const savedToken = (rawToken && rawToken !== 'null' && rawToken !== 'undefined' && isValidUuid(rawToken)) ? rawToken.trim() : null;
            
            // The bill this phone was following, even after staff closed it: thank the guest instead of
            // showing an empty page. A bill the phone has a token for comes first.
            const paidNote = readPaidBill();
            const followedId = activeBookingIdRef.current || (paidNote?.tableId === numericTableId ? paidNote.id : null);
            if (savedToken || followedId) {
                const own = supabase.from('bookings').select('*, tables_layout(*)').eq('status', 'completed');
                const { data: closedBill } = await (savedToken ? own.eq('tracking_token', savedToken) : own.eq('id', followedId))
                    .order('booking_time', { ascending: false })
                    .limit(1)
                    .maybeSingle();

                if (isPaidBillVisible(closedBill, billClosedAt(closedBill))) {
                    savePaidBill(closedBill);
                    // The next order must open a new bill, so the closed bill's token goes
                    if (tableId) localStorage.removeItem(`table_${tableId}_token`);
                    localStorage.removeItem(`table_${numericTableId}_token`);
                    const { data: closedItems } = await supabase
                        .from('order_items')
                        .select('*, menu_items(name)')
                        .eq('booking_id', closedBill.id);
                    setOrderItems(closedItems || []);
                    setBooking(closedBill);
                    activeBookingIdRef.current = closedBill.id;
                    await fetchSettings();
                    return numericTableId;
                }
            }

            let query = supabase
                .from('bookings')
                .select('*, tables_layout(*)')
                .eq('table_id', numericTableId)
                .in('status', ['pending', 'confirmed', 'seated', 'preparing', 'ready']);

            if (savedToken) {
                query = query.eq('tracking_token', savedToken);
            }

            let { data: bookingData, error: bookingError } = await query
                .order('booking_time', { ascending: false })
                .limit(1)
                .maybeSingle();

            // If query with savedToken yielded nothing, fallback to query latest active table booking
            if (!bookingData && savedToken) {
                const { data: fallbackData } = await supabase
                    .from('bookings')
                    .select('*, tables_layout(*)')
                    .eq('table_id', numericTableId)
                    .in('status', ['pending', 'confirmed', 'seated', 'preparing', 'ready'])
                    .order('booking_time', { ascending: false })
                    .limit(1)
                    .maybeSingle();
                bookingData = fallbackData;
            }

            if (bookingError || !bookingData || !isBookingActiveAndFresh(bookingData)) {
                setBooking(null);
                activeBookingIdRef.current = null;
                setOrderItems([]);
                // Clear stale tracking tokens
                if (tableId) localStorage.removeItem(`table_${tableId}_token`);
                if (numericTableId) localStorage.removeItem(`table_${numericTableId}_token`);
                setLoading(false);
                return numericTableId;
            }
            setBooking(bookingData);
            activeBookingIdRef.current = bookingData.id;
            clearPaidBill();
            // Staff opening the table removes the tag; keep the bill page once the request was seen
            if (bookingData.staff_remark?.includes('[CALL_BILL]')) setAskedBillId(bookingData.id);

            // Fetch order items for this booking
            const { data: itemsData } = await supabase
                .from('order_items')
                .select('*, menu_items(name)')
                .eq('booking_id', bookingData.id);

            setOrderItems(itemsData || []);

            // Fetch payment QR Code & app settings
            await fetchSettings();

            return numericTableId;

        } catch (err) {
            console.error('Error fetching order status:', err);
            return null;
        } finally {
            isFetchingRef.current = false;
            if (!silent) setLoading(false);
            if (pendingFetchRef.current) {
                pendingFetchRef.current = false;
                scheduleFetchActiveOrder();
            }
        }
    };

    const handleRequestBill = async () => {
        if (!booking || requestingBill) return;
        setRequestingBill(true);
        try {
            const currentRemark = booking.staff_remark || '';
            const baseRemark = currentRemark.replace(/\[CALL_BILL\]/g, '').trim();
            const newRemark = `[CALL_BILL] ${baseRemark}`.trim();

            if (currentRemark.includes('[CALL_BILL]')) {
                await supabase
                    .from('bookings')
                    .update({ staff_remark: baseRemark })
                    .eq('id', booking.id);
            }

            const { error } = await supabase
                .from('bookings')
                .update({ staff_remark: newRemark })
                .eq('id', booking.id);

            if (error) throw error;

            // Instant Realtime Broadcast to POS (< 50ms) with timeout protection
            const tableDisplayName = resolvedTableInfo?.table_name || booking.tables_layout?.table_name || `โต๊ะ #${booking.table_id || tableId}`;
            await Promise.race([
                sendPOSBroadcast('call_bill', {
                    table_id: booking.table_id || resolvedTableInfo?.id,
                    table_name: tableDisplayName,
                    booking_id: booking.id
                }),
                new Promise((resolve) => setTimeout(resolve, 1500))
            ]);

            // The bill page itself says staff are coming; only a repeated call needs its own answer
            if (askedBillId === booking.id) toast.success(tt('toastBillRequested'));
            setAskedBillId(booking.id);
            setShowOrder(false);
            setSearchParams({}, { replace: true }); // drop ?ordered=1, so a reload comes back to the bill page
            fetchActiveOrder(true);
        } catch (err) {
            console.error('Request bill failed:', err);
            toast.error(tt('toastFailed', { error: err.message }));
        } finally {
            setRequestingBill(false);
        }
    };

    if (loading) {
        const isNumeric = /^\d+$/.test((tableId || '').trim());
        const cachedName = localStorage.getItem('active_customer_table_name');
        const displayLoadingName = resolvedTableInfo?.table_name || (!isNumeric ? tableId : (cachedName && localStorage.getItem('active_customer_table_id') === tableId ? cachedName : null));

        return (
            <div className="min-h-screen bg-[var(--color-paper)] text-[var(--color-ink)] flex flex-col items-center justify-center font-[var(--font-body)]">
                <div className="w-10 h-10 border-2 border-[var(--color-accent)] border-t-transparent rounded-full animate-spin mb-4" />
                <p className="text-[var(--color-neutral)] text-xs font-mono font-bold tracking-widest uppercase">
                    {displayLoadingName ? tt('stLoadingTable', { table: displayLoadingName }) : tt('stLoading')}
                </p>
            </div>
        );
    }

    if (!booking) {
        return (
            <div className="min-h-screen bg-[var(--color-paper)] text-[var(--color-ink)] flex flex-col items-center justify-center font-[var(--font-body)] p-6 text-center">
                <div className="w-16 h-16 bg-[var(--color-paper-2)] border border-[var(--color-rule)] rounded-full flex items-center justify-center text-[var(--color-neutral)] mb-4">
                    <Clock size={28} />
                </div>
                <h3 className="font-bold text-base mb-2">{tt('stNoSessionTitle')}</h3>
                <p className="text-[var(--color-neutral)] text-xs max-w-xs leading-relaxed mb-6">
                    {tt('stNoSessionBody')}
                </p>
                <button 
                    onClick={() => navigate(`/table/${encodeURIComponent(resolvedTableInfo?.table_name || tableId)}`)} 
                    className="bg-[var(--color-ink)] hover:bg-[var(--color-ink)]/90 text-[var(--color-paper)] px-6 py-2.5 rounded-sm font-mono font-bold text-xs uppercase tracking-wider active:scale-95 transition-all cursor-pointer shadow-sm"
                >
                    {tt('stGoToMenu')}
                </button>
            </div>
        );
    }

    const stage = billStage(booking, { askedHere: askedBillId === booking.id, showOrder });
    if (stage !== 'order') {
        const tableName = resolvedTableInfo?.table_name || booking.tables_layout?.table_name || tableId;
        return (
            <CustomerBillScreen
                key={booking.id}
                stage={stage}
                booking={booking}
                items={orderItems}
                tableName={tableName}
                closedAt={billClosedAt(booking)}
                reviewUrl={googleReviewUrl}
                requesting={requestingBill}
                onCallAgain={handleRequestBill}
                onOrderMore={() => navigate(`/table/${encodeURIComponent(tableName)}`)}
                tt={tt}
                loc={loc}
                lang={lang}
            />
        );
    }

    const isWaitingStaffApproval = booking.status === 'pending';

    const steps = isWaitingStaffApproval ? [
        { key: 'sent', label: tt('stepSentLabel'), desc: tt('stStepSentPosDesc'), time: booking.booking_time },
        { key: 'waiting_approval', label: tt('stStepApprovalLabel'), desc: tt('stStepApprovalDesc'), time: null },
        { key: 'seated', label: tt('stepPreparingLabel'), desc: tt('stStepPreparingDesc'), time: null },
    ] : [
        { key: 'sent', label: tt('stepSentLabel'), desc: tt('stStepSentKitchenDesc'), time: booking.booking_time },
        { key: 'seated', label: tt('stepPreparingLabel'), desc: tt('stStepPreparingDesc'), time: booking.booking_time },
    ];

    const activeStep = isWaitingStaffApproval ? 1 : (booking.status === 'pending' ? 0 : 1);
    const dynamicTotal = orderItems.reduce((sum, item) => sum + (Number(item.price_at_time) * Number(item.quantity)), 0);
    const depositPaid = booking?.deposit_amount ? Math.ceil(parseFloat(booking.deposit_amount)) : 0;
    const remainingBalance = Math.max(0, dynamicTotal - depositPaid);

    return (
        <div className="min-h-screen w-full bg-[var(--color-paper)] text-[var(--color-ink)] font-[var(--font-body)] flex flex-col pb-12 select-none">
            {/* Brutalist Header */}
            <header className="sticky top-0 bg-[var(--color-paper)]/95 backdrop-blur-md border-b border-[var(--color-rule)] z-40">
                <div className="max-w-2xl mx-auto flex items-center justify-between p-3.5">
                    <div className="flex items-center gap-3">
                        <button 
                            onClick={() => navigate(`/table/${encodeURIComponent(resolvedTableInfo?.table_name || tableId)}`)}
                            className="p-1.5 bg-[var(--color-paper-2)] border border-[var(--color-rule)] hover:bg-[var(--color-rule)] rounded-sm text-[var(--color-neutral)] hover:text-[var(--color-ink)] transition-colors cursor-pointer"
                        >
                            <ArrowLeft size={16} />
                        </button>
                        <div>
                            <h1 className="font-bold text-sm text-[var(--color-ink)] flex items-center gap-2">
                                <span>{tt('stTitle', { table: resolvedTableInfo?.table_name || booking.tables_layout?.table_name || tableId })}</span>
                                {booking.booking_time && (() => {
                                    const startMins = Math.max(0, Math.floor((Date.now() - new Date(booking.booking_time).getTime()) / 60000));
                                    const formatted = startMins < 60 ? `${startMins}m` : `${Math.floor(startMins / 60)}h${startMins % 60}m`;
                                    return (
                                        <span className="bg-[var(--color-paper-2)] border border-[var(--color-rule)] text-[var(--color-ink)] px-2 py-0.2 rounded-sm font-mono text-[9px] font-bold uppercase tracking-wider">
                                            {tt('stElapsed', { time: formatted })}
                                        </span>
                                    );
                                })()}
                            </h1>
                            <p className="text-[9px] text-[var(--color-neutral)] uppercase tracking-widest font-mono font-bold mt-0.5">
                                {tt('stQueueLine', { queue: getShortBookingId(booking), status: isWaitingStaffApproval ? tt('stStatus_waiting') : tt(`stStatus_${booking.status}`) })}
                            </p>
                        </div>
                    </div>

                    <button
                        onClick={() => {
                            setEditPaxInput(String(booking.pax || 1));
                            setShowPaxModal(true);
                        }}
                        className="bg-[var(--color-paper)] border border-[var(--color-rule)] hover:border-[var(--color-ink)] text-[var(--color-ink)] px-2.5 py-1 rounded-sm text-xs font-mono font-bold flex items-center gap-1 transition-all cursor-pointer active:scale-95 shadow-sm uppercase"
                    >
                        <span>{tt('paxCount', { n: booking.pax || 1 })}</span>
                        <Edit size={10} className="text-[var(--color-accent)]" />
                    </button>
                </div>
            </header>

            <div className="max-w-2xl mx-auto w-full p-4 space-y-4">
                {/* Post-Order Success Banner (Dieter Rams + Thai Modern OKLCH) */}
                {showOrderSuccessBanner && (
                    <div className="bg-[var(--color-paper-2)] border border-[var(--color-rule)] text-[var(--color-ink)] rounded-sm p-3.5 flex items-center justify-between gap-3 shadow-xs">
                        <div className="flex items-center gap-2.5">
                            <div className="w-7 h-7 rounded-sm bg-[var(--color-accent-2)] text-[var(--color-paper)] flex items-center justify-center font-mono font-bold text-xs shrink-0">
                                ✓
                            </div>
                            <div>
                                <h4 className="font-bold text-xs">
                                    {isWaitingStaffApproval ? tt('stHeroSentPos') : tt('stHeroSentKitchen')}
                                </h4>
                                <p className="text-[10px] text-[var(--color-neutral)] font-mono mt-0.5">
                                    {isWaitingStaffApproval ? tt('stHeroWaitBody') : tt('stHeroPrepBody')}
                                </p>
                            </div>
                        </div>
                        <button 
                            onClick={() => setShowOrderSuccessBanner(false)}
                            className="text-[var(--color-neutral)] hover:text-[var(--color-ink)] p-1 cursor-pointer"
                        >
                            <X size={14} />
                        </button>
                    </div>
                )}

                {/* Order More Action Banner */}
                <button
                    onClick={() => navigate(`/table/${encodeURIComponent(resolvedTableInfo?.table_name || tableId)}`)}
                    className="w-full bg-[var(--color-ink)] hover:bg-[var(--color-ink)]/90 text-[var(--color-paper)] py-3 px-4 rounded-sm font-mono font-bold text-xs uppercase tracking-wider transition-all flex items-center justify-center gap-2 shadow-sm cursor-pointer active:scale-98"
                >
                    <Plus size={14} />
                    <span>{tt('stOrderMore')}</span>
                </button>

                {/* Progress Status Card (LED Dial Style) */}
                <section className="bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-sm p-4 shadow-sm">
                    <h3 className="text-[9px] text-[var(--color-neutral)] font-mono font-bold uppercase tracking-widest mb-4">
                        {tt('stProgress')}
                    </h3>
                    <div className="relative pl-6 space-y-5 before:absolute before:left-2 before:top-2 before:bottom-2 before:w-[1px] before:bg-[var(--color-rule)]">
                        {steps.map((step, idx) => {
                            const isDone = idx <= activeStep;
                            const isCurrent = idx === activeStep;
                            return (
                                <div key={step.key} className="relative">
                                    <div className="absolute -left-6 top-0.5 w-4 h-4 rounded-full bg-[var(--color-paper)] border border-[var(--color-rule)] flex items-center justify-center">
                                        {isCurrent ? (
                                            <span className="w-2 h-2 rounded-full bg-[var(--color-accent)] animate-pulse" />
                                        ) : isDone ? (
                                            <span className="w-2 h-2 rounded-full bg-[var(--color-accent-2)]" />
                                        ) : (
                                            <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-rule)]" />
                                        )}
                                    </div>

                                    <div className="pl-1">
                                        <div className="flex items-center gap-2">
                                            <span className={`text-xs font-bold ${isDone ? 'text-[var(--color-ink)]' : 'text-[var(--color-neutral)]'}`}>
                                                {step.label}
                                            </span>
                                            {isCurrent && (
                                                <span className="bg-[var(--color-accent)]/10 text-[var(--color-accent)] text-[8px] font-mono font-bold uppercase px-1.5 py-0.2 rounded-sm">
                                                    {tt('stPreparing')}
                                                </span>
                                            )}
                                        </div>
                                        <p className="text-[10px] text-[var(--color-neutral)] mt-0.5">{step.desc}</p>
                                        {step.time && isDone && (
                                            <span className="text-[9px] text-[var(--color-neutral)] font-mono mt-1 block">
                                                {new Date(step.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                            </span>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </section>

                {/* In-Store Interactive Arcade Playground */}
                <section className="bg-[var(--color-paper-2)] border border-[var(--color-rule)] rounded-sm p-4 shadow-sm relative overflow-hidden">
                    <div className="flex items-start justify-between gap-3 mb-2.5">
                        <div className="flex items-center gap-2.5">
                            <div className="w-8 h-8 rounded-sm bg-[var(--color-ink)] text-[var(--color-paper)] border border-[var(--color-ink)] flex items-center justify-center font-mono font-black text-xs">
                                P2E
                            </div>
                            <div>
                                <h3 className="font-mono font-bold text-xs uppercase tracking-wider text-[var(--color-ink)]">
                                    {tt('stArcadeTitle')}
                                </h3>
                                <p className="text-[9px] text-[var(--color-neutral)] font-mono uppercase tracking-widest mt-0.5">
                                    {tt('stArcadeSub')}
                                </p>
                            </div>
                        </div>
                        <span className="bg-[var(--color-accent)]/10 text-[var(--color-accent)] text-[9px] font-mono font-bold px-2 py-0.5 rounded-sm uppercase tracking-wider">
                            P2E REWARDS
                        </span>
                    </div>

                    <p className="text-xs text-[var(--color-ink)] leading-relaxed mb-3.5">
                        {tt('stArcadeBodyPre')} <strong>Flappy Cat / TaiPla</strong> {tt('stArcadeBodyMid')} <strong>xhaus</strong> {tt('stArcadeBodyPost')}
                    </p>

                    <button
                        onClick={() => navigate(`/arcade?tableId=${encodeURIComponent(resolvedTableInfo?.table_name || tableId)}`)}
                        className="w-full bg-[var(--color-accent)] hover:bg-[var(--color-accent)]/90 text-[var(--color-paper)] py-2.5 px-4 rounded-sm font-mono text-xs font-bold uppercase tracking-wider transition-all shadow-sm active:scale-97 cursor-pointer flex items-center justify-center gap-2"
                    >
                        <span>{tt('stArcadeCta')}</span>
                        <ArrowRight size={14} />
                    </button>
                </section>

                {/* Order Items Ledger */}
                <section className="bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-sm p-4 shadow-sm">
                    <h3 className="text-[9px] text-[var(--color-neutral)] font-mono font-bold uppercase tracking-widest mb-3.5">
                        {tt('stItemsSummary')}
                    </h3>
                    
                    <div className="space-y-3">
                        {orderItems.map((item, idx) => (
                            <div key={idx} className="flex justify-between items-start text-xs pb-2.5 border-b border-[var(--color-rule)]/60 last:border-b-0 last:pb-0">
                                <div className="flex gap-2">
                                    <span className="font-bold font-mono text-[var(--color-accent)]">{item.quantity}x</span>
                                    <div>
                                        <span className="font-bold text-[var(--color-ink)] block leading-tight">
                                            {item.custom_name || (item.menu_items && loc(item.menu_items)) || item.name || tt('stItemFallback')}
                                        </span>
                                        {item.selected_options && (
                                            <div className="text-[9px] text-[var(--color-neutral)] mt-0.5 font-mono space-y-0.5">
                                                {Array.isArray(item.selected_options) ? (
                                                    item.selected_options.map((opt, i) => (
                                                        <div key={i}>▶ {typeof opt === 'object' ? opt.name : opt}</div>
                                                    ))
                                                ) : null}
                                            </div>
                                        )}
                                    </div>
                                </div>
                                <span className="font-mono font-bold text-[var(--color-ink)]">
                                    ฿{(item.price_at_time * item.quantity).toLocaleString()}
                                </span>
                            </div>
                        ))}
                        
                        {orderItems.length === 0 && (
                            <div className="text-center py-4 text-[var(--color-neutral)] font-mono text-[9px] font-bold uppercase">
                                {tt('stItemsLoading')}
                            </div>
                        )}

                        <div className="border-t border-[var(--color-rule)] pt-3 mt-2 space-y-1.5">
                            <div className="flex justify-between items-baseline">
                                <span className="text-[10px] text-[var(--color-neutral)] font-mono font-bold uppercase tracking-wider">{tt('stTotal')}</span>
                                <span className="text-sm font-bold text-[var(--color-ink)] font-mono">฿{dynamicTotal.toLocaleString()}.-</span>
                            </div>
                            
                            {depositPaid > 0 && (
                                <div className="flex justify-between items-baseline text-emerald-600">
                                    <span className="text-[10px] font-mono font-bold uppercase tracking-wider">{tt('stDeposit')}</span>
                                    <span className="text-sm font-bold font-mono">-฿{depositPaid.toLocaleString()}.-</span>
                                </div>
                            )}

                            <div className="flex justify-between items-baseline pt-2 border-t border-[var(--color-rule)]">
                                <span className="text-[10px] text-[var(--color-ink)] font-mono font-bold uppercase tracking-wider">{tt('stRemaining')}</span>
                                <span className="text-xl font-black text-[var(--color-ink)] font-mono">฿{remainingBalance.toLocaleString()}.-</span>
                            </div>
                        </div>

                        {/* Order More Items CTA - Dieter Rams & Thai Modern stark tabular layout */}
                        <div className="pt-3.5 border-t border-[var(--color-rule)]">
                            <button
                                type="button"
                                onClick={() => navigate(`/table/${encodeURIComponent(resolvedTableInfo?.table_name || tableId)}`)}
                                className="w-full bg-[var(--color-paper-2)] hover:bg-[var(--color-rule)] border border-[var(--color-rule)] hover:border-[var(--color-ink)] text-[var(--color-ink)] py-2.5 px-3 rounded-xs font-mono font-bold text-xs uppercase tracking-wider transition-all shadow-xs active:scale-[0.99] flex items-center justify-center gap-2 cursor-pointer"
                            >
                                <Plus size={14} className="text-[var(--color-accent)] shrink-0" />
                                <span>{tt('stOrderMoreLong')}</span>
                            </button>
                        </div>
                    </div>
                </section>

                {/* Checkout & Bill Request Card */}
                <section className="bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-sm p-4 shadow-sm">
                    <h3 className="text-[9px] text-[var(--color-neutral)] font-mono font-bold uppercase tracking-widest mb-3">
                        {tt('stCheckoutTitle')}
                    </h3>
                    
                    {!booking.staff_remark?.includes('[CALL_BILL]') ? (
                        <div className="w-full text-center space-y-3 py-1">
                            <Smartphone size={24} className="text-[var(--color-neutral)] mx-auto animate-pulse" />
                            <div>
                                <h4 className="font-bold text-xs text-[var(--color-ink)]">{tt('billQuestion')}</h4>
                                <p className="text-[10px] text-[var(--color-neutral)] mt-0.5 leading-relaxed">
                                    {tt('stBillHint')}
                                </p>
                            </div>
                            <button
                                onClick={handleRequestBill}
                                disabled={requestingBill}
                                className="w-full bg-[var(--color-ink)] hover:bg-[var(--color-ink)]/90 text-[var(--color-paper)] py-3 rounded-sm font-mono font-bold text-xs uppercase tracking-wider transition-all flex items-center justify-center gap-1.5 shadow-sm cursor-pointer active:scale-98"
                            >
                                <Receipt size={13} />
                                <span>{requestingBill ? tt('processing') : tt('requestBill')}</span>
                            </button>
                        </div>
                    ) : (
                        <div className="w-full space-y-3">
                            <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-sm py-2 px-3 flex items-center gap-2 font-mono font-bold text-[10px] uppercase tracking-wider justify-center">
                                <CheckCircle size={13} />
                                <span>{tt('stBillRequestedShort')}</span>
                            </div>

                            <div className="w-full text-center py-5 bg-[var(--color-paper-2)] border border-[var(--color-rule)] rounded-sm flex flex-col items-center gap-2">
                                <Smartphone size={28} className="text-[var(--color-accent)] animate-bounce" />
                                <div>
                                    <h4 className="font-bold text-xs text-[var(--color-ink)]">{tt('stPayStaff')}</h4>
                                    <p className="text-[10px] text-[var(--color-neutral)] max-w-xs leading-relaxed mx-auto mt-0.5">
                                        {tt('stBillOnTheWay')}
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={handleRequestBill}
                                    disabled={requestingBill}
                                    className="mt-2 bg-[var(--color-paper)] border border-[var(--color-rule)] hover:border-[var(--color-ink)] text-[var(--color-ink)] px-3.5 py-1.5 rounded-sm font-mono font-bold text-[10px] uppercase tracking-wider transition-all cursor-pointer active:scale-95"
                                >
                                    {requestingBill ? tt('signalSending') : tt('stBillAgain')}
                                </button>
                            </div>
                        </div>
                    )}
                </section>
            </div>

            {/* Edit Pax Modal */}
            {showPaxModal && (
                <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
                    <div className="bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-sm w-full max-w-sm overflow-hidden shadow-2xl font-[var(--font-body)] text-[var(--color-ink)]">
                        <div className="p-3.5 border-b border-[var(--color-rule)] flex items-center justify-between">
                            <div>
                                <h3 className="font-bold text-sm">{tt('stPaxTitle')}</h3>
                                <p className="text-xs text-[var(--color-neutral)] mt-0.5">{tt('tableName', { table: resolvedTableInfo?.table_name || booking.tables_layout?.table_name || tableId })}</p>
                            </div>
                            <button onClick={() => setShowPaxModal(false)} className="p-1 hover:bg-[var(--color-paper-2)] rounded-sm text-[var(--color-neutral)]">
                                <X size={15} />
                            </button>
                        </div>
                        
                        <div className="p-5 flex flex-col items-center gap-3 text-center">
                            <div className="text-xs font-bold text-[var(--color-ink)]">
                                {tt('stPaxQuestion')}
                            </div>

                            {/* Stepper */}
                            <div className="flex items-center gap-3 my-2">
                                <button 
                                    onClick={() => setEditPaxInput(prev => String(Math.max(1, (parseInt(prev) || 1) - 1)))}
                                    className="w-10 h-10 rounded-sm bg-[var(--color-paper-2)] border border-[var(--color-rule)] hover:border-[var(--color-ink)] text-xl font-bold flex items-center justify-center active:scale-95 transition-all cursor-pointer"
                                >
                                    -
                                </button>
                                <input 
                                    type="number"
                                    min="1"
                                    max="99"
                                    value={editPaxInput}
                                    onChange={(e) => setEditPaxInput(e.target.value)}
                                    className="w-20 h-10 bg-[var(--color-paper)] border-2 border-[var(--color-ink)] rounded-sm text-center text-xl font-mono font-black text-[var(--color-ink)] focus:outline-none"
                                />
                                <button 
                                    onClick={() => setEditPaxInput(prev => String((parseInt(prev) || 1) + 1))}
                                    className="w-10 h-10 rounded-sm bg-[var(--color-paper-2)] border border-[var(--color-rule)] hover:border-[var(--color-ink)] text-xl font-bold flex items-center justify-center active:scale-95 transition-all cursor-pointer"
                                >
                                    +
                                </button>
                            </div>

                            {/* Quick Presets */}
                            <div className="grid grid-cols-5 gap-1.5 w-full mt-1">
                                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(num => (
                                    <button
                                        key={num}
                                        onClick={() => setEditPaxInput(String(num))}
                                        className={`py-1.5 rounded-sm font-mono font-bold text-xs transition-all cursor-pointer ${
                                            parseInt(editPaxInput) === num 
                                                ? 'bg-[var(--color-ink)] text-[var(--color-paper)] border border-[var(--color-ink)]' 
                                                : 'bg-[var(--color-paper-2)] border border-[var(--color-rule)] text-[var(--color-ink)]'
                                        }`}
                                    >
                                        {num}
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div className="p-3 border-t border-[var(--color-rule)] bg-[var(--color-paper-2)]">
                            <button
                                onClick={async () => {
                                    const num = parseInt(editPaxInput);
                                    if (!num || num <= 0) {
                                        toast.error(tt('stPaxInvalid'));
                                        return;
                                    }
                                    const { error } = await supabase
                                        .from('bookings')
                                        .update({ pax: num })
                                        .eq('id', booking.id);

                                    if (error) {
                                        toast.error(tt('toastFailed', { error: error.message }));
                                    } else {
                                        toast.success(tt('paxUpdated', { n: num }));
                                        fetchActiveOrder(true);
                                        setShowPaxModal(false);
                                    }
                                }}
                                className="w-full bg-[var(--color-ink)] hover:bg-[var(--color-ink)]/90 text-[var(--color-paper)] py-2.5 rounded-sm font-mono text-xs font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1.5"
                            >
                                <Check size={14} />
                                <span>{tt('stPaxSave')}</span>
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
