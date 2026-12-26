import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { supabase, IS_POS_READONLY_PREVIEW } from '../lib/supabaseClient';
import { applyPosTextScale } from '../utils/posTextScale';

// Local-dev read-only preview (npm run dev:pos-preview): enter the POS without a PIN or an open
// shift. Writes are blocked in supabaseClient. IS_POS_READONLY_PREVIEW is always false in builds.
const PREVIEW_SHIFT = IS_POS_READONLY_PREVIEW
    ? { id: 'preview_readonly', staffName: 'PREVIEW', status: 'open', openedAt: new Date().toISOString(), openingFloat: 0, transactions: [], adjustments: [] }
    : null;
import POSLayout from './POSLayout';
import POSTableGrid, { getReservationDiffMins, formatReservationCountdown } from './POSTableGrid';
import POSMenuGrid from './POSMenuGrid';
import POSOrderPanel from './POSOrderPanel';
import { usePOSOrder } from '../hooks/usePOSOrder';
import { Toaster, toast } from 'sonner';
import POSOpenBillsGrid from './POSOpenBillsGrid';
import POSOfflineQueueDrawer from './POSOfflineQueueDrawer';
import SlipModal from '../components/shared/SlipModal';
import ViewSlipModal from '../components/shared/ViewSlipModal';

// Code-split heavy sub-panels with React.lazy to reduce memory footprint on Sunmi D2s Plus (2GB RAM)
const POSReportsPanel = React.lazy(() => import('./POSReportsPanel'));
const POSCRMPanel = React.lazy(() => import('./POSCRMPanel'));
const POSSplitPaymentModal = React.lazy(() => import('./POSSplitPaymentModal'));
const POSOnlineHub = React.lazy(() => import('./POSOnlineHub'));

import { getCurrentShift, startShift, closeShift, addShiftAdjustment, checkAndRestoreActiveShift, voidShiftTransaction, cleanUpAllShifts, syncShiftToCloud, logPosAudit, calculateShiftMetrics, getBookingPaymentBreakdown, recordShiftTransaction, fetchShiftBookings } from '../utils/shiftHelper';
import { isValidUuid } from '../utils/urlHelper';
import { isOnline, addToOfflineQueue, posCache } from '../utils/offlineHelper';
import { 
    verifyPinOffline, 
    saveOfflineStaffCredential, 
    getOfflineStaffCount, 
    syncStaffCredentialsOnline, 
    getOfflineStaffList 
} from '../utils/staffAuthHelper';
import { appendSplitRoundToRemark, getBookingSplitRounds, getSplitTotalPaid } from '../utils/splitPaymentHelper';
import POSPinPad from './POSPinPad';
import { printStaffRemovalSlips } from '../utils/staffRemovalSlips';
import { printToSunmiBuiltIn, encodeShiftClosureReportData, compileShiftReportData, initPrinterConfigSync, autoPrintQROrder, autoPrintQROrderDetailed, silentPrintSlip, getShortBookingId, printSplitQrSlip, printSplitRoundReceipt, prewarmPrintOptionMap } from '../utils/printerHelper';
import { fetchOpenTableStaffCalls, clearTableStaffCalls } from '../utils/tableStaffCalls';
import { filterLocallyUnprinted, addLocallyPrintedIds, carryOverLocallyPrinted, pruneLocalPrintTracker, isDbPrinted, claimItemsForPrint, markItemsPrinted, releasePrintClaim } from '../utils/printClaim';
import { formatMergeSourceRemark, formatMergeTargetRemark, formatMoveRemark, isTableSessionActive } from '../utils/tableTransferHelper';
import { guardReservationCheckIn } from '../utils/reservationCheckIn';
import { getBookingHoldMinutes, isHoldExpired, isAdvanceUnseatedReservation, isPayAtStoreOrder, isCallConfirmOrder, refundBookingLoyaltyIfNeeded, formatPosDateTime } from '../utils/availabilityUtils';
import { resolveDominantCrmMember } from '../utils/crmHelper';
import { resolveMenuItemId } from '../utils/menuHelper';
import { saveMemberProfile } from '../utils/memberProfileSave';
import { sendTrackingBroadcast, sendPOSBroadcast, subscribePOSBroadcast, prewarmPOSBroadcastChannel } from '../utils/realtimeNotifier';
import { 
    playOrderAlert, 
    playStaffCallAlert, 
    startStaffCallLoop,
    stopStaffCallLoop,
    playBillAlert, 
    playSlipAlert, 
    playDoorbellAlert, 
    playSynthChime, 
    playDoorbellChime, 
    unlockAudioEngine,
    checkEventDeduplication,
    getCanonicalOrderAlertKey,
    getCanonicalTableAlertKey,
    getCanonicalSlipAlertKey,
    isStaffCallActiveFor,
    playSystemAlertSound as playSystemAlertSoundUtil
} from '../utils/audioHelper';
import { useWakeLock } from '../hooks/useWakeLock';
import { needsPrintedSlip, isLinemanBooking, isStaffKeyedLinemanBooking, linemanContactName, linemanBillTitle, normalizeLinemanCode, linemanCodeKey, findLinemanDuplicate, linemanDuplicateQueryFrom, priceLinemanLine, LINEMAN_SOURCE, linemanBillsToday, LINEMAN_STATE_LABEL } from '../utils/linemanHelper';
import { Users, Lock, Key, Plus, Minus, LogIn, LogOut, Printer, X, Search, Coins, Check, ReceiptText, AlertCircle, CheckCircle2, Clock, RefreshCw } from 'lucide-react';

// Clearing a table voids its live sessions (incl. pending QR walk-ins) but never an unseated
// advance dine_in reservation booked for later on the same table.
const TABLE_CLEAR_VOID_FILTER = 'status.in.(seated,ready),and(status.in.(pending,confirmed),or(booking_type.is.null,booking_type.neq.dine_in))';

const DEFAULT_BAR_CATS = [
    '7524bb8a-4698-45c6-aa17-d8ccc296f667', // Coffee
    '912683ef-fdc3-40a3-8dd8-b09507791240', // Soft Drink
    'b441665e-2f23-4df3-a11d-63485e1690dc', // Beer
    'a2c783fc-975b-4779-b9eb-67391eeafd1f', // Alcohol
    '1983955d-5787-4351-b729-51b95761f125', // Mocktail & Cocktail
    '1407d869-4eed-489e-aeeb-ba7ef19f57bd', // Bottled
    '8a3dcc6b-9eff-42b2-83d5-1e02dd0a98cd'  // PRO Beer
];

function formatDbOrderItemToCart(oi) {
    if (!oi) return null;
    const isCustom = Boolean(oi.is_custom === true || oi.is_emergency === true || String(oi.id).startsWith('custom_'));
    
    // Normalize options to always be a safe Array
    let optionsArr = [];
    if (Array.isArray(oi.selected_options)) {
        optionsArr = oi.selected_options;
    } else if (oi.selected_options && typeof oi.selected_options === 'object') {
        optionsArr = Object.entries(oi.selected_options).map(([k, v]) => (typeof v === 'object' && v !== null ? v : { name: `${k}: ${v}` }));
    }

    const customNameInOpts = optionsArr.find(o => o?.custom_item_name)?.custom_item_name;
    const resolvedName = oi.custom_name 
        || oi.menu_items?.name 
        || customNameInOpts
        || oi.name 
        || (isCustom ? 'เมนูเพิ่มเติม' : 'Item');
    
    const catId = oi.menu_items?.category_id || oi.category_id || '';
    let resolvedDest = 'kitchen';
    if (DEFAULT_BAR_CATS.includes(catId)) {
        resolvedDest = 'bar';
    } else if (oi.destination === 'bar' || oi.destination === 'drinks') {
        resolvedDest = 'bar';
    } else if (oi.destination === 'other') {
        resolvedDest = 'other';
    } else if (optionsArr.some(o => {
        const oStr = typeof o === 'object' && o !== null ? (o.name || o.destination || '') : String(o || '');
        return oStr.includes('(บาร์)') || oStr.includes('เครื่องดื่ม') || o?.destination === 'bar';
    })) {
        resolvedDest = 'bar';
    }

    const rawId = oi.id || `item_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const cleanDbId = typeof rawId === 'string' && rawId.startsWith('db_') ? rawId.replace(/^db_/, '') : rawId;

    return {
        id: String(rawId).startsWith('db_') ? rawId : `db_${rawId}`,
        menu_item_id: oi.menu_item_id,
        name: resolvedName,
        custom_name: isCustom ? (oi.custom_name || resolvedName) : null,
        price: parseFloat(oi.price_at_time ?? oi.price) || 0,
        quantity: oi.quantity || 1,
        db_id: cleanDbId,
        selected_options: optionsArr,
        category_id: oi.menu_items?.category_id || oi.category_id || '',
        category_name: oi.menu_items?.menu_categories?.name || oi.category_name || (resolvedDest === 'bar' ? 'เครื่องดื่ม' : 'อาหาร'),
        destination: resolvedDest,
        is_custom: isCustom,
        is_emergency: isCustom,
        is_drink_stamp_eligible: typeof oi.menu_items?.is_drink_stamp_eligible === 'boolean' 
            ? oi.menu_items.is_drink_stamp_eligible 
            : (typeof oi.is_drink_stamp_eligible === 'boolean' 
                ? oi.is_drink_stamp_eligible 
                : (typeof oi.menu_items?.menu_categories?.is_drink_stamp_eligible === 'boolean' 
                    ? oi.menu_items.menu_categories.is_drink_stamp_eligible 
                    : (typeof oi.menu_categories?.is_drink_stamp_eligible === 'boolean' 
                        ? oi.menu_categories.is_drink_stamp_eligible 
                        : false)))
    };
}

export default function POSDashboard() {
    const { request: requestWakeLock, release: releaseWakeLock } = useWakeLock();
    
    // Maintain active screen wake lock during POS operations
    useEffect(() => {
        requestWakeLock();
        return () => {
            if (releaseWakeLock) releaseWakeLock();
        };
    }, [requestWakeLock, releaseWakeLock]);

    const [view, setView] = useState('tables'); // 'tables' or 'menu'
    const [selectedTable, setSelectedTable] = useState(null);
    const [activeBooking, setActiveBooking] = useState(null);
    const activeBookingRef = useRef(activeBooking);
    activeBookingRef.current = activeBooking;
    const tableSelectRequestIdRef = useRef(0);
    const handleSelectTableRef = useRef(null);
    const splitSubmittingRef = useRef(false);
    const [splitNetTotal, setSplitNetTotal] = useState(null);
    const [splitPointsEstimate, setSplitPointsEstimate] = useState(0);
    useEffect(() => {
        activeBookingRef.current = activeBooking;
    }, [activeBooking]);

    const [currentOrder, setCurrentOrder] = useState({
        items: [],
        note: ''
    });
    const currentOrderRef = useRef(currentOrder);
    currentOrderRef.current = currentOrder;

    // Track booking IDs submitted locally by staff on POS to suppress incoming order sound alerts
    const localStaffSubmittedBookingsRef = useRef(new Map()); // bookingId -> timestamp

    const [activeStaff, setActiveStaff] = useState(() => {
        try {
            const saved = localStorage.getItem('pos_active_staff');
            return saved ? JSON.parse(saved) : null;
        } catch {
            return null;
        }
    });

    const handlePinLogin = async (staff) => {
        try {
            setSelectedStaffForLogin(staff);
            localStorage.setItem('pos_active_staff', JSON.stringify(staff));
            setActiveStaff(staff);

            const existingShift = await checkAndRestoreActiveShift();
            if (existingShift) {
                if (existingShift.staffName !== staff.display_name) {
                    const updatedShift = {
                        ...existingShift,
                        staffName: staff.display_name
                    };
                    localStorage.setItem('pos_current_shift', JSON.stringify(updatedShift));
                    setActiveShift(updatedShift);
                    syncShiftToCloud(updatedShift);
                    window.dispatchEvent(new Event('pos-shift-changed'));
                } else {
                    setActiveShift(existingShift);
                }
                setIsPinVerified(true);
                toast.success(`ยินดีต้อนรับ: ${staff.display_name} (เข้าสู่กะปัจจุบัน)`);
                setPinInput('');
            } else {
                setShowOpeningFloatModal(true);
            }
        } catch (err) {
            console.error('Error during pin login handling:', err);
            setShowOpeningFloatModal(true);
        }
    };
    const [activeSlipBooking, setActiveSlipBooking] = useState(null);
    const [activeSlipType, setActiveSlipType] = useState('billing');
    const [viewSlipImageUrl, setViewSlipImageUrl] = useState(null);
    const [refreshKey, setRefreshKey] = useState(0);
    const refreshDebounceRef = useRef(null);
    const triggerDebouncedRefresh = useCallback(() => {
        if (refreshDebounceRef.current) clearTimeout(refreshDebounceRef.current);
        refreshDebounceRef.current = setTimeout(() => {
            setRefreshKey(prev => prev + 1);
        }, 100);
    }, []);

    // Move / Merge / Split States
    const [showMoveModal, setShowMoveModal] = useState(false);
    const [showMergeModal, setShowMergeModal] = useState(false);
    const [showSplitModal, setShowSplitModal] = useState(false);
    const [splitIncludeTax, setSplitIncludeTax] = useState(() => {
        try {
            const cached = localStorage.getItem('pos_default_vat_enabled');
            if (cached !== null) return cached === 'true';
        } catch (e) {}
        return false; // not VAT-registered: never add VAT unless the setting says so
    });
    const [availableTables, setAvailableTables] = useState([]);
    const [availableMergeTables, setAvailableMergeTables] = useState([]);

    const [hasPendingOrders, setHasPendingOrders] = useState(false);
    const prevHasPendingOrdersRef = useRef(false);

    // Track unique realtime alerts to prevent audio overlap and duplicates
    const activeNotificationsRef = useRef(new Set());
    const lastPlayedSoundTimeRef = useRef(0);

    // Notification History Drawer State
    const [notificationHistory, setNotificationHistory] = useState([]);
    const [showNotifDrawer, setShowNotifDrawer] = useState(false);
    const [unreadNotifCount, setUnreadNotifCount] = useState(0);

    const pushNotifHistory = (type, title, message, tableId) => {
        const item = {
            id: Date.now() + Math.random(),
            type,
            title,
            message,
            tableId,
            time: formatPosDateTime(new Date()).compactText
        };
        setNotificationHistory(prev => [item, ...prev].slice(0, 30));
        setUnreadNotifCount(prev => prev + 1);
    };

    // Shift Management States
    const [activeShift, setActiveShift] = useState(() => getCurrentShift() || PREVIEW_SHIFT);
    const [realtimeShiftSummary, setRealtimeShiftSummary] = useState(null);
    const [showCloseShiftModal, setShowCloseShiftModal] = useState(false);
    const [openShiftForm, setOpenShiftForm] = useState({ staffName: '', openingFloat: '1000' });
    const [closeShiftForm, setCloseShiftForm] = useState({ actualCash: '' });
    // Stock closing count done today? Only a reminder: closing the cash shift is never blocked.
    const [stockClosing, setStockClosing] = useState(null);
    const [closeShiftMode, setCloseShiftMode] = useState('handover'); // 'handover' or 'end_of_day'
    const [openTablesInShift, setOpenTablesInShift] = useState([]);
    const [showForceVoidConfirm, setShowForceVoidConfirm] = useState(false);
    const [isForceVoiding, setIsForceVoiding] = useState(false);

    // PIN and Cash Adjustment States
    const [staffList, setStaffList] = useState([]);
    const [selectedStaffForLogin, setSelectedStaffForLogin] = useState(null);
    const [pinInput, setPinInput] = useState('');
    const [showOpeningFloatModal, setShowOpeningFloatModal] = useState(false);
    const [showCashAdjustmentModal, setShowCashAdjustmentModal] = useState(false);
    // isPinVerified: Persisted when pos_active_staff exists & pos_is_locked !== 'true'
    // Requires PIN re-entry ONLY when screen is locked or shift is closed/new shift started
    const [isPinVerified, setIsPinVerified] = useState(() => {
        if (IS_POS_READONLY_PREVIEW) return true;
        const savedStaff = localStorage.getItem('pos_active_staff');
        const isLocked = localStorage.getItem('pos_is_locked') === 'true';
        return !!savedStaff && !isLocked;
    });
    const [isLocked, setIsLocked] = useState(() => {
        return localStorage.getItem('pos_is_locked') === 'true';
    });
    const [hasSession, setHasSession] = useState(false);
    const [selectedStaffForUnlock, setSelectedStaffForUnlock] = useState(null);
    const [lockPinInput, setLockPinInput] = useState('');

    const lockScreen = () => {
        setIsLocked(true);
        setIsPinVerified(false); // Force PIN re-entry on unlock / switch staff
        localStorage.setItem('pos_is_locked', 'true');
        localStorage.removeItem('pos_active_staff');
        setActiveStaff(null);
        setLockPinInput('');
        setSelectedStaffForUnlock(null);
    };

    const unlockScreen = () => {
        setIsLocked(false);
        localStorage.setItem('pos_is_locked', 'false');
        setSelectedStaffForUnlock(null);
        setLockPinInput('');
    };
    const [cashAdjustmentForm, setCashAdjustmentForm] = useState({ amount: '', note: '', type: 'out' });

    // Pending Online Bookings Pop-up Modal State
    const [pendingBookingsList, setPendingBookingsList] = useState([]);
    const [onlinePendingCount, setOnlinePendingCount] = useState(0);
    const [showPendingModal, setShowPendingModal] = useState(false);
    const prevPendingCountRef = useRef(0);
    const prevPendingSignatureRef = useRef('');

    // CRM Profile Attach States
    const [showAttachCRMModal, setShowAttachCRMModal] = useState(false);
    const [crmSearchTerm, setCrmSearchTerm] = useState('');
    const [crmMembers, setCrmMembers] = useState([]);
    const [crmLoading, setCrmLoading] = useState(false);
    const [isSubmittingOrder, setIsSubmittingOrder] = useState(false);
    const submittingOrderRef = useRef(false);
    const processingQrPrintRef = useRef(new Set());
    const autoPrintDebounceTimersRef = useRef(new Map());
    const autoPrintTableNamesRef = useRef(new Map());

    const loadCrmMembers = async (searchQuery = '') => {
        setCrmLoading(true);
        try {
            const { data: rpcData, error: rpcError } = await supabase.rpc('search_member_crm_pos', { p_term: searchQuery.trim() });
            if (!rpcError && rpcData) {
                setCrmMembers(rpcData);
                return;
            }

            let query = supabase
                .from('profiles')
                .select('id, display_name, nickname, phone_number, current_tier, xhaus_balance, drink_stamp_count, free_drink_quota')
                .order('display_name', { ascending: true })
                .limit(50);

            if (searchQuery.trim()) {
                const q = `%${searchQuery.trim()}%`;
                query = query.or(`display_name.ilike.${q},phone_number.ilike.${q}`);
            }

            const { data, error } = await query;
            if (error) throw error;
            setCrmMembers(data || []);
        } catch (err) {
            console.error("Error loading profiles:", err);
            toast.error("Failed to load customer profiles");
        } finally {
            setCrmLoading(false);
        }
    };

    useEffect(() => {
        if (showAttachCRMModal) {
            const timer = setTimeout(() => {
                loadCrmMembers(crmSearchTerm);
            }, 200);
            return () => clearTimeout(timer);
        }
    }, [showAttachCRMModal, crmSearchTerm]);

    const handleSelectCrmCustomer = async (member) => {
        if (!member?.id) return;
        let fullMember = member;
        try {
            const { data, error } = await supabase.rpc('get_member_tier_details', { p_user_id: member.id });
            if (!error && data && data.length > 0) {
                fullMember = { ...member, ...data[0] };
            }
        } catch (e) {
            console.warn("Failed to fetch member tier details on select:", e);
        }
        setAttachedMemberCrm(fullMember);
        let bookingId = activeBooking?.id;

        if (!bookingId) {
            if (selectedTable) {
                const newBooking = await createWalkIn(selectedTable, null, member.id);
                if (newBooking) {
                    bookingId = newBooking.id;
                    setActiveBooking({ ...newBooking, user_id: member.id, profiles: fullMember });
                    await attachCustomerToBooking(bookingId, member.id);
                }
            } else {
                setActiveBooking({ id: null, user_id: member.id, profiles: fullMember, booking_type: 'pickup', pax: 1 });
                setShowAttachCRMModal(false);
                toast.success(`ผูกสมาชิก: ${fullMember.display_name || fullMember.phone || 'Customer'}`);
                return;
            }
        } else {
            const success = await attachCustomerToBooking(bookingId, member.id);
            if (success) {
                let updatedBooking = null;
                if (selectedTable?.id) {
                    updatedBooking = await getActiveBooking(selectedTable.id);
                } else if (!String(bookingId).startsWith('local_')) {
                    const { data } = await supabase
                        .from('bookings')
                        .select('*, tables_layout(*), profiles(*), order_items(*, menu_items(name, category_id, is_drink_stamp_eligible, menu_categories(name, is_drink_stamp_eligible)))')
                        .eq('id', bookingId)
                        .maybeSingle();
                    updatedBooking = data;
                }
                if (updatedBooking) {
                    setActiveBooking({ ...updatedBooking, user_id: member.id, profiles: { ...updatedBooking.profiles, ...fullMember } });
                } else {
                    setActiveBooking(prev => prev ? { ...prev, user_id: member.id, profiles: { ...prev.profiles, ...fullMember } } : prev);
                }
            }
            setShowAttachCRMModal(false);
        }
    };

    const filteredCrmMembers = useMemo(() => {
        if (!crmSearchTerm) return crmMembers.slice(0, 50);
        const term = crmSearchTerm.toLowerCase();
        return crmMembers.filter(m => {
            const nameMatch = (m.display_name || '').toLowerCase().includes(term);
            const phoneMatch = (m.phone_number || m.phone || '').toLowerCase().includes(term);
            const nickMatch = (m.nickname || '').toLowerCase().includes(term);
            return nameMatch || phoneMatch || nickMatch;
        }).slice(0, 50);
    }, [crmMembers, crmSearchTerm]);

    const isStaffLoadingRef = useRef(false);
    const lastStaffFetchTimeRef = useRef(0);

    const loadStaff = async (forceOnline = false) => {
        // 1. Immediately populate from local cache if available (instant offline readiness)
        try {
            const cached = getOfflineStaffList();
            if (Array.isArray(cached) && cached.length > 0) {
                setStaffList(cached);
            }
        } catch (e) {}

        // Concurrency guard: prevent multiple parallel fetches
        if (isStaffLoadingRef.current) return;

        // Cache TTL check: only fetch online if forceOnline is true, or if never fetched, or older than 15 minutes (900,000ms)
        const now = Date.now();
        if (!forceOnline && lastStaffFetchTimeRef.current && (now - lastStaffFetchTimeRef.current < 15 * 60 * 1000)) {
            return;
        }

        // 2. If online, fetch fresh list from RPC and sync offline credentials
        if (isOnline()) {
            isStaffLoadingRef.current = true;
            try {
                const { data: rpcStaff, error: rpcError } = await supabase.rpc('get_staff_list_safe');
                if (!rpcError && rpcStaff && rpcStaff.length > 0) {
                    setStaffList(rpcStaff);
                    localStorage.setItem('pos_cache_staff_list', JSON.stringify(rpcStaff));
                    lastStaffFetchTimeRef.current = Date.now();
                    syncStaffCredentialsOnline(false);
                    return;
                }

                const { data, error } = await supabase
                    .from('profiles')
                    .select('id, display_name, role')
                    .in('role', ['staff', 'admin', 'manager', 'cashier', 'kitchen', 'owner']);
                
                if (!error && data && data.length > 0) {
                    setStaffList(data);
                    localStorage.setItem('pos_cache_staff_list', JSON.stringify(data));
                    lastStaffFetchTimeRef.current = Date.now();
                    syncStaffCredentialsOnline(false);
                } else if (!staffList || staffList.length === 0) {
                    const DEFAULT_STAFF = [
                        { id: 'default_1', display_name: 'แคชเชียร์ A (Cashier A)', role: 'staff' },
                        { id: 'default_2', display_name: 'แคชเชียร์ B (Cashier B)', role: 'staff' },
                        { id: 'default_3', display_name: 'ผู้จัดการ (Manager)', role: 'admin' }
                    ];
                    setStaffList(DEFAULT_STAFF);
                }
            } catch (err) {
                console.error("Failed to load staff profiles online:", err);
            } finally {
                isStaffLoadingRef.current = false;
            }
        }
    };

    // Offline Queue Drawer State
    const [showOfflineQueueDrawer, setShowOfflineQueueDrawer] = useState(false);

    useEffect(() => {
        // Fetch current session
        supabase.auth.getSession().then(({ data: { session } }) => {
            setHasSession(!!session);
        });

        // Listen for auth state changes
        const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
            setHasSession(!!session);
            loadStaff(false);
        });

        loadStaff(false);

        checkAndRestoreActiveShift().then(restored => {
            if (restored) {
                setActiveShift(restored);
            }
        });

        const handleShiftChanged = () => {
            setActiveShift(getCurrentShift());
        };
        const handleTriggerClose = async () => {
            const fresh = await checkAndRestoreActiveShift();
            if (fresh) setActiveShift(fresh);
            setShowCloseShiftModal(true);
        };
        const handleTriggerCashAdj = () => {
            setShowCashAdjustmentModal(true);
        };
        const handleTriggerLock = () => {
            lockScreen();
        };
        const handleTriggerOfflineDrawer = () => {
            setShowOfflineQueueDrawer(true);
        };
        const handleStaffCacheUpdated = () => {
            // Read ONLY from localStorage into React state!
            // CRITICAL: NEVER call loadStaff() or any network RPC here to prevent recursive infinite loops.
            try {
                const cached = getOfflineStaffList();
                if (Array.isArray(cached) && cached.length > 0) {
                    setStaffList(cached);
                }
            } catch (e) {}
        };
        const handleNetworkStatusChanged = (e) => {
            // Only re-fetch online when connection transitions from offline to online
            if (e?.detail?.isOnline && e?.detail?.wasOffline) {
                loadStaff(true);
            }
        };

        window.addEventListener('pos-shift-changed', handleShiftChanged);
        window.addEventListener('pos-trigger-close-shift', handleTriggerClose);
        window.addEventListener('pos-trigger-cash-adjustment', handleTriggerCashAdj);
        window.addEventListener('pos-trigger-lock', handleTriggerLock);
        window.addEventListener('pos-trigger-offline-drawer', handleTriggerOfflineDrawer);
        window.addEventListener('pos-staff-cache-updated', handleStaffCacheUpdated);
        window.addEventListener('pos-network-status-changed', handleNetworkStatusChanged);

        return () => {
            subscription.unsubscribe();
            window.removeEventListener('pos-shift-changed', handleShiftChanged);
            window.removeEventListener('pos-trigger-close-shift', handleTriggerClose);
            window.removeEventListener('pos-trigger-cash-adjustment', handleTriggerCashAdj);
            window.removeEventListener('pos-trigger-lock', handleTriggerLock);
            window.removeEventListener('pos-trigger-offline-drawer', handleTriggerOfflineDrawer);
            window.removeEventListener('pos-staff-cache-updated', handleStaffCacheUpdated);
            window.removeEventListener('pos-network-status-changed', handleNetworkStatusChanged);
        };
    }, []);

    const activeShiftRef = useRef(activeShift);
    useEffect(() => {
        activeShiftRef.current = activeShift;
    }, [activeShift]);

    const shiftSummaryDebounceRef = useRef(null);
    const isFetchingShiftSummaryRef = useRef(false);
    const showCloseShiftModalRef = useRef(showCloseShiftModal);
    useEffect(() => {
        showCloseShiftModalRef.current = showCloseShiftModal;
    }, [showCloseShiftModal]);

    const fetchRealtimeSummary = useCallback(async () => {
        const currentShift = getCurrentShift() || activeShiftRef.current;
        if (!currentShift || !currentShift.openedAt) {
            setRealtimeShiftSummary(null);
            return;
        }
        if (isFetchingShiftSummaryRef.current) return;
        isFetchingShiftSummaryRef.current = true;
        try {
            const data = await fetchShiftBookings(
                supabase,
                currentShift,
                'id, status, total_amount, discount_amount, deposit_amount, payment_method, source, booking_type, order_type, table_id, staff_remark, customer_note, payment_slip_url, booking_time, updated_at'
            );

            const metrics = calculateShiftMetrics(currentShift, data || []);
            setRealtimeShiftSummary(metrics);
        } catch (err) {
            console.error("Failed to fetch realtime shift summary:", err);
            const currentShift = getCurrentShift() || activeShiftRef.current;
            const metrics = calculateShiftMetrics(currentShift, []);
            let fallbackCash = 0, fallbackQr = 0, fallbackCredit = 0;
            (currentShift.transactions || []).forEach(tx => {
                const amt = Number(tx.amount) || 0;
                if (tx.paymentMethod === 'cash') fallbackCash += amt;
                else if (tx.paymentMethod === 'credit') fallbackCredit += amt;
                else fallbackQr += amt;
            });
            metrics.cashSales = Math.max(metrics.cashSales, fallbackCash);
            metrics.qrSales = Math.max(metrics.qrSales, fallbackQr);
            metrics.creditSales = Math.max(metrics.creditSales, fallbackCredit);
            metrics.totalSales = metrics.cashSales + metrics.qrSales + metrics.creditSales;
            metrics.expectedCash = metrics.openingFloat + metrics.cashSales + metrics.totalIn - metrics.totalOut;
            setRealtimeShiftSummary(metrics);
        } finally {
            isFetchingShiftSummaryRef.current = false;
        }
    }, []);

    const triggerDebouncedShiftSummary = useCallback(() => {
        if (!showCloseShiftModalRef.current) return;
        if (shiftSummaryDebounceRef.current) clearTimeout(shiftSummaryDebounceRef.current);
        shiftSummaryDebounceRef.current = setTimeout(() => {
            fetchRealtimeSummary();
        }, 500);
    }, [fetchRealtimeSummary]);

    useEffect(() => {
        // Realtime Subscription: Instant update when shift changes
        const shiftSyncChannel = supabase.channel('pos-shift-realtime-dashboard')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'pos_shifts' }, () => {
                checkAndRestoreActiveShift().then(fresh => {
                    if (fresh) setActiveShift(fresh);
                    if (showCloseShiftModalRef.current) triggerDebouncedShiftSummary();
                });
            })
            .subscribe();

        const handleLocalTx = () => {
            const fresh = getCurrentShift();
            if (fresh) setActiveShift(fresh);
            if (showCloseShiftModalRef.current) triggerDebouncedShiftSummary();
        };
        window.addEventListener('pos-shift-changed', handleLocalTx);
        return () => {
            if (shiftSummaryDebounceRef.current) clearTimeout(shiftSummaryDebounceRef.current);
            supabase.removeChannel(shiftSyncChannel);
            window.removeEventListener('pos-shift-changed', handleLocalTx);
        };
    }, [fetchRealtimeSummary, triggerDebouncedShiftSummary]);

    // Force re-sync and scan open tables when opening Close Shift modal
    useEffect(() => {
        if (showCloseShiftModal && activeShift) {
            fetchRealtimeSummary();
            checkAndRestoreActiveShift().then(fresh => {
                if (fresh) setActiveShift(fresh);
            });
            setStockClosing(null);
            if (isOnline()) {
                supabase.rpc('stock_closing_status').then(({ data, error }) => {
                    if (!error && data) setStockClosing(data);
                }).catch(() => {});
            }
            setShowForceVoidConfirm(false);

            // Fetch live open tables to provide clear warning & handover options
            const scanActiveTables = async () => {
                try {
                    let activeList = [];
                    if (isOnline()) {
                        const { data, error } = await supabase
                            .from('bookings')
                            .select('id, table_id, status, booking_time, booking_type, order_type, source, total_amount, staff_remark, customer_name, pickup_contact_name, tables_layout(table_name)')
                            .in('status', ['seated', 'ready', 'pending'])
                            .order('booking_time', { ascending: true });
                        if (!error && data) {
                            activeList = data.filter(b => !isAdvanceUnseatedReservation(b) && (b.table_id || b.status === 'seated' || b.status === 'ready'));
                        }
                    } else {
                        const cached = posCache.getBookings() || [];
                        activeList = cached.filter(b => 
                            b && 
                            !isAdvanceUnseatedReservation(b) &&
                            !['completed', 'paid', 'void', 'cancelled', 'no_show'].includes(b.status) &&
                            (b.status === 'seated' || b.status === 'ready' || (b.status === 'pending' && b.table_id))
                        );
                    }
                    setOpenTablesInShift(activeList);
                    setCloseShiftMode(activeList.length > 0 ? 'handover' : 'end_of_day');
                } catch (e) {
                    console.warn('[Shift Modal] Failed to scan active tables:', e);
                    const cached = posCache.getBookings() || [];
                    const activeList = cached.filter(b => 
                        b && 
                        !['completed', 'paid', 'void', 'cancelled', 'no_show'].includes(b.status) &&
                        (b.status === 'seated' || b.status === 'ready' || (b.status === 'pending' && b.table_id))
                    );
                    setOpenTablesInShift(activeList);
                    setCloseShiftMode(activeList.length > 0 ? 'handover' : 'end_of_day');
                }
            };
            scanActiveTables();
        }
    }, [showCloseShiftModal]);

    const getShiftSummary = () => {
        const currentShift = getCurrentShift() || activeShift;
        if (!currentShift) return { cashSales: 0, qrSales: 0, creditSales: 0, totalSales: 0, expectedCash: 0, totalIn: 0, totalOut: 0, openingFloat: 0 };

        const adjustments = Array.isArray(currentShift.adjustments) ? currentShift.adjustments : [];
        const totalIn = adjustments.filter(a => a.type === 'in').reduce((sum, a) => sum + (Number(a.amount) || 0), 0);
        const totalOut = adjustments.filter(a => a.type === 'out').reduce((sum, a) => sum + (Number(a.amount) || 0), 0);
        const openingFloat = Number(currentShift.openingFloat || 0);

        let cashSales = 0, qrSales = 0, creditSales = 0;
        if (realtimeShiftSummary) {
            cashSales = Number(realtimeShiftSummary.cashSales || 0);
            qrSales = Number(realtimeShiftSummary.qrSales || 0);
            creditSales = Number(realtimeShiftSummary.creditSales || 0);
        } else {
            (currentShift.transactions || []).forEach(tx => {
                const amt = Number(tx.amount || 0);
                if (tx.paymentMethod === 'cash') cashSales += amt;
                else if (tx.paymentMethod === 'credit') creditSales += amt;
                else qrSales += amt;
            });
        }

        const inStoreCash = realtimeShiftSummary && realtimeShiftSummary.inStoreCash !== undefined
            ? Number(realtimeShiftSummary.inStoreCash || 0)
            : cashSales;

        return {
            cashSales,
            qrSales,
            creditSales,
            totalSales: cashSales + qrSales + creditSales,
            openingFloat,
            totalIn,
            totalOut,
            expectedCash: openingFloat + inStoreCash + totalIn - totalOut
        };
    };

    const handleStartShiftSubmit = (e) => {
        e.preventDefault();
        if (!openShiftForm.staffName.trim()) {
            toast.error('กรุณาระบุชื่อพนักงานเพื่อเปิดรอบ');
            return;
        }
        const newShift = startShift(openShiftForm.staffName.trim(), openShiftForm.openingFloat);
        if (newShift) setActiveShift(newShift);
        toast.success(`เปิดรอบการขายสำเร็จ: พนักงาน ${openShiftForm.staffName}`);
    };

    const handleCloseShiftSubmit = async (e) => {
        e.preventDefault();
        const currentShift = getCurrentShift() || activeShift;
        const actual = parseFloat(closeShiftForm.actualCash) || 0;
        
        // End-of-Day Guard: Must not close shop if open tables remain
        if (closeShiftMode === 'end_of_day' && openTablesInShift.length > 0) {
            toast.error(`ไม่สามารถปิดร้านได้เนื่องจากยังมีโต๊ะค้างอยู่ ${openTablesInShift.length} โต๊ะ กรุณาเช็คบิลก่อนปิดร้าน หรือเลือกโหมด "ส่งมอบกะ"`);
            return;
        }

        const toastId = toast.loading('กำลังปิดกะและพิมพ์รายงาน...');
        
        try {
            // 1. Fetch bookings in this shift (both recorded transactions and completed/updated within this shift)
            let bookingsData = [];
            
            if (isOnline()) {
                bookingsData = await fetchShiftBookings(
                    supabase,
                    currentShift,
                    `
                        *,
                        tables_layout (table_name),
                        order_items (
                            id,
                            quantity,
                            price_at_time,
                            menu_item_id,
                            status,
                            destination,
                            custom_name,
                            menu_items (
                                name,
                                category_id
                            )
                        )
                    `
                );
            }
            
            // 2. Fetch categories
            let categoriesData = [];
            if (isOnline()) {
                const { data } = await supabase
                    .from('menu_categories')
                    .select('id, name');
                categoriesData = data || [];
            }
            
            // 3. Compute accurate shift metrics
            const accurateSummary = calculateShiftMetrics(currentShift, bookingsData);

            // 4. Compile reportData (including open tables handover info if applicable)
            const handoverData = (closeShiftMode === 'handover' ? openTablesInShift : []).map(b => ({
                name: b.tables_layout?.table_name ? `โต๊ะ ${b.tables_layout.table_name}` : (b.pickup_contact_name || b.customer_name || `โต๊ะ ${b.table_id || 'Walk-in'}`),
                total: parseFloat(b.total_amount) || 0
            }));

            const compiledReport = compileShiftReportData(
                {
                    ...currentShift,
                    expectedCash: accurateSummary.expectedCash,
                    closedCash: actual,
                    actualCash: actual,
                    difference: actual - accurateSummary.expectedCash,
                    cashSales: accurateSummary.cashSales,
                    qrSales: accurateSummary.qrSales,
                    creditSales: accurateSummary.creditSales,
                    totalSales: accurateSummary.totalSales,
                    totalIn: accurateSummary.totalIn,
                    totalOut: accurateSummary.totalOut,
                    openTablesHandover: handoverData
                },
                bookingsData,
                categoriesData
            );
            
            // 5. Print shift report to SUNMI
            let reportPaperSize = '80mm';
            try {
                const storedCfg = localStorage.getItem('onhaus_printer_config');
                if (storedCfg) {
                    const cfg = JSON.parse(storedCfg);
                    reportPaperSize = cfg.cashier_paper_size || cfg.paper_width || '80mm';
                }
            } catch (e) {}

            const rawBytes = encodeShiftClosureReportData(compiledReport, reportPaperSize, 'sunmi');
            const printRes = await printToSunmiBuiltIn(rawBytes);
            
            // 6. Log audit trail (NO auto-settle of active tables - active tables remain open for next shift)
            if (closeShiftMode === 'handover' && openTablesInShift.length > 0) {
                logPosAudit('shift_handover', {
                    amount: actual,
                    reason: `ส่งมอบกะ: พนักงาน ${currentShift?.staffName || 'Staff'} ส่งมอบกะโดยคงโต๊ะไว้ ${openTablesInShift.length} โต๊ะ สำหรับกะถัดไป`,
                    metadata: {
                        mode: 'handover',
                        openTablesCount: openTablesInShift.length,
                        openTables: handoverData,
                        expectedCash: accurateSummary.expectedCash,
                        actualCash: actual
                    }
                });
            }

            // 7. Close shift locally & cloud with accurate summary
            closeShift(actual, accurateSummary);
            localStorage.removeItem('pos_active_staff');
            setActiveStaff(null);
            setIsPinVerified(false);
            localStorage.removeItem('pos_is_locked');
            setIsLocked(false);
            setShowCloseShiftModal(false);
            setCloseShiftForm({ actualCash: '' });
            setOpenTablesInShift([]);
            
            toast.dismiss(toastId);
            if (closeShiftMode === 'handover' && handoverData.length > 0) {
                toast.success(`ส่งมอบกะสำเร็จแล้ว (คงโต๊ะค้างไว้ ${handoverData.length} โต๊ะ สำหรับกะถัดไป)`);
            } else {
                toast.success('ปิดรอบการทำงานสิ้นวันและบันทึกประวัติสำเร็จแล้ว');
            }
            if (printRes) {
                toast.success('พิมพ์ใบสรุปยอดปิดกะเรียบร้อยแล้ว');
            }
        } catch (err) {
            console.error("Failed to close shift or print:", err);
            toast.dismiss(toastId);
            
            // Fallback close shift locally in case of error (never force-complete open tables)
            try {
                const summary = getShiftSummary();
                closeShift(actual, summary);
                localStorage.removeItem('pos_active_staff');
                setActiveStaff(null);
                setIsPinVerified(false);
                localStorage.removeItem('pos_is_locked');
                setIsLocked(false);
                setShowCloseShiftModal(false);
                setCloseShiftForm({ actualCash: '' });
                setOpenTablesInShift([]);
                toast.success('ปิดรอบการทำงานสำเร็จ (เกิดข้อผิดพลาดในการดึงข้อมูลพิมพ์)');
            } catch (closeErr) {
                toast.error('ไม่สามารถปิดรอบการทำงานได้: ' + closeErr.message);
            }
        }
    };

    // Emergency force void all remaining tables at store close (for abandoned / ghost tables)
    const handleForceVoidRemainingTables = async () => {
        if (!openTablesInShift.length) return;
        setIsForceVoiding(true);
        const toastId = toast.loading('กำลังยกเลิกโต๊ะค้างเพื่อปิดร้าน...');
        try {
            const currentShift = getCurrentShift() || activeShift;
            const staffName = currentShift?.staffName || 'Staff';
            const ids = openTablesInShift.map(b => b.id).filter(Boolean);

            if (isOnline() && ids.length > 0) {
                const { error } = await supabase
                    .from('bookings')
                    .update({
                        status: 'void',
                        staff_remark: `[VOID_END_OF_DAY] บังคับยกเลิกโต๊ะค้างเพื่อปิดร้าน โดย ${staffName}`
                    })
                    .in('id', ids);
                if (error) throw error;

                // Cancel unserved items
                await supabase
                    .from('order_items')
                    .update({ status: 'cancelled' })
                    .in('booking_id', ids)
                    .eq('status', 'pending');
            }

            // Update local posCache
            try {
                const cached = posCache.getBookings() || [];
                const updated = cached.filter(b => !ids.includes(b.id));
                posCache.setBookings(updated);
            } catch (e) {}

            logPosAudit('void_tables_end_of_day', {
                amount: 0,
                reason: `บังคับยกเลิกโต๊ะค้าง ${ids.length} โต๊ะ เพื่อปิดร้านสิ้นวัน โดย ${staffName}`,
                metadata: {
                    clearedBookingIds: ids,
                    openTablesCount: ids.length
                }
            });

            // Trigger floorplan clear events
            openTablesInShift.forEach(b => {
                if (b.table_id) {
                    window.dispatchEvent(new CustomEvent('pos_table_cleared', { detail: { tableId: b.table_id } }));
                }
            });

            setOpenTablesInShift([]);
            setShowForceVoidConfirm(false);
            setCloseShiftMode('end_of_day');
            triggerDebouncedRefresh();
            toast.dismiss(toastId);
            toast.success(`ยกเลิกโต๊ะค้าง ${ids.length} โต๊ะ เรียบร้อยแล้ว ตอนนี้สามารถปิดรอบสิ้นวันได้`);
        } catch (err) {
            console.error('Failed to force void tables:', err);
            toast.dismiss(toastId);
            toast.error('ไม่สามารถยกเลิกโต๊ะได้: ' + (err.message || 'Error'));
        } finally {
            setIsForceVoiding(false);
        }
    };

    const handleCashAdjustmentSubmit = (e) => {
        e.preventDefault();
        const amount = parseFloat(cashAdjustmentForm.amount) || 0;
        if (amount <= 0) {
            toast.error('กรุณาระบุจำนวนเงินที่ถูกต้อง');
            return;
        }
        if (!cashAdjustmentForm.note.trim()) {
            toast.error('กรุณาระบุเหตุผลการเบิกจ่าย/นำฝาก');
            return;
        }
        
        const updated = addShiftAdjustment(amount, cashAdjustmentForm.note.trim(), cashAdjustmentForm.type);
        if (updated) {
            setActiveShift(updated);
        }
        toast.success(`บันทึกรายการสำเร็จ: ${cashAdjustmentForm.type === 'in' ? 'นำฝากเงินสด' : 'เบิกจ่ายเงินสด'} ฿${amount.toLocaleString()}`);
        setShowCashAdjustmentModal(false);
        setCashAdjustmentForm({ amount: '', note: '', type: 'out' });
    };

    const autoPrintedQrKeysRef = useRef(new Set(JSON.parse(localStorage.getItem('pos_auto_printed_qr_keys') || '[]')));

    const markQrKeyAsPrinted = (key) => {
        autoPrintedQrKeysRef.current.add(key);
        const arr = Array.from(autoPrintedQrKeysRef.current).slice(-200);
        localStorage.setItem('pos_auto_printed_qr_keys', JSON.stringify(arr));
    };

    const handleAutoPrintQROrder = async (bookingId, tableNameHint = 'TABLE') => {
        if (!bookingId) return;
        if (processingQrPrintRef.current.has(bookingId)) return;
        processingQrPrintRef.current.add(bookingId);
        try {
            let { data: fullBooking } = await supabase
                .from('bookings')
                .select('*, tables_layout(*), profiles(*), order_items(*, menu_items(name, category_id, is_drink_stamp_eligible, menu_categories(name, is_drink_stamp_eligible)))')
                .eq('id', bookingId)
                .maybeSingle();

            if (!fullBooking || !fullBooking.order_items || fullBooking.order_items.length === 0) {
                // Wait 350ms and retry once in case order_items insert is in-flight
                await new Promise(r => setTimeout(r, 350));
                const { data: retryBooking } = await supabase
                    .from('bookings')
                    .select('*, tables_layout(*), profiles(*), order_items(*, menu_items(name, category_id, is_drink_stamp_eligible, menu_categories(name, is_drink_stamp_eligible)))')
                    .eq('id', bookingId)
                    .maybeSingle();
                if (!retryBooking || !retryBooking.order_items || retryBooking.order_items.length === 0) return;
                fullBooking = retryBooking;
            }

            const sourceLower = (fullBooking.source || '').toLowerCase();
            const remarkStr = (fullBooking.staff_remark || '').toLowerCase();
            const isTableQrOrder = Boolean(fullBooking.table_id) && (
                sourceLower === 'qr' ||
                remarkStr.includes('qr walk-in') ||
                remarkStr.includes('[qr]') ||
                (fullBooking.booking_type === 'walk_in' && !remarkStr.includes('[online]'))
            );
            const isOnlineTableReservation = fullBooking.booking_type === 'dine_in' && !isTableQrOrder && (
                sourceLower === 'online' || sourceLower === 'line' || remarkStr.includes('[online]')
            );
            const isOnlinePickupOrDelivery = fullBooking.booking_type === 'pickup' ||
                (fullBooking.order_type || '').startsWith('hausmade') ||
                sourceLower === 'lineman' ||
                remarkStr.includes('lineman');

            if (!isTableQrOrder && !isOnlineTableReservation && !isOnlinePickupOrDelivery) return;

            // LINE MAN: no slip ever. Flag its lines printed so no device or heartbeat picks them up again.
            if (!needsPrintedSlip(fullBooking)) {
                const lineIds = fullBooking.order_items.map(i => i.id).filter(Boolean);
                if (lineIds.length > 0) {
                    addLocallyPrintedIds(bookingId, lineIds);
                    markItemsPrinted(lineIds.filter(id => !fullBooking.order_items.find(i => i.id === id && isDbPrinted(i))));
                }
                return;
            }

            // Advance online table reservations must NOT auto-seat or auto-print until the guest is actually seated!
            if (isOnlineTableReservation && fullBooking.status !== 'seated') {
                console.log(`[POS AutoPrint] Online reservation ${bookingId} is still "${fullBooking.status}" (not seated yet) - deferring kitchen print until check-in.`);
                return;
            }

            // Online pickup orders with unverified manual slips must NOT auto-print until verified/accepted
            if (isOnlinePickupOrDelivery && fullBooking.status === 'pending' && !fullBooking.slip_verified && sourceLower !== 'lineman') {
                console.log(`[POS AutoPrint] Online pickup ${bookingId} is pending slip verification - deferring kitchen print.`);
                return;
            }

            // If this is an unverified GPS table QR order that is still pending approval, do NOT auto-seat or auto-print
            const isWaitingGpsApproval = fullBooking.status === 'pending' && (fullBooking.staff_remark || '').includes('GPS_UNVERIFIED');
            if (isWaitingGpsApproval) {
                console.log(`[POS AutoPrint] Booking ${bookingId} requires staff approval (GPS unverified) - skipping auto-print until approved.`);
                return;
            }

            // Auto-accept ONLY on-site Table QR orders if status was pending (change to seated so staff doesn't have to press accept)
            if (isTableQrOrder && fullBooking.status === 'pending') {
                await supabase.from('bookings').update({ status: 'seated' }).eq('id', bookingId);
                fullBooking.status = 'seated';
            }

            // Items the database already knows were printed (by ANY device) never print again.
            // Sync them into this device's tracker so the safety heartbeat stops re-checking them.
            const dbPrintedIds = fullBooking.order_items.filter(isDbPrinted).map(i => i.id);
            if (dbPrintedIds.length > 0) addLocallyPrintedIds(bookingId, dbPrintedIds);

            // Find new items that haven't been printed yet (not in the DB flag, not in the local tracker)
            const candidateItems = filterLocallyUnprinted(bookingId, fullBooking.order_items.filter(item => !isDbPrinted(item)));

            // Atomically claim them: when two devices race, only the winner prints.
            let unprintedItems = candidateItems;
            if (candidateItems.length > 0) {
                const { claimedIds, authoritative } = await claimItemsForPrint(candidateItems.map(i => i.id));
                if (authoritative) {
                    unprintedItems = candidateItems.filter(item => claimedIds.some(id => String(id) === String(item.id)));
                }
            }

            if (unprintedItems.length > 0) {
                // Construct a temporary booking object that ONLY contains the unprinted items for the printer
                const partialBooking = {
                    ...fullBooking,
                    order_items: unprintedItems
                };

                const displayTable = fullBooking.tables_layout?.table_name || (isOnlinePickupOrDelivery ? 'PICKUP' : tableNameHint);
                const printKey = getCanonicalOrderAlertKey(bookingId) || `order_${bookingId}`;
                if (checkEventDeduplication(printKey, 5000)) {
                    playOrderAlert(printKey, 1200, 3.4);
                }
                toast.custom((t) => renderPosToast(t, {
                    badge: 'KITCHEN PRINT · พิมพ์ใบครัวแล้ว',
                    title: `${isOnlinePickupOrDelivery ? `ออเดอร์รับกลับ #${getShortBookingId(fullBooking)}` : `โต๊ะ ${displayTable}`} - พิมพ์ใบครัว ${unprintedItems.length} รายการ`,
                    subtitle: isOnlinePickupOrDelivery ? 'แตะเพื่อดูใน Online Hub' : 'แตะเพื่อดูรายการอาหารของโต๊ะนี้',
                    dot: 'emerald',
                    onClick: () => {
                        if (isOnlinePickupOrDelivery || !fullBooking.table_id) {
                            setView('online_hub');
                        } else {
                            supabase.from('tables_layout').select('*').eq('id', fullBooking.table_id).single().then(({ data }) => {
                                if (data && handleSelectTableRef.current) handleSelectTableRef.current(data);
                            });
                        }
                    }
                }), { id: printKey, duration: 6000 });

                const outcome = await autoPrintQROrderDetailed(partialBooking);
                // Record each station that actually came out of the printer, even if the other one
                // failed, so a retry only prints the missing slip instead of both.
                const printedIds = outcome.printedItems.map(i => i.id).filter(Boolean);
                const failedIds = outcome.failedItems.map(i => i.id).filter(Boolean);
                if (printedIds.length > 0) {
                    addLocallyPrintedIds(bookingId, printedIds);
                    markItemsPrinted(printedIds);
                }
                if (failedIds.length > 0 || !outcome.printedAny) {
                    const toRelease = failedIds.length > 0 ? failedIds : unprintedItems.map(i => i.id);
                    releasePrintClaim(toRelease);
                    console.warn(`[AutoPrint] ${toRelease.length} item(s) of booking ${bookingId} did not print. Retaining them for safety heartbeat retry.`);
                }
            }
        } catch (err) {
            console.error("Auto print QR order error:", err);
        } finally {
            setTimeout(() => {
                processingQrPrintRef.current.delete(bookingId);
            }, 1500);
        }
    };

    // Cancel / reduce slips for items a waiter removed on the staff phone remote (claimed in the database, so one terminal prints each)
    const runStaffRemovalSlips = useCallback(async () => {
        if (IS_POS_READONLY_PREVIEW) return;
        const { printed, failed } = await printStaffRemovalSlips(autoPrintQROrder);
        printed.forEach(row => {
            toast.success(`${row.removed_by || 'พนักงาน'} ${Number(row.quantity_after) === 0 ? 'ยกเลิก' : 'ลดจำนวน'} "${row.item_name || 'รายการ'}" (-${Number(row.quantity_removed)}) ${row.table_name ? `โต๊ะ ${row.table_name} ` : ''}จากมือถือ · พิมพ์ใบแจ้งแล้ว`, { duration: 8000 });
        });
        if (failed.length > 0) {
            toast.error(`พิมพ์ใบยกเลิกจากมือถือไม่สำเร็จ ${failed.length} รายการ ระบบจะลองใหม่อัตโนมัติ`, { duration: 8000 });
        }
    }, []);

    const scheduleAutoPrint = useCallback((bookingId, tableNameHint = 'TABLE', delay = 500) => {
        if (!bookingId || !isValidUuid(bookingId)) return;
        const existingHint = autoPrintTableNamesRef.current.get(bookingId);
        const resolvedHint = (tableNameHint && tableNameHint !== 'TABLE') ? tableNameHint : (existingHint || 'TABLE');
        autoPrintTableNamesRef.current.set(bookingId, resolvedHint);

        if (autoPrintDebounceTimersRef.current.has(bookingId)) {
            clearTimeout(autoPrintDebounceTimersRef.current.get(bookingId));
        }
        const timer = setTimeout(() => {
            autoPrintDebounceTimersRef.current.delete(bookingId);
            const hint = autoPrintTableNamesRef.current.get(bookingId) || resolvedHint;
            autoPrintTableNamesRef.current.delete(bookingId);
            handleAutoPrintQROrder(bookingId, hint);
        }, delay);
        autoPrintDebounceTimersRef.current.set(bookingId, timer);
    }, []);

    const refreshActiveBookingItems = async (bookingId) => {
        if (!bookingId || !isValidUuid(bookingId)) return;
        if (activeBookingRef.current?.id !== bookingId) return;
        try {
            const { data: latestBooking, error } = await supabase
                .from('bookings')
                .select('*, tables_layout(*), profiles(*), order_items(*, menu_items(name, category_id, is_drink_stamp_eligible, menu_categories(name, is_drink_stamp_eligible)))')
                .eq('id', bookingId)
                .maybeSingle();

            if (error || !latestBooking) return;

            // Strict guards:
            // 1. activeBookingRef must still match bookingId
            // 2. if selectedTable is set, latestBooking's table_id must match selectedTable.id
            if (activeBookingRef.current?.id !== bookingId) return;
            if (selectedTable?.id && latestBooking.table_id && String(selectedTable.id) !== String(latestBooking.table_id)) {
                console.warn('[refreshActiveBookingItems] Discarding update: active table changed to', selectedTable.id, 'while update was for table', latestBooking.table_id);
                return;
            }

            setActiveBooking(latestBooking);
            if (activeBookingRef) activeBookingRef.current = latestBooking;

            const dbItems = (latestBooking.order_items || []).map(formatDbOrderItemToCart).filter(Boolean);

            // Preserve local draft items if they belong to this active session/table
            setCurrentOrder(prev => {
                const isSameBooking = activeBooking?.id && latestBooking?.id && String(activeBooking.id) === String(latestBooking.id);
                const isSameTable = (prev?.table?.id && latestBooking.table_id && String(prev.table.id) === String(latestBooking.table_id));
                const isBothPickup = (!prev?.table?.id && !latestBooking.table_id);
                const isSameSession = isSameBooking || isSameTable || isBothPickup;

                if (!isSameSession && prev?.table?.id) {
                    console.warn('[refreshActiveBookingItems] Discarding mismatched update: prev table', prev.table.id, 'vs booking table', latestBooking.table_id);
                    return prev;
                }
                const localDraftItems = isSameSession ? (prev?.items || []).filter(i => !i.db_id) : [];
                return {
                    ...prev,
                    table: latestBooking.tables_layout || prev.table,
                    customer: latestBooking.profiles?.display_name || latestBooking.pickup_contact_name || latestBooking.customer_name || prev.customer,
                    items: [...dbItems, ...localDraftItems]
                };
            });
        } catch (err) {
            console.warn('[refreshActiveBookingItems] Failed to sync latest items:', err);
        }
    };

    const pendingCheckDebounceRef = useRef(null);
    const isCheckingPendingRef = useRef(false);

    const checkPendingOrders = useCallback(async (immediate = false) => {
        if (!immediate) {
            if (pendingCheckDebounceRef.current) clearTimeout(pendingCheckDebounceRef.current);
            pendingCheckDebounceRef.current = setTimeout(() => {
                checkPendingOrders(true);
            }, 300);
            return;
        }

        if (isCheckingPendingRef.current) return;
        isCheckingPendingRef.current = true;
        try {
            const today = new Date();
            const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0).toISOString();

            const { data: pendingData, error } = await supabase
                .from('bookings')
                .select(`
                    id, tracking_token, table_id, booking_type, order_type, booking_time, created_at, status, source, staff_remark,
                    customer_note, pax, deposit_amount, total_amount, payment_slip_url,
                    slip_verified, slip_provider, slip_trans_ref, slip_verification_status,
                    pickup_contact_name, pickup_contact_phone,
                    profiles (display_name, phone_number),
                    tables_layout (table_name)
                `)
                .in('status', ['pending', 'confirmed'])
                .or(`status.eq.pending,payment_slip_url.not.is.null,staff_remark.ilike.%[CALL_STAFF]%`)
                .or(`booking_time.gte.${startOfToday},created_at.gte.${startOfToday}`)
                .order('booking_time', { ascending: false });
            
            if (!error && pendingData) {
                // Filter relevant orders: pending bookings + incoming online pickup waiting for staff approval or slip review
                const pendingOnly = pendingData.filter(b => {
                    const sourceLower = (b.source || '').toLowerCase();
                    const remarkLower = (b.staff_remark || '').toLowerCase();
                    const isLineman = sourceLower === 'lineman' || remarkLower.includes('lineman');
                    const hasOnlineMarker = sourceLower === 'online' || sourceLower === 'line' || remarkLower.includes('[online_pickup]') || remarkLower.includes('easyslip') || !!b.payment_slip_url || (b.order_type || '').startsWith('hausmade');
                    const isExplicitInHouse = !isLineman && !hasOnlineMarker && (sourceLower === 'pos' || sourceLower === 'walk_in' || remarkLower.includes('walk-in') || remarkLower.includes('walk in') || b.booking_type === 'walk_in');
                    if (isExplicitInHouse) return false;

                    // All pending status orders require staff approval
                    if (b.status === 'pending') return true;

                    // If confirmed but has attached slip that is not yet verified or staff remark lacks acknowledgment
                    const hasSlip = !!b.payment_slip_url;
                    const isStaffVerified = remarkLower.includes('[slip_verified]') || remarkLower.includes('[staff_confirmed]') || remarkLower.includes('[staff_accepted]');
                    const isEasySlipVerified = Boolean(b.slip_verified || remarkLower.includes('easyslip'));
                    if (hasSlip && !isStaffVerified && !isEasySlipVerified) return true;

                    // EasySlip auto-verified online pickup / delivery orders that haven't been accepted/cooked by staff yet
                    if (b.status === 'confirmed' && !isStaffVerified && (b.booking_type === 'pickup' || (b.order_type || '').startsWith('hausmade') || isLineman)) {
                        return true;
                    }

                    return false;
                });

                // Lazy-load order items ONLY for the actual pending bookings (avoids downloading order items of all today's orders)
                if (pendingOnly.length > 0) {
                    try {
                        const pendingIds = pendingOnly.map(b => b.id);
                        const { data: itemsData } = await supabase
                            .from('order_items')
                            .select('id, booking_id, quantity, price_at_time, custom_name, menu_items (name)')
                            .in('booking_id', pendingIds);
                        if (itemsData) {
                            const itemsByBooking = new Map();
                            itemsData.forEach(item => {
                                if (!itemsByBooking.has(item.booking_id)) itemsByBooking.set(item.booking_id, []);
                                itemsByBooking.get(item.booking_id).push(item);
                            });
                            pendingOnly.forEach(b => {
                                b.order_items = itemsByBooking.get(b.id) || [];
                            });
                        }
                    } catch (e) {
                        console.warn('[Pending Check] Error attaching order items:', e);
                    }
                }

                // Do NOT call stopStaffCallLoop(null, true) here because pendingData only queries
                // status IN ('pending', 'confirmed') and excludes 'seated' tables and free-table staff calls.

                // Only trigger state updates if pending bookings signature actually changed (avoids 15-second re-render storms)
                const newIdsSignature = pendingOnly.map(b => `${b.id}:${b.status}:${b.payment_slip_url ? 1 : 0}`).join('|');
                if (newIdsSignature !== prevPendingSignatureRef.current) {
                    prevPendingSignatureRef.current = newIdsSignature;
                    setPendingBookingsList(pendingOnly);
                    const count = pendingOnly.length;
                    const hasPending = count > 0;
                    setHasPendingOrders(hasPending);

                    // Calculate online/pickup/slip pending count for sidebar badge
                    const onlineCount = pendingOnly.filter(b => {
                        const sourceLower = (b.source || '').toLowerCase();
                        const remarkLower = (b.staff_remark || '').toLowerCase();
                        const nameLower = (b.profiles?.display_name || b.pickup_contact_name || b.customer_name || '').toLowerCase();
                        const isLineman = sourceLower === 'lineman' || remarkLower.includes('lineman') || nameLower.includes('line man') || nameLower.startsWith('lm-');
                        const hasOnlineMarker = sourceLower === 'online' || sourceLower === 'line' || remarkLower.includes('[online_pickup]') || remarkLower.includes('easyslip') || !!b.payment_slip_url || (b.order_type || '').startsWith('hausmade');
                        const isExplicitInHouse = !isLineman && !hasOnlineMarker && (sourceLower === 'pos' || sourceLower === 'walk_in' || remarkLower.includes('walk-in') || remarkLower.includes('walk in') || b.booking_type === 'walk_in');
                        if (isExplicitInHouse) return false;
                        const isOnline = isLineman || hasOnlineMarker || ((b.booking_type === 'pickup' || b.order_type === 'hausmade_pickup') && !isExplicitInHouse);
                        return isOnline;
                    }).length;
                    setOnlinePendingCount(onlineCount);

                    // Auto trigger pop-up overlay if new pending bookings arrive
                    if (count !== prevPendingCountRef.current) {
                        if (count > prevPendingCountRef.current) {
                            setShowPendingModal(true);
                        }
                        prevPendingCountRef.current = count;
                        setRefreshKey(prev => prev + 1);
                    }
                }
            }
        } catch (err) {
            console.error("Check pending orders failed:", err);
        } finally {
            isCheckingPendingRef.current = false;
        }
    }, []);

    const isCheckingUnprintedRef = useRef(false);

    const checkUnprintedQrOrders = useCallback(async () => {
        if (isCheckingUnprintedRef.current) return;
        if (typeof navigator !== 'undefined' && !navigator.onLine) return;

        isCheckingUnprintedRef.current = true;
        try {
            const today = new Date();
            const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0).toISOString();

            // Lightweight targeted query: only active bookings created today with status seated/pending
            const { data: activeQrBookings, error } = await supabase
                .from('bookings')
                .select(`
                    id, table_id, booking_type, order_type, status, source, staff_remark, slip_verified,
                    tables_layout (table_name),
                    order_items (*)
                `)
                .in('status', ['seated', 'pending'])
                .or(`booking_time.gte.${startOfToday},created_at.gte.${startOfToday}`)
                .order('created_at', { ascending: true });

            if (error || !activeQrBookings || activeQrBookings.length === 0) return;

            for (const b of activeQrBookings) {
                const remarkLower = (b.staff_remark || '').toLowerCase();
                const sourceLower = (b.source || '').toLowerCase();
                const isTableQr = Boolean(b.table_id) && (
                    sourceLower === 'qr' ||
                    remarkLower.includes('qr walk-in') ||
                    remarkLower.includes('[qr]') ||
                    (b.booking_type === 'walk_in' && !remarkLower.includes('[online]'))
                );
                // Only auto-print on-site Table QR orders (or already-seated dine-in bookings with QR additions)
                if (!isTableQr) continue;

                // Check unprinted items for this booking. The database flag (shared by every device)
                // wins over the local tracker, so a second terminal or a freshly installed APK
                // never reprints slips another device already printed.
                const items = b.order_items || [];
                const dbPrintedIds = items.filter(isDbPrinted).map(i => i.id);
                if (dbPrintedIds.length > 0) addLocallyPrintedIds(b.id, dbPrintedIds);
                const unprinted = filterLocallyUnprinted(b.id, items.filter(item => !isDbPrinted(item)));

                if (unprinted.length > 0) {
                    const isWaitingGpsApproval = b.status === 'pending' && remarkLower.includes('gps_unverified');
                    if (!isWaitingGpsApproval) {
                        console.log(`⚡ [Safety Heartbeat] Recovered unprinted QR order items for booking ${b.id} (${unprinted.length} items) - triggering auto-print & alert sound.`);
                        const tableName = b.tables_layout?.table_name || `โต๊ะ #${b.table_id || ''}`;
                        const qrItemAlertKey = getCanonicalOrderAlertKey(b.id);
                        if (checkEventDeduplication(qrItemAlertKey, 6000)) {
                            playOrderAlert(qrItemAlertKey, 1200, 3.4);
                            toast.custom((t) => renderPosToast(t, {
                                badge: 'QR ORDER · ออเดอร์เข้าใหม่',
                                title: `โต๊ะ ${tableName} สั่งอาหารผ่าน QR Code เข้ามาแล้ว`,
                                subtitle: 'แตะเพื่อเปิดดูโต๊ะนี้',
                                dot: 'emerald',
                                onClick: () => {
                                    toast.dismiss(qrItemAlertKey);
                                    if (b.table_id) {
                                        supabase.from('tables_layout').select('*').eq('id', b.table_id).single().then(({ data }) => {
                                            if (data && handleSelectTableRef.current) handleSelectTableRef.current(data);
                                        });
                                    }
                                }
                            }), { id: qrItemAlertKey, duration: 10000 });
                            pushNotifHistory('ORDER', 'QR Order', `โต๊ะ ${tableName} สั่งอาหารผ่าน QR Code เข้ามาแล้ว`, b.table_id);
                        }
                        await handleAutoPrintQROrder(b.id, tableName);
                    }
                }
            }
        } catch (err) {
            console.warn('[Safety Heartbeat] Error checking unprinted QR orders:', err);
        } finally {
            isCheckingUnprintedRef.current = false;
        }
    }, []);

    const isCheckingCallsRef = useRef(false);

    const checkStaffAndBillCalls = useCallback(async () => {
        if (isCheckingCallsRef.current) return;
        if (typeof navigator !== 'undefined' && !navigator.onLine) return;

        isCheckingCallsRef.current = true;
        try {
            // Free tables (no bill): recover staff calls the realtime broadcast may have missed
            try {
                const openCalls = await fetchOpenTableStaffCalls();
                if (openCalls.length > 0) {
                    let ackTimes = {};
                    try {
                        ackTimes = JSON.parse(localStorage.getItem('pos_ack_table_times') || '{}');
                    } catch (e) {}
                    for (const call of openCalls) {
                        const callTableId = call.table_id;
                        if (!callTableId || isStaffCallActiveFor(callTableId)) continue;
                        if (Date.now() - (ackTimes[callTableId] || 0) < 45000) continue;
                        const callTableName = call.table_name || `#${callTableId}`;
                        const callStaffKey = getCanonicalTableAlertKey('call_staff', callTableId, callTableId);
                        if (checkEventDeduplication(callStaffKey, 5000)) {
                            console.log(`🔊 [Safety Heartbeat] Recovered staff call from free table ${callTableName}`);
                            toast.custom((t) => renderPosToast(t, {
                                badge: 'CALL STAFF · เรียกพนักงาน',
                                title: `โต๊ะ ${callTableName} เรียกพนักงาน`,
                                subtitle: 'แตะเพื่อเปิดดูโต๊ะนี้',
                                dot: 'terracotta',
                                onClick: () => {
                                    stopStaffCallLoop(callTableId);
                                    supabase.from('tables_layout').select('*').eq('id', callTableId).single().then(({ data }) => {
                                        if (data && handleSelectTableRef.current) handleSelectTableRef.current(data);
                                    });
                                }
                            }), { id: callStaffKey, duration: Infinity });
                            pushNotifHistory('CALL_STAFF', 'Call Staff', `โต๊ะ ${callTableName} เรียกพนักงาน`, callTableId);
                            startStaffCallLoop(callTableId);
                            window.dispatchEvent(new CustomEvent('pos_table_call_staff', { detail: { tableId: callTableId } }));
                        }
                    }
                }
            } catch (e) {
                console.warn('[Safety Heartbeat] Free-table staff call check failed:', e);
            }

            const today = new Date();
            const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0).toISOString();

            const { data: callingBookings, error } = await supabase
                .from('bookings')
                .select('id, table_id, status, staff_remark, tables_layout(table_name)')
                .in('status', ['seated', 'pending', 'confirmed'])
                .or(`booking_time.gte.${startOfToday},created_at.gte.${startOfToday}`)
                .or('staff_remark.ilike.%[CALL_STAFF]%,staff_remark.ilike.%[CALL_BILL]%');

            if (error || !callingBookings || callingBookings.length === 0) return;

            let acknowledgedTimes = {};
            try {
                acknowledgedTimes = JSON.parse(localStorage.getItem('pos_ack_table_times') || '{}');
            } catch (e) {}

            for (const b of callingBookings) {
                const remark = b.staff_remark || '';
                const tableId = b.table_id;
                const tName = b.tables_layout?.table_name || (tableId ? `โต๊ะ #${tableId}` : 'หน้าร้าน');
                const lastAck = acknowledgedTimes[tableId] || 0;
                const isRecentlyAcked = Date.now() - lastAck < 45000;

                // Check Call Staff
                if (remark.includes('[CALL_STAFF]') && !isRecentlyAcked && !isStaffCallActiveFor(tableId || b.id)) {
                    const callStaffKey = getCanonicalTableAlertKey('call_staff', tableId, b.id || tableId);
                    if (checkEventDeduplication(callStaffKey, 5000)) {
                        console.log(`🔊 [Safety Heartbeat] Recovered active Call Staff for Table ${tName}`);
                        toast.custom((t) => renderPosToast(t, {
                            badge: 'CALL STAFF · เรียกพนักงาน',
                            title: `โต๊ะ ${tName} เรียกพนักงาน`,
                            subtitle: 'แตะเพื่อเปิดดูโต๊ะนี้',
                            dot: 'terracotta',
                            onClick: () => {
                                if (tableId) stopStaffCallLoop(tableId);
                                if (b.id) stopStaffCallLoop(b.id);
                                if (tableId) {
                                    supabase.from('tables_layout').select('*').eq('id', tableId).single().then(({ data }) => {
                                        if (data && handleSelectTableRef.current) handleSelectTableRef.current(data);
                                    });
                                }
                            }
                        }), { id: callStaffKey, duration: Infinity });
                        pushNotifHistory('CALL_STAFF', 'Call Staff', `โต๊ะ ${tName} เรียกพนักงาน`, tableId);
                        startStaffCallLoop(tableId || b.id);
                    }
                }

                // Check Call Bill
                if (remark.includes('[CALL_BILL]') && !isRecentlyAcked) {
                    const callBillKey = getCanonicalTableAlertKey('call_bill', tableId, b.id || tableId);
                    if (checkEventDeduplication(callBillKey, 5000)) {
                        console.log(`🔊 [Safety Heartbeat] Recovered active Call Bill for Table ${tName}`);
                        toast.custom((t) => renderPosToast(t, {
                            badge: 'CALL BILL · เรียกเช็คบิล',
                            title: `โต๊ะ ${tName} เรียกเช็คบิล`,
                            subtitle: 'แตะเพื่อเปิดดูและเตรียมบิล',
                            dot: 'terracotta',
                            onClick: () => {
                                if (tableId) {
                                    supabase.from('tables_layout').select('*').eq('id', tableId).single().then(({ data }) => {
                                        if (data && handleSelectTableRef.current) handleSelectTableRef.current(data);
                                    });
                                }
                            }
                        }), { id: callBillKey, duration: 10000 });
                        pushNotifHistory('CALL_BILL', 'Call Bill', `โต๊ะ ${tName} เรียกเช็คบิล`, tableId);
                        playBillAlert(callBillKey);
                    }
                }
            }
        } catch (err) {
            console.warn('[Safety Heartbeat] Error checking staff/bill calls:', err);
        } finally {
            isCheckingCallsRef.current = false;
        }
    }, []);

    useEffect(() => {
        // Request Screen Wake Lock for POS Android APK / Tablet
        requestWakeLock().catch(() => {});

        // Init online printer & slip config sync (pulls online master config & listens for realtime updates)
        const cleanupPrinterSync = initPrinterConfigSync();

        // Drop print trackers of bills older than 3 days so localStorage never fills up
        pruneLocalPrintTracker();

        // Apply this device's POS text size (bigger by default on the 1920px Sunmi screen)
        applyPosTextScale();
        prewarmPrintOptionMap();

        // 1. Initial pending & unprinted orders safety heartbeat
        const isHeartbeatRunningRef = { current: false };

        // While realtime is connected it already delivers order/bill events instantly, so the three
        // safety queries only need to run every SAFETY_POLL_HEALTHY_MS. When the socket is down they
        // run on every tick. Cuts steady-state polling ~3x on low-power terminals (Sunmi D2s).
        // 30s, not 10s: the POS stays on around the clock, and at 10s it sent ~17,000 requests a day
        // per device with nothing to find (measured 2026-11-19). A missed realtime event is now
        // recovered within 30s; a dropped socket is still polled on every tick.
        const SAFETY_POLL_HEALTHY_MS = 30000;
        const lastFullHeartbeatRef = { current: 0 };

        const runSafetyHeartbeat = async (force = false) => {
            if (isHeartbeatRunningRef.current) return;
            if (typeof navigator !== 'undefined' && !navigator.onLine) return;

            isHeartbeatRunningRef.current = true;
            try {
                // Realtime health auto-revival: if WebSocket socket dropped silently, re-establish connection immediately
                let realtimeHealthy = false;
                if (supabase.realtime && typeof supabase.realtime.isConnected === 'function') {
                    realtimeHealthy = supabase.realtime.isConnected();
                    if (!realtimeHealthy) {
                        console.warn('⚡ [Safety Heartbeat] Supabase Realtime socket is disconnected. Reviving connection...');
                        try { supabase.realtime.connect(); } catch (e) {}
                    }
                }

                if (force !== true && realtimeHealthy && Date.now() - lastFullHeartbeatRef.current < SAFETY_POLL_HEALTHY_MS) {
                    return;
                }
                lastFullHeartbeatRef.current = Date.now();
                prewarmPOSBroadcastChannel();

                await Promise.allSettled([
                    checkPendingOrders(true),
                    checkUnprintedQrOrders(),
                    checkStaffAndBillCalls(),
                    runStaffRemovalSlips()
                ]);
            } catch (e) {
                console.warn('[Safety Heartbeat] Execution error:', e);
            } finally {
                isHeartbeatRunningRef.current = false;
            }
        };

        runSafetyHeartbeat();

        let heartbeatInterval = null;

        const startHeartbeat = (intervalMs) => {
            if (heartbeatInterval) clearInterval(heartbeatInterval);
            heartbeatInterval = setInterval(runSafetyHeartbeat, intervalMs);
        };

        // Safety heartbeat tick: every 3.5s in foreground (fast recovery if the WebSocket drops), 8s in background.
        // Each tick is cheap; the DB queries are throttled by SAFETY_POLL_HEALTHY_MS while realtime is healthy.
        const updateHeartbeatMode = () => {
            const isVisible = document.visibilityState === 'visible';
            startHeartbeat(isVisible ? 3500 : 8000);
        };

        updateHeartbeatMode();

        // Android Foreground Wakeup / Network Reconnect Listener
        const handleForegroundWakeup = () => {
            updateHeartbeatMode();
            if (document.visibilityState === 'visible') {
                console.log('⚡ [POS Lifecycle] App foregrounded. Synchronizing data & audio...');
                unlockAudioEngine();
                prewarmPOSBroadcastChannel();
                runSafetyHeartbeat(true);
                triggerDebouncedRefresh();
            }
        };

        const handleOnlineStatus = () => {
            console.log('⚡ [POS Network] Network restored online. Synchronizing...');
            unlockAudioEngine();
            prewarmPOSBroadcastChannel();
            runSafetyHeartbeat(true);
            triggerDebouncedRefresh();
        };

        document.addEventListener('visibilitychange', handleForegroundWakeup);
        window.addEventListener('focus', handleForegroundWakeup);
        window.addEventListener('pageshow', handleForegroundWakeup);
        window.addEventListener('online', handleOnlineStatus);

        // Realtime sync: Auto-update draft cart item prices when menu items change
        const handlePosMenuUpdated = (e) => {
            const updatedMenuItems = e.detail?.items || [];
            if (!updatedMenuItems || updatedMenuItems.length === 0) return;
            
            const priceMap = new Map();
            updatedMenuItems.forEach(item => {
                priceMap.set(item.id, parseFloat(item.price) || 0);
            });

            setCurrentOrder(prev => {
                if (!prev?.items || prev.items.length === 0) return prev;
                let hasChanges = false;
                const newItems = prev.items.map(cartItem => {
                    // Only update unsubmitted draft items without db_id or is_reward
                    if (cartItem.db_id || cartItem.is_reward) return cartItem;
                    const lookupId = cartItem.menu_item_id || cartItem.id;
                    if (priceMap.has(lookupId)) {
                        const newPrice = priceMap.get(lookupId);
                        if (cartItem.price !== newPrice) {
                            hasChanges = true;
                            return { ...cartItem, price: newPrice };
                        }
                    }
                    return cartItem;
                });
                return hasChanges ? { ...prev, items: newItems } : prev;
            });
        };
        window.addEventListener('pos-menu-updated', handlePosMenuUpdated);

        return () => {
            if (heartbeatInterval) clearInterval(heartbeatInterval);
            if (autoPrintDebounceTimersRef.current) {
                autoPrintDebounceTimersRef.current.forEach(timer => clearTimeout(timer));
                autoPrintDebounceTimersRef.current.clear();
            }
            if (window.activeBookingSyncDebounceTimer) {
                clearTimeout(window.activeBookingSyncDebounceTimer);
                window.activeBookingSyncDebounceTimer = null;
            }
            document.removeEventListener('visibilitychange', handleForegroundWakeup);
            window.removeEventListener('focus', handleForegroundWakeup);
            window.removeEventListener('pageshow', handleForegroundWakeup);
            window.removeEventListener('online', handleOnlineStatus);
            window.removeEventListener('pos-menu-updated', handlePosMenuUpdated);
            if (cleanupPrinterSync) cleanupPrinterSync();
        };
    }, [requestWakeLock, triggerDebouncedRefresh]);

    const [attachedMemberCrm, setAttachedMemberCrm] = useState(null);

    const handleDetachCrmCustomer = useCallback(() => {
        setAttachedMemberCrm(null);
        if (activeBooking && activeBooking.id) {
            setActiveBooking(prev => prev ? { ...prev, user_id: null, profiles: null } : prev);
        }
        toast.info("ยกเลิกการผูกสมาชิกแล้ว");
    }, [activeBooking]);

    useEffect(() => {
        const fetchAttachedMemberCrm = async () => {
            if (!activeBooking) {
                return; // Preserve attached member for Walk-in drafts
            }
            if (!activeBooking.user_id) {
                // If user attached member manually in draft state, keep it. Only clear if switching active booking with no user_id
                if (activeBooking.id && attachedMemberCrm && attachedMemberCrm.id !== activeBooking.user_id) {
                    setAttachedMemberCrm(null);
                }
                return;
            }
            try {
                let profileData = activeBooking.profiles;
                if (!profileData) {
                    const { data: pData } = await supabase
                        .from('profiles')
                        .select('*')
                        .eq('id', activeBooking.user_id)
                        .maybeSingle();
                    profileData = pData;
                }
                const { data, error } = await supabase.rpc('get_member_tier_details', { p_user_id: activeBooking.user_id });
                if (profileData) {
                    const tierDetails = (!error && data && data.length > 0) ? data[0] : {};
                    setAttachedMemberCrm({ ...profileData, ...tierDetails });
                } else if (!error && data && data.length > 0) {
                    setAttachedMemberCrm({ id: activeBooking.user_id, ...data[0] });
                }
            } catch (err) {
                console.error("Failed to load attached member CRM:", err);
            }
        };
        fetchAttachedMemberCrm();
    }, [activeBooking]);

    // Repeating Sound Alert when pending orders exist & modal is shown (instant stop when modal is closed or orders accepted)
    useEffect(() => {
        if (!hasPendingOrders || !showPendingModal) return;

        // Play high-impact order alert with noti1.mp3
        playOrderAlert('pending_orders_loop', 1000, 3.2);

        // Repeat every 15 seconds if pending modal remains open & unhandled (capped to 2 repeats to prevent infinite ringing)
        let repeatCount = 0;
        const soundInterval = setInterval(() => {
            repeatCount++;
            if (repeatCount >= 2) {
                clearInterval(soundInterval);
                return;
            }
            playOrderAlert('pending_orders_loop', 1000, 3.2);
        }, 15000);

        return () => {
            clearInterval(soundInterval);
        };
    }, [hasPendingOrders, showPendingModal]);

    const playSystemAlertSound = (eventKey = null) => {
        playOrderAlert(eventKey, 800, 3.2);
    };

    const playQRAlertSound = () => {
        playDoorbellAlert('qr_doorbell');
    };

    const renderPosToast = (t, {
        badge,
        title,
        subtitle = 'แตะเพื่อเปิดดูข้อมูล',
        dot = 'emerald',
        onClick
    }) => {
        // Flat ink block: no border, no shadow. The dot carries the alert type
        // (terracotta = needs staff now, olive = new order / info, neutral = cancelled).
        const dotColor = dot === 'terracotta'
            ? 'bg-[var(--error-red)]'
            : dot === 'neutral'
                ? 'bg-[var(--color-neutral)]'
                : 'bg-[oklch(62%_0.11_140)]';

        return (
            <div
                className="w-[var(--width)] max-w-[calc(100vw-32px)] bg-[var(--color-ink)] text-[var(--color-paper)] rounded-[10px] px-4 py-3 flex flex-col gap-1.5 font-sans select-none cursor-pointer transition-transform duration-150 active:scale-[0.98] touch-manipulation"
                onClick={() => {
                    toast.dismiss(t);
                    if (onClick) onClick();
                }}
            >
                <div className="flex justify-between items-center gap-3">
                    <span className="text-[10px] leading-[1.6] font-mono font-bold uppercase tracking-widest text-[var(--color-rule)]">
                        {badge}
                    </span>
                    <span className={`w-2 h-2 rounded-full ${dotColor} shrink-0`} />
                </div>
                <div className="text-sm font-bold leading-[1.6]">
                    {title}
                </div>
                {subtitle && (
                    <div className="text-[11px] font-mono text-[var(--color-rule)] leading-[1.6]">
                        {subtitle}
                    </div>
                )}
            </div>
        );
    };

    useEffect(() => {
        let tablesMap = {};
        let activeChannel = null;
        let reconnectTimer = null;
        let isUnmounted = false;

        const loadTablesMap = async () => {
            try {
                const { data } = await supabase.from('tables_layout').select('id, table_name');
                if (data && !isUnmounted) {
                    data.forEach(t => {
                        tablesMap[t.id] = t.table_name;
                    });
                }
            } catch (e) {}
        };
        loadTablesMap();

        const handleIncomingBroadcast = async ({ event, payload }) => {
            // A waiter lowered or removed an item from their phone: print the cancel / reduce slip here
            if (event === 'staff_item_changed') {
                runStaffRemovalSlips();
                if (payload?.booking_id && activeBookingRef.current?.id === payload.booking_id) {
                    refreshActiveBookingItems(payload.booking_id);
                }
                return;
            }
            if (event === 'qr_order_created') {
                console.log('⚡ [Realtime POS] Instant broadcast qr_order_created received:', payload);
                const bId = payload?.booking_id;
                const tId = payload?.table_id;
                const tName = payload?.table_name || (tId ? tablesMap[tId] : null) || `โต๊ะ #${tId || ''}`;
                const isGpsVerified = payload?.gps_verified !== false && !payload?.needs_approval;
                const qrItemAlertKey = getCanonicalOrderAlertKey(bId) || getCanonicalTableAlertKey('table_order', tId);

                if (checkEventDeduplication(qrItemAlertKey, 6000)) {
                    console.log(`🔊 [POS Alert] Instant chime for QR order: ${bId}, isGpsVerified: ${isGpsVerified}`);
                    playOrderAlert(qrItemAlertKey, 1200, 3.4);

                    if (!isGpsVerified) {
                        // GPS UNVERIFIED -> Requires staff approval before kitchen ticket is printed!
                        toast.custom((t) => renderPosToast(t, {
                            badge: 'GPS UNVERIFIED · รอพนักงานอนุมัติ',
                            title: `โต๊ะ ${tName} ส่งออเดอร์ (GPS ไม่ผ่าน - รออนุมัติ)`,
                            subtitle: `มี ${payload?.items_count || 1} รายการ · แตะเพื่อเปิดดูโต๊ะและอนุมัติ`,
                            dot: 'terracotta',
                            onClick: () => {
                                toast.dismiss(qrItemAlertKey);
                                if (tId) {
                                    supabase.from('tables_layout').select('*').eq('id', tId).single().then(({ data }) => {
                                        if (data) handleSelectTable(data);
                                    });
                                }
                            }
                        }), { id: qrItemAlertKey, duration: 15000 });
                        pushNotifHistory('ORDER', 'QR Order (Needs Approval)', `โต๊ะ ${tName} สั่งอาหาร (GPS ไม่ผ่าน - รออนุมัติ)`, tId);
                    } else {
                        toast.custom((t) => renderPosToast(t, {
                            badge: 'QR ORDER · ออเดอร์เข้าใหม่',
                            title: `โต๊ะ ${tName} สั่งอาหารผ่าน QR Code เข้ามาแล้ว`,
                            subtitle: 'แตะเพื่อเปิดดูโต๊ะนี้',
                            dot: 'emerald',
                            onClick: () => {
                                toast.dismiss(qrItemAlertKey);
                                if (tId) {
                                    supabase.from('tables_layout').select('*').eq('id', tId).single().then(({ data }) => {
                                        if (data) handleSelectTable(data);
                                    });
                                }
                            }
                        }), { id: qrItemAlertKey, duration: 10000 });
                        pushNotifHistory('ORDER', 'QR Order', `โต๊ะ ${tName} สั่งอาหารผ่าน QR Code เข้ามาแล้ว`, tId);
                    }
                }

                // Auto-print ONLY for verified GPS orders; unverified orders wait for staff approval!
                if (bId && isGpsVerified) {
                    scheduleAutoPrint(bId, tName, 400);
                }

                // If currently viewing this table, sync order items immediately
                if (activeBookingRef.current?.id === bId) {
                    refreshActiveBookingItems(bId);
                }

                // 0ms Optimistic table update (< 50ms instant floorplan reaction)
                if (tId) {
                    if (isGpsVerified) {
                        window.dispatchEvent(new CustomEvent('pos_table_occupied', { 
                            detail: { 
                                tableId: tId, 
                                booking: { id: bId, table_id: tId, status: 'seated', staff_remark: '[QR]' } 
                            } 
                        }));
                    } else {
                        window.dispatchEvent(new CustomEvent('pos_table_pending', { 
                            detail: { 
                                tableId: tId, 
                                booking: { id: bId, table_id: tId, status: 'pending', staff_remark: '[WAITING_APPROVAL] [GPS_UNVERIFIED]' } 
                            } 
                        }));
                    }
                    window.dispatchEvent(new CustomEvent('pos_table_new_order', { detail: { tableId: tId, bookingId: bId } }));
                }

                checkPendingOrders();
                triggerDebouncedRefresh();
            } else if (event === 'call_staff') {
                console.log('⚡ [Realtime POS] Instant broadcast call_staff received:', payload);
                const tId = payload?.table_id;
                const bId = payload?.booking_id;
                const tName = payload?.table_name || (tId ? tablesMap[tId] : null) || `โต๊ะ #${tId || ''}`;
                const callStaffKey = getCanonicalTableAlertKey('call_staff', tId, bId || tId);

                // Suppress staff call if the associated booking was voided or closed
                if (bId && isValidUuid(bId)) {
                    try {
                        const { data: bCheck } = await supabase
                            .from('bookings')
                            .select('id, status')
                            .eq('id', bId)
                            .maybeSingle();
                        if (bCheck && ['void', 'cancelled', 'completed', 'no_show'].includes(bCheck.status)) {
                            console.warn(`[Realtime POS] Suppressed call_staff from voided/closed booking: ${bId}`);
                            return;
                        }
                    } catch (e) {}
                }

                if (checkEventDeduplication(callStaffKey, 5000)) {
                    toast.custom((t) => renderPosToast(t, {
                        badge: 'CALL STAFF · เรียกพนักงาน',
                        title: `โต๊ะ ${tName} เรียกพนักงาน`,
                        subtitle: 'แตะเพื่อเปิดดูโต๊ะนี้',
                        dot: 'terracotta',
                        onClick: () => {
                            if (tId) stopStaffCallLoop(tId);
                            if (bId) stopStaffCallLoop(bId);
                            if (tId) {
                                supabase.from('tables_layout').select('*').eq('id', tId).single().then(({ data }) => {
                                    if (data) handleSelectTable(data);
                                });
                            }
                        }
                    }), { id: callStaffKey, duration: Infinity });
                    pushNotifHistory('CALL_STAFF', 'Call Staff', `โต๊ะ ${tName} เรียกพนักงาน`, tId);
                    startStaffCallLoop(tId || bId);
                }
                if (tId) {
                    window.dispatchEvent(new CustomEvent('pos_table_call_staff', { detail: { tableId: tId } }));
                }
                checkPendingOrders();
                triggerDebouncedRefresh();
            } else if (event === 'call_bill') {
                console.log('⚡ [Realtime POS] Instant broadcast call_bill received:', payload);
                const tId = payload?.table_id;
                const bId = payload?.booking_id;
                const tName = payload?.table_name || (tId ? tablesMap[tId] : null) || `โต๊ะ #${tId || ''}`;
                const callBillKey = getCanonicalTableAlertKey('call_bill', tId, bId || tId);

                // Suppress bill call if the associated booking was voided or closed
                if (bId && isValidUuid(bId)) {
                    try {
                        const { data: bCheck } = await supabase
                            .from('bookings')
                            .select('id, status')
                            .eq('id', bId)
                            .maybeSingle();
                        if (bCheck && ['void', 'cancelled', 'completed', 'no_show'].includes(bCheck.status)) {
                            console.warn(`[Realtime POS] Suppressed call_bill from voided/closed booking: ${bId}`);
                            return;
                        }
                    } catch (e) {}
                }

                if (checkEventDeduplication(callBillKey, 5000)) {
                    toast.custom((t) => renderPosToast(t, {
                        badge: 'CALL BILL · เรียกเช็คบิล',
                        title: `โต๊ะ ${tName} เรียกเช็คบิล`,
                        subtitle: 'แตะเพื่อเปิดดูและเตรียมบิล',
                        dot: 'terracotta',
                        onClick: () => {
                            if (tId) {
                                supabase.from('tables_layout').select('*').eq('id', tId).single().then(({ data }) => {
                                    if (data) handleSelectTable(data);
                                });
                            }
                        }
                    }), { id: callBillKey, duration: 10000 });
                    pushNotifHistory('CALL_BILL', 'Call Bill', `โต๊ะ ${tName} เรียกเช็คบิล`, tId);
                    playBillAlert(callBillKey);
                }
                if (tId) {
                    window.dispatchEvent(new CustomEvent('pos_table_call_bill', { detail: { tableId: tId } }));
                }
                checkPendingOrders();
                triggerDebouncedRefresh();
            } else if (event === 'online_order_created') {
                console.log('⚡ [Realtime POS] Instant broadcast online_order_created received:', payload);
                const bId = payload?.booking_id;
                const bType = payload?.booking_type || 'order';
                const custName = payload?.customer_name || 'ลูกค้าออนไลน์';
                const isPickup = bType === 'pickup';
                const label = isPickup ? `รับกลับ: ${custName}` : `จองโต๊ะ: ${custName}`;
                const dt = formatPosDateTime(payload?.booking_time || new Date());
                const dtText = payload?.booking_time ? `${isPickup ? 'นัดรับ' : 'เวลาจอง'}: ${dt.shortText}` : `ทำรายการ: ${dt.compactText}`;
                const eventKey = getCanonicalOrderAlertKey(bId) || `order_${Date.now()}`;

                if (checkEventDeduplication(eventKey, 5000)) {
                    playOrderAlert(eventKey, 1200, 3.4);
                    toast.custom((t) => renderPosToast(t, {
                        badge: isPickup ? 'ONLINE PICKUP · สั่งรับกลับ' : 'ONLINE BOOKING · จองโต๊ะ',
                        title: `${label} เข้ามาใหม่ (฿${(payload?.total_amount || 0).toLocaleString()})`,
                        subtitle: `${dtText} · แตะเพื่อเปิดดู`,
                        dot: 'terracotta',
                        onClick: () => {
                            setView('online_hub');
                        }
                    }), { id: eventKey, duration: 10000 });
                    pushNotifHistory('ONLINE_ORDER', isPickup ? 'Online Pickup' : 'Online Booking', `${label} · ${dtText} (฿${(payload?.total_amount || 0).toLocaleString()})`, null);
                    setShowPendingModal(true);
                }

                checkPendingOrders();
                triggerDebouncedRefresh();
            } else if (event === 'payment_slip_uploaded') {
                console.log('⚡ [Realtime POS] Instant broadcast payment_slip_uploaded received:', payload);
                const bId = payload?.booking_id;
                const slipEventKey = getCanonicalSlipAlertKey(bId);
                if (checkEventDeduplication(slipEventKey, 5000)) {
                    const dt = formatPosDateTime(new Date());
                    playSlipAlert(slipEventKey);
                    toast.custom((t) => renderPosToast(t, {
                        badge: 'PAYMENT SLIP · มีสลิปใหม่รอตรวจ',
                        title: `มีสลิปโอนเงินแนบเข้ามา (฿${(payload?.total_amount || 0).toLocaleString()})`,
                        subtitle: `เวลาแนบ: ${dt.compactText} · แตะเพื่อเปิดตรวจสลิป`,
                        dot: 'emerald',
                        onClick: () => {
                            setView('online_hub');
                        }
                    }), { id: slipEventKey, duration: 10000 });
                    pushNotifHistory('SLIP', 'Payment Uploaded', `มีสลิปโอนเงินแนบเข้ามา (฿${(payload?.total_amount || 0).toLocaleString()})`, null);
                    setShowPendingModal(true);
                }
                checkPendingOrders();
                triggerDebouncedRefresh();
                triggerDebouncedShiftSummary();
            } else if (event === 'customer_arrived') {
                console.log('⚡ [Realtime POS] Instant broadcast customer_arrived received:', payload);
                const bId = payload?.booking_id;
                const arrivedKey = `${bId || 'unknown'}_ARRIVED`;
                if (checkEventDeduplication(arrivedKey, 8000)) {
                    const customerName = payload?.customer_name || 'ลูกค้า';
                    const tName = payload?.table_name ? ` (โต๊ะ ${payload.table_name})` : '';
                    const dt = formatPosDateTime(new Date());
                    toast.custom((t) => renderPosToast(t, {
                        badge: 'CUSTOMER ARRIVED · ลูกค้ามาถึง',
                        title: `ลูกค้า ${customerName}${tName} มาถึงหน้าร้านแล้ว`,
                        subtitle: `เวลาแจ้ง: ${dt.compactText} · แตะเพื่อเปิดดู`,
                        dot: 'emerald',
                        onClick: () => {
                            setView('online_hub');
                        }
                    }), { id: arrivedKey, duration: 15000 });
                    pushNotifHistory('ARRIVED', 'Customer Arrived', `ลูกค้า ${customerName}${tName} แจ้งมาถึงร้านแล้ว`, null);
                    playDoorbellAlert(arrivedKey);
                }
                checkPendingOrders();
                triggerDebouncedRefresh();
            } else if (event === 'online_order_status_updated') {
                if (payload?.status === 'cancelled' && payload?.booking_id) {
                    const cancelKey = `${payload.booking_id}_CANCELLED`;
                    if (checkEventDeduplication(cancelKey, 8000)) {
                        toast.custom((t) => renderPosToast(t, {
                            badge: 'CANCELLED · ยกเลิกการจอง',
                            title: `รายการจอง/ออเดอร์ #${String(payload.booking_id).slice(0, 8)} ถูกยกเลิก`,
                            subtitle: 'แตะเพื่อดูใน Online Hub',
                            dot: 'neutral',
                            onClick: () => {
                                setView('online_hub');
                            }
                        }), { id: cancelKey, duration: 12000 });
                        playDoorbellAlert(cancelKey);
                    }
                }
                checkPendingOrders();
                triggerDebouncedRefresh();
                triggerDebouncedShiftSummary();
            } else if (event === 'table_moved' || event === 'bills_merged') {
                triggerDebouncedRefresh();
                triggerDebouncedShiftSummary();
            }
        };

        const unsubscribeBroadcast = subscribePOSBroadcast(handleIncomingBroadcast);

        // Short-lived in-memory promise cache for order_items INSERT -> bookings lookup to prevent N+1 query storms
        const bookingLookupCache = new Map();
        const getCachedBookingForItems = (bId) => {
            if (!bId || !isValidUuid(bId)) return Promise.resolve(null);
            const key = String(bId);
            const cached = bookingLookupCache.get(key);
            if (cached && (Date.now() - cached.ts < 3000)) {
                return cached.promise;
            }
            const promise = supabase.from('bookings')
                .select('id, tracking_token, table_id, staff_remark, source, booking_type, order_type, status, pickup_contact_name, payment_slip_url, slip_verified, tables_layout(table_name)')
                .eq('id', bId)
                .maybeSingle()
                .then(({ data }) => data)
                .catch(() => null);
            bookingLookupCache.set(key, { ts: Date.now(), promise });
            if (bookingLookupCache.size > 50) {
                const oldestKey = bookingLookupCache.keys().next().value;
                bookingLookupCache.delete(oldestKey);
            }
            return promise;
        };

        const setupMasterDbChannel = () => {
            if (isUnmounted) return;
            if (activeChannel) {
                const staleChannel = activeChannel;
                activeChannel = null;
                try {
                    supabase.removeChannel(staleChannel);
                } catch (e) {}
            }

            const dbChannelName = `pos-master-db-${Date.now()}`;
            const notifyChannel = supabase.channel(dbChannelName)
                .on('postgres_changes', { 
                    event: '*', 
                    schema: 'public', 
                    table: 'tables_layout' 
                }, () => {
                    loadTablesMap();
                    triggerDebouncedRefresh();
                })
                .on('postgres_changes', { 
                    event: '*', 
                    schema: 'public', 
                    table: 'bookings' 
                }, async (payload) => {
                    checkPendingOrders();
                    triggerDebouncedRefresh();
                    triggerDebouncedShiftSummary();
                    const { eventType, new: newRow, old: oldRow } = payload;
                    const bookingId = newRow?.id || oldRow?.id;
                    if (!bookingId) return;

                    const tableId = newRow?.table_id || oldRow?.table_id || null;
                    const sourceLower = (newRow?.source || oldRow?.source || '').toLowerCase();
                    const remarkLower = (newRow?.staff_remark || oldRow?.staff_remark || '').toLowerCase();
                    const isQr = sourceLower === 'qr' || remarkLower.includes('qr walk-in') || remarkLower.includes('qr order') || remarkLower.includes('[qr]');
                    const isLineman = sourceLower === 'lineman' || remarkLower.includes('lineman');
                    const hasOnlineMarker = isQr || sourceLower === 'online' || sourceLower === 'line' || remarkLower.includes('[online_pickup]') || remarkLower.includes('easyslip') || !!newRow?.payment_slip_url || (newRow?.order_type || '').startsWith('hausmade');
                    const isExplicitInHouse = !isQr && !isLineman && !hasOnlineMarker && (sourceLower === 'pos' || sourceLower === 'walk_in' || remarkLower.includes('walk-in') || remarkLower.includes('walk in') || newRow?.booking_type === 'walk_in');
                    
                    const isWalkInPickup = newRow?.booking_type === 'pickup' && isExplicitInHouse;
                    const isOnlinePickup = (newRow?.booking_type === 'pickup' || (!tableId && (sourceLower === 'online' || remarkLower.includes('[online_pickup]')))) && !isExplicitInHouse;
                    const isOnlineBooking = !isQr && (sourceLower === 'online' || sourceLower === 'line' || remarkLower.includes('online')) && !isExplicitInHouse;
                    const tableName = tableId ? (tablesMap[tableId] || `Table #${tableId}`) : (isOnlinePickup || isWalkInPickup ? 'รับกลับ (Pickup)' : 'Online Order');

                    const callBillKey = getCanonicalTableAlertKey('call_bill', tableId, bookingId);
                    const callStaffKey = getCanonicalTableAlertKey('call_staff', tableId, bookingId);
                    const pendingOrderKey = getCanonicalOrderAlertKey(bookingId);
                    const slipReceivedKey = getCanonicalSlipAlertKey(bookingId);

                    if (eventType === 'INSERT') {
                        const bIdStr = String(bookingId);
                        const lastLocalSubmission = localStaffSubmittedBookingsRef.current.get(bIdStr);
                        const isLocalStaffSubmission = Boolean(
                            submittingOrderRef.current || 
                            (lastLocalSubmission && (Date.now() - lastLocalSubmission < 30000))
                        );

                        // In-store walk-in pickup or walk-in table created right here at POS: do not fire online toast or modal
                        if (isLocalStaffSubmission || isWalkInPickup || isExplicitInHouse || isStaffKeyedLinemanBooking(newRow)) {
                            return;
                        }

                        // Only auto-print on INSERT for on-site Table QR orders (never for future unseated online table reservations)
                        if (tableId && isQr && !isOnlineBooking) {
                            scheduleAutoPrint(bookingId, tableName, 400);
                        }

                        if (newRow.status === 'pending' || sourceLower === 'qr' || remarkLower.includes('qr') || isOnlinePickup || isOnlineBooking || isLineman) {
                            if (checkEventDeduplication(pendingOrderKey, 6000)) {
                                const dt = formatPosDateTime(newRow.booking_time || newRow.created_at || new Date());
                                const dtInfo = isOnlinePickup
                                    ? `นัดรับ: ${dt.shortText}`
                                    : (isOnlineBooking ? `เวลาจอง: ${dt.shortText}` : `เวลา: ${dt.compactText}`);
                                const toastBadge = isOnlinePickup ? 'PICKUP ONLINE · รับกลับ' : (isOnlineBooking ? 'ONLINE BOOKING · จองโต๊ะ' : 'NEW ORDER · อาหารเข้าใหม่');
                                const toastTitle = isOnlinePickup 
                                    ? `ออเดอร์รับกลับ #${getShortBookingId(newRow)} ส่งเข้ามาแล้ว` 
                                    : (isOnlineBooking ? `จองโต๊ะ ${tableName} (${newRow.pickup_contact_name || newRow.customer_name || 'ลูกค้าออนไลน์'})` : `โต๊ะ ${tableName} สั่งอาหารเข้าห้องครัวแล้ว`);

                                toast.custom((t) => renderPosToast(t, {
                                    badge: toastBadge,
                                    title: toastTitle,
                                    subtitle: `${dtInfo} · ${isOnlinePickup || isOnlineBooking ? 'แตะเพื่อเปิดดู' : 'แตะเพื่อดูโต๊ะ'}`,
                                    dot: 'emerald',
                                    onClick: () => {
                                        if (isOnlinePickup || isOnlineBooking) {
                                            setView('online_hub');
                                        } else if (tableId) {
                                            supabase.from('tables_layout').select('*').eq('id', tableId).single().then(({ data }) => {
                                                if (data) handleSelectTable(data);
                                            });
                                        } else {
                                            setView('online_hub');
                                        }
                                    }
                                }), { id: pendingOrderKey, duration: 10000 });
                                pushNotifHistory('ORDER', isOnlinePickup ? 'Online Pickup' : (isOnlineBooking ? 'Online Booking' : 'New Order'), `${toastTitle} · ${dtInfo}`, tableId);
                                playOrderAlert(pendingOrderKey, 1200, 3.4);
                                if (isOnlinePickup || isOnlineBooking) {
                                    setShowPendingModal(true);
                                }
                            }
                        }
                    } else if (eventType === 'UPDATE') {
                        bookingLookupCache.delete(String(bookingId));
                        const newRemark = newRow?.staff_remark || '';
                        const oldRemark = oldRow?.staff_remark || '';
                        const newCustomerNote = newRow?.customer_note || '';
                        const oldCustomerNote = oldRow?.customer_note || '';
                        const newSlip = newRow?.payment_slip_url || '';
                        const oldSlip = oldRow?.payment_slip_url || '';

                        // 1. Pending Order Alert (New / Additional)
                        if (newRow?.status === 'pending' && !isAdvanceUnseatedReservation(newRow)) {
                            if (tableId) {
                                window.dispatchEvent(new CustomEvent('pos_table_pending', { detail: { tableId } }));
                            }
                            if (checkEventDeduplication(pendingOrderKey, 6000)) {
                                toast.custom((t) => renderPosToast(t, {
                                    badge: 'ADD ORDER · สั่งเพิ่ม',
                                    title: `โต๊ะ ${tableName} สั่งอาหารเพิ่มเติม`,
                                    subtitle: 'แตะเพื่อเปิดดูโต๊ะนี้',
                                    dot: 'emerald',
                                    onClick: () => {
                                        if (tableId) {
                                            supabase.from('tables_layout').select('*').eq('id', tableId).single().then(({ data }) => {
                                                if (data) handleSelectTable(data);
                                            });
                                        }
                                    }
                                }), { id: pendingOrderKey, duration: 10000 });
                                pushNotifHistory('ADD_ORDER', 'Add Order', `โต๊ะ ${tableName} สั่งอาหารเพิ่มเติม`, tableId);
                                playOrderAlert(pendingOrderKey, 1200, 3.4);
                            }
                        } else if (newRow?.status === 'seated' || (newRow?.status === 'confirmed' && !isAdvanceUnseatedReservation(newRow))) {
                            if (tableId) {
                                window.dispatchEvent(new CustomEvent('pos_table_occupied', { detail: { tableId } }));
                            }

                            // QR order addition to an already seated table
                            const isNewQrRemark = newRemark.includes('[QR]') && !oldRemark.includes('[QR]');
                            const totalIncreased = (Number(newRow?.total_amount) || 0) > (Number(oldRow?.total_amount) || 0);
                            const bIdStr = String(bookingId);
                            const lastLocalSub = localStaffSubmittedBookingsRef.current.get(bIdStr);
                            const isNotCurrentPosStaffEdit = !submittingOrderRef.current && !(lastLocalSub && (Date.now() - lastLocalSub < 30000));
                            if ((isNewQrRemark || (totalIncreased && newRemark.includes('[QR]'))) && isNotCurrentPosStaffEdit) {
                                if (checkEventDeduplication(pendingOrderKey, 6000)) {
                                    toast.custom((t) => renderPosToast(t, {
                                        badge: 'QR ORDER · สั่งเพิ่ม',
                                        title: `โต๊ะ ${tableName} สั่งอาหารเพิ่มเติมผ่าน QR`,
                                        subtitle: 'แตะเพื่อเปิดดูโต๊ะนี้',
                                        dot: 'emerald',
                                        onClick: () => {
                                            if (tableId) {
                                                supabase.from('tables_layout').select('*').eq('id', tableId).single().then(({ data }) => {
                                                    if (data) handleSelectTable(data);
                                                });
                                            }
                                        }
                                    }), { id: pendingOrderKey, duration: 10000 });
                                    pushNotifHistory('ADD_ORDER', 'Add Order (QR)', `โต๊ะ ${tableName} สั่งอาหารเพิ่มเติมผ่าน QR`, tableId);
                                    playOrderAlert(pendingOrderKey, 1200, 3.4);
                                }
                                if (tableId && !newRemark.includes('GPS_UNVERIFIED')) {
                                    scheduleAutoPrint(bookingId, tableName, 600);
                                }
                            }
                        }

                        // 2. Call Bill Alert (Strict diffing: only fire if newly added)
                        if (newRemark.includes('[CALL_BILL]') && !oldRemark.includes('[CALL_BILL]')) {
                            if (tableId) {
                                window.dispatchEvent(new CustomEvent('pos_table_call_bill', { detail: { tableId } }));
                            }
                            if (checkEventDeduplication(callBillKey, 5000)) {
                                toast.custom((t) => renderPosToast(t, {
                                    badge: 'CALL BILL · เรียกเช็คบิล',
                                    title: `โต๊ะ ${tableName} เรียกเช็คบิล`,
                                    subtitle: 'แตะเพื่อเปิดดูและเตรียมบิล',
                                    dot: 'terracotta',
                                    onClick: () => {
                                        if (tableId) {
                                            supabase.from('tables_layout').select('*').eq('id', tableId).single().then(({ data }) => {
                                                if (data) handleSelectTable(data);
                                            });
                                        }
                                    }
                                }), { id: callBillKey, duration: 10000 });
                                pushNotifHistory('CALL_BILL', 'Call Bill', `โต๊ะ ${tableName} เรียกเช็คบิล`, tableId);
                                playBillAlert(callBillKey);
                            }
                        }

                        // 3. Cancellation / Void / Checkout Closed Alert
                        const isClosed = ['cancelled', 'void', 'completed', 'no_show'].includes(newRow?.status);
                        const wasClosed = ['cancelled', 'void', 'completed', 'no_show'].includes(oldRow?.status);
                        if (isClosed && !wasClosed) {
                            if (tableId) stopStaffCallLoop(tableId);
                            if (bookingId) stopStaffCallLoop(bookingId);
                            toast.dismiss(callStaffKey);
                            toast.dismiss(callBillKey);
                            toast.dismiss(pendingOrderKey);
                            if (tableId) {
                                window.dispatchEvent(new CustomEvent('pos_staff_call_cleared', { detail: { tableId } }));
                                window.dispatchEvent(new CustomEvent('pos_table_cleared', { detail: { tableId } }));
                            }
                        }

                        const cancelKey = `${bookingId}_CANCELLED`;
                        if (newRow?.status === 'cancelled' && oldRow?.status !== 'cancelled') {
                            if (checkEventDeduplication(cancelKey, 8000)) {
                                toast.custom((t) => renderPosToast(t, {
                                    badge: 'CANCELLED · ยกเลิกการจอง',
                                    title: `ลูกค้ายกเลิกการจอง: โต๊ะ ${tableName}`,
                                    subtitle: 'แตะเพื่อปิดการแจ้งเตือน',
                                    dot: 'neutral',
                                    onClick: () => {
                                        if (tableId) {
                                            supabase.from('tables_layout').select('*').eq('id', tableId).single().then(({ data }) => {
                                                if (data) handleSelectTable(data);
                                            });
                                        }
                                    }
                                }), { id: cancelKey, duration: 15000 });
                                playDoorbellAlert(cancelKey);
                            }
                        }

                        // 4. Customer Arrived Alert (Check-in via staff_remark or customer_note)
                        const arrivedKey = `${bookingId}_ARRIVED`;
                        const newlyArrived = (newRemark.includes('[CUSTOMER_ARRIVED]') && !oldRemark.includes('[CUSTOMER_ARRIVED]')) ||
                                             (newCustomerNote.includes('[CUSTOMER_ARRIVED]') && !oldCustomerNote.includes('[CUSTOMER_ARRIVED]'));
                        if (newlyArrived) {
                            if (checkEventDeduplication(arrivedKey, 8000)) {
                                const customerName = newRow?.pickup_contact_name || newRow?.customer_name || 'ลูกค้า';
                                toast.custom((t) => renderPosToast(t, {
                                    badge: 'CUSTOMER ARRIVED · ลูกค้ามาถึง',
                                    title: `ลูกค้า ${customerName} มาถึงหน้าร้านแล้ว`,
                                    subtitle: 'แตะเพื่อเปิดดูใน Online Hub',
                                    dot: 'emerald',
                                    onClick: () => {
                                        setView('online_hub');
                                    }
                                }), { id: arrivedKey, duration: 15000 });
                                pushNotifHistory('ARRIVED', 'Customer Arrived', `ลูกค้า ${customerName} มาถึงหน้าร้านแล้ว`, tableId);
                                playDoorbellAlert(arrivedKey);
                            }
                        }

                        // 5. Call Staff Alert (Strict diffing: only fire if newly added)
                        if (newRemark.includes('[CALL_STAFF]') && !oldRemark.includes('[CALL_STAFF]')) {
                            if (checkEventDeduplication(callStaffKey, 5000)) {
                                toast.custom((t) => renderPosToast(t, {
                                    badge: 'CALL STAFF · เรียกพนักงาน',
                                    title: `โต๊ะ ${tableName} เรียกพนักงาน`,
                                    subtitle: 'แตะเพื่อเปิดดูโต๊ะนี้',
                                    dot: 'terracotta',
                                    onClick: () => {
                                        if (tableId) stopStaffCallLoop(tableId);
                                        if (bookingId) stopStaffCallLoop(bookingId);
                                        if (tableId) {
                                            supabase.from('tables_layout').select('*').eq('id', tableId).single().then(({ data }) => {
                                                if (data) handleSelectTable(data);
                                            });
                                        }
                                    }
                                }), { id: callStaffKey, duration: Infinity });
                                pushNotifHistory('CALL_STAFF', 'Call Staff', `โต๊ะ ${tableName} เรียกพนักงาน`, tableId);
                                startStaffCallLoop(tableId || bookingId);
                            }
                            if (tableId) {
                                window.dispatchEvent(new CustomEvent('pos_table_call_staff', { detail: { tableId } }));
                            }
                        } else if (oldRemark.includes('[CALL_STAFF]') && !newRemark.includes('[CALL_STAFF]')) {
                            if (tableId) stopStaffCallLoop(tableId);
                            if (bookingId) stopStaffCallLoop(bookingId);
                            toast.dismiss(callStaffKey);
                            if (tableId) {
                                window.dispatchEvent(new CustomEvent('pos_staff_call_cleared', { detail: { tableId } }));
                            }
                        }

                        // Call Bill Cleared check
                        if (oldRemark.includes('[CALL_BILL]') && !newRemark.includes('[CALL_BILL]')) {
                            toast.dismiss(callBillKey);
                        }

                        // 6. Payment Slip Alert (Strict diffing: only fire if new slip URL was uploaded)
                        if (newSlip && newSlip !== oldSlip) {
                            if (checkEventDeduplication(slipReceivedKey, 5000)) {
                                toast.custom((t) => renderPosToast(t, {
                                    badge: 'PAYMENT · ส่งสลิปโอนเงิน',
                                    title: `โต๊ะ ${tableName} ส่งหลักฐานโอนเงินแล้ว`,
                                    subtitle: 'แตะเพื่อเปิดดูโต๊ะนี้',
                                    dot: 'emerald',
                                    onClick: () => {
                                        if (tableId) {
                                            supabase.from('tables_layout').select('*').eq('id', tableId).single().then(({ data }) => {
                                                if (data) handleSelectTable(data);
                                            });
                                        } else {
                                            setView('online_hub');
                                        }
                                    }
                                }), { id: slipReceivedKey, duration: 10000 });
                                pushNotifHistory('SLIP', 'Payment Uploaded', `โต๊ะ ${tableName} ส่งหลักฐานโอนเงินแล้ว`, tableId);
                                playSlipAlert(slipReceivedKey);
                            }
                        }
                    }
                })
                .on('postgres_changes', {
                    event: '*',
                    schema: 'public',
                    table: 'order_items'
                }, async (payload) => {
                    const bookingId = payload.new?.booking_id || payload.old?.booking_id;
                    if (bookingId) {
                        if (payload.eventType === 'INSERT') {
                            // 1. If this booking was submitted locally by staff on this POS terminal, STRICTLY SUPPRESS ALL ALERTS & SOUNDS
                            const bIdStr = String(bookingId);
                            const lastLocalSubmission = localStaffSubmittedBookingsRef.current.get(bIdStr);
                            const isLocalStaffSubmission = Boolean(
                                submittingOrderRef.current || 
                                (lastLocalSubmission && (Date.now() - lastLocalSubmission < 30000))
                            );

                            if (isLocalStaffSubmission) {
                                console.log(`🔇 [POS Alert] Suppressed alert sound for staff-sent kitchen items: ${bookingId}`);
                                // Still refresh order items on screen without playing sound
                                if (activeBookingRef.current?.id === bookingId) {
                                    if (window.activeBookingSyncDebounceTimer) {
                                        clearTimeout(window.activeBookingSyncDebounceTimer);
                                    }
                                    window.activeBookingSyncDebounceTimer = setTimeout(() => {
                                        refreshActiveBookingItems(bookingId);
                                    }, 500);
                                }
                                return;
                            }

                            // Lookup booking details using 3s in-memory promise cache to avoid N+1 query storm
                            getCachedBookingForItems(bookingId).then(async (cachedBooking) => {
                                if (!cachedBooking) return;
                                let bData = cachedBooking;

                                let sourceLower = (bData.source || '').toLowerCase();
                                let remarkLower = (bData.staff_remark || '').toLowerCase();
                                
                                let isQr = sourceLower === 'qr' || remarkLower.includes('qr') || remarkLower.includes('[qr]');
                                const isLineman = sourceLower === 'lineman' || remarkLower.includes('lineman');
                                const hasOnlineMarker = isQr || sourceLower === 'online' || sourceLower === 'line' || remarkLower.includes('[online_pickup]') || remarkLower.includes('easyslip') || !!bData.payment_slip_url || (bData.order_type || '').startsWith('hausmade');

                                // If booking in cache has no explicit online/QR marker, check fresh DB record directly in case it was just converted by customer QR submission
                                if (!hasOnlineMarker && !isLineman) {
                                    try {
                                        const { data: freshB } = await supabase.from('bookings')
                                            .select('id, tracking_token, table_id, staff_remark, source, booking_type, order_type, status, pickup_contact_name, payment_slip_url, slip_verified, tables_layout(table_name)')
                                            .eq('id', bookingId)
                                            .maybeSingle();
                                        if (freshB) {
                                            bData = freshB;
                                            sourceLower = (bData.source || '').toLowerCase();
                                            remarkLower = (bData.staff_remark || '').toLowerCase();
                                            isQr = sourceLower === 'qr' || remarkLower.includes('qr') || remarkLower.includes('[qr]');
                                        }
                                    } catch (e) {}
                                }

                                const isExplicitInHouse = !isQr && !isLineman && !hasOnlineMarker && (sourceLower === 'pos' || sourceLower === 'walk_in' || remarkLower.includes('walk-in') || remarkLower.includes('walk in') || bData.booking_type === 'walk_in');
                                const isWalkInPickup = bData.booking_type === 'pickup' && isExplicitInHouse;

                                // Strictly suppress notifications ONLY if confirmed in-house cashier submission on this terminal or inactive states.
                                // A LINE MAN bill is keyed by staff and prints nothing, so its lines never alert either.
                                if ((isExplicitInHouse && isLocalStaffSubmission) || isWalkInPickup || isLinemanBooking(bData) || bData.status === 'completed' || bData.status === 'cancelled' || bData.status === 'void') {
                                    return;
                                }

                                const isItemPickup = (bData.booking_type === 'pickup' || (!bData.table_id && (sourceLower === 'online' || remarkLower.includes('pickup') || (bData.order_type || '').startsWith('hausmade')))) && !isExplicitInHouse;
                                const isOnlineTableRes = Boolean(bData.table_id && !isQr && (sourceLower === 'online' || sourceLower === 'line' || bData.booking_type === 'dine_in') && bData.status !== 'seated');
                                const isUnverifiedPickup = Boolean(isItemPickup && bData.status === 'pending' && !bData.slip_verified && !remarkLower.includes('[slip_verified]') && !remarkLower.includes('[staff_accepted]'));

                                const qrItemAlertKey = getCanonicalOrderAlertKey(bookingId);
                                if (checkEventDeduplication(qrItemAlertKey, 6000)) {
                                    console.log(`🔊 [POS Alert] Verified incoming QR / Online order items for: ${bookingId}`);
                                    playOrderAlert(qrItemAlertKey, 1200, 3.4);

                                    const tName = bData.tables_layout?.table_name || (bData.table_id ? (tablesMap[bData.table_id] || `#${bData.table_id}`) : null);
                                    const tId = bData.table_id;
                                    const resolvedShortId = getShortBookingId(bData);

                                    // Sent by a waiter from the staff phone remote (submit_staff_order records who)
                                    const staffOrderedBy = (!isItemPickup && !isOnlineTableRes) ? (payload.new?.ordered_by_name || null) : null;
                                    const itemBadge = isItemPickup ? 'ONLINE PICKUP · สั่งรับกลับ' : (isOnlineTableRes ? 'ONLINE BOOKING · จองโต๊ะล่วงหน้า' : (staffOrderedBy ? 'STAFF ORDER · พนักงานสั่งจากมือถือ' : 'QR ORDER · ออเดอร์เข้าใหม่'));
                                    const itemTitle = isItemPickup
                                        ? `ออเดอร์รับกลับ #${resolvedShortId} มีรายการสั่งอาหารเข้ามา`
                                        : (isOnlineTableRes ? `จองโต๊ะ ${tName || ''} มีรายการสั่งอาหารล่วงหน้า` : (staffOrderedBy ? `โต๊ะ ${tName || 'หน้าร้าน'} · ${staffOrderedBy} สั่งจากมือถือ` : `โต๊ะ ${tName || 'หน้าร้าน'} สั่งอาหารผ่าน QR Code เข้ามาแล้ว`));

                                    toast.custom((t) => renderPosToast(t, {
                                        badge: itemBadge,
                                        title: itemTitle,
                                        subtitle: (isItemPickup || isOnlineTableRes) ? 'แตะเพื่อเปิดดูใน Online Hub' : 'แตะเพื่อเปิดดูโต๊ะนี้',
                                        dot: 'emerald',
                                        onClick: () => {
                                            if (isItemPickup || isOnlineTableRes) {
                                                setView('online_hub');
                                            } else if (tId) {
                                                supabase.from('tables_layout').select('*').eq('id', tId).single().then(({ data }) => {
                                                    if (data) handleSelectTable(data);
                                                });
                                            }
                                        }
                                    }), { id: qrItemAlertKey, duration: 10000 });
                                    pushNotifHistory('ORDER', isItemPickup ? 'Online Pickup' : (isOnlineTableRes ? 'Online Booking' : (staffOrderedBy ? 'Staff Order' : 'QR Order')), itemTitle, tId);
                                }

                                const isUnverifiedGps = bData.status === 'pending' && remarkLower.includes('gps_unverified');
                                // Do NOT auto-print future unseated online table reservations or unverified online pickups on item insert
                                if (!isUnverifiedGps && !isOnlineTableRes && !isUnverifiedPickup) {
                                    const resolvedPrintName = bData.tables_layout?.table_name || (bData.table_id ? (tablesMap[bData.table_id] || `#${bData.table_id}`) : (isItemPickup ? 'PICKUP' : 'TABLE'));
                                    scheduleAutoPrint(bookingId, resolvedPrintName, 600);
                                }
                            });
                        }

                        // If staff currently has this booking open on screen, auto-refresh the order items in real-time
                        if (activeBookingRef.current?.id === bookingId) {
                            if (window.activeBookingSyncDebounceTimer) {
                                clearTimeout(window.activeBookingSyncDebounceTimer);
                            }
                            window.activeBookingSyncDebounceTimer = setTimeout(() => {
                                refreshActiveBookingItems(bookingId);
                                const currentTableId = activeBookingRef.current?.table_id;
                                if (currentTableId) {
                                    try {
                                        const stored = JSON.parse(localStorage.getItem('pos_ack_table_times') || '{}');
                                        stored[currentTableId] = Date.now();
                                        localStorage.setItem('pos_ack_table_times', JSON.stringify(stored));
                                        window.dispatchEvent(new CustomEvent('pos_table_acknowledged', { detail: { tableId: currentTableId } }));
                                    } catch (e) {}
                                }
                            }, 500);
                        }

                        checkPendingOrders();
                        triggerDebouncedRefresh();
                    }
                });

            activeChannel = notifyChannel;

            notifyChannel.subscribe((status, err) => {
                if (isUnmounted || notifyChannel !== activeChannel) return;
                if (status === 'SUBSCRIBED') {
                    console.log('⚡ [Realtime POS] Master database channel connected.');
                } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED' || err) {
                    console.warn(`[Realtime POS] Channel status: ${status}. Scheduling auto-reconnect...`, err || '');
                    if (reconnectTimer) clearTimeout(reconnectTimer);
                    reconnectTimer = setTimeout(() => {
                        setupMasterDbChannel();
                    }, 2500);
                }
            });
        };

        setupMasterDbChannel();

        const handleDbChannelWakeup = () => {
            if (document.visibilityState === 'visible' && !isUnmounted) {
                const chState = activeChannel?.state;
                if (!activeChannel || (chState && chState !== 'joined' && chState !== 'joining')) {
                    console.log('⚡ [Realtime POS] Reviving master database channel on foreground/online...');
                    setupMasterDbChannel();
                }
            }
        };

        document.addEventListener('visibilitychange', handleDbChannelWakeup);
        window.addEventListener('online', handleDbChannelWakeup);
        window.addEventListener('focus', handleDbChannelWakeup);

        return () => {
            isUnmounted = true;
            document.removeEventListener('visibilitychange', handleDbChannelWakeup);
            window.removeEventListener('online', handleDbChannelWakeup);
            window.removeEventListener('focus', handleDbChannelWakeup);
            unsubscribeBroadcast();
            if (reconnectTimer) clearTimeout(reconnectTimer);
            if (refreshDebounceRef.current) clearTimeout(refreshDebounceRef.current);
            if (pendingCheckDebounceRef.current) clearTimeout(pendingCheckDebounceRef.current);
            if (activeChannel) {
                const staleChannel = activeChannel;
                activeChannel = null;
                try {
                    supabase.removeChannel(staleChannel);
                } catch (e) {}
            }
        };
    }, []);

    const handleSaveAndOpenSlip = async (type, checkoutMeta = null) => {
        if (submittingOrderRef.current || isSubmittingOrder) return;
        submittingOrderRef.current = true;
        setIsSubmittingOrder(true);
        let lockedBookingId = activeBooking?.id || null;
        if (lockedBookingId) {
            processingQrPrintRef.current.add(lockedBookingId);
            localStaffSubmittedBookingsRef.current.set(String(lockedBookingId), Date.now());
        }
        const isLinemanBill = Boolean(currentOrder?.lineman) || isLinemanBooking(activeBooking);
        try {
            if (currentOrder.items.length === 0 && !activeBooking) {
                toast.error("No items in order to print");
                return;
            }

            let bookingId = activeBooking?.id;
            let currentBooking = activeBooking;

            // 1. Create walk-in if no active booking
            if (!bookingId) {
                const memberIdToPass = attachedMemberCrm?.id || activeBooking?.user_id || activeBooking?.profiles?.id || null;
                const pickupNote = currentOrder.customer || 'ออเดอร์กลับบ้าน';
                const newBooking = selectedTable 
                    ? await createWalkIn(selectedTable, null, memberIdToPass)
                    : (currentOrder?.lineman
                        ? await createWalkInPickup(linemanContactName(currentOrder.lineman.code), null, { lineman: currentOrder.lineman })
                        : await createWalkInPickup(pickupNote, memberIdToPass));
                if (!newBooking) return;
                bookingId = newBooking.id;
                currentBooking = newBooking;
                lockedBookingId = bookingId;
                processingQrPrintRef.current.add(bookingId);
                localStaffSubmittedBookingsRef.current.set(String(bookingId), Date.now());
                activeBookingRef.current = newBooking;
            } else {
                lockedBookingId = bookingId;
                processingQrPrintRef.current.add(bookingId);
                localStaffSubmittedBookingsRef.current.set(String(bookingId), Date.now());
            }

            // Attach CRM member if attached in local draft state (never on a LINE MAN bill: no points, no visits)
            const memberToAttach = isLinemanBill ? null : (attachedMemberCrm || activeBooking?.profiles);
            if (memberToAttach?.id && bookingId && (!currentBooking?.user_id || currentBooking.user_id !== memberToAttach.id)) {
                await attachCustomerToBooking(bookingId, memberToAttach.id);
                currentBooking = { ...currentBooking, user_id: memberToAttach.id, profiles: memberToAttach };
            }

            // 2. Submit items
            const newItems = currentOrder.items.filter(i => !i.db_id);
            let newlyInsertedRows = [];
            if (newItems.length > 0) {
                const result = await submitOrderItems(bookingId, newItems, { lineman: isLinemanBill });
                if (!result) return;
                if (typeof result === 'object' && result.bookingId) {
                    bookingId = result.bookingId;
                    newlyInsertedRows = result.insertedItems || [];
                } else if (typeof result === 'string') {
                    bookingId = result;
                }
                localStaffSubmittedBookingsRef.current.set(String(bookingId), Date.now());
            }

            // Track newly inserted items in QR tracker immediately so realtime listener doesn't double print
            if (newlyInsertedRows.length > 0 && bookingId) {
                addLocallyPrintedIds(bookingId, newlyInsertedRows.map(r => r.id).filter(Boolean));
            }

            // 3. Reload the booking to get updated order_items and references
            let updatedBooking = null;
            if (selectedTable?.id) {
                updatedBooking = await getActiveBooking(selectedTable.id);
            }

            if (!updatedBooking && bookingId) {
                if (isOnline()) {
                    const { data } = await supabase
                        .from('bookings')
                        .select('*, tables_layout(*), profiles(*), order_items(*, menu_items(name, category_id, menu_categories(name, is_drink_stamp_eligible)))')
                        .eq('id', bookingId)
                        .maybeSingle();
                    updatedBooking = data;
                } else {
                    const cached = posCache.getBookings();
                    updatedBooking = cached.find(b => b.id === bookingId);
                }
            }

            let targetBooking = updatedBooking || currentBooking;

            // Construct cart fallback items from currentOrder.items in case order_items from DB is missing or empty
            const cartFallbackOrderItems = (currentOrder.items || []).map((ci, idx) => {
                const isCustom = Boolean(ci.is_custom === true || ci.is_emergency === true || String(ci.id).startsWith('custom_'));
                const resolvedName = ci.custom_name || ci.name || (isCustom ? 'เมนูเพิ่มเติม' : 'Item');
                const catId = ci.category_id || '';
                const DEFAULT_BAR_CATS = [
                    '7524bb8a-4698-45c6-aa17-d8ccc296f667',
                    '912683ef-fdc3-40a3-8dd8-b09507791240',
                    'b441665e-2f23-4df3-a11d-63485e1690dc',
                    'a2c783fc-975b-4779-b9eb-67391eeafd1f',
                    '1983955d-5787-4351-b729-51b95761f125',
                    '1407d869-4eed-489e-aeeb-ba7ef19f57bd',
                    '8a3dcc6b-9eff-42b2-83d5-1e02dd0a98cd'
                ];
                let resolvedDest = DEFAULT_BAR_CATS.includes(catId) || ci.destination === 'bar' ? 'bar' : (ci.destination === 'other' ? 'other' : 'kitchen');

                return {
                    id: ci.db_id || ci.id || `cart_item_${idx}`,
                    booking_id: bookingId,
                    menu_item_id: resolveMenuItemId(ci),
                    quantity: Number(ci.quantity) || 1,
                    price_at_time: Number(ci.price) || 0,
                    price: Number(ci.price) || 0,
                    selected_options: ci.selected_options || [],
                    item_note: ci.item_note || '',
                    name: resolvedName,
                    custom_name: isCustom ? (ci.custom_name || resolvedName) : null,
                    destination: resolvedDest,
                    is_custom: isCustom,
                    is_emergency: isCustom,
                    category_id: ci.category_id || '',
                    category_name: ci.category_name || (resolvedDest === 'bar' ? 'เครื่องดื่ม' : 'อาหาร'),
                    menu_items: {
                        name: resolvedName,
                        category_id: ci.category_id || '',
                        menu_categories: { name: ci.category_name || (resolvedDest === 'bar' ? 'เครื่องดื่ม' : 'อาหาร') }
                    }
                };
            });

            const existingOrderItems = targetBooking?.order_items || [];
            const existingIds = new Set(existingOrderItems.map(i => i.id || i.menu_item_id));
            const mergedItems = [...existingOrderItems];

            newlyInsertedRows.forEach(row => {
                const rowKey = row.id || row.menu_item_id;
                if (!existingIds.has(rowKey)) {
                    mergedItems.push(row);
                    existingIds.add(rowKey);
                }
            });

            // Ensure order_items is never empty if cart has items
            const finalOrderItems = mergedItems.length > 0 ? mergedItems : cartFallbackOrderItems;

            targetBooking = {
                ...(targetBooking || {}),
                id: bookingId,
                order_items: finalOrderItems,
                discount_amount: checkoutMeta?.discount_amount ?? checkoutMeta?.discountAmount ?? targetBooking?.discount_amount ?? currentBooking?.discount_amount ?? 0,
                ...(checkoutMeta ? {
                    discount_amount: checkoutMeta.discount_amount ?? checkoutMeta.discountAmount ?? targetBooking?.discount_amount ?? 0,
                    xhaus_discount: checkoutMeta.xhaus_discount ?? checkoutMeta.xhausDiscount ?? targetBooking?.xhaus_discount ?? 0,
                    total_amount: checkoutMeta.total_amount ?? checkoutMeta.total ?? targetBooking?.total_amount,
                    manual_discount: checkoutMeta.manual_discount,
                    promo_discount: checkoutMeta.promo_discount,
                    member_discount: checkoutMeta.member_discount,
                    include_tax: checkoutMeta.include_tax
                } : {})
            };

            if (targetBooking) {
                // For kitchen slips, ONLY print the newly inserted items if they exist
                let printBooking = targetBooking;
                if (type === 'kitchen' && newlyInsertedRows.length > 0) {
                    printBooking = { ...targetBooking, order_items: newlyInsertedRows };
                }
                // LINE MAN prints nothing; its lines were flagged printed when saved (submitOrderItems)
                if (!isLinemanBill) openSlipOrSilentPrint(printBooking, type);

                const targetTableId = targetBooking?.table_id || selectedTable?.id;
                if (targetTableId) {
                    // DINE-IN (with table): keep table active on screen
                    setActiveBooking(targetBooking);
                    const updatedItems = (targetBooking.order_items || []).map(formatDbOrderItemToCart).filter(Boolean);
                    setCurrentOrder(prev => ({
                        ...prev,
                        items: updatedItems
                    }));
                    
                    if (newItems.length > 0) {
                        toast.success("บันทึกและส่งออเดอร์เข้าครัวสำเร็จ! (กำลังพิมพ์บิล)");
                    }
                    
                    // 0ms Optimistic table update: table turns red immediately
                    window.dispatchEvent(new CustomEvent('pos_table_occupied', { 
                        detail: { tableId: targetTableId, booking: targetBooking } 
                    }));
                } else {
                    // TAKEAWAY / ออเดอร์กลับบ้าน (No table):
                    // Clear order panel immediately so staff can take next customer,
                    // and store cleanly in Open Bills where staff can view/adjust/checkout anytime!
                    localStorage.removeItem('pos_active_table_id');
                    setActiveBooking(null);
                    if (activeBookingRef) activeBookingRef.current = null;
                    setSelectedTable(null);
                    setAttachedMemberCrm(null);
                    setCurrentOrder({ items: [], customer: null, table: null });
                    setRefreshKey(prev => prev + 1);
                    triggerDebouncedRefresh();
                    setView('tables');

                    // Reset CFD to idle screen
                    window.dispatchEvent(new CustomEvent('pos-cfd-broadcast', { detail: { type: 'IDLE', timestamp: Date.now() } }));

                    toast.success(isLinemanBill
                        ? "บันทึกบิล LINE MAN แล้ว ตัดสต๊อก ไม่พิมพ์ใบครัว (อยู่ใน 'Open Bills')"
                        : "ส่งเข้าครัวสำเร็จ! ออเดอร์กลับบ้านถูกบันทึกลง 'Open Bills' เรียบร้อย");
                }
            }
        } catch (err) {
            console.error("Failed to send order to kitchen or print slip:", err);
            toast.error(`เกิดข้อผิดพลาด: ${err.message || 'ไม่สามารถส่งเข้าครัวได้'}`);
            if (!isLinemanBill && (activeBooking || currentOrder?.items?.length > 0)) {
                const fallbackBooking = activeBooking || {
                    id: lockedBookingId || `local_${Date.now()}`,
                    tables_layout: selectedTable,
                    order_items: (currentOrder?.items || []).map((ci, idx) => ({
                        id: ci.id || `item_${idx}`,
                        name: ci.name || ci.custom_name || 'Item',
                        price: ci.price || 0,
                        price_at_time: ci.price || 0,
                        quantity: ci.quantity || 1,
                        selected_options: ci.selected_options || [],
                        destination: ci.destination || 'kitchen'
                    }))
                };
                openSlipOrSilentPrint(fallbackBooking, type);
            }
        } finally {
            submittingOrderRef.current = false;
            setIsSubmittingOrder(false);
            if (lockedBookingId) {
                localStaffSubmittedBookingsRef.current.set(String(lockedBookingId), Date.now());
                setTimeout(() => {
                    processingQrPrintRef.current.delete(lockedBookingId);
                }, 3500);
            }
        }
    };

    const openSlipOrSilentPrint = useCallback(async (booking, slipType) => {
        if (!booking) return;
        try {
            const printResult = {};
            const silentSuccess = await silentPrintSlip(booking, slipType, {}, printResult);
            if (!silentSuccess) {
                // If one station (kitchen or bar) already printed, the manual fallback only gets the
                // items that are still missing, so the slip that came out is not printed twice.
                const fallbackBooking = printResult.remainingItems?.length > 0
                    ? { ...booking, order_items: printResult.remainingItems }
                    : booking;
                setActiveSlipBooking(fallbackBooking);
                setActiveSlipType(slipType);
            }
        } catch (err) {
            console.error("Silent print failed:", err);
            setActiveSlipBooking(booking);
            setActiveSlipType(slipType);
        }
    }, []);

    const handleSelectOpenBill = useCallback(async (booking) => {
        if (!booking) return;

        // Immediately cancel any pending debounced sync timers to prevent cross-booking pollution
        if (window.activeBookingSyncDebounceTimer) {
            clearTimeout(window.activeBookingSyncDebounceTimer);
            window.activeBookingSyncDebounceTimer = null;
        }

        const currentReqId = ++tableSelectRequestIdRef.current;

        let fullBooking = booking;
        // ALWAYS fetch fresh booking details with complete relations from database if online
        if (isOnline() && typeof booking.id === 'string' && !booking.id.startsWith('local_')) {
            try {
                const { data } = await supabase
                    .from('bookings')
                    .select('*, tables_layout(*), profiles(*), order_items(*, menu_items(name, category_id, is_drink_stamp_eligible, menu_categories(name, is_drink_stamp_eligible)))')
                    .eq('id', booking.id)
                    .maybeSingle();
                if (data) fullBooking = data;
            } catch (e) {
                console.warn('Could not fetch full booking details for open bill:', e);
            }
        }

        if (currentReqId !== tableSelectRequestIdRef.current) return;

        const tableObj = fullBooking.tables_layout || null;
        if (tableObj?.id) {
            setSelectedTable(tableObj);
            localStorage.setItem('pos_active_table_id', tableObj.id);
        } else {
            setSelectedTable(null);
            localStorage.removeItem('pos_active_table_id');
        }

        if (fullBooking.profiles && !isLinemanBooking(fullBooking)) {
            setAttachedMemberCrm(fullBooking.profiles);
        } else {
            setAttachedMemberCrm(null);
        }

        setActiveBooking(fullBooking);
        if (activeBookingRef) activeBookingRef.current = fullBooking;

        const existingItems = (fullBooking.order_items || []).map(formatDbOrderItemToCart).filter(Boolean);

        const defaultWalkIns = ['walk-in guest', 'walk-in pick-up', 'walk-in customer', 'walk-in', 'walk-in customer (offline)', 'walk-in pick-up (offline)', 'anonymous user', 'walk-in-customer'];
        const customerName = (isLinemanBooking(fullBooking) ? linemanBillTitle(fullBooking) : null)
            || fullBooking.profiles?.display_name 
            || (fullBooking.customer_name && !defaultWalkIns.includes(fullBooking.customer_name.toLowerCase().trim()) ? fullBooking.customer_name : null)
            || (fullBooking.pickup_contact_name && !defaultWalkIns.includes(fullBooking.pickup_contact_name.toLowerCase().trim()) ? fullBooking.pickup_contact_name : null)
            || (tableObj ? `Table ${tableObj.table_name}` : 'Walk-in Guest');

        setCurrentOrder({
            items: existingItems,
            customer: customerName,
            table: tableObj
        });
        
        // Table orders stay on 'tables' view; Direct / Pickup orders open in 'menu' view
        if (tableObj) {
            setView('tables');
        } else {
            setView('menu');
        }
    }, []);

    const { getActiveBooking, createWalkIn, createWalkInPickup, completeCheckout, completeLinemanCheckout, submitOrderItems, acceptOrder, attachCustomerToBooking, updateGuestCount, deleteOrderItem, updateOrderItemDbQty } = usePOSOrder();

    const [openTableModalData, setOpenTableModalData] = useState(null);
    const [openTablePaxInput, setOpenTablePaxInput] = useState('2');
    const [onlineReservationModalData, setOnlineReservationModalData] = useState(null);
    const [isOpeningTable, setIsOpeningTable] = useState(false);
    const openingTableRef = useRef(false);
    const [isSeatingReservation, setIsSeatingReservation] = useState(false);
    const seatingReservationRef = useRef(false);

    // Walk-in Pickup Modal State
    const [showPickupModal, setShowPickupModal] = useState(false);
    const [pickupNoteInput, setPickupNoteInput] = useState('');

    // LINE MAN order entry (stock and slips only, never shop sales)
    const [showLinemanModal, setShowLinemanModal] = useState(false);
    const [linemanCodeInput, setLinemanCodeInput] = useState('');
    const [linemanDuplicate, setLinemanDuplicate] = useState(null); // { key, booking } after the first press
    const [isCheckingLineman, setIsCheckingLineman] = useState(false);
    const [linemanCodeMissing, setLinemanCodeMissing] = useState(false);
    const [linemanToday, setLinemanToday] = useState({ loading: false, bills: [] }); // this shop day's LINE MAN bills

    const handleSelectTable = useCallback(async (table) => {
        if (!table) return;

        // 1. Cancel any active debounced sync timer immediately so previous table's orders never bleed in
        if (window.activeBookingSyncDebounceTimer) {
            clearTimeout(window.activeBookingSyncDebounceTimer);
            window.activeBookingSyncDebounceTimer = null;
        }

        const currentReqId = ++tableSelectRequestIdRef.current;

        // 2. SYNCHRONOUS ZERO-LATENCY UI RESPONSE:
        // Use in-memory table.booking / posCache immediately so tapping any table responds in <16ms on Sunmi D2s Plus
        setSelectedTable(table);

        if (table?.id) {
            localStorage.setItem('pos_active_table_id', table.id);
            try {
                const stored = JSON.parse(localStorage.getItem('pos_ack_table_times') || '{}');
                stored[table.id] = Date.now();
                localStorage.setItem('pos_ack_table_times', JSON.stringify(stored));
                window.dispatchEvent(new CustomEvent('pos_table_acknowledged', { detail: { tableId: table.id } }));
                // Opening the table IS the acknowledgement of its staff call: stop the ring at once.
                // (It used to keep ringing until the small Clear button was found, and on a free table
                // that button sat behind the open-table dialog.)
                stopStaffCallLoop(table.id);
                toast.dismiss(getCanonicalTableAlertKey('call_staff', table.id, table.id));
                clearTableStaffCalls(table.id);
                const tableAlertKey = getCanonicalTableAlertKey('table_order', table.id);
                if (tableAlertKey) toast.dismiss(tableAlertKey);
            } catch (e) {}
        }

        const cachedBookings = posCache.getBookings() || [];
        const richCachedBooking = table.booking?.id
            ? (cachedBookings.find(b => b.id === table.booking.id) || table.booking)
            : null;
        const optimisticBooking = (table.status === 'occupied' || table.status === 'pending') ? (richCachedBooking || table.booking) : null;
        const knownUpcomingRes = table.upcomingReservation || table.expiredHoldReservation || null;

        if (optimisticBooking) {
            setActiveBooking(optimisticBooking);
            if (activeBookingRef) activeBookingRef.current = optimisticBooking;
            setAttachedMemberCrm(optimisticBooking.profiles || null);
            const optimisticItems = (optimisticBooking.order_items || []).map(formatDbOrderItemToCart).filter(Boolean);
            setCurrentOrder({
                items: optimisticItems,
                customer: optimisticBooking.profiles?.display_name || optimisticBooking.pickup_contact_name || optimisticBooking.customer_name || `Table ${table.table_name}`,
                table: table
            });
            setView('tables');
        } else if (knownUpcomingRes) {
            const diffMins = getReservationDiffMins(knownUpcomingRes.booking_time);
            setActiveBooking(null);
            if (activeBookingRef) activeBookingRef.current = null;
            setAttachedMemberCrm(null);
            setCurrentOrder({
                items: [],
                customer: 'Walk-in Guest',
                table: table
            });
            if (diffMins <= 45) {
                setOnlineReservationModalData({ table, reservation: knownUpcomingRes, diffMins });
            } else {
                setOpenTablePaxInput(String(table.capacity || 2));
                setOpenTableModalData({ table, upcomingReservation: knownUpcomingRes, reservationDiffMins: diffMins });
            }
        } else {
            // Free table -> Open modal immediately (0ms network wait!)
            setActiveBooking(null);
            if (activeBookingRef) activeBookingRef.current = null;
            setAttachedMemberCrm(null);
            setCurrentOrder({
                items: [],
                customer: 'Walk-in Guest',
                table: table
            });
            setOpenTablePaxInput(String(table.capacity || 2));
            setOpenTableModalData({ table });
        }
        
        // 3. Background verification / hydration from Supabase
        const booking = await getActiveBooking(table.id);

        if (booking?.id) {
            const orderAlertKey = getCanonicalOrderAlertKey(booking.id);
            if (orderAlertKey) toast.dismiss(orderAlertKey);
        }

        // Guard against out-of-order race conditions if cashier rapidly tapped different tables
        if (currentReqId !== tableSelectRequestIdRef.current) return;
        
        if (booking) {
            // If we optimistically opened a modal on a table that was just seated on another device, close the modal
            setOpenTableModalData(null);
            setOnlineReservationModalData(null);
            setActiveBooking(booking);
            if (activeBookingRef) activeBookingRef.current = booking;
            if (booking.profiles) {
                setAttachedMemberCrm(booking.profiles);
            }

            // Load existing items with unique cart-level IDs
            const existingItems = (booking.order_items || []).map(formatDbOrderItemToCart).filter(Boolean);
            setCurrentOrder({
                items: existingItems,
                customer: booking.profiles?.display_name || booking.pickup_contact_name || booking.customer_name || `Table ${table.table_name}`,
                table: table
            });
            setView('tables');
        } else if (optimisticBooking) {
            // Table was optimistically thought occupied, but DB confirmed it is now free
            setActiveBooking(null);
            if (activeBookingRef) activeBookingRef.current = null;
            setCurrentOrder({
                items: [],
                customer: 'Walk-in Guest',
                table: table
            });
            setOpenTablePaxInput(String(table.capacity || 2));
            setOpenTableModalData({ table });
        }
    }, [getActiveBooking]);
    handleSelectTableRef.current = handleSelectTable;

    const handleSeatOnlineReservation = useCallback(async (table, reservation) => {
        if (!reservation?.id || isSeatingReservation || seatingReservationRef.current) return;
        seatingReservationRef.current = true;
        setIsSeatingReservation(true);
        // Never seat a reservation early by accident, and never onto a table someone is sitting at
        const allowed = await guardReservationCheckIn(reservation, {
            tableName: table?.table_name,
            tableId: table?.id ?? reservation.table_id,
            onBlocked: (msg) => toast.error(msg)
        });
        if (!allowed) {
            seatingReservationRef.current = false;
            setIsSeatingReservation(false);
            return;
        }
        const toastId = toast.loading(`กำลังเช็คอินลูกค้าโต๊ะ ${table.table_name}...`);
        try {
            let updatedBooking = reservation;
            if (isOnline() && typeof reservation.id === 'string' && !reservation.id.startsWith('local_')) {
                const { data, error } = await supabase
                    .from('bookings')
                    .update({ status: 'seated' })
                    .eq('id', reservation.id)
                    .select('*, tables_layout(*), profiles(*), order_items(*, menu_items(name, price, category_id, is_drink_stamp_eligible, menu_categories(name, is_drink_stamp_eligible)))')
                    .single();
                if (error) throw error;
                if (data) updatedBooking = data;
            } else {
                const bookings = posCache.getBookings();
                const updated = bookings.map(b => b.id === reservation.id ? { ...b, status: 'seated' } : b);
                posCache.setBookings(updated);
                updatedBooking = { ...reservation, status: 'seated' };
            }

            setActiveBooking(updatedBooking);
            if (activeBookingRef) activeBookingRef.current = updatedBooking;
            setSelectedTable(table);
            if (table?.id) {
                localStorage.setItem('pos_active_table_id', table.id);
            }

            if (updatedBooking.profiles) {
                setAttachedMemberCrm(updatedBooking.profiles);
            } else {
                setAttachedMemberCrm(null);
            }

            const existingItems = (updatedBooking.order_items || []).map(formatDbOrderItemToCart).filter(Boolean);
            const custName = updatedBooking.profiles?.display_name 
                || updatedBooking.pickup_contact_name 
                || updatedBooking.customer_name 
                || `Table ${table.table_name}`;

            setCurrentOrder({
                items: existingItems,
                customer: custName,
                table: table
            });

            setOnlineReservationModalData(null);
            setView('tables');
            triggerDebouncedRefresh();

            if (updatedBooking.tracking_token) {
                sendTrackingBroadcast(updatedBooking.tracking_token, 'order_status_updated', {
                    status: 'seated',
                    booking_id: updatedBooking.id
                });
            }
            sendPOSBroadcast('online_order_status_updated', {
                booking_id: updatedBooking.id,
                status: 'seated'
            });

            // If customer pre-ordered food/drinks with their table reservation, print Kitchen/Bar slips upon check-in
            if ((updatedBooking.order_items || []).length > 0) {
                scheduleAutoPrint(updatedBooking.id, table.table_name, 400);
            }

            toast.success(`เช็คอินคุณ ${custName} โต๊ะ ${table.table_name} สำเร็จ!`, { id: toastId });
        } catch (err) {
            console.error('Failed to seat online reservation:', err);
            toast.error('เกิดข้อผิดพลาดในการเช็คอิน: ' + (err.message || err), { id: toastId });
        } finally {
            seatingReservationRef.current = false;
            setIsSeatingReservation(false);
        }
    }, [isSeatingReservation, scheduleAutoPrint, triggerDebouncedRefresh]);

    const handleConfirmOpenTable = useCallback(async () => {
        if (!openTableModalData?.table || isOpeningTable || openingTableRef.current) return;
        const targetTable = openTableModalData.table;
        const paxNum = parseInt(openTablePaxInput);
        if (!paxNum || paxNum <= 0) {
            toast.error('กรุณาระบุจำนวนลูกค้าให้ถูกต้อง');
            return;
        }

        openingTableRef.current = true;
        setIsOpeningTable(true);
        const toastId = toast.loading(`กำลังเปิดโต๊ะ ${targetTable.table_name}...`);
        try {
            const upcomingRes = openTableModalData.upcomingReservation || null;
            const diffMins = openTableModalData.reservationDiffMins;
            const isShortTurn = upcomingRes && typeof diffMins === 'number' && diffMins < 90;
            const resTimeStr = upcomingRes?.booking_time 
                ? new Date(upcomingRes.booking_time).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) 
                : '';
            const shortTurnRemark = isShortTurn ? ` [SHORT_TURN: ${diffMins}m before ${resTimeStr}]` : '';

            const newBooking = await createWalkIn(targetTable, paxNum, null, shortTurnRemark);
            if (newBooking) {
                // Clear any pending staff call on this table immediately
                if (targetTable?.id) {
                    stopStaffCallLoop(targetTable.id);
                    window.dispatchEvent(new CustomEvent('pos_staff_call_cleared', { detail: { tableId: targetTable.id } }));
                }
                // 0ms Optimistic table update: table turns red immediately
                window.dispatchEvent(new CustomEvent('pos_table_occupied', { 
                    detail: { tableId: targetTable.id, booking: newBooking } 
                }));
                setActiveBooking(newBooking);
                if (activeBookingRef) activeBookingRef.current = newBooking;
                setSelectedTable(targetTable);
                if (targetTable?.id) {
                    localStorage.setItem('pos_active_table_id', targetTable.id);
                }
                setCurrentOrder({
                    items: [],
                    customer: 'Walk-in Guest',
                    table: targetTable
                });
                setOpenTableModalData(null);
                // Switch immediately to menu view so staff can key in items right away
                setView('menu');
                setRefreshKey(prev => prev + 1);
                triggerDebouncedRefresh();
                const shortNotice = isShortTurn ? ` (รอบด่วน ${diffMins} นาที)` : '';
                toast.success(`เปิดโต๊ะ ${targetTable.table_name} (${paxNum} คน)${shortNotice} สำเร็จ!`, { id: toastId });
            } else {
                toast.error('ไม่สามารถเปิดโต๊ะได้', { id: toastId });
            }
        } catch (err) {
            console.error('Failed to open table:', err);
            toast.error('เกิดข้อผิดพลาดในการเปิดโต๊ะ', { id: toastId });
        } finally {
            openingTableRef.current = false;
            setIsOpeningTable(false);
        }
    }, [createWalkIn, isOpeningTable, openTableModalData, openTablePaxInput, triggerDebouncedRefresh]);

    const handleSelectPickupOrder = useCallback(async (booking) => {
        setAttachedMemberCrm(null); // Clear stale member profile immediately
        setActiveBooking(booking);
        setSelectedTable(null); 
        localStorage.removeItem('pos_active_table_id');
        
        if (booking?.user_id) {
            try {
                let profileData = booking.profiles;
                if (!profileData) {
                    const { data: pData } = await supabase
                        .from('profiles')
                        .select('*')
                        .eq('id', booking.user_id)
                        .maybeSingle();
                    profileData = pData;
                }
                const { data, error } = await supabase.rpc('get_member_tier_details', { p_user_id: booking.user_id });
                if (profileData) {
                    const tierDetails = (!error && data && data.length > 0) ? data[0] : {};
                    setAttachedMemberCrm({ ...profileData, ...tierDetails });
                } else if (!error && data && data.length > 0) {
                    setAttachedMemberCrm({ id: booking.user_id, ...data[0] });
                } else if (booking.profiles) {
                    setAttachedMemberCrm(booking.profiles);
                }
            } catch (err) {
                if (booking.profiles) setAttachedMemberCrm(booking.profiles);
            }
        }
        
        const existingItems = (booking.order_items || []).map(formatDbOrderItemToCart).filter(Boolean);
        setCurrentOrder({
            items: existingItems,
            customer: booking.pickup_contact_name || booking.customer_name || booking.customer_note || 'Walk-in Pick-up',
            table: null
        });
        setView('menu');
    }, []);

    const handleNewWalkInPickup = useCallback(() => {
        // Direct 1-click takeaway order: switch to menu with clean takeaway cart (deferred DB creation)
        setSelectedTable(null);
        localStorage.removeItem('pos_active_table_id');
        setActiveBooking(null);
        if (activeBookingRef) activeBookingRef.current = null;
        setAttachedMemberCrm(null);
        setCurrentOrder({
            items: [],
            customer: 'ออเดอร์กลับบ้าน',
            table: null
        });
        setView('menu');
    }, []);

    const confirmNewWalkInPickup = useCallback(() => {
        const note = pickupNoteInput.trim() || 'ออเดอร์กลับบ้าน';
        setShowPickupModal(false);
        setPickupNoteInput('');
        setSelectedTable(null);
        localStorage.removeItem('pos_active_table_id');
        setActiveBooking(null);
        if (activeBookingRef) activeBookingRef.current = null;
        setAttachedMemberCrm(null);
        setCurrentOrder({
            items: [],
            customer: note,
            table: null
        });
        setView('menu');
    }, [pickupNoteInput]);

    // LINE MAN bills this device knows (POS cache) plus, when online, those in the database since
    // shortly before this shop day. Database rows come last so they win over cached copies.
    const loadLinemanCandidates = async (now = new Date()) => {
        let candidates = posCache.getBookings() || [];
        if (isOnline()) {
            try {
                const { data, error } = await supabase
                    .from('bookings')
                    .select('id, status, source, payment_method, staff_remark, customer_note, pickup_contact_name, customer_name, booking_time, created_at')
                    .eq('source', LINEMAN_SOURCE)
                    .gte('booking_time', linemanDuplicateQueryFrom(now))
                    .limit(300);
                if (!error && Array.isArray(data)) candidates = [...candidates, ...data];
            } catch (e) {
                console.warn('[LINE MAN] today list read skipped:', e);
            }
        }
        return candidates;
    };

    const handleNewLinemanOrder = useCallback(() => {
        setLinemanCodeInput('');
        setLinemanDuplicate(null);
        setLinemanCodeMissing(false);
        setLinemanToday({ loading: true, bills: [] });
        setShowLinemanModal(true);
        // Show what was already keyed today, so staff can see an order is in before keying it again
        const now = new Date();
        loadLinemanCandidates(now)
            .then(list => setLinemanToday({ loading: false, bills: linemanBillsToday(list, now) }))
            .catch(() => setLinemanToday({ loading: false, bills: [] }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Same code already keyed in this shop day (05:00 cut)? Reads only; never blocks.
    const findSameDayLinemanBill = async (code) => {
        const now = new Date();
        return findLinemanDuplicate(await loadLinemanCandidates(now), code, now);
    };

    const confirmNewLinemanOrder = async () => {
        if (isCheckingLineman) return;
        const code = normalizeLinemanCode(linemanCodeInput);
        // The code is required: without it the same-order check cannot work
        if (!code) {
            setLinemanCodeMissing(true);
            return;
        }
        const key = linemanCodeKey(code);
        // Second press on the same code after the warning goes ahead: a warning, never a block
        if (linemanDuplicate?.key !== key) {
            setIsCheckingLineman(true);
            let dup = null;
            try {
                dup = await findSameDayLinemanBill(code);
            } finally {
                setIsCheckingLineman(false);
            }
            if (dup) {
                setLinemanDuplicate({ key, booking: dup });
                return;
            }
        }
        setShowLinemanModal(false);
        setLinemanCodeInput('');
        setLinemanDuplicate(null);
        setLinemanCodeMissing(false);
        setSelectedTable(null);
        localStorage.removeItem('pos_active_table_id');
        setActiveBooking(null);
        if (activeBookingRef) activeBookingRef.current = null;
        setAttachedMemberCrm(null);
        setCurrentOrder({
            items: [],
            customer: linemanContactName(code),
            table: null,
            lineman: { code }
        });
        setView('menu');
    };

    useEffect(() => {
        const autoSelectPending = async () => {
            setView('online_hub');
        };

        const params = new URLSearchParams(window.location.search);
        if (params.get('autoSelect') === 'pending') {
            autoSelectPending();
            window.history.replaceState({}, document.title, window.location.pathname);
        } else {
            // Clean initial state: Always start on Tables view
            localStorage.removeItem('pos_active_table_id');
        }
    }, []);

    const handleBackToTables = useCallback(() => {
        if (view === 'menu' && selectedTable) {
            // Return from Menu key-in back to Tables floorplan, preserving active table & items
            setView('tables');
        } else {
            // Safety cleanup: If current activeBooking was an empty POS walk-in pickup placeholder with 0 items, void it
            if (activeBooking && (!activeBooking.table_id || activeBooking.booking_type === 'pickup') && !isCallConfirmOrder(activeBooking) && !isPayAtStoreOrder(activeBooking) && (activeBooking.source || '').toLowerCase() !== 'online') {
                const hasNoItems = (!currentOrder?.items || currentOrder.items.length === 0) &&
                                   (!activeBooking.order_items || activeBooking.order_items.length === 0);
                if (hasNoItems && activeBooking.id && !String(activeBooking.id).startsWith('local_')) {
                    supabase
                        .from('bookings')
                        .update({ status: 'void' })
                        .eq('id', activeBooking.id)
                        .then(() => {})
                        .catch(err => console.error('Failed to void abandoned pickup:', err));
                }
            }

            // Full reset to clean Tables floorplan
            localStorage.removeItem('pos_active_table_id');
            setView('tables');
            setSelectedTable(null);
            setActiveBooking(null);
            if (activeBookingRef) activeBookingRef.current = null;
            setCurrentOrder({ items: [], customer: null, table: null });
            setAttachedMemberCrm(null);
            const cfdIdleDetail = { type: 'IDLE', timestamp: Date.now() };
            window.dispatchEvent(new CustomEvent('pos-cfd-broadcast', { detail: cfdIdleDetail }));
            try {
                if (window.AndroidCfdBridge && typeof window.AndroidCfdBridge.sendCfdEvent === 'function') {
                    window.AndroidCfdBridge.sendCfdEvent(JSON.stringify(cfdIdleDetail));
                }
            } catch (e) {}
        }
    }, [activeBooking, currentOrder, selectedTable, view]);

    const handleAddToOrder = useCallback((rawItem) => {
        setCurrentOrder(prev => {
            // LINE MAN bill: every line at ฿0, options kept (their ingredients are deducted)
            const item = (prev?.lineman || isLinemanBooking(activeBookingRef.current)) ? priceLinemanLine(rawItem) : rawItem;
            const currentItems = (prev && Array.isArray(prev.items)) ? prev.items : [];
            const addQty = item.quantity || item.qty || 1;
            const itemOpts = item.selected_options || item.optionsSummary || [];
            const itemNote = item.item_note || item.itemNote || '';
            const optsStr = JSON.stringify(itemOpts);
            const isCustom = Boolean(item.is_custom === true || item.is_emergency === true || String(item.id).startsWith('custom_'));
            const targetMenuItemId = isCustom ? null : resolveMenuItemId(item);
            const itemName = item.name || item.custom_name || (isCustom ? 'เมนูเพิ่มเติม' : 'Item');

            // Match only against NEW draft items (no db_id) so we never mutate items already stored in DB!
            const existingIndex = currentItems.findIndex(i => {
                if (i.db_id) return false;
                if (isCustom || i.is_custom) {
                    return (i.is_custom || !i.menu_item_id) && i.name === itemName && Number(i.price) === Number(item.price);
                }
                const iTargetId = i.menu_item_id || resolveMenuItemId(i);
                if (iTargetId !== targetMenuItemId) return false;
                const existingOptsStr = JSON.stringify(i.selected_options || i.optionsSummary || []);
                const existingNote = i.item_note || i.itemNote || '';
                return existingOptsStr === optsStr && existingNote === itemNote;
            });

            const catId = item.category_id || '';
            const DEFAULT_BAR_CATS = [
                '7524bb8a-4698-45c6-aa17-d8ccc296f667', // Coffee
                '912683ef-fdc3-40a3-8dd8-b09507791240', // Soft Drink
                'b441665e-2f23-4df3-a11d-63485e1690dc', // Beer
                'a2c783fc-975b-4779-b9eb-67391eeafd1f', // Alcohol
                '1983955d-5787-4351-b729-51b95761f125', // Mocktail & Cocktail
                '1407d869-4eed-489e-aeeb-ba7ef19f57bd', // Bottled
                '8a3dcc6b-9eff-42b2-83d5-1e02dd0a98cd'  // PRO Beer
            ];
            let resolvedDest = 'kitchen';
            if (DEFAULT_BAR_CATS.includes(catId)) {
                resolvedDest = 'bar';
            } else if (item.destination === 'bar' || item.destination === 'drinks') {
                resolvedDest = 'bar';
            } else if (item.destination === 'other') {
                resolvedDest = 'other';
            } else if (itemOpts.some(o => {
                if (!o) return false;
                const oStr = typeof o === 'object' ? (o.name || o.destination || '') : String(o);
                return oStr.includes('(บาร์)') || oStr.includes('เครื่องดื่ม') || (typeof o === 'object' && o.destination === 'bar');
            })) {
                resolvedDest = 'bar';
            }

            if (existingIndex !== -1) {
                const updatedItems = [...currentItems];
                updatedItems[existingIndex] = {
                    ...updatedItems[existingIndex],
                    quantity: updatedItems[existingIndex].quantity + addQty,
                    price: parseFloat(item.price) || updatedItems[existingIndex].price,
                    destination: resolvedDest || updatedItems[existingIndex].destination || 'kitchen'
                };
                return { ...prev, items: updatedItems };
            }

            const uniqueDraftId = isCustom 
                ? (item.id || `custom_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`) 
                : `draft_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

            return {
                ...prev,
                items: [
                    ...currentItems,
                    {
                        id: uniqueDraftId,
                        menu_item_id: targetMenuItemId,
                        name: itemName,
                        custom_name: isCustom ? (item.custom_name || itemName) : null,
                        price: parseFloat(item.price) || 0,
                        quantity: addQty,
                        selected_options: itemOpts,
                        item_note: itemNote,
                        category_id: catId,
                        category_name: item.category?.name || item.category_name || (resolvedDest === 'bar' ? 'เครื่องดื่ม' : 'อาหาร'),
                        destination: resolvedDest,
                        is_custom: isCustom,
                        is_emergency: isCustom,
                        is_drink_stamp_eligible: item.is_drink_stamp_eligible || false
                    }
                ]
            };
        });
    }, []);

    const qtyDebounceTimersRef = useRef({});

    const handleUpdateQuantity = useCallback(async (itemId, delta, options = {}) => {
        // Synchronously find targetItem from currentOrderRef to prevent React 18 async updater closure bugs
        const targetItem = currentOrderRef.current?.items?.find(i => i.id === itemId) || options?.itemSnapshot;
        if (!targetItem || delta === 0) return;

        const isReward = targetItem.is_reward || !!targetItem.claim_code || (targetItem.name || '').includes('แลกสิทธิ');
        if (isReward && delta > 0) {
            toast.error("รายการแลกสิทธิไม่สามารถเพิ่มจำนวนได้ครับ");
            return;
        }

        const currentQty = Number(targetItem.quantity) || 1;
        const nextQty = Math.max(0, currentQty + delta);

        // 1. Instant optimistic update to currentOrder
        setCurrentOrder(prev => {
            const updatedItems = (prev?.items || []).map(item => {
                if (item.id === itemId) {
                    return { ...item, quantity: nextQty };
                }
                return item;
            }).filter(item => item.quantity > 0);

            return {
                ...prev,
                items: updatedItems
            };
        });

        let resolvedBooking = activeBookingRef.current || activeBooking;
        let currentBookingId = resolvedBooking?.id || null;

        // 2. Perform DB sync and activeBooking sync if item exists in database
        if (targetItem.db_id) {
            const cleanDbId = String(targetItem.db_id).replace(/^db_/, '');

            // Instant optimistic update to activeBooking in memory
            setActiveBooking(prev => {
                if (!prev || !prev.order_items) return prev;
                let updatedOrderItems;
                if (nextQty === 0) {
                    updatedOrderItems = prev.order_items.filter(i => String(i.id).replace(/^db_/, '') !== cleanDbId);
                } else {
                    updatedOrderItems = prev.order_items.map(i => String(i.id).replace(/^db_/, '') === cleanDbId ? { ...i, quantity: nextQty } : i);
                }
                const newTotal = updatedOrderItems.reduce((s, i) => s + ((Number(i.price_at_time || i.price) || 0) * (Number(i.quantity) || 1)), 0);
                const updatedBooking = { ...prev, order_items: updatedOrderItems, total_amount: newTotal };
                if (activeBookingRef) activeBookingRef.current = updatedBooking;
                resolvedBooking = updatedBooking;
                return updatedBooking;
            });

            if (qtyDebounceTimersRef.current[cleanDbId]) {
                clearTimeout(qtyDebounceTimersRef.current[cleanDbId]);
                delete qtyDebounceTimersRef.current[cleanDbId];
            }

            // If the database did not accept the change, put the bill back the way the database
            // has it and tell staff. Never print a void / change slip for a change that did not happen.
            const restoreAfterFailedEdit = (message) => {
                toast.error(message, { duration: 6000 });
                if (currentBookingId) refreshActiveBookingItems(currentBookingId);
            };

            // Reason picked in the quantity window for an item that was already sent
            const removal = delta < 0 && options?.removalReason
                ? {
                    reason: options.removalReason,
                    removedBy: activeStaff?.display_name || activeShiftRef.current?.staffName || null,
                    note: options.removalNote || null
                }
                : null;

            if (nextQty === 0) {
                const deleted = await deleteOrderItem(cleanDbId, currentBookingId, removal);
                if (!deleted) {
                    restoreAfterFailedEdit(`ลบ "${targetItem.name || 'รายการ'}" ไม่สำเร็จ: เชื่อมต่อฐานข้อมูลไม่ได้ กรุณาตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง`);
                    return;
                }
            } else if (options?.autoPrint) {
                const saved = await updateOrderItemDbQty(cleanDbId, nextQty, currentBookingId, removal);
                if (!saved) {
                    restoreAfterFailedEdit(`แก้จำนวน "${targetItem.name || 'รายการ'}" ไม่สำเร็จ: เชื่อมต่อฐานข้อมูลไม่ได้ กรุณาลองอีกครั้ง`);
                    return;
                }
            } else {
                qtyDebounceTimersRef.current[cleanDbId] = setTimeout(async () => {
                    delete qtyDebounceTimersRef.current[cleanDbId];
                    const saved = await updateOrderItemDbQty(cleanDbId, nextQty, currentBookingId);
                    if (!saved) {
                        restoreAfterFailedEdit(`แก้จำนวน "${targetItem.name || 'รายการ'}" ไม่สำเร็จ: เชื่อมต่อฐานข้อมูลไม่ได้ กรุณาลองอีกครั้ง`);
                    }
                }, 300);
            }
        } else if (options?.autoPrint && nextQty > 0) {
            // Draft item confirmed via +/- modal: persist booking & item to DB so it gets a db_id and won't double-print later
            try {
                if (!currentBookingId) {
                    const memberIdToPass = attachedMemberCrm?.id || resolvedBooking?.user_id || resolvedBooking?.profiles?.id || null;
                    const pickupNote = currentOrderRef.current?.customer || 'ออเดอร์กลับบ้าน';
                    const draftLineman = currentOrderRef.current?.lineman || null;
                    const newBooking = selectedTable
                        ? await createWalkIn(selectedTable, null, memberIdToPass)
                        : (draftLineman
                            ? await createWalkInPickup(linemanContactName(draftLineman.code), null, { lineman: draftLineman })
                            : await createWalkInPickup(pickupNote, memberIdToPass));
                    if (newBooking) {
                        currentBookingId = newBooking.id;
                        resolvedBooking = newBooking;
                        setActiveBooking(newBooking);
                        if (activeBookingRef) activeBookingRef.current = newBooking;
                        localStaffSubmittedBookingsRef.current.set(String(currentBookingId), Date.now());
                    }
                }
                if (currentBookingId) {
                    processingQrPrintRef.current.add(currentBookingId);
                    localStaffSubmittedBookingsRef.current.set(String(currentBookingId), Date.now());
                    const result = await submitOrderItems(currentBookingId, [{ ...targetItem, quantity: nextQty }], { lineman: Boolean(currentOrderRef.current?.lineman) || isLinemanBooking(resolvedBooking) });
                    const insertedRows = (typeof result === 'object' && result?.insertedItems) ? result.insertedItems : [];
                    if (insertedRows.length > 0) {
                        const newDbRow = insertedRows[0];
                        addLocallyPrintedIds(currentBookingId, insertedRows.map(r => r.id).filter(Boolean));

                        setCurrentOrder(prev => ({
                            ...prev,
                            items: (prev?.items || []).map(it => it.id === itemId ? { ...it, db_id: newDbRow.id } : it)
                        }));
                    }
                    setTimeout(() => {
                        processingQrPrintRef.current.delete(currentBookingId);
                    }, 1500);
                }
            } catch (err) {
                console.warn('[POS AutoPrint Qty] Failed to persist draft item before print:', err);
            }
        }

        // 3. Auto-print Kitchen / Bar notification slip for the confirmed +/- quantity change
        //    (never for LINE MAN: it prints no slips at all)
        const isLinemanQtyChange = Boolean(currentOrderRef.current?.lineman) || isLinemanBooking(resolvedBooking) || isLinemanBooking(activeBookingRef.current);
        if (options?.autoPrint && !isLinemanQtyChange) {
            const absDelta = Math.abs(delta);
            const actionTag = delta > 0 ? '[สั่งเพิ่ม]' : (nextQty === 0 ? '[ยกเลิกรายการ]' : '[ลดจำนวน]');
            const actionNote = delta > 0
                ? `สั่งเพิ่ม +${absDelta} ชิ้น (รวมเป็น ${nextQty} ชิ้น)`
                : (nextQty === 0 ? `ยกเลิกรายการทั้งหมด (-${absDelta} ชิ้น)` : `ลดจำนวน -${absDelta} ชิ้น (คงเหลือ ${nextQty} ชิ้น)`);

            const baseItemName = targetItem.custom_name || targetItem.name || 'Item';
            const taggedItemName = `${actionTag} ${baseItemName}`;
            const combinedItemNote = targetItem.item_note
                ? `${targetItem.item_note} | ${actionNote}`
                : actionNote;

            const slipOrderItem = {
                id: targetItem.db_id || targetItem.id || `qty_adj_${Date.now()}`,
                booking_id: currentBookingId,
                menu_item_id: resolveMenuItemId(targetItem),
                quantity: absDelta,
                price_at_time: Number(targetItem.price) || 0,
                price: Number(targetItem.price) || 0,
                selected_options: targetItem.selected_options || [],
                item_note: combinedItemNote,
                name: taggedItemName,
                custom_name: taggedItemName,
                destination: targetItem.destination || 'kitchen',
                is_custom: Boolean(targetItem.is_custom),
                is_emergency: Boolean(targetItem.is_emergency),
                category_id: targetItem.category_id || '',
                category_name: targetItem.category_name || (targetItem.destination === 'bar' ? 'เครื่องดื่ม' : 'อาหาร'),
                menu_items: {
                    name: taggedItemName,
                    category_id: targetItem.category_id || '',
                    menu_categories: {
                        name: targetItem.category_name || (targetItem.destination === 'bar' ? 'เครื่องดื่ม' : 'อาหาร')
                    }
                }
            };

            const deltaPrintBooking = {
                ...(resolvedBooking || {}),
                id: currentBookingId || `local_${Date.now()}`,
                table_id: resolvedBooking?.table_id || selectedTable?.id || null,
                tables_layout: resolvedBooking?.tables_layout || selectedTable || null,
                booking_type: resolvedBooking?.booking_type || (selectedTable ? 'walk_in' : 'pickup'),
                pax: resolvedBooking?.pax || selectedTable?.capacity || 1,
                customer_name: resolvedBooking?.customer_name || currentOrderRef.current?.customer || 'Walk-in Guest',
                created_at: new Date().toISOString(),
                order_items: [slipOrderItem]
            };

            try {
                const printed = await autoPrintQROrder(deltaPrintBooking);
                if (printed) {
                    toast.success(
                        delta > 0
                            ? `พิมพ์ใบสั่งเพิ่ม "${baseItemName}" (+${absDelta}) เรียบร้อยแล้ว`
                            : (nextQty === 0
                                ? `ลบและพิมพ์ใบยกเลิก "${baseItemName}" (-${absDelta}) เรียบร้อยแล้ว`
                                : `ลดจำนวนและพิมพ์ใบแจ้ง "${baseItemName}" (-${absDelta}) เรียบร้อยแล้ว`)
                    );
                } else {
                    openSlipOrSilentPrint(deltaPrintBooking, 'kitchen');
                }
            } catch (printErr) {
                console.error('[POS AutoPrint Qty] Print failed:', printErr);
                openSlipOrSilentPrint(deltaPrintBooking, 'kitchen');
            }
        } else if (nextQty === 0) {
            toast.info(`ลบรายการ "${targetItem.name || 'เมนู'}" ออกแล้ว`);
        }
    }, [deleteOrderItem, updateOrderItemDbQty, activeBooking, activeStaff, attachedMemberCrm, selectedTable, createWalkIn, createWalkInPickup, submitOrderItems]);

    const handleUpdateItemNote = useCallback((itemId, note) => {
        setCurrentOrder(prev => ({
            ...prev,
            items: prev.items.map(item => {
                if (item.id === itemId) {
                    return { ...item, item_note: note };
                }
                return item;
            })
        }));
    }, []);

    const handleClearOrderOrTable = async () => {
        const targetTableId = activeBooking?.table_id || selectedTable?.id;
        
        // If booking is already completed/paid/closed, or is a fully paid takeaway, simply clear the local UI selection without voiding!
        const bStatus = (activeBookingRef.current?.status || activeBooking?.status || '').toLowerCase();
        const isAlreadyFinalized = ['completed', 'paid', 'cancelled', 'void'].includes(bStatus);
        const isSettledPickup = !targetTableId && activeBooking && (
            (Number(activeBooking.deposit_amount) || 0) >= (Number(activeBooking.total_amount) || 0) &&
            (Number(activeBooking.total_amount) || 0) > 0
        );

        if (isAlreadyFinalized || isSettledPickup) {
            if (targetTableId) {
                stopStaffCallLoop(targetTableId);
                window.dispatchEvent(new CustomEvent('pos_staff_call_cleared', { detail: { tableId: targetTableId } }));
                window.dispatchEvent(new CustomEvent('pos_table_cleared', { detail: { tableId: targetTableId } }));
            }
            setSelectedTable(null);
            localStorage.removeItem('pos_active_table_id');
            setActiveBooking(null);
            if (activeBookingRef) activeBookingRef.current = null;
            setAttachedMemberCrm(null);
            setCurrentOrder({
                items: [],
                customer: 'Walk-in Guest',
                table: null
            });
            setView('tables');
            triggerDebouncedRefresh();
            return;
        }

        if (activeBooking) {
            const isConfirmed = window.confirm(`⚠️ คุณต้องการยกเลิกบิล / เคลียร์โต๊ะนี้ใช่หรือไม่?\nการดำเนินการนี้จะเปลี่ยนสถานะบิลเป็นยกเลิก (Void) และคืนค่าโต๊ะเป็นว่างทันที`);
            if (isConfirmed) {
                // 0ms Optimistic UI update: Turn table free in POSTableGrid immediately
                if (targetTableId) {
                    stopStaffCallLoop(targetTableId);
                    window.dispatchEvent(new CustomEvent('pos_staff_call_cleared', { detail: { tableId: targetTableId } }));
                    window.dispatchEvent(new CustomEvent('pos_table_cleared', { detail: { tableId: targetTableId } }));
                }

                const toastId = toast.loading('กำลังยกเลิกบิลและเคลียร์โต๊ะ...');
                try {
                    const bookingId = activeBooking.id;
                    const isLocal = typeof bookingId === 'string' && bookingId.startsWith('local_');

                    if (!isLocal && isOnline()) {
                        // Void the active booking
                        await supabase
                            .from('bookings')
                            .update({ status: 'void' })
                            .eq('id', bookingId);

                        // Also void any lingering live sessions on this table without wiping future advance reservations
                        if (targetTableId) {
                            await supabase
                                .from('bookings')
                                .update({ status: 'void' })
                                .eq('table_id', targetTableId)
                                .or(TABLE_CLEAR_VOID_FILTER);
                        }
                    } else {
                        addToOfflineQueue('void_booking', { bookingId, tableId: targetTableId });
                    }
                    
                    // Void in active shift transactions if present
                    voidShiftTransaction(bookingId);

                    // Record staff audit trail
                    logPosAudit('void_bill', {
                        bookingId,
                        amount: activeBooking?.total_amount || 0,
                        reason: `ยกเลิกบิล: โต๊ะ ${selectedTable?.table_name || activeBooking?.tables_layout?.table_name || 'ไม่ระบุ'}`,
                        metadata: {
                            module: 'pos',
                            table_id: targetTableId,
                            table_name: selectedTable?.table_name || activeBooking?.tables_layout?.table_name,
                            total_amount: activeBooking?.total_amount,
                            items_count: activeBooking?.order_items?.length || 0
                        }
                    });

                    // Update posCache: purge active dining sessions matching targetTableId while preserving unseated future reservations
                    try {
                        const cached = (posCache.getBookings() || []).filter(b => {
                            if (b.id === bookingId) return false;
                            if (targetTableId && String(b.table_id) === String(targetTableId) && !isAdvanceUnseatedReservation(b)) return false;
                            return true;
                        });
                        posCache.setBookings(cached);
                    } catch (e) {}

                    // Update localStorage pos_cache_active_bookings
                    try {
                        const cached = JSON.parse(localStorage.getItem('pos_cache_active_bookings') || '[]').filter(b => {
                            if (b.id === bookingId) return false;
                            if (targetTableId && String(b.table_id) === String(targetTableId) && !isAdvanceUnseatedReservation(b)) return false;
                            return true;
                        });
                        localStorage.setItem('pos_cache_active_bookings', JSON.stringify(cached));
                    } catch (e) {}
                    
                    toast.success('ยกเลิกบิลและเคลียร์โต๊ะสำเร็จแล้ว', { id: toastId });
                } catch (err) {
                    console.error("Failed to clear booking:", err);
                    toast.error('เคลียร์ข้อมูลในเครื่องเรียบร้อยแล้ว', { id: toastId });
                } finally {
                    // Always clear states regardless of network errors so user is NEVER stuck
                    localStorage.removeItem('pos_active_table_id');
                    setCurrentOrder({ items: [], customer: null, table: null });
                    setActiveBooking(null);
                    if (activeBookingRef) activeBookingRef.current = null;
                    setSelectedTable(null);
                    setAttachedMemberCrm(null);
                    setRefreshKey(prev => prev + 1);
                    triggerDebouncedRefresh();
                    setView('tables');
                    const cfdIdleDetail = { type: 'IDLE', timestamp: Date.now() };
                    window.dispatchEvent(new CustomEvent('pos-cfd-broadcast', { detail: cfdIdleDetail }));
                    try {
                        if (window.AndroidCfdBridge && typeof window.AndroidCfdBridge.sendCfdEvent === 'function') {
                            window.AndroidCfdBridge.sendCfdEvent(JSON.stringify(cfdIdleDetail));
                        }
                    } catch (e) {}
                }
            }
        } else {
            // Cart has unsaved items only or table session was still loading -> completely reset table state
            if (targetTableId) {
                stopStaffCallLoop(targetTableId);
                window.dispatchEvent(new CustomEvent('pos_staff_call_cleared', { detail: { tableId: targetTableId } }));
                window.dispatchEvent(new CustomEvent('pos_table_cleared', { detail: { tableId: targetTableId } }));
                if (isOnline()) {
                    // Safety clean any unclosed live sessions for this table in DB (preserve advance reservations)
                    supabase
                        .from('bookings')
                        .update({ status: 'void' })
                        .eq('table_id', targetTableId)
                        .or(TABLE_CLEAR_VOID_FILTER)
                        .then(() => {}).catch(() => {});
                }
                try {
                    const cached = (posCache.getBookings() || []).filter(b => String(b.table_id) !== String(targetTableId) || isAdvanceUnseatedReservation(b));
                    posCache.setBookings(cached);
                } catch (e) {}
            }
            localStorage.removeItem('pos_active_table_id');
            setCurrentOrder({ items: [], customer: null, table: null });
            setSelectedTable(null);
            setActiveBooking(null);
            if (activeBookingRef) activeBookingRef.current = null;
            setAttachedMemberCrm(null);
            setRefreshKey(prev => prev + 1);
            triggerDebouncedRefresh();
            setView('tables');
            const cfdIdleDetail = { type: 'IDLE', timestamp: Date.now() };
            window.dispatchEvent(new CustomEvent('pos-cfd-broadcast', { detail: cfdIdleDetail }));
            try {
                if (window.AndroidCfdBridge && typeof window.AndroidCfdBridge.sendCfdEvent === 'function') {
                    window.AndroidCfdBridge.sendCfdEvent(JSON.stringify(cfdIdleDetail));
                }
            } catch (e) {}
            toast.info('เคลียร์รายการและคืนสถานะเรียบร้อยแล้ว');
        }
    };

    const handleInjectRewardItem = (menuItem, claimCode, rewardId, xhausCost) => {
        if (!menuItem) return;
        const rewardItem = {
            id: `reward-${Date.now()}`,
            menu_item_id: menuItem.id,
            name: `${menuItem.name || 'Reward Item'} (แลกสิทธิ ${claimCode})`,
            price: 0,
            quantity: 1,
            category_id: menuItem.category_id,
            is_reward: true,
            claim_code: claimCode,
            reward_id: rewardId,
            xhaus_cost: xhausCost
        };
        setCurrentOrder(prev => {
            const existingItems = prev?.items || [];
            // Check if there is a matching paid item in cart (price > 0) to deduct
            const matchingIndex = existingItems.findIndex(i => 
                !i.is_reward && 
                (i.menu_item_id === menuItem.id || i.id === menuItem.id || (i.name && menuItem.name && i.name.toLowerCase() === menuItem.name.toLowerCase())) && 
                (parseFloat(i.price) > 0)
            );

            let updatedItems = [...existingItems];
            if (matchingIndex !== -1) {
                const target = updatedItems[matchingIndex];
                if ((target.quantity || 1) > 1) {
                    updatedItems[matchingIndex] = { ...target, quantity: target.quantity - 1 };
                } else {
                    updatedItems.splice(matchingIndex, 1);
                }
            }
            return {
                ...prev,
                items: [...updatedItems, rewardItem]
            };
        });
    };

    const handleRemoveRewardItem = (claimCode) => {
        setCurrentOrder(prev => ({
            ...prev,
            items: (prev?.items || []).filter(item => item?.claim_code !== claimCode)
        }));
    };

    const handleUpdateDiscount = useCallback(async (discountData) => {
        if (currentOrderRef.current?.lineman || isLinemanBooking(activeBookingRef.current)) {
            toast.error('บิล LINE MAN ใช้ส่วนลดไม่ได้');
            return false;
        }
        const { discountAmount, discountVal, discountType, promo } = discountData;
        const roundedDiscount = Math.round(discountAmount || 0);

        let targetBooking = activeBooking;
        let targetBookingId = targetBooking?.id;

        // If walk-in table with items but no booking row yet, create it first
        if (!targetBookingId && selectedTable) {
            const memberIdToPass = attachedMemberCrm?.id || null;
            const newBooking = await createWalkIn(selectedTable, null, memberIdToPass);
            if (newBooking) {
                targetBooking = newBooking;
                targetBookingId = newBooking.id;
                setActiveBooking(newBooking);
                if (activeBookingRef) activeBookingRef.current = newBooking;
            }
        }

        if (targetBookingId) {
            const toastId = toast.loading('กำลังบันทึกส่วนลด...');
            
            let currentRemark = targetBooking?.staff_remark || '';
            let newRemark = currentRemark.replace(/\[ส่วนลด\s*[^\]]+\]/gi, '').trim();
            if (discountType === 'percent' && discountVal > 0) {
                newRemark = `${newRemark} [ส่วนลด ${discountVal}%: -฿${roundedDiscount}]`.trim();
            } else if (roundedDiscount > 0) {
                newRemark = `${newRemark} [ส่วนลดพิเศษ: -฿${roundedDiscount}]`.trim();
            }
            if (promo) {
                newRemark = newRemark.replace(/\[PROMO:[^\]]+\]/gi, '').trim();
                newRemark = `${newRemark} [PROMO:${promo.code}]`.trim();
            } else {
                newRemark = newRemark.replace(/\[PROMO:[^\]]+\]/gi, '').trim();
            }

            const isLocal = String(targetBookingId).startsWith('local_');

            if (isOnline() && !isLocal) {
                try {
                    const { data, error } = await supabase
                        .from('bookings')
                        .update({
                            discount_amount: roundedDiscount,
                            staff_remark: newRemark
                        })
                        .eq('id', targetBookingId)
                        .select('*, tables_layout(*), profiles(*), order_items(*, menu_items(name, category_id, is_drink_stamp_eligible, menu_categories(name, is_drink_stamp_eligible)))')
                        .maybeSingle();

                    if (error) throw error;
                    if (data) {
                        setActiveBooking(data);
                        if (activeBookingRef) activeBookingRef.current = data;
                        const cached = posCache.getBookings() || [];
                        posCache.setBookings(cached.map(b => b.id === data.id ? data : b));
                    }
                    if (roundedDiscount > 0) {
                        toast.success(`บันทึกส่วนลด -฿${roundedDiscount.toLocaleString()} เรียบร้อยแล้ว`, { id: toastId });
                    } else {
                        toast.success("ล้างส่วนลดเรียบร้อยแล้ว", { id: toastId });
                    }
                } catch (err) {
                    console.error("Failed to update discount online, queueing offline:", err);
                    addToOfflineQueue('update_discount', { bookingId: targetBookingId, discount_amount: roundedDiscount, staff_remark: newRemark });
                    const updated = { ...targetBooking, discount_amount: roundedDiscount, staff_remark: newRemark };
                    setActiveBooking(updated);
                    if (activeBookingRef) activeBookingRef.current = updated;
                    toast.success(`⚠️ บันทึกออฟไลน์: ส่วนลด -฿${roundedDiscount.toLocaleString()}`, { id: toastId });
                }
            } else {
                addToOfflineQueue('update_discount', { bookingId: targetBookingId, discount_amount: roundedDiscount, staff_remark: newRemark });
                const updated = { ...targetBooking, discount_amount: roundedDiscount, staff_remark: newRemark };
                setActiveBooking(updated);
                if (activeBookingRef) activeBookingRef.current = updated;
                toast.success(`⚠️ บันทึกออฟไลน์: ส่วนลด -฿${roundedDiscount.toLocaleString()}`, { id: toastId });
            }

            sendPOSBroadcast('booking_updated', { bookingId: targetBookingId, discount_amount: roundedDiscount });
            setRefreshKey(prev => prev + 1);
        } else {
            toast.error("กรุณาเลือกโต๊ะก่อนบันทึกส่วนลด");
        }
    }, [activeBooking, selectedTable, attachedMemberCrm, createWalkIn]);

    // Drink stamps (10 free 1) for a closed bill: shared by normal checkout and split payment
    const awardDrinkStampsForBooking = async (profileId, bookingId, useFreeDrinkQuota = false, fallbackItems = []) => {
        if (!profileId) return;
            try {
                // Fetch dbOrderItems for accurate eligibility check
                const { data: dbOrderItems } = await supabase
                    .from('order_items')
                    .select('quantity, menu_items(id, name, is_drink_stamp_eligible, category_id, menu_categories(name, is_drink_stamp_eligible))')
                    .eq('booking_id', bookingId);

                const itemsToCheck = dbOrderItems && dbOrderItems.length > 0 ? dbOrderItems : fallbackItems;

                let eligibleDrinkCount = itemsToCheck.reduce((sum, item) => {
                    // Reward items (free items) do not earn stamps
                    if (!item || item.is_reward) return sum;

                    const menuItem = item.menu_items || item;
                    let isEligible = false;

                    // Priority 1: Direct item-level eligibility from DB
                    if (typeof menuItem.is_drink_stamp_eligible === 'boolean') {
                        isEligible = menuItem.is_drink_stamp_eligible;
                    } else if (typeof item.is_drink_stamp_eligible === 'boolean') {
                        isEligible = item.is_drink_stamp_eligible;
                    }
                    // Priority 2: Category-level eligibility from DB
                    else if (typeof menuItem.menu_categories?.is_drink_stamp_eligible === 'boolean') {
                        isEligible = menuItem.menu_categories.is_drink_stamp_eligible;
                    } else if (typeof item.menu_categories?.is_drink_stamp_eligible === 'boolean') {
                        isEligible = item.menu_categories.is_drink_stamp_eligible;
                    }

                    return isEligible ? sum + (parseInt(item.quantity) || 1) : sum;
                }, 0);

                if (useFreeDrinkQuota && eligibleDrinkCount > 0) {
                    eligibleDrinkCount = Math.max(0, eligibleDrinkCount - 1);
                }

                if (eligibleDrinkCount > 0 || useFreeDrinkQuota) {
                    // Execute SECURITY DEFINER RPC process_drink_stamps
                    const { data: rpcRes, error: rpcErr } = await supabase.rpc('process_drink_stamps', {
                        p_user_id: profileId,
                        p_stamp_count: eligibleDrinkCount,
                        p_quota_used: useFreeDrinkQuota ? 1 : 0
                    });

                    if (!rpcErr && rpcRes && rpcRes.length > 0) {
                        if (eligibleDrinkCount > 0) {
                            toast.success(`☕ อัปเดต Drink Stamp +${eligibleDrinkCount} แก้ว (รวม ${rpcRes[0].new_stamp_count}/10)`);
                        }
                        if (useFreeDrinkQuota) {
                            toast.success(`🎉 ใช้สิทธิ์เครื่องดื่มฟรี 1 แก้วเรียบร้อยแล้ว`);
                        }
                    } else {
                        // Fallback direct profile update if RPC fails. A PIN-only POS may not write
                        // profiles, so only claim the stamps when the row really changed.
                        let stampsSaved = false;
                        const { data: profile } = await supabase
                            .from('profiles')
                            .select('drink_stamp_count, free_drink_quota, total_drinks_purchased')
                            .eq('id', profileId)
                            .maybeSingle();

                        if (profile) {
                            const currentStamps = profile.drink_stamp_count || 0;
                            const currentQuota = profile.free_drink_quota || 0;
                            const currentTotal = profile.total_drinks_purchased || 0;

                            const totalStamps = currentStamps + eligibleDrinkCount;
                            const earnedNewQuota = Math.floor(totalStamps / 10);
                            const newStampCount = totalStamps % 10;
                            const newQuota = Math.max(0, currentQuota - (useFreeDrinkQuota ? 1 : 0) + earnedNewQuota);
                            const newTotalPurchased = currentTotal + eligibleDrinkCount;

                            try {
                                await saveMemberProfile(supabase, profileId, {
                                    drink_stamp_count: newStampCount,
                                    free_drink_quota: newQuota,
                                    total_drinks_purchased: newTotalPurchased
                                });
                                stampsSaved = true;
                            } catch (saveErr) {
                                console.error('Drink stamp fallback not saved:', saveErr);
                            }
                        }

                        if (!stampsSaved) {
                            toast.error('ปิดบิลแล้ว แต่บันทึกสแตมป์เครื่องดื่มของลูกค้าไม่สำเร็จ ให้แอดมินเช็กที่หลังร้าน', { duration: 8000 });
                        } else if (eligibleDrinkCount > 0) {
                            toast.success(`☕ อัปเดต Drink Stamp +${eligibleDrinkCount} แก้ว`);
                        }
                    }
                }
            } catch (err) {
                console.error("Error updating drink stamps on checkout:", err);
                // Queue stamp update for offline sync
                try {
                    let offlineEligibleCount = fallbackItems.reduce((sum, item) => {
                        if (!item || item.is_reward) return sum;
                        const menuItem = item.menu_items || item;
                        let isEligible = false;
                        if (typeof menuItem.is_drink_stamp_eligible === 'boolean') {
                            isEligible = menuItem.is_drink_stamp_eligible;
                        } else if (typeof item.is_drink_stamp_eligible === 'boolean') {
                            isEligible = item.is_drink_stamp_eligible;
                        } else if (typeof menuItem.menu_categories?.is_drink_stamp_eligible === 'boolean') {
                            isEligible = menuItem.menu_categories.is_drink_stamp_eligible;
                        } else if (typeof item.menu_categories?.is_drink_stamp_eligible === 'boolean') {
                            isEligible = item.menu_categories.is_drink_stamp_eligible;
                        }
                        return isEligible ? sum + (parseInt(item.quantity) || 1) : sum;
                    }, 0);
                    if (useFreeDrinkQuota && offlineEligibleCount > 0) {
                        offlineEligibleCount = Math.max(0, offlineEligibleCount - 1);
                    }
                    if (offlineEligibleCount > 0 || useFreeDrinkQuota) {
                        addToOfflineQueue('drink_stamp_update', {
                            profileId,
                            eligibleDrinkCount: offlineEligibleCount,
                            useFreeDrinkQuota
                        });
                    }
                } catch (queueErr) {
                    console.error("Failed to queue drink stamp update:", queueErr);
                }
            }
    };

    // ปิดบิล LINE MAN: no payment modal, no receipt, no shift money. Lines must be sent to the kitchen first.
    const handleCloseLinemanBill = async () => {
        if (submittingOrderRef.current || isSubmittingOrder) return false;
        const booking = activeBookingRef.current || activeBooking;
        if (!booking?.id) {
            toast.error('บันทึกรายการก่อน แล้วจึงปิดบิล LINE MAN');
            return false;
        }
        if ((currentOrderRef.current?.items || []).some(i => !i.db_id)) {
            toast.error('ยังมีรายการที่ยังไม่บันทึก กดบันทึกรายการก่อน');
            return false;
        }
        submittingOrderRef.current = true;
        setIsSubmittingOrder(true);
        try {
            const ok = await completeLinemanCheckout(booking.id, booking);
            if (!ok) return false;

            // Internal bill: the customer display just goes back to idle (no receipt, no ฿0 animation)
            const cfdIdleDetail = { type: 'IDLE', timestamp: Date.now() };
            window.dispatchEvent(new CustomEvent('pos-cfd-broadcast', { detail: cfdIdleDetail }));
            try {
                if (window.AndroidCfdBridge && typeof window.AndroidCfdBridge.sendCfdEvent === 'function') {
                    window.AndroidCfdBridge.sendCfdEvent(JSON.stringify(cfdIdleDetail));
                }
            } catch (e) {}

            localStorage.removeItem('pos_active_table_id');
            setCurrentOrder({ items: [], customer: null, table: null });
            setActiveBooking(null);
            if (activeBookingRef) activeBookingRef.current = null;
            setSelectedTable(null);
            setAttachedMemberCrm(null);
            setRefreshKey(prev => prev + 1);
            triggerDebouncedRefresh();
            setView('tables');
            return true;
        } finally {
            submittingOrderRef.current = false;
            setIsSubmittingOrder(false);
        }
    };

    const handleCheckout = async (
        paymentMethod, 
        includeTax, 
        pointsEarned = 0, 
        xhausToRedeem = 0, 
        xhausDiscount = 0,
        promoDiscount = 0,
        manualDiscount = 0,
        rewardCode = null,
        rewardId = null,
        useFreeDrinkQuota = false,
        cashReceived = 0,
        changeDue = 0
    ) => {
        // Returns true only when the bill is really closed; the payment modal waits for this.
        // A LINE MAN bill never takes a payment: it closes at ฿0 through its own action.
        if (currentOrder?.lineman || isLinemanBooking(activeBooking)) {
            return handleCloseLinemanBill();
        }
        if (submittingOrderRef.current || isSubmittingOrder) return false;
        if (currentOrder.items.length === 0) return false;
        submittingOrderRef.current = true;
        setIsSubmittingOrder(true);
        try {
            let bookingId = activeBooking?.id;
        let currentBooking = activeBooking;

        // 1. Create walk-in if no active booking
        if (!bookingId) {
            const memberIdToPass = attachedMemberCrm?.id || activeBooking?.user_id || activeBooking?.profiles?.id || null;
            const pickupNote = currentOrder.customer || 'ออเดอร์กลับบ้าน';
            const newBooking = selectedTable 
                ? await createWalkIn(selectedTable, null, memberIdToPass)
                : await createWalkInPickup(pickupNote, memberIdToPass);
            if (!newBooking) return false;
            bookingId = newBooking.id;
            currentBooking = newBooking;
        }

        // Attach CRM member if attached in local draft state (works for new & existing bookings)
        const memberToAttach = attachedMemberCrm || activeBooking?.profiles;
        if (memberToAttach?.id && bookingId && (!currentBooking?.user_id || currentBooking.user_id !== memberToAttach.id)) {
            await attachCustomerToBooking(bookingId, memberToAttach.id);
            currentBooking = { ...currentBooking, user_id: memberToAttach.id, profiles: memberToAttach };
        }

        // 2. Submit items
        const newItems = currentOrder.items.filter(i => !i.db_id);
        if (newItems.length > 0) {
            const result = await submitOrderItems(bookingId, newItems);
            if (!result) return false;
            if (typeof result === 'string') {
                bookingId = result;
            }
        }

        // 3. Complete Checkout
        const subtotal = currentOrder.items.reduce((sum, item) => sum + (item.price * item.quantity), 0);
        
        let memberDiscount = 0; // Member percentage discount disabled (Point-only model)

        let freeDrinkDiscVal = 0;
        if (useFreeDrinkQuota) {
            const eligibleItems = currentOrder.items.filter(item => {
                if (!item || item.is_reward) return false;
                if (typeof item.is_drink_stamp_eligible === 'boolean') return item.is_drink_stamp_eligible;
                if (typeof item.menu_items?.is_drink_stamp_eligible === 'boolean') return item.menu_items.is_drink_stamp_eligible;
                if (typeof item.menu_items?.menu_categories?.is_drink_stamp_eligible === 'boolean') return item.menu_items.menu_categories.is_drink_stamp_eligible;
                if (typeof item.menu_categories?.is_drink_stamp_eligible === 'boolean') return item.menu_categories.is_drink_stamp_eligible;
                return false;
            });
            if (eligibleItems.length > 0) {
                freeDrinkDiscVal = Math.min(...eligibleItems.map(i => parseFloat(i.price) || 0));
            }
        }

        const effectiveBookingDiscount = (promoDiscount > 0 || manualDiscount > 0) ? 0 : (parseFloat(activeBooking?.discount_amount) || 0);
        const effectiveBookingXhaus = (xhausDiscount > 0) ? 0 : (parseFloat(activeBooking?.xhaus_discount) || 0);

        const netBeforeTax = Math.ceil(Math.max(0, subtotal - memberDiscount - promoDiscount - manualDiscount - effectiveBookingDiscount - xhausDiscount - effectiveBookingXhaus - freeDrinkDiscVal));
        const calculatedTax = includeTax ? Math.ceil((netBeforeTax * 7) / 100) : 0;
        const fullBillTotal = Math.ceil(Math.max(0, netBeforeTax + calculatedTax));
        const depositPaid = activeBooking?.deposit_amount ? Math.ceil(parseFloat(activeBooking.deposit_amount)) : 0;
        const splitPaidAmount = getSplitTotalPaid(activeBooking);
        const actualRemainingToSettle = Math.ceil(Math.max(0, fullBillTotal - depositPaid - splitPaidAmount));
        const finalTotal = fullBillTotal;

        const fallbackProfileId = attachedMemberCrm?.id || currentBooking?.profiles?.id || currentBooking?.user_id || null;

        let finalRewardCode = rewardCode;
        if (useFreeDrinkQuota) {
            finalRewardCode = finalRewardCode ? `${finalRewardCode} | 10 Free 1 Drink` : '10 Free 1 Drink';
        }

        const numCashRecv = Number(cashReceived) || actualRemainingToSettle;
        const numChangeDue = Number(changeDue) || (paymentMethod === 'cash' ? Math.max(0, numCashRecv - actualRemainingToSettle) : 0);

        if (paymentMethod === 'cash') {
            try {
                localStorage.setItem('last_cash_received', String(numCashRecv));
                localStorage.setItem('last_cash_change', String(numChangeDue));
            } catch (e) {}
        }

        const totalDiscountToRecord = memberDiscount + promoDiscount + manualDiscount + effectiveBookingDiscount + xhausDiscount + effectiveBookingXhaus + freeDrinkDiscVal;

        const success = await completeCheckout(
            bookingId, 
            finalTotal, 
            paymentMethod, 
            totalDiscountToRecord, 
            pointsEarned, 
            xhausToRedeem, 
            xhausDiscount || effectiveBookingXhaus,
            finalRewardCode,
            rewardId,
            fallbackProfileId,
            numCashRecv,
            numChangeDue,
            actualRemainingToSettle
        );
        if (success) {
            // Process Automatic Drink Stamps 10 Free 1 for Attached Member Profile
            if (fallbackProfileId) {
                await awardDrinkStampsForBooking(fallbackProfileId, bookingId, useFreeDrinkQuota, currentOrder.items);
            }

            localStorage.removeItem('pos_active_table_id');
            let completedBooking = null;
            try {
                const { data } = await supabase
                    .from('bookings')
                    .select('*, tables_layout(*), profiles(*), order_items(*, menu_items(name, category_id, is_drink_stamp_eligible, menu_categories(name, is_drink_stamp_eligible)))')
                    .eq('id', bookingId)
                    .single();
                completedBooking = data;
            } catch (err) {
                console.error("Error fetching completed booking for receipt:", err);
            }

            // Broadcast PAYMENT_SUCCESS to CFD screen
            const cfdSuccessDetail = {
                type: 'PAYMENT_SUCCESS',
                payload: {
                    total: finalTotal,
                    pointsEarned,
                    paymentMethod,
                    cashReceived: paymentMethod === 'cash' ? numCashRecv : 0,
                    changeDue: paymentMethod === 'cash' ? numChangeDue : 0,
                    tableName: selectedTable?.table_name || currentBooking?.tables_layout?.table_name || null,
                    customer: currentBooking?.profiles?.display_name || currentBooking?.pickup_contact_name || currentBooking?.customer_name || 'Walk-in Guest'
                },
                timestamp: Date.now()
            };
            window.dispatchEvent(new CustomEvent('pos-cfd-broadcast', { detail: cfdSuccessDetail }));
            try {
                if (window.AndroidCfdBridge && typeof window.AndroidCfdBridge.sendCfdEvent === 'function') {
                    window.AndroidCfdBridge.sendCfdEvent(JSON.stringify(cfdSuccessDetail));
                }
            } catch (e) {}

            const printBookingData = {
                ...(completedBooking || currentBooking),
                payment_method: paymentMethod,
                cash_received: paymentMethod === 'cash' ? numCashRecv : null,
                cash_change: paymentMethod === 'cash' ? numChangeDue : null
            };

            openSlipOrSilentPrint(printBookingData, 'receipt');

            // 0ms Optimistic clearance broadcast for instant table color change
            const targetTableId = selectedTable?.id || currentBooking?.table_id || completedBooking?.table_id;
            if (targetTableId) {
                window.dispatchEvent(new CustomEvent('pos_table_cleared', { detail: { tableId: targetTableId } }));
            }

            // Remove booking and any lingering bookings on that table from local active bookings cache immediately
            try {
                const cached = (posCache.getBookings() || []).filter(b => {
                    if (b.id === bookingId) return false;
                    if (targetTableId && String(b.table_id) === String(targetTableId)) return false;
                    return true;
                });
                posCache.setBookings(cached);
            } catch (e) {}

            // Clear the cart state after successful checkout
            localStorage.removeItem('pos_active_table_id');
            setCurrentOrder({ items: [], customer: null, table: null });
            setActiveBooking(null);
            if (activeBookingRef) activeBookingRef.current = null;
            setSelectedTable(null);
            setAttachedMemberCrm(null);
            setRefreshKey(prev => prev + 1);
            triggerDebouncedRefresh();
            setView('tables');
        }
        return Boolean(success);
        } finally {
            submittingOrderRef.current = false;
            setIsSubmittingOrder(false);
        }
    };

    const handleOpenMoveModal = async () => {
        const cachedTables = posCache.getTables() || [];
        const cachedBookings = posCache.getBookings() || [];
        let table = selectedTable;
        let booking = activeBooking;
        if (!table && booking?.table_id) {
            table = cachedTables.find(t => String(t.id) === String(booking.table_id)) || booking.tables_layout;
        }
        if (!booking && table?.id) {
            booking = cachedBookings.find(b => String(b.table_id) === String(table.id) && ['pending', 'confirmed', 'seated', 'ready'].includes(b.status));
        }

        if (!table || !booking) {
            toast.error("กรุณาเลือกโต๊ะก่อนดำเนินการย้ายโต๊ะ");
            return;
        }

        const now = new Date();
        const today = new Date();
        const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0).toISOString();
        const endOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59, 999).toISOString();

        // 1. Instant optimistic load from posCache (<10ms)

        const computeFreeTables = (tList, bList) => {
            const occupiedTableIds = new Set();
            (bList || []).forEach(b => {
                if (!b || !b.table_id) return;
                if (isTableSessionActive(b, startOfToday, endOfToday, now)) {
                    occupiedTableIds.add(String(b.table_id));
                }
            });

            return (tList || []).filter(t => 
                String(t.id) !== String(table.id) && !occupiedTableIds.has(String(t.id))
            );
        };

        const cachedFree = computeFreeTables(cachedTables, cachedBookings);
        setAvailableTables(cachedFree);
        setShowMoveModal(true);

        // 2. Background fresh re-sync if online (with 5s timeout guard)
        if (isOnline()) {
            try {
                const startOfYesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, 0, 0, 0, 0).toISOString();
                const endOfTomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2, 23, 59, 59, 999).toISOString();

                const timeoutPromise = new Promise((_, reject) => 
                    setTimeout(() => reject(new Error('Fetch timeout (5s)')), 5000)
                );

                const queryPromise = Promise.all([
                    supabase.from('tables_layout').select('*').order('table_name'),
                    supabase.from('bookings')
                        .select('id, table_id, status, booking_time, booking_type, pax, staff_remark, pickup_contact_name, customer_name, customer_note, total_amount, profiles(display_name, nickname, phone_number), order_items(id, status, is_checked, created_at)')
                        .in('status', ['pending', 'confirmed', 'seated', 'ready'])
                        .gte('booking_time', startOfYesterday)
                        .lte('booking_time', endOfTomorrow)
                        .order('booking_time', { ascending: false })
                ]);

                const [{ data: allTables, error: tErr }, { data: activeBookings, error: bErr }] = await Promise.race([queryPromise, timeoutPromise]);
                if (tErr) throw tErr;
                if (bErr) throw bErr;

                if (Array.isArray(allTables) && allTables.length > 0) {
                    posCache.setTables(allTables);
                }
                if (Array.isArray(activeBookings)) {
                    const freshFree = computeFreeTables(allTables || cachedTables, activeBookings);
                    setAvailableTables(freshFree);
                }
            } catch (err) {
                console.warn('[POS Move] Background fetch error or timeout, retaining cached data:', err);
                if (cachedFree.length === 0 && (!cachedTables || cachedTables.length === 0)) {
                    toast.error("ไม่สามารถเชื่อมต่อฐานข้อมูลได้ในขณะนี้");
                }
            }
        }
    };

    const handleExecuteMoveTable = async (targetTable) => {
        if (!activeBooking || !selectedTable || !targetTable?.id) return;
        const toastId = toast.loading(`กำลังย้ายจากโต๊ะ ${selectedTable.table_name} ไปโต๊ะ ${targetTable.table_name}...`);
        const updatedRemark = formatMoveRemark(activeBooking.staff_remark, selectedTable.table_name, targetTable.table_name);
        
        // Optimistic updated booking object
        const updatedBooking = {
            ...activeBooking,
            table_id: targetTable.id,
            tables_layout: targetTable,
            staff_remark: updatedRemark
        };

        // 1. Instantly update React state & active refs
        setActiveBooking(updatedBooking);
        if (activeBookingRef) activeBookingRef.current = updatedBooking;
        setSelectedTable(targetTable);
        setCurrentOrder(prev => ({
            ...prev,
            table: targetTable
        }));

        if (targetTable?.id) {
            localStorage.setItem('pos_active_table_id', targetTable.id);
            try {
                const stored = JSON.parse(localStorage.getItem('pos_ack_table_times') || '{}');
                stored[targetTable.id] = Date.now();
                localStorage.setItem('pos_ack_table_times', JSON.stringify(stored));
                window.dispatchEvent(new CustomEvent('pos_table_acknowledged', { detail: { tableId: targetTable.id } }));
            } catch (e) {}
        }

        // 2. Instantly update in-memory & persistent posCache (BOTH ONLINE & OFFLINE)
        const cachedBookings = posCache.getBookings() || [];
        const updatedCacheList = cachedBookings.map(b => {
            if (b.id === activeBooking.id) {
                return { ...b, table_id: targetTable.id, tables_layout: targetTable, staff_remark: updatedRemark };
            }
            return b;
        });
        posCache.setBookings(updatedCacheList);

        // Optimistically clear the old source table
        window.dispatchEvent(new CustomEvent('pos_table_cleared', { detail: { tableId: selectedTable.id } }));
        sendPOSBroadcast('table_moved', { fromTableId: selectedTable.id, toTableId: targetTable.id, bookingId: activeBooking.id });

        const isLocalBooking = String(activeBooking.id).startsWith('local_');

        if (!isOnline() || isLocalBooking) {
            addToOfflineQueue('move_table', { bookingId: activeBooking.id, tableId: targetTable.id, staff_remark: updatedRemark });
            toast.success(`⚠️ ออฟไลน์: ย้ายโต๊ะสำเร็จ! ไปที่โต๊ะ ${targetTable.table_name}`, { id: toastId });
            setShowMoveModal(false);
            setRefreshKey(prev => prev + 1);
            triggerDebouncedRefresh();
            return;
        }

        try {
            const { data, error } = await supabase
                .from('bookings')
                .update({ 
                    table_id: targetTable.id,
                    staff_remark: updatedRemark
                })
                .eq('id', activeBooking.id)
                .select('*, tables_layout(*), profiles(*), order_items(*, menu_items(name, category_id, is_drink_stamp_eligible, menu_categories(name, is_drink_stamp_eligible)))')
                .maybeSingle();
                
            if (error) throw error;

            if (data) {
                setActiveBooking(data);
                if (activeBookingRef) activeBookingRef.current = data;
                // Re-sync freshest DB row into posCache
                const freshList = (posCache.getBookings() || []).map(b => b.id === data.id ? data : b);
                posCache.setBookings(freshList);
            }

            // Record staff audit trail for move table
            logPosAudit('move_table', {
                bookingId: activeBooking.id,
                reason: `ย้ายโต๊ะ: ${activeBooking?.tables_layout?.table_name || 'เดิม'} → ${targetTable.table_name}`,
                metadata: {
                    module: 'pos',
                    from_table_id: activeBooking.table_id,
                    from_table_name: activeBooking?.tables_layout?.table_name || 'ไม่ระบุ',
                    to_table_id: targetTable.id,
                    to_table_name: targetTable.table_name,
                    pax: activeBooking.pax,
                    booking_id: activeBooking.id
                }
            });
            
            toast.success(`ย้ายโต๊ะสำเร็จ ไปที่โต๊ะ ${targetTable.table_name}`, { id: toastId });
            setShowMoveModal(false);
            setRefreshKey(prev => prev + 1);
            triggerDebouncedRefresh();
        } catch (err) {
            console.error("Move table online failed, falling back to offline queue:", err);
            addToOfflineQueue('move_table', { bookingId: activeBooking.id, tableId: targetTable.id, staff_remark: updatedRemark });
            toast.success(`⚠️ บันทึกออฟไลน์: ย้ายโต๊ะสำเร็จ! ไปที่โต๊ะ ${targetTable.table_name}`, { id: toastId });
            setShowMoveModal(false);
            setRefreshKey(prev => prev + 1);
            triggerDebouncedRefresh();
        }
    };

    const handleOpenMergeModal = async () => {
        const cachedTables = posCache.getTables() || [];
        const cachedBookings = posCache.getBookings() || [];
        let table = selectedTable;
        let booking = activeBooking;
        if (!table && booking?.table_id) {
            table = cachedTables.find(t => String(t.id) === String(booking.table_id)) || booking.tables_layout;
        }
        if (!booking && table?.id) {
            booking = cachedBookings.find(b => String(b.table_id) === String(table.id) && ['pending', 'confirmed', 'seated', 'ready'].includes(b.status));
        }

        if (!table || !booking) {
            toast.error("กรุณาเลือกโต๊ะที่มีออเดอร์ก่อนรวมบิล");
            return;
        }

        const now = new Date();
        const today = new Date();
        const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0).toISOString();
        const endOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59, 999).toISOString();

        // 1. Instant optimistic load from posCache (<10ms)

        const computeMergeable = (tList, bList) => {
            const activeBookingMap = {};
            const sortedBookings = [...(bList || [])].sort((a, b) => new Date(b.booking_time || b.created_at || 0) - new Date(a.booking_time || a.created_at || 0));
            sortedBookings.forEach(b => {
                if (!b || !b.table_id) return;
                const tId = String(b.table_id);
                if (tId === String(table.id)) return;
                if (!activeBookingMap[tId] && isTableSessionActive(b, startOfToday, endOfToday, now)) {
                    activeBookingMap[tId] = b;
                }
            });

            return (tList || [])
                .filter(t => String(t.id) !== String(table.id) && activeBookingMap[String(t.id)])
                .map(t => ({
                    ...t,
                    booking: activeBookingMap[String(t.id)]
                }));
        };

        const cachedMergeable = computeMergeable(cachedTables, cachedBookings);
        setAvailableMergeTables(cachedMergeable);
        setShowMergeModal(true);

        // 2. Background fresh re-sync if online (with 5s timeout guard)
        if (isOnline()) {
            try {
                const startOfYesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, 0, 0, 0, 0).toISOString();
                const endOfTomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2, 23, 59, 59, 999).toISOString();

                const timeoutPromise = new Promise((_, reject) => 
                    setTimeout(() => reject(new Error('Fetch timeout (5s)')), 5000)
                );

                const queryPromise = Promise.all([
                    supabase.from('tables_layout').select('*').order('table_name'),
                    supabase.from('bookings')
                        .select('id, table_id, status, booking_time, booking_type, pax, staff_remark, pickup_contact_name, customer_name, customer_note, total_amount, profiles(display_name, nickname, phone_number), order_items(id, status, is_checked, created_at, price_at_time, quantity, menu_items(name, price, is_available))')
                        .in('status', ['pending', 'confirmed', 'seated', 'ready'])
                        .gte('booking_time', startOfYesterday)
                        .lte('booking_time', endOfTomorrow)
                        .order('booking_time', { ascending: false })
                ]);

                const [{ data: allTables, error: tErr }, { data: activeBookings, error: bErr }] = await Promise.race([queryPromise, timeoutPromise]);
                if (tErr) throw tErr;
                if (bErr) throw bErr;

                if (Array.isArray(allTables) && allTables.length > 0) {
                    posCache.setTables(allTables);
                }
                if (Array.isArray(activeBookings)) {
                    const existingCached = posCache.getBookings() || [];
                    const mergedBookings = activeBookings.map(nb => {
                        const existing = existingCached.find(eb => eb.id === nb.id);
                        if (existing?.order_items && existing.order_items.length > 0 && existing.order_items[0].menu_items) {
                            const richMap = new Map(existing.order_items.map(oi => [oi.id, oi]));
                            const preservedItems = (nb.order_items || []).map(shallow => richMap.get(shallow.id) || shallow);
                            return { ...existing, ...nb, order_items: preservedItems };
                        }
                        return nb;
                    });
                    posCache.setBookings(mergedBookings);

                    const freshMergeable = computeMergeable(allTables || cachedTables, mergedBookings);
                    setAvailableMergeTables(freshMergeable);
                }
            } catch (err) {
                console.warn('[POS Merge] Background fetch error or timeout, retaining cached data:', err);
                if (cachedMergeable.length === 0 && (!cachedTables || cachedTables.length === 0)) {
                    toast.error("ไม่สามารถเชื่อมต่อฐานข้อมูลได้ในขณะนี้");
                }
            }
        }
    };

    const handleExecuteMergeBill = async (targetTable) => {
        if (!activeBooking || !selectedTable || !targetTable?.booking) return;
        const targetBooking = targetTable.booking;
        
        const isConfirmed = window.confirm(`คุณแน่ใจหรือไม่ว่าต้องการรวมบิลจากโต๊ะ ${selectedTable.table_name} เข้ากับโต๊ะ ${targetTable.table_name}?\nรายการอาหารทั้งหมดจะถูกย้าย และโต๊ะ ${selectedTable.table_name} จะว่างลง`);
        if (!isConfirmed) return;

        const toastId = toast.loading(`กำลังรวมบิลโต๊ะ ${selectedTable.table_name} เข้ากับโต๊ะ ${targetTable.table_name}...`);

        const sourceItemsSum = (activeBooking.order_items || []).reduce((sum, item) => sum + (parseFloat(item.price_at_time || item.price || 0) * (item.quantity || 1)), 0);
        const sourceOriginalTotal = parseFloat(activeBooking.total_amount || activeBooking.total_price || 0) || sourceItemsSum;
        const targetShortId = getShortBookingId(targetBooking);
        const sourceShortId = getShortBookingId(activeBooking);
        const sourceRemark = formatMergeSourceRemark(targetTable.table_name, targetShortId, sourceOriginalTotal);
        const targetUpdatedRemark = formatMergeTargetRemark(targetBooking.staff_remark, selectedTable.table_name, sourceShortId);

        // CRM Dominance Logic: Select the customer/member with higher points/CRM tier ("เลือกคนที่คะแนนเยอะกว่าเสมอ")
        const dominantCrm = resolveDominantCrmMember(activeBooking, targetBooking, attachedMemberCrm, null);

        const cachedBookings = posCache.getBookings() || [];
        const sourceItems = activeBooking.order_items || [];
        const targetItems = targetBooking.order_items || [];
        const mergedItems = [...targetItems, ...sourceItems.map(item => ({ ...item, booking_id: targetBooking.id }))];
        const newTotal = (parseFloat(targetBooking.total_amount || 0) + sourceOriginalTotal);

        let updatedTarget = { 
            ...targetBooking, 
            order_items: mergedItems, 
            staff_remark: targetUpdatedRemark, 
            total_amount: newTotal 
        };
        if (dominantCrm.wasSourceChosen && dominantCrm.dominantMember) {
            updatedTarget.user_id = dominantCrm.dominantMember.id || dominantCrm.dominantMember.user_id;
            updatedTarget.profiles = dominantCrm.dominantMember;
            if (dominantCrm.dominantMember.display_name) {
                updatedTarget.pickup_contact_name = dominantCrm.dominantMember.display_name;
            }
            if (dominantCrm.dominantMember.phone_number) {
                updatedTarget.pickup_contact_phone = dominantCrm.dominantMember.phone_number;
            }
        }

        const updatedBookings = cachedBookings.map(b => {
            if (b.id === targetBooking.id) return updatedTarget;
            if (b.id === activeBooking.id) {
                return { ...b, status: 'void', staff_remark: sourceRemark, total_amount: 0, order_items: [] };
            }
            return b;
        });
        posCache.setBookings(updatedBookings);

        // Optimistically clear the old source table
        window.dispatchEvent(new CustomEvent('pos_table_cleared', { detail: { tableId: selectedTable.id } }));
        sendPOSBroadcast('bills_merged', { fromTableId: selectedTable.id, toTableId: targetBooking.table_id, sourceBookingId: activeBooking.id, targetBookingId: targetBooking.id });

        const isLocalSource = String(activeBooking.id).startsWith('local_');
        const isLocalTarget = String(targetBooking.id).startsWith('local_');

        if (!isOnline() || isLocalSource || isLocalTarget) {
            addToOfflineQueue('merge_bills', { 
                sourceBookingId: activeBooking.id, 
                targetBookingId: targetBooking.id,
                sourceRemark,
                targetRemark: targetUpdatedRemark,
                sourceOriginalTotal,
                dominantMember: dominantCrm.wasSourceChosen ? dominantCrm.dominantMember : null
            });
            
            setActiveBooking(updatedTarget);
            if (activeBookingRef) activeBookingRef.current = updatedTarget;
            const mergedCartItems = (updatedTarget.order_items || []).map(formatDbOrderItemToCart).filter(Boolean);
            setCurrentOrder({
                items: mergedCartItems,
                customer: updatedTarget.profiles?.display_name || updatedTarget.pickup_contact_name || updatedTarget.customer_name || `Table ${targetTable.table_name}`,
                table: targetTable
            });
            setSelectedTable(targetTable);
            if (targetTable?.id) localStorage.setItem('pos_active_table_id', targetTable.id);

            const offlineSuccessMsg = dominantCrm.wasSourceChosen && dominantCrm.dominantMember
                ? `⚠️ ออฟไลน์: รวมบิลสำเร็จ! (เลือกสมาชิก ${dominantCrm.dominantMember.display_name || 'บิลต้นทาง'} ที่มีคะแนนเยอะกว่า)`
                : `⚠️ ออฟไลน์: รวมบิลสำเร็จ!`;
            toast.success(offlineSuccessMsg, { id: toastId });
            setShowMergeModal(false);
            setRefreshKey(prev => prev + 1);
            triggerDebouncedRefresh();
            return;
        }

        try {
            // 1. Move all order items to target booking
            const { error: itemsErr } = await supabase
                .from('order_items')
                .update({ booking_id: targetBooking.id })
                .eq('booking_id', activeBooking.id);
                
            if (itemsErr) throw itemsErr;

            // The moved items keep their ids. Carry their "already printed" record over to the target
            // bill, otherwise the safety heartbeat sees them as new on that bill and reprints them all.
            carryOverLocallyPrinted(activeBooking.id, targetBooking.id);

            // 2. Mark source booking as void with clean remark & clear total_amount
            const { error: voidErr } = await supabase
                .from('bookings')
                .update({ 
                    status: 'void', 
                    staff_remark: sourceRemark,
                    total_amount: 0
                })
                .eq('id', activeBooking.id);
                
            if (voidErr) throw voidErr;

            // 3. Update target booking remark, total amount & dominant CRM member
            const targetUpdatePayload = {
                staff_remark: targetUpdatedRemark,
                total_amount: newTotal
            };

            if (dominantCrm.wasSourceChosen && dominantCrm.dominantMember) {
                const dominantId = dominantCrm.dominantMember.id || dominantCrm.dominantMember.user_id;
                if (dominantId) targetUpdatePayload.user_id = dominantId;
                if (dominantCrm.dominantMember.display_name) {
                    targetUpdatePayload.pickup_contact_name = dominantCrm.dominantMember.display_name;
                }
                if (dominantCrm.dominantMember.phone_number) {
                    targetUpdatePayload.pickup_contact_phone = dominantCrm.dominantMember.phone_number;
                }
            }

            const { error: targetErr } = await supabase
                .from('bookings')
                .update(targetUpdatePayload)
                .eq('id', targetBooking.id);

            if (targetErr) {
                console.warn("Could not update target booking remark, continuing:", targetErr);
            }

            // 4. Fetch full updated target booking from Supabase
            let finalTargetBooking = null;
            try {
                const { data: freshTarget } = await supabase
                    .from('bookings')
                    .select('*, tables_layout(*), profiles(*), order_items(*, menu_items(name, category_id, is_drink_stamp_eligible, menu_categories(name, is_drink_stamp_eligible)))')
                    .eq('id', targetBooking.id)
                    .maybeSingle();
                if (freshTarget) finalTargetBooking = freshTarget;
            } catch (fetchErr) {
                console.warn("Could not re-fetch fresh target booking:", fetchErr);
            }

            if (!finalTargetBooking) {
                finalTargetBooking = updatedTarget;
            }

            // 5. Update posCache (both voided source and updated target)
            const freshCache = (posCache.getBookings() || []).map(b => {
                if (b.id === activeBooking.id) {
                    return { ...b, status: 'void', staff_remark: sourceRemark, total_amount: 0, order_items: [] };
                }
                if (b.id === targetBooking.id) {
                    return finalTargetBooking;
                }
                return b;
            });
            posCache.setBookings(freshCache);

            // 6. Seamlessly switch POS active view to target table
            setActiveBooking(finalTargetBooking);
            if (activeBookingRef) activeBookingRef.current = finalTargetBooking;
            setSelectedTable(targetTable);
            if (targetTable?.id) localStorage.setItem('pos_active_table_id', targetTable.id);

            const mergedCartItems = (finalTargetBooking.order_items || []).map(formatDbOrderItemToCart).filter(Boolean);
            setCurrentOrder({
                items: mergedCartItems,
                customer: finalTargetBooking.profiles?.display_name || finalTargetBooking.pickup_contact_name || finalTargetBooking.customer_name || `Table ${targetTable.table_name}`,
                table: targetTable
            });
            
            const successMsg = dominantCrm.wasSourceChosen && dominantCrm.dominantMember
                ? `รวมบิลสำเร็จ! ระบบเลือกสมาชิก ${dominantCrm.dominantMember.display_name || 'บิลต้นทาง'} (คะแนนสะสมเยอะกว่า) เป็นสมาชิกหลักของโต๊ะ ${targetTable.table_name}`
                : `รวมบิลเข้าโต๊ะ ${targetTable.table_name} สำเร็จ!`;

            toast.success(successMsg, { id: toastId, duration: 4500 });

            // Record staff audit trail for merge bills
            logPosAudit('merge_bills', {
                bookingId: targetBooking.id,
                amount: sourceOriginalTotal,
                reason: `รวมบิล: โต๊ะ ${selectedTable?.table_name || 'เดิม'} เข้าโต๊ะ ${targetTable?.table_name || 'หลัก'}`,
                metadata: {
                    module: 'pos',
                    source_booking_id: activeBooking.id,
                    target_booking_id: targetBooking.id,
                    source_table_name: selectedTable?.table_name,
                    target_table_name: targetTable?.table_name,
                    source_total: sourceOriginalTotal,
                    new_target_total: newTotal
                }
            });

            setShowMergeModal(false);
            setRefreshKey(prev => prev + 1);
            triggerDebouncedRefresh();
        } catch (err) {
            console.error("Merge bills online failed, falling back to offline queue:", err);
            addToOfflineQueue('merge_bills', { 
                sourceBookingId: activeBooking.id, 
                targetBookingId: targetBooking.id,
                sourceRemark,
                targetRemark: targetUpdatedRemark,
                sourceOriginalTotal,
                dominantMember: dominantCrm.wasSourceChosen ? dominantCrm.dominantMember : null
            });
            
            setActiveBooking(updatedTarget);
            if (activeBookingRef) activeBookingRef.current = updatedTarget;
            const mergedCartItems = (updatedTarget.order_items || []).map(formatDbOrderItemToCart).filter(Boolean);
            setCurrentOrder({
                items: mergedCartItems,
                customer: updatedTarget.profiles?.display_name || updatedTarget.pickup_contact_name || updatedTarget.customer_name || `Table ${targetTable.table_name}`,
                table: targetTable
            });
            setSelectedTable(targetTable);
            if (targetTable?.id) localStorage.setItem('pos_active_table_id', targetTable.id);

            toast.success(`⚠️ บันทึกออฟไลน์: รวมบิลสำเร็จ! ระบบจะทำการซิงค์เมื่อออนไลน์`, { id: toastId });
            setShowMergeModal(false);
            setRefreshKey(prev => prev + 1);
            triggerDebouncedRefresh();
        }
    };

    // Returns true only when the round is saved; the split modal resets/advances only then.
    const handleExecuteSplitPayment = async (splitPayload) => {
        if (isLinemanBooking(activeBooking) || currentOrder?.lineman) {
            toast.error('บิล LINE MAN ไม่รับชำระเงิน ใช้ปุ่มปิดบิล LINE MAN');
            return false;
        }
        if (!activeBooking) {
            console.warn("[Split Payment] No active booking to settle");
            toast.error("ไม่พบบิลที่เปิดอยู่สำหรับแบ่งชำระ");
            return false;
        }
        // A double tap must never save (and count in the shift) the same round twice
        if (splitSubmittingRef.current) return false;
        splitSubmittingRef.current = true;
        try {
            return await executeSplitPaymentRound(splitPayload);
        } finally {
            splitSubmittingRef.current = false;
        }
    };

    const executeSplitPaymentRound = async (splitPayload) => {
        const {
            splitMode = 'EQUAL',
            splitTotal = 0,
            paymentMethod = 'cash',
            cashReceived = 0,
            changeDue = 0,
            attachedMember = null,
            splitMeta = {}
        } = splitPayload;

        const roundNum = splitMeta.roundNumber || 1;
        const toastId = toast.loading(`กำลังบันทึกชำระก้อนที่ ${roundNum}...`);

        if (paymentMethod === 'cash') {
            localStorage.setItem('last_cash_received', cashReceived);
            localStorage.setItem('last_cash_change', changeDue);
        }

        const remainingBalanceAfter = splitMeta.remainingBalanceAfterSplit !== undefined ? splitMeta.remainingBalanceAfterSplit : 0;
        const isFullySettled = remainingBalanceAfter <= 0;

        const updatedParentRemark = appendSplitRoundToRemark(activeBooking.staff_remark || '', {
            round: roundNum,
            amount: splitTotal,
            method: paymentMethod,
            mode: splitMode,
            percent: splitMeta.selectedPercent || null,
            people: splitMode === 'EQUAL' ? (splitMeta.totalPeople || null) : null,
            payer: attachedMember?.display_name || attachedMember?.phone_number || null,
            time: new Date().toISOString()
        });
        const allSplitRoundsAfter = getBookingSplitRounds({ staff_remark: updatedParentRemark });
        const totalSplitPaidAfter = (allSplitRoundsAfter || []).reduce((sum, r) => sum + (parseFloat(r.amount) || 0), 0);
        const depositPaidOnBill = activeBooking?.deposit_amount ? Math.ceil(parseFloat(activeBooking.deposit_amount) || 0) : 0;
        const paidPlusRemaining = totalSplitPaidAfter + depositPaidOnBill + Math.max(0, Number(remainingBalanceAfter) || 0);
        // Cash payer mid-split gets a paper receipt for their round (QR payers already have the QR slip)
        const printPartialCashReceipt = () => {
            if (paymentMethod !== 'cash' || isFullySettled) return;
            printSplitRoundReceipt(activeBooking, {
                tableName: activeBooking?.tables_layout?.table_name || selectedTable?.table_name,
                roundNumber: roundNum,
                splitAmount: splitTotal,
                paymentMethod,
                cashReceived,
                changeDue,
                remainingBalanceAfterSplit: remainingBalanceAfter,
                fullOrderTotal: splitMeta.fullOrderTotal,
                payerName: attachedMember?.display_name || null
            }).catch(err => {
                console.warn('[Split] Round receipt print failed:', err);
                toast.error('พิมพ์ใบรับเงินรอบนี้ไม่สำเร็จ (บันทึกการชำระแล้ว)');
            });
        };

        const resolvedFullBillTotal = (Number(splitMeta.fullOrderTotal) || 0) > 0
            ? Math.max(Number(splitMeta.fullOrderTotal), paidPlusRemaining)
            : Math.max(Number(activeBooking?.total_amount) || 0, paidPlusRemaining);

        // 1. OFFLINE HANDLING
        if (!isOnline()) {
            const cachedBookings = posCache.getBookings() || [];
            const updatedBookings = cachedBookings.map(b => {
                if (b.id === activeBooking.id) {
                    return {
                        ...b,
                        status: isFullySettled ? 'completed' : b.status,
                        total_amount: resolvedFullBillTotal > 0 ? resolvedFullBillTotal : b.total_amount,
                        staff_remark: updatedParentRemark
                    };
                }
                return b;
            }).filter(b => isFullySettled ? b.id !== activeBooking.id : true);
            posCache.setBookings(updatedBookings);

            addToOfflineQueue('split_payment', {
                bookingId: activeBooking.id,
                splitMode,
                paymentMethod,
                totalAmount: splitTotal,
                fullOrderTotal: resolvedFullBillTotal,
                isFullySettled,
                bookingMetadata: {
                    table_id: activeBooking.table_id || selectedTable?.id || null,
                    booking_type: activeBooking.booking_type || 'walk_in',
                    pax: activeBooking.pax || 0,
                    user_id: attachedMember?.id || activeBooking.user_id || null,
                    total_amount: resolvedFullBillTotal,
                    staff_remark: updatedParentRemark
                }
            });

            recordShiftTransaction(activeBooking.id, splitTotal, paymentMethod);

            toast.success(`⚠️ ออฟไลน์: บันทึกแบ่งจ่ายก้อนที่ ${roundNum} (฿${splitTotal.toLocaleString()}) สำเร็จ!`, { id: toastId });
            printPartialCashReceipt();
            
            if (isFullySettled) {
                const cleanedParentRemark = updatedParentRemark
                    .replace(/\[CALL_BILL\]/gi, '')
                    .replace(/\[CALL_STAFF\]/gi, '')
                    .trim();
                const allSplitRounds = getBookingSplitRounds({ staff_remark: cleanedParentRemark });
                const splitMethods = [...new Set((allSplitRounds || []).map(r => (r.method || 'qr').toLowerCase()))];
                const resolvedPaymentMethod = splitMethods.length === 1 ? splitMethods[0] : (splitMethods.length > 1 ? 'split' : (paymentMethod || 'qr'));

                setShowSplitModal(false);
                openSlipOrSilentPrint({ ...activeBooking, total_amount: resolvedFullBillTotal, payment_method: resolvedPaymentMethod, staff_remark: cleanedParentRemark, status: 'completed' }, 'receipt');
                
                // Full cleanup of Order Details and Table state
                setCurrentOrder({ items: [], customer: null, table: null });
                setActiveBooking(null);
                activeBookingRef.current = null;
                setSelectedTable(null);
                setAttachedMemberCrm(null);
                localStorage.removeItem('pos_active_table_id');
                setView('tables');

                // Reset CFD to IDLE
                const cfdIdleDetail = { type: 'IDLE', timestamp: Date.now() };
                window.dispatchEvent(new CustomEvent('pos-cfd-broadcast', { detail: cfdIdleDetail }));
                try {
                    if (window.AndroidCfdBridge && typeof window.AndroidCfdBridge.sendCfdEvent === 'function') {
                        window.AndroidCfdBridge.sendCfdEvent(JSON.stringify(cfdIdleDetail));
                    }
                } catch (e) {}
            } else {
                const nextBooking = { ...activeBooking, total_amount: resolvedFullBillTotal > 0 ? resolvedFullBillTotal : activeBooking.total_amount, staff_remark: updatedParentRemark };
                setActiveBooking(nextBooking);
                activeBookingRef.current = nextBooking;
            }
            setRefreshKey(prev => prev + 1);
            return true;
        }

        // 2. ONLINE SUPABASE HANDLING: SINGLE BILL GUARANTEE (NO SUB-BOOKINGS)
        // The shift is recorded only after the bill update succeeds, so a failed save + retry never counts twice.
        try {
            if (isFullySettled) {
                const cleanedParentRemark = updatedParentRemark
                    .replace(/\[CALL_BILL\]/gi, '')
                    .replace(/\[CALL_STAFF\]/gi, '')
                    .trim();
                const allSplitRounds = getBookingSplitRounds({ staff_remark: cleanedParentRemark });
                const splitMethods = [...new Set((allSplitRounds || []).map(r => (r.method || 'qr').toLowerCase()))];
                const resolvedPaymentMethod = splitMethods.length === 1 ? splitMethods[0] : (splitMethods.length > 1 ? 'split' : (paymentMethod || 'qr'));

                // Fully paid: Close the bill and persist full bill total_amount
                const updatePayload = { 
                    status: 'completed',
                    payment_method: resolvedPaymentMethod,
                    staff_remark: cleanedParentRemark
                };
                if (resolvedFullBillTotal > 0) {
                    updatePayload.total_amount = resolvedFullBillTotal;
                }

                const { error: completeErr } = await supabase
                    .from('bookings')
                    .update(updatePayload)
                    .eq('id', activeBooking.id);

                if (completeErr) throw completeErr;
                recordShiftTransaction(activeBooking.id, splitTotal, paymentMethod);

                // XHAUS points + drink stamps, once per bill (the RPC pays a bill only once and caps the
                // amount by the member's tier). Goes to the bill's member, else the last payer attached.
                const splitMemberId = activeBooking.user_id || activeBooking.profiles?.id || attachedMemberCrm?.id || attachedMember?.id || null;
                if (splitMemberId) {
                    const billTotalForPoints = resolvedFullBillTotal > 0 ? resolvedFullBillTotal : (Number(activeBooking.total_amount) || 0);
                    const requestedPoints = splitPointsEstimate > 0 ? splitPointsEstimate : billTotalForPoints;
                    const settledBookingId = activeBooking.id;
                    const itemsForStamps = currentOrder.items;
                    (async () => {
                        try {
                            const { error: ptsErr } = await supabase.rpc('process_checkout_xhaus', {
                                p_booking_id: settledBookingId,
                                p_xhaus_earned: requestedPoints,
                                p_xhaus_redeemed: 0,
                                p_xhaus_discount: 0,
                                p_user_id: splitMemberId
                            });
                            if (ptsErr) console.warn('[Split] XHAUS points not awarded:', ptsErr);
                        } catch (e) {
                            console.warn('[Split] XHAUS points call failed:', e);
                        }
                        await awardDrinkStampsForBooking(splitMemberId, settledBookingId, false, itemsForStamps);
                    })();
                }

                toast.success(`🎉 ชำระครบถ้วน ปิดบิลเรียบร้อยแล้ว! (ก้อนที่ ${roundNum} ฿${splitTotal.toLocaleString()})`, { id: toastId });
                setShowSplitModal(false);
                openSlipOrSilentPrint({ ...activeBooking, total_amount: resolvedFullBillTotal > 0 ? resolvedFullBillTotal : activeBooking.total_amount, payment_method: resolvedPaymentMethod, staff_remark: cleanedParentRemark, status: 'completed' }, 'receipt');
                
                // Update local posCache
                try {
                    const cached = (posCache.getBookings() || []).filter(b => b.id !== activeBooking.id);
                    posCache.setBookings(cached);
                } catch (e) {}

                // Full cleanup of Order Details and Table state
                setCurrentOrder({ items: [], customer: null, table: null });
                setActiveBooking(null);
                activeBookingRef.current = null;
                setSelectedTable(null);
                setAttachedMemberCrm(null);
                localStorage.removeItem('pos_active_table_id');
                setRefreshKey(prev => prev + 1);
                triggerDebouncedRefresh();
                setView('tables');

                // Reset CFD to IDLE
                const cfdIdleDetail = { type: 'IDLE', timestamp: Date.now() };
                window.dispatchEvent(new CustomEvent('pos-cfd-broadcast', { detail: cfdIdleDetail }));
                try {
                    if (window.AndroidCfdBridge && typeof window.AndroidCfdBridge.sendCfdEvent === 'function') {
                        window.AndroidCfdBridge.sendCfdEvent(JSON.stringify(cfdIdleDetail));
                    }
                } catch (e) {}
            } else {
                // Partial chunk: Update staff remark with the new split round
                const partialUpdate = {
                    staff_remark: updatedParentRemark
                };
                if (resolvedFullBillTotal > 0) {
                    partialUpdate.total_amount = resolvedFullBillTotal;
                }
                const { error: updateErr } = await supabase
                    .from('bookings')
                    .update(partialUpdate)
                    .eq('id', activeBooking.id);
                
                if (updateErr) throw updateErr;
                recordShiftTransaction(activeBooking.id, splitTotal, paymentMethod);
                printPartialCashReceipt();

                toast.success(`บันทึกชำระก้อนที่ ${roundNum} ฿${splitTotal.toLocaleString()} สำเร็จ! คงเหลือ ฿${remainingBalanceAfter.toLocaleString()}`, { id: toastId });
                
                // Update in-memory state so modal immediately shows the next round & reduced balance
                const updatedBooking = { ...activeBooking, total_amount: resolvedFullBillTotal > 0 ? resolvedFullBillTotal : activeBooking.total_amount, staff_remark: updatedParentRemark };
                setActiveBooking(updatedBooking);
                activeBookingRef.current = updatedBooking;
            }

            setRefreshKey(prev => prev + 1);
            return true;
        } catch (err) {
            console.error("Split payment failed:", err);
            const errDetail = err?.message ? ` (${err.message})` : '';
            toast.error(`บันทึกแบ่งจ่ายไม่สำเร็จ${errDetail} กรุณาลองใหม่อีกครั้ง`, { id: toastId });
            return false;
        }
    };

    const handlePrintSplitQr = async (splitDetails) => {
        if (!activeBooking) return false;
        return await printSplitQrSlip(activeBooking, splitDetails);
    };

    const isLinemanContextNow = () => Boolean(currentOrderRef.current?.lineman) || isLinemanBooking(activeBookingRef.current);

    // Stable callback dispatcher ref so React.memo on POSLayout, POSTableGrid, and POSOrderPanel is never broken by inline arrow functions
    const dashboardActionsRef = useRef({});
    dashboardActionsRef.current = {
        onViewChange: (v) => {
            if (v === 'tables') {
                handleBackToTables();
            } else if (v === 'menu' && view === 'tables') {
                if (!selectedTable && !activeBooking) {
                    setSelectedTable(null);
                    setActiveBooking(null);
                    if (activeBookingRef) activeBookingRef.current = null;
                    setCurrentOrder({ items: [], customer: 'ออเดอร์กลับบ้าน', table: null });
                    setAttachedMemberCrm(null);
                    localStorage.removeItem('pos_active_table_id');
                }
                setView('menu');
            } else {
                if (activeBooking && (!activeBooking.table_id || activeBooking.booking_type === 'pickup')) {
                    const isOnlineOrder = isCallConfirmOrder(activeBooking) || isPayAtStoreOrder(activeBooking) || (activeBooking.source || '').toLowerCase() === 'online';
                    const hasNoItems = (!currentOrder?.items || currentOrder.items.length === 0) &&
                                       (!activeBooking.order_items || activeBooking.order_items.length === 0);
                    if (!isOnlineOrder && hasNoItems && activeBooking.id && !String(activeBooking.id).startsWith('local_')) {
                        supabase
                            .from('bookings')
                            .update({ status: 'void' })
                            .eq('id', activeBooking.id)
                            .then(() => {})
                            .catch(err => console.error('Failed to void abandoned pickup:', err));
                    }
                    setActiveBooking(null);
                    if (activeBookingRef) activeBookingRef.current = null;
                    setCurrentOrder({ items: [], customer: null, table: null });
                }
                setView(v);
            }
        },
        onBack: () => handleBackToTables(),
        onNewWalkInPickup: () => handleNewWalkInPickup(),
        onNewLinemanOrder: () => handleNewLinemanOrder(),
        onCloseLineman: () => handleCloseLinemanBill(),
        onOpenNotifDrawer: () => {
            setShowNotifDrawer(true);
            setUnreadNotifCount(0);
        },
        onSelectOpenBill: (b) => handleSelectOpenBill(b),
        onOpenSlip: (booking, slipType) => openSlipOrSilentPrint(booking, slipType),
        onViewSlipImage: (url) => setViewSlipImageUrl(url),
        onSelectCrmCustomer: (m) => (isLinemanContextNow() ? toast.error('บิล LINE MAN ไม่ผูกสมาชิก') : handleSelectCrmCustomer(m)),
        onUpdateQuantity: (id, delta, opts) => handleUpdateQuantity(id, delta, opts),
        onUpdateItemNote: (id, note) => handleUpdateItemNote(id, note),
        onClear: () => handleClearOrderOrTable(),
        onCheckout: (...args) => handleCheckout(...args),
        onOpenMenu: () => setView('menu'),
        onInjectRewardItem: (...args) => (isLinemanContextNow() ? toast.error('บิล LINE MAN ใช้คูปองหรือรางวัลไม่ได้') : handleInjectRewardItem(...args)),
        onRemoveRewardItem: (...args) => handleRemoveRewardItem(...args),
        onAddEmergencyItem: (...args) => handleAddToOrder(...args),
        onMoveTable: () => handleOpenMoveModal(),
        onMergeBill: () => handleOpenMergeModal(),
        onSaveAndOpenSlip: (...args) => handleSaveAndOpenSlip(...args),
        onUpdateDiscount: (...args) => handleUpdateDiscount(...args),
        onAcceptOrder: async () => {
            if (isSubmittingOrder) return;
            setIsSubmittingOrder(true);
            try {
                if (activeBooking) {
                    const success = await acceptOrder(activeBooking.id);
                    if (success) {
                        let updatedBooking = null;
                        if (selectedTable) {
                            updatedBooking = await getActiveBooking(selectedTable.id);
                        } else {
                            const { data } = await supabase.from('bookings').select('*, tables_layout(*), profiles(*), order_items(*, menu_items(name, category_id, is_drink_stamp_eligible, menu_categories(name, is_drink_stamp_eligible)))').eq('id', activeBooking.id).single();
                            updatedBooking = data;
                        }
                        
                        if (updatedBooking) {
                            setActiveBooking(updatedBooking);
                        }
                        
                        const finalBooking = updatedBooking || activeBooking;
                        
                        // Hold the same per-booking lock the realtime listener and safety heartbeat use,
                        // so neither of them prints this order while the accept flow is still printing it.
                        const acceptedBookingId = activeBooking.id;
                        const alreadyPrinting = processingQrPrintRef.current.has(acceptedBookingId);
                        processingQrPrintRef.current.add(acceptedBookingId);
                        
                        const allItems = finalBooking.order_items || [];
                        const acceptDbPrintedIds = allItems.filter(isDbPrinted).map(i => i.id);
                        if (acceptDbPrintedIds.length > 0) addLocallyPrintedIds(acceptedBookingId, acceptDbPrintedIds);
                        let unprinted = alreadyPrinting
                            ? []
                            : filterLocallyUnprinted(acceptedBookingId, allItems.filter(i => !isDbPrinted(i)));
                        
                        try {
                            if (unprinted.length > 0) {
                                // Atomic claim: if another device is already printing these items, skip them here.
                                const { claimedIds, authoritative } = await claimItemsForPrint(unprinted.map(i => i.id));
                                if (authoritative) {
                                    unprinted = unprinted.filter(i => claimedIds.some(id => String(id) === String(i.id)));
                                }
                            }

                            if (unprinted.length > 0) {
                                const outcome = await autoPrintQROrderDetailed({ ...finalBooking, order_items: unprinted });
                                const printedIds = outcome.printedItems.map(i => i.id).filter(Boolean);
                                if (printedIds.length > 0) {
                                    addLocallyPrintedIds(acceptedBookingId, printedIds);
                                    markItemsPrinted(printedIds);
                                }
                                // Only the station that did not come out goes to the manual fallback
                                const missingItems = outcome.printedAny ? outcome.failedItems : unprinted;
                                if (missingItems.length > 0) {
                                    releasePrintClaim(missingItems.map(i => i.id).filter(Boolean));
                                    openSlipOrSilentPrint({ ...finalBooking, order_items: missingItems }, 'kitchen');
                                }
                            }
                        } finally {
                            if (!alreadyPrinting) {
                                setTimeout(() => {
                                    processingQrPrintRef.current.delete(acceptedBookingId);
                                }, 1500);
                            }
                        }
                        
                        const cfdConfirmedDetail = {
                            type: 'ORDER_CONFIRMED',
                            payload: {
                                tableName: selectedTable?.table_name || finalBooking.tables_layout?.table_name || 'Counter Order',
                                customer: finalBooking.profiles?.display_name || finalBooking.pickup_contact_name || finalBooking.customer_name || 'Walk-in Guest',
                                itemCount: unprinted.length > 0 ? unprinted.length : (finalBooking.order_items?.length || 0),
                                totalAmount: (finalBooking.order_items || []).reduce((sum, i) => sum + (parseFloat(i.price_at_time ?? i.price) * (i.quantity || 1)), 0),
                                bookingId: activeBooking.id
                            },
                            timestamp: Date.now()
                        };
                        window.dispatchEvent(new CustomEvent('pos-cfd-broadcast', { detail: cfdConfirmedDetail }));
                        try {
                            if (window.AndroidCfdBridge && typeof window.AndroidCfdBridge.sendCfdEvent === 'function') {
                                window.AndroidCfdBridge.sendCfdEvent(JSON.stringify(cfdConfirmedDetail));
                            }
                        } catch (e) {}

                        const bId = finalBooking?.id;
                        const tId = selectedTable?.id || finalBooking?.table_id;
                        if (bId) {
                            const orderAlertKey = getCanonicalOrderAlertKey(bId);
                            if (orderAlertKey) toast.dismiss(orderAlertKey);
                        }
                        if (tId) {
                            const tableAlertKey = getCanonicalTableAlertKey('table_order', tId);
                            if (tableAlertKey) toast.dismiss(tableAlertKey);
                        }

                        checkPendingOrders();
                    }
                }
            } finally {
                setIsSubmittingOrder(false);
            }
        },
        onOpenSplitPayment: (tax, panelNetTotal, panelPoints) => {
            if (isLinemanContextNow()) {
                toast.error('บิล LINE MAN ไม่รับชำระเงิน ใช้ปุ่มปิดบิล LINE MAN');
                return;
            }
            setSplitPointsEstimate(Number(panelPoints) || 0);
            // The order panel's net total already has every discount (member, promo, manual, xhaus,
            // rewards, free drink); the split modal must charge exactly that, not the raw item sum.
            setSplitNetTotal(Number.isFinite(panelNetTotal) ? panelNetTotal : null);
            const defaultVat = (() => {
                try {
                    const cached = localStorage.getItem('pos_default_vat_enabled');
                    if (cached !== null) return cached === 'true';
                } catch (e) {}
                return false;
            })();
            setSplitIncludeTax(typeof tax === 'boolean' ? tax : defaultVat);
            setShowSplitModal(true);
        },
        onAttachCustomer: async (member) => {
            if (isLinemanContextNow()) {
                toast.error('บิล LINE MAN ไม่ผูกสมาชิก');
                return;
            }
            if (!member?.id) return;
            let fullMember = member;
            try {
                const { data, error } = await supabase.rpc('get_member_tier_details', { p_user_id: member.id });
                if (!error && data && data.length > 0) {
                    fullMember = { ...member, ...data[0] };
                }
            } catch (e) {}
            setAttachedMemberCrm(fullMember);
            let bookingId = activeBooking?.id;

            if (!bookingId) {
                if (selectedTable) {
                    const newBooking = await createWalkIn(selectedTable, null, member.id);
                    if (newBooking) {
                        bookingId = newBooking.id;
                        setActiveBooking({ ...newBooking, user_id: member.id, profiles: fullMember });
                        setAttachedMemberCrm(fullMember);
                        await attachCustomerToBooking(bookingId, member.id);
                    }
                } else {
                    setActiveBooking({ id: null, user_id: member.id, profiles: member, booking_type: 'pickup', pax: 1 });
                    toast.success(`ผูกสมาชิก: ${member.display_name || member.phone || 'Customer'}`);
                    return;
                }
            } else {
                const success = await attachCustomerToBooking(bookingId, member.id);
                if (success) {
                    setAttachedMemberCrm(member);
                    let updatedBooking = null;
                    if (selectedTable?.id) {
                        updatedBooking = await getActiveBooking(selectedTable.id);
                    } else if (!String(bookingId).startsWith('local_')) {
                        const { data } = await supabase
                            .from('bookings')
                            .select('*, tables_layout(*), profiles(*), order_items(*, menu_items(name, category_id, is_drink_stamp_eligible, menu_categories(name, is_drink_stamp_eligible)))')
                            .eq('id', bookingId)
                            .maybeSingle();
                        updatedBooking = data;
                    }
                    if (updatedBooking) {
                        setActiveBooking({ ...updatedBooking, user_id: member.id, profiles: member });
                    } else {
                        setActiveBooking(prev => prev ? { ...prev, user_id: member.id, profiles: member } : prev);
                    }
                }
            }
        },
        onDetachCustomer: async () => {
            setAttachedMemberCrm(null);
            if (activeBooking) {
                const success = await attachCustomerToBooking(activeBooking.id, null);
                if (success) {
                    if (selectedTable?.id) {
                        const updatedBooking = await getActiveBooking(selectedTable.id);
                        setActiveBooking(updatedBooking ? { ...updatedBooking, user_id: null, profiles: null } : null);
                    } else if (!String(activeBooking.id).startsWith('local_')) {
                        const { data } = await supabase
                            .from('bookings')
                            .select('*, tables_layout(*), profiles(*), order_items(*, menu_items(name, category_id, is_drink_stamp_eligible, menu_categories(name, is_drink_stamp_eligible)))')
                            .eq('id', activeBooking.id)
                            .maybeSingle();
                        if (data) setActiveBooking({ ...data, user_id: null, profiles: null });
                        else setActiveBooking(prev => prev ? { ...prev, user_id: null, profiles: null } : null);
                    } else {
                        setActiveBooking(prev => prev ? { ...prev, user_id: null, profiles: null } : null);
                    }
                }
            }
        },
        onUpdateCustomerProfile: async (updatedProfile) => {
            if (updatedProfile) {
                setAttachedMemberCrm(prev => {
                    if (prev && (prev.id === updatedProfile.id || prev.user_id === updatedProfile.id)) {
                        return { ...prev, ...updatedProfile };
                    }
                    return prev;
                });
            }
            if (activeBooking) {
                if (activeBooking.id && updatedProfile && (activeBooking.user_id === updatedProfile.id || !activeBooking.user_id)) {
                    try {
                        await supabase.from('bookings').update({
                            pickup_contact_name: updatedProfile.display_name,
                            customer_name: updatedProfile.display_name,
                            pickup_contact_phone: updatedProfile.phone_number
                        }).eq('id', activeBooking.id);
                    } catch (err) {
                        console.warn("Could not sync booking contact name:", err);
                    }
                }

                if (selectedTable?.id) {
                    const updatedBooking = await getActiveBooking(selectedTable.id);
                    if (updatedBooking) {
                        setActiveBooking(updatedBooking);
                        if (updatedBooking.profiles) {
                            setAttachedMemberCrm(prev => prev ? { ...prev, ...updatedBooking.profiles } : updatedBooking.profiles);
                        }
                    }
                } else if (activeBooking.id && !String(activeBooking.id).startsWith('local_')) {
                    const { data } = await supabase
                        .from('bookings')
                        .select('*, tables_layout(*), profiles(*), order_items(*, menu_items(name, category_id, is_drink_stamp_eligible, menu_categories(name, is_drink_stamp_eligible)))')
                        .eq('id', activeBooking.id)
                        .maybeSingle();
                    if (data) {
                        setActiveBooking(data);
                        if (data.profiles) {
                            setAttachedMemberCrm(prev => prev ? { ...prev, ...data.profiles } : data.profiles);
                        }
                    }
                } else if (updatedProfile) {
                    setActiveBooking(prev => prev ? {
                        ...prev,
                        customer_name: updatedProfile.display_name,
                        pickup_contact_name: updatedProfile.display_name,
                        profiles: { ...(prev.profiles || {}), ...updatedProfile }
                    } : prev);
                }
            }
        }
    };

    const stableOnViewChange = useCallback((v) => dashboardActionsRef.current.onViewChange(v), []);
    const stableOnBack = useCallback(() => dashboardActionsRef.current.onBack(), []);
    const stableOnNewWalkInPickup = useCallback(() => dashboardActionsRef.current.onNewWalkInPickup(), []);
    const stableOnNewLinemanOrder = useCallback(() => dashboardActionsRef.current.onNewLinemanOrder(), []);
    const stableOnCloseLineman = useCallback(() => dashboardActionsRef.current.onCloseLineman(), []);
    const stableOnOpenNotifDrawer = useCallback(() => dashboardActionsRef.current.onOpenNotifDrawer(), []);
    const stableOnSelectOpenBill = useCallback((b) => dashboardActionsRef.current.onSelectOpenBill(b), []);
    const stableOnOpenSlip = useCallback((b, t) => dashboardActionsRef.current.onOpenSlip(b, t), []);
    const stableOnViewSlipImage = useCallback((url) => dashboardActionsRef.current.onViewSlipImage(url), []);
    const stableOnSelectCrmCustomer = useCallback((m) => dashboardActionsRef.current.onSelectCrmCustomer(m), []);
    const stableOnUpdateQuantity = useCallback((id, d, opts) => dashboardActionsRef.current.onUpdateQuantity(id, d, opts), []);
    const stableOnUpdateItemNote = useCallback((id, n) => dashboardActionsRef.current.onUpdateItemNote(id, n), []);
    const stableOnClear = useCallback(() => dashboardActionsRef.current.onClear(), []);
    const stableOnCheckout = useCallback((...args) => dashboardActionsRef.current.onCheckout(...args), []);
    const stableOnOpenMenu = useCallback(() => dashboardActionsRef.current.onOpenMenu(), []);
    const stableOnInjectRewardItem = useCallback((...args) => dashboardActionsRef.current.onInjectRewardItem(...args), []);
    const stableOnRemoveRewardItem = useCallback((...args) => dashboardActionsRef.current.onRemoveRewardItem(...args), []);
    const stableOnAddEmergencyItem = useCallback((...args) => dashboardActionsRef.current.onAddEmergencyItem(...args), []);
    const stableOnAcceptOrder = useCallback(() => dashboardActionsRef.current.onAcceptOrder(), []);
    const stableOnOpenSplitPayment = useCallback((tax, net, pts) => dashboardActionsRef.current.onOpenSplitPayment(tax, net, pts), []);
    const stableOnMoveTable = useCallback(() => dashboardActionsRef.current.onMoveTable(), []);
    const stableOnMergeBill = useCallback(() => dashboardActionsRef.current.onMergeBill(), []);
    const stableOnAttachCustomer = useCallback((m) => dashboardActionsRef.current.onAttachCustomer(m), []);
    const stableOnDetachCustomer = useCallback(() => dashboardActionsRef.current.onDetachCustomer(), []);
    const stableOnUpdateCustomerProfile = useCallback((p) => dashboardActionsRef.current.onUpdateCustomerProfile(p), []);
    const stableOnSaveAndOpenSlip = useCallback((...args) => dashboardActionsRef.current.onSaveAndOpenSlip(...args), []);
    const stableOnUpdateDiscount = useCallback((...args) => dashboardActionsRef.current.onUpdateDiscount(...args), []);

    return (
        <div className="h-screen w-full bg-[#ECECE9] text-[#1A1A1A] overflow-hidden flex flex-col font-sans select-none pos-container">
            {IS_POS_READONLY_PREVIEW && (
                <div className="shrink-0 bg-[var(--color-ink)] text-[var(--color-paper)] font-mono text-[11px] font-bold uppercase tracking-wider text-center py-1">
                    Read-only preview · ไม่บันทึกอะไรลงฐานข้อมูล
                </div>
            )}
            <POSLayout
                activeView={view} 
                onlinePendingCount={onlinePendingCount}
                onViewChange={stableOnViewChange}
                selectedTable={selectedTable}
                onBack={stableOnBack}
            >
                <div className="flex h-full w-full overflow-hidden pos-view-container">
                    {/* Main Content Area */}
                    <div className="flex-1 h-full overflow-hidden relative pos-panel-layer">
                        {/* Core views kept mounted for instant switching */}
                        <div className={view === 'tables' ? 'h-full w-full pos-panel-layer' : 'hidden'}>
                            <POSTableGrid 
                                onSelectTable={handleSelectTable} 
                                onNewWalkInPickup={stableOnNewWalkInPickup}
                                onNewLinemanOrder={stableOnNewLinemanOrder}
                                hasPendingOrders={hasPendingOrders} 
                                refreshKey={refreshKey}
                                activeTableId={selectedTable?.id}
                                activeBooking={activeBooking}
                                onOpenNotifDrawer={stableOnOpenNotifDrawer}
                                unreadNotifCount={unreadNotifCount}
                            />
                        </div>
                        <div className={view === 'menu' ? 'h-full w-full pos-panel-layer' : 'hidden'}>
                            <POSMenuGrid 
                                isActive={view === 'menu'} 
                                refreshKey={refreshKey} 
                                onAddItem={handleAddToOrder} 
                            />
                        </div>

                        {/* Extended panels with layer isolation */}
                        <div className={view === 'open_bills' ? 'h-full w-full pos-panel-layer' : 'hidden'}>
                            <POSOpenBillsGrid 
                                isActive={view === 'open_bills'}
                                onSelectOrder={stableOnSelectOpenBill} 
                                onOpenSlip={stableOnOpenSlip} 
                                refreshKey={view === 'open_bills' ? refreshKey : 0} 
                            />
                        </div>
                        <div className={view === 'crm' ? 'h-full w-full pos-panel-layer' : 'hidden'}>
                            {view === 'crm' && (
                                <React.Suspense fallback={
                                    <div className="w-full h-full flex items-center justify-center bg-[var(--color-paper)] text-[var(--color-ink)] font-mono text-xs">
                                        <span className="animate-pulse">LOADING CRM...</span>
                                    </div>
                                }>
                                    <POSCRMPanel 
                                        isActive={view === 'crm'}
                                        onAttachToOrder={(member) => {
                                            handleSelectCrmCustomer(member);
                                            setView('menu');
                                        }}
                                    />
                                </React.Suspense>
                            )}
                        </div>
                        <div className={view === 'reports' ? 'h-full w-full pos-panel-layer' : 'hidden'}>
                            {view === 'reports' && (
                                <React.Suspense fallback={
                                    <div className="w-full h-full flex items-center justify-center bg-[var(--color-paper)] text-[var(--color-ink)] font-mono text-xs">
                                        <span className="animate-pulse">LOADING REPORTS...</span>
                                    </div>
                                }>
                                    <POSReportsPanel isActive={view === 'reports'} refreshKey={refreshKey} />
                                </React.Suspense>
                            )}
                        </div>
                        <div className={view === 'online_hub' ? 'h-full w-full pos-panel-layer' : 'hidden'}>
                            <React.Suspense fallback={
                                <div className="w-full h-full flex items-center justify-center bg-[var(--color-paper)] text-[var(--color-ink)] font-mono text-xs">
                                    <span className="animate-pulse">LOADING ONLINE HUB...</span>
                                </div>
                            }>
                                <POSOnlineHub 
                                    isActive={view === 'online_hub'}
                                    activeShift={activeShift} 
                                    onOpenSlipModal={stableOnOpenSlip}
                                    onViewSlipImage={stableOnViewSlipImage}
                                    onSelectOrder={stableOnSelectOpenBill}
                                    refreshKey={view === 'online_hub' ? refreshKey : 0}
                                />
                            </React.Suspense>
                        </div>
                    </div>

                    {/* Order Panel Sidebar */}
                    <div className={view !== 'reports' && view !== 'crm' && view !== 'open_bills' && view !== 'online_hub' ? 'h-full shrink-0 flex pos-panel-layer' : 'hidden'}>
                        <POSOrderPanel 
                            order={currentOrder} 
                            booking={activeBooking}
                            isSubmitting={isSubmittingOrder}
                            attachedMemberCrm={attachedMemberCrm}
                            onSelectCrmCustomer={stableOnSelectCrmCustomer}
                            onUpdateQuantity={stableOnUpdateQuantity}
                            onUpdateItemNote={stableOnUpdateItemNote}
                            onClear={stableOnClear}
                            onCheckout={stableOnCheckout}
                            onOpenMenu={stableOnOpenMenu}
                            onInjectRewardItem={stableOnInjectRewardItem}
                            onRemoveRewardItem={stableOnRemoveRewardItem}
                            onAddEmergencyItem={stableOnAddEmergencyItem}
                            onAcceptOrder={stableOnAcceptOrder}
                            onOpenSplitPayment={stableOnOpenSplitPayment}
                            onMoveTable={stableOnMoveTable}
                            onMergeBill={stableOnMergeBill}
                            onAttachCustomer={stableOnAttachCustomer}
                            onDetachCustomer={stableOnDetachCustomer}
                            onUpdateCustomerProfile={stableOnUpdateCustomerProfile}
                            onOpenSlip={stableOnSaveAndOpenSlip}
                            onUpdateDiscount={stableOnUpdateDiscount}
                            onCloseLineman={stableOnCloseLineman}
                        />
                    </div>
                </div>
            </POSLayout>

            {/* Walk-in Pickup Modal */}
            {showPickupModal && (
                <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
                    <div className="bg-[#F5F5F2] border border-[#D1D1CD] rounded-2xl w-full max-w-sm shadow-2xl font-sans text-[#1A1A1A] animate-in fade-in zoom-in duration-200">
                        <div className="p-4 border-b border-[#D1D1CD] flex items-center justify-between">
                            <div>
                                <h3 className="font-mono font-bold text-xs uppercase tracking-wider">New Walk-in Pickup</h3>
                                <p className="text-[10px] text-[#767673] font-mono mt-0.5">รับกลับบ้าน (สั่งหน้าร้าน)</p>
                            </div>
                            <button onClick={() => setShowPickupModal(false)} className="p-1 hover:bg-[#EAEAE6] rounded-lg text-[#767673]">
                                <X size={16} />
                            </button>
                        </div>
                        <div className="p-6">
                            <label className="block text-xs font-mono font-bold text-[#767673] uppercase mb-1.5">
                                Customer Name / Note (Optional)
                            </label>
                            <input 
                                type="text"
                                placeholder="Walk-in Pick-up"
                                value={pickupNoteInput}
                                onChange={(e) => setPickupNoteInput(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') confirmNewWalkInPickup();
                                }}
                                className="w-full bg-white border border-[#D1D1CD] rounded-xl px-3.5 py-3 text-sm font-mono font-bold text-[#1A1A1A] outline-none focus:border-[#1A1A1A]"
                                autoFocus
                            />
                        </div>
                        <div className="p-4 border-t border-[#D1D1CD] bg-[#EBEBE9] flex gap-2">
                            <button
                                onClick={() => setShowPickupModal(false)}
                                className="flex-1 bg-white border border-[#D1D1CD] text-[#1A1A1A] py-3 rounded-xl font-mono text-xs font-bold uppercase tracking-wider hover:bg-[#F5F5F2] transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={confirmNewWalkInPickup}
                                className="flex-1 bg-[var(--brand-plum)] hover:bg-[var(--brand-plum)] text-white py-3 rounded-xl font-mono text-xs font-bold uppercase tracking-wider transition-colors shadow-md"
                            >
                                Create Order
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* LINE MAN order entry: code required; same code in this shop day warns once, never blocks; today's bills listed */}
            {/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 */}
            {showLinemanModal && (
                <div className="fixed inset-0 bg-[var(--color-ink)]/60 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="lineman-entry-title">
                    <div className="bg-[var(--color-paper)] border border-[var(--color-rule)] w-full max-w-md font-sans text-[var(--color-ink)]">
                        <div className="bg-plum text-cream px-6 py-4">
                            <h3 id="lineman-entry-title" className="font-display text-2xl leading-[1.5] not-italic">ออเดอร์ LINE MAN</h3>
                            <p className="text-base leading-[1.6] text-[var(--on-plum-2)]">ไม่นับยอดร้าน ตัดสต๊อกเท่านั้น</p>
                        </div>
                        <div className="px-6 py-6 space-y-2">
                            <label htmlFor="lineman-code-input" className="block text-base leading-[1.6] font-semibold">
                                รหัสออเดอร์ LINE MAN
                            </label>
                            <input
                                id="lineman-code-input"
                                type="text"
                                inputMode="text"
                                autoComplete="off"
                                maxLength={24}
                                placeholder="เช่น LM-1234"
                                value={linemanCodeInput}
                                onChange={(e) => {
                                    setLinemanCodeInput(e.target.value);
                                    if (linemanDuplicate) setLinemanDuplicate(null);
                                    if (linemanCodeMissing) setLinemanCodeMissing(false);
                                }}
                                aria-invalid={linemanCodeMissing || undefined}
                                aria-describedby={linemanCodeMissing ? 'lineman-code-error' : undefined}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') confirmNewLinemanOrder();
                                }}
                                className="w-full min-h-[56px] bg-[var(--color-paper)] border border-[var(--color-rule)] px-4 font-mono text-lg uppercase text-[var(--color-ink)] outline-none focus:border-[var(--color-plum)] focus:ring-2 focus:ring-[var(--color-plum)]/30"
                                autoFocus
                            />
                            {linemanCodeMissing ? (
                                <p id="lineman-code-error" className="text-base leading-[1.6] font-semibold text-[var(--color-plum)]" role="alert">
                                    ใส่รหัสจากแอป LINE MAN ก่อน ระบบใช้รหัสนี้กันคีย์ซ้ำ
                                </p>
                            ) : (
                                <p className="text-base leading-[1.6] text-[var(--color-neutral)]">
                                    รายการบันทึกราคา ฿0 เพื่อตัดสต๊อก <span className="whitespace-nowrap">ไม่พิมพ์ใบครัวหรือใบบาร์</span>
                                </p>
                            )}
                            {linemanDuplicate && (
                                <div className="border border-[var(--color-plum)] bg-[var(--color-plum-pale)] px-4 py-3 text-base leading-[1.6] text-[var(--color-plum)]" role="alert">
                                    <p className="font-semibold">
                                        รหัสนี้มีบิลแล้ววันนี้ ({formatPosDateTime(linemanDuplicate.booking.booking_time || linemanDuplicate.booking.created_at).timeLabel}
                                        {['completed', 'paid'].includes(linemanDuplicate.booking.status) ? ' · ปิดบิลแล้ว' : ' · ยังเปิดอยู่'})
                                    </p>
                                    <p>กดเปิดบิลอีกครั้งถ้าเป็นออเดอร์ใหม่จริง</p>
                                </div>
                            )}
                        </div>
                        <div className="border-t border-[var(--color-rule)] px-6 py-4">
                            <p className="text-base leading-[1.6] font-semibold">
                                {linemanToday.loading
                                    ? 'กำลังโหลดบิลวันนี้'
                                    : linemanToday.bills.length
                                        ? `วันนี้คีย์แล้ว ${linemanToday.bills.length} ใบ`
                                        : 'วันนี้ยังไม่มีบิล LINE MAN'}
                            </p>
                            {!linemanToday.loading && linemanToday.bills.length > 0 && (
                                <ul className="mt-2 divide-y divide-[var(--color-rule)] border-y border-[var(--color-rule)]">
                                    {linemanToday.bills.slice(0, 6).map(bill => (
                                        <li key={bill.id} className="grid grid-cols-[1fr_auto_auto] items-baseline gap-x-4 py-2 text-base leading-[1.6]">
                                            <span className="font-mono uppercase truncate">{bill.code || 'ไม่มีรหัส'}</span>
                                            <span className="font-mono text-[var(--color-neutral)]">{formatPosDateTime(bill.at).timeLabel}</span>
                                            <span className={bill.state === 'open' ? 'font-semibold text-[var(--color-plum)]' : 'text-[var(--color-neutral)]'}>
                                                {LINEMAN_STATE_LABEL[bill.state]}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                            {!linemanToday.loading && linemanToday.bills.length > 6 && (
                                <p className="mt-2 text-base leading-[1.6] text-[var(--color-neutral)]">และอีก {linemanToday.bills.length - 6} ใบ ดูได้ในรายการบิล</p>
                            )}
                        </div>
                        <div className="grid grid-cols-2 border-t border-[var(--color-rule)]">
                            <button
                                type="button"
                                onClick={() => {
                                    setShowLinemanModal(false);
                                    setLinemanDuplicate(null);
                                }}
                                className="min-h-[56px] border-r border-[var(--color-rule)] bg-[var(--color-paper)] text-[var(--color-plum)] text-base font-semibold leading-[1.5] hover:bg-[var(--color-paper-2)] transition-colors duration-150 cursor-pointer touch-manipulation"
                            >
                                ยกเลิก
                            </button>
                            <button
                                type="button"
                                disabled={isCheckingLineman}
                                onClick={confirmNewLinemanOrder}
                                className="min-h-[56px] bg-action hover:bg-action-hover text-cream text-base font-semibold leading-[1.5] transition-colors duration-150 cursor-pointer touch-manipulation disabled:opacity-60 disabled:cursor-wait"
                            >
                                {isCheckingLineman ? 'กำลังตรวจรหัส' : (linemanDuplicate ? 'เปิดบิลซ้ำ' : 'เปิดบิล LINE MAN')}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Notification History Drawer Modal */}
            {showNotifDrawer && (
                <div className="fixed inset-0 bg-black/60 z-50 flex justify-end">
                    <div className="bg-[#F5F5F2] border-l border-[#D1D1CD] w-full max-w-md h-full shadow-2xl font-sans text-[#1A1A1A] flex flex-col animate-in slide-in-from-right duration-200">
                        <div className="p-4 border-b border-[#D1D1CD] flex items-center justify-between bg-white">
                            <div>
                                <h3 className="font-mono font-bold text-xs uppercase tracking-wider">Notification History</h3>
                                <p className="text-[10px] text-[#767673] font-mono mt-0.5">ประวัติการแจ้งเตือนล่าสุด (30 รายการ)</p>
                            </div>
                            <div className="flex items-center gap-2">
                                <button 
                                    onClick={() => setNotificationHistory([])} 
                                    className="text-[10px] font-mono font-bold uppercase tracking-wider text-[#767673] hover:text-[#1A1A1A] px-2 py-1 border border-[#D1D1CD] rounded-lg"
                                >
                                    Clear
                                </button>
                                <button onClick={() => setShowNotifDrawer(false)} className="p-1 hover:bg-[#EAEAE6] rounded-lg text-[#767673]">
                                    <X size={18} />
                                </button>
                            </div>
                        </div>
                        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
                            {notificationHistory.length === 0 ? (
                                <div className="text-center py-12 text-[#767673] font-mono text-xs uppercase">
                                    No Recent Notifications
                                </div>
                            ) : (
                                notificationHistory.map(n => (
                                    <div 
                                        key={n.id} 
                                        onClick={() => {
                                            if (n.tableId) {
                                                setShowNotifDrawer(false);
                                                supabase.from('tables_layout').select('*').eq('id', n.tableId).single().then(({ data }) => {
                                                    if (data) handleSelectTable(data);
                                                });
                                            }
                                        }}
                                        className="bg-white border border-[#D1D1CD] rounded-xl p-3.5 shadow-sm flex flex-col gap-1 hover:border-[#1A1A1A] cursor-pointer transition-all"
                                    >
                                        <div className="flex justify-between items-center border-b border-[#E0E0DC] pb-1.5">
                                            <span className="text-[9px] font-mono font-bold uppercase tracking-widest text-[#767673]">{n.title}</span>
                                            <span className="text-[9px] font-mono text-[#767673]">{n.time}</span>
                                        </div>
                                        <div className="text-xs font-bold text-[#1A1A1A] pt-0.5">{n.message}</div>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                </div>
            )}

            {activeSlipBooking && (
                <SlipModal 
                    booking={activeSlipBooking}
                    type={activeSlipType}
                    onClose={() => {
                        const isSplit = activeSlipBooking?.staff_remark?.includes('Split Paid');
                        setActiveSlipBooking(null);
                        if (activeSlipType === 'receipt' && !isSplit) {
                            handleBackToTables();
                        }
                    }}
                />
            )}

            {viewSlipImageUrl && (
                <ViewSlipModal 
                    url={viewSlipImageUrl}
                    onClose={() => setViewSlipImageUrl(null)}
                />
            )}

            <POSOfflineQueueDrawer 
                isOpen={showOfflineQueueDrawer}
                onClose={() => setShowOfflineQueueDrawer(false)}
            />

            {/* Open Table Modal · Dieter Rams + Thai Modern OKLCH (Hallmark Approved - Zero Slop) */}
            {openTableModalData && (
                <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 select-none font-sans animate-in fade-in duration-150">
                    <div className="bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-sm w-full max-w-md overflow-hidden shadow-2xl text-[var(--color-ink)]">
                        <div className="p-4 border-b border-[var(--color-rule)] flex items-center justify-between bg-[var(--color-paper-2)]">
                            <div className="flex items-center gap-2.5">
                                <div className="w-9 h-9 rounded-sm bg-[var(--color-ink)] text-[var(--color-paper)] flex items-center justify-center font-mono font-bold text-sm shadow-xs">
                                    {openTableModalData.table.table_name}
                                </div>
                                <div>
                                    <h3 className="font-mono font-bold text-xs uppercase tracking-wider text-[var(--color-ink)]">เปิดโต๊ะ (Open Table)</h3>
                                    <p className="text-[10px] text-[var(--color-neutral)] font-mono mt-0.5">
                                        ความจุแนะนำ: {openTableModalData.table.capacity || 2} ที่นั่ง
                                    </p>
                                </div>
                            </div>
                            <button 
                                onClick={() => {
                                    setOpenTableModalData(null);
                                }} 
                                className="p-1.5 hover:bg-[var(--color-paper)] rounded-sm text-[var(--color-neutral)] hover:text-[var(--color-ink)] transition-colors cursor-pointer"
                            >
                                <X size={18} />
                            </button>
                        </div>
                        
                        <div className="p-6 flex flex-col items-center gap-4">
                            {openTableModalData.upcomingReservation && (() => {
                                const diffMins = openTableModalData.reservationDiffMins;
                                const isShortTurn = typeof diffMins === 'number' && diffMins < 90;
                                const res = openTableModalData.upcomingReservation;
                                const resDt = formatPosDateTime(res.booking_time);
                                const resTime = resDt.timeLabel.replace(/\s*น\.$/, '');
                                const guestName = res.pickup_contact_name || res.customer_name || 'ลูกค้าออนไลน์';

                                return (
                                    <div className={`w-full rounded-sm p-3.5 text-xs text-[var(--color-ink)] flex flex-col gap-2.5 border ${
                                        isShortTurn 
                                            ? 'bg-[oklch(25.18%_0.1001_348.33_/_0.06)] border-[var(--color-accent)]' 
                                            : 'bg-[var(--color-paper-2)] border-[var(--color-rule)]'
                                    }`}>
                                        <div className="flex items-center justify-between pb-1.5 border-b border-[var(--color-rule)]">
                                            <div className="flex items-center gap-1.5 font-mono font-bold uppercase text-[11px] text-[var(--color-ink)]">
                                                <span className={`w-2 h-2 rounded-full ${isShortTurn ? 'bg-[var(--color-accent)] animate-pulse' : 'bg-[var(--color-neutral)]'}`}></span>
                                                <span>{isShortTurn ? 'คิวจองล่วงหน้า (รอบกระชั้นชิด)' : 'มีคิวจองล่วงหน้า'}: {resDt.shortText}</span>
                                            </div>
                                            <div className="flex items-center gap-1.5">
                                                {isShortTurn && (
                                                    <span className="font-mono text-[9px] bg-[var(--color-accent)] text-[var(--color-paper)] px-1.5 py-0.5 rounded-xs font-bold tracking-wider uppercase">
                                                        SHORT-TURN
                                                    </span>
                                                )}
                                                <span className="font-mono text-[10px] bg-[var(--color-paper)] text-[var(--color-ink)] border border-[var(--color-rule)] px-1.5 py-0.5 rounded-xs font-bold">
                                                    {formatReservationCountdown(res.booking_time)}
                                                </span>
                                            </div>
                                        </div>

                                        {isShortTurn ? (
                                            <div className="space-y-1">
                                                <p className="text-[12px] font-bold text-[var(--color-accent)] leading-relaxed">
                                                    โต๊ะนี้มีเวลาว่างเพียง {diffMins} นาที (น้อยกว่า 1 รอบปกติ 120 นาที)
                                                </p>
                                                <p className="text-[11px] text-[var(--color-ink)] leading-relaxed">
                                                    คิวถัดไป: คุณ{guestName} ({res.pax || 2} ท่าน) นัด {resDt.shortText} — <span className="font-bold underline decoration-[var(--color-accent)]">กรุณาแจ้งลูกค้า Walk-in ว่าเป็นรอบรับประทานแบบเร่งด่วน หรือต้องเช็คบิลก่อน {resTime} น.</span>
                                                </p>
                                            </div>
                                        ) : (
                                            <p className="text-[11px] leading-relaxed text-[var(--color-ink)]">
                                                คุณ{guestName} ({res.pax || 2} คน) นัด {resDt.shortText} — สามารถเปิดรับลูกค้า Walk-in ได้ตามปกติ
                                            </p>
                                        )}

                                        <div className="pt-1.5 border-t border-[var(--color-rule)] flex justify-between items-center">
                                            <span className="text-[10px] text-[var(--color-neutral)] font-mono">
                                                {res.status === 'pending' && isCallConfirmOrder(res)
                                                    ? '* คิวจองนี้ยังรอโทรยืนยัน'
                                                    : '* เมื่อเช็คบิล คิวจองยังคงอยู่ครบถ้วน'}
                                            </span>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const tbl = openTableModalData.table;
                                                    setOpenTableModalData(null);
                                                    setOnlineReservationModalData({ table: tbl, reservation: res, diffMins });
                                                }}
                                                className="text-[10px] font-mono font-bold text-[var(--color-accent)] hover:underline cursor-pointer"
                                            >
                                                {res.status === 'pending' && isCallConfirmOrder(res)
                                                    ? 'โทรยืนยัน / จัดการคิวจอง →'
                                                    : 'ดูรายละเอียด / เช็คอินคิวจอง →'}
                                            </button>
                                        </div>
                                    </div>
                                );
                            })()}

                            <div className="text-xs font-mono font-bold uppercase tracking-wider text-[var(--color-ink)] flex items-center gap-1.5">
                                <span>ระบุจำนวนลูกค้า Walk-in (คน) *</span>
                            </div>
                            
                            {/* Large Stepper Control */}
                            <div className="flex items-center gap-4 my-2">
                                <button 
                                    type="button"
                                    onClick={() => setOpenTablePaxInput(prev => String(Math.max(1, (parseInt(prev) || 1) - 1)))}
                                    className="w-12 h-12 rounded-sm bg-[var(--color-paper-2)] border border-[var(--color-rule)] hover:border-[var(--color-ink)] text-2xl font-bold flex items-center justify-center active:scale-95 transition-all shadow-xs cursor-pointer select-none touch-manipulation"
                                >
                                    -
                                </button>
                                <input 
                                    type="number"
                                    min="1"
                                    max="99"
                                    value={openTablePaxInput}
                                    onChange={(e) => setOpenTablePaxInput(e.target.value)}
                                    className="w-24 h-12 bg-[var(--color-paper)] border-2 border-[var(--color-ink)] rounded-sm text-center text-2xl font-mono font-black text-[var(--color-ink)] focus:outline-none focus:border-[var(--color-accent)] shadow-inner"
                                    autoFocus
                                />
                                <button 
                                    type="button"
                                    onClick={() => setOpenTablePaxInput(prev => String((parseInt(prev) || 1) + 1))}
                                    className="w-12 h-12 rounded-sm bg-[var(--color-paper-2)] border border-[var(--color-rule)] hover:border-[var(--color-ink)] text-2xl font-bold flex items-center justify-center active:scale-95 transition-all shadow-xs cursor-pointer select-none touch-manipulation"
                                >
                                    +
                                </button>
                            </div>

                            {/* Preset Quick Buttons */}
                            <div className="grid grid-cols-5 gap-2 w-full mt-2">
                                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(num => (
                                    <button
                                        key={num}
                                        type="button"
                                        onClick={() => setOpenTablePaxInput(String(num))}
                                        className={`min-h-[44px] py-2.5 rounded-sm font-mono font-bold text-sm transition-all cursor-pointer touch-manipulation ${parseInt(openTablePaxInput) === num ? 'bg-[var(--color-ink)] text-[var(--color-paper)] shadow-xs scale-[1.02]' : 'bg-[var(--color-paper-2)] border border-[var(--color-rule)] hover:border-[var(--color-ink)] text-[var(--color-ink)]'}`}
                                    >
                                        {num}
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div className="p-4 border-t border-[var(--color-rule)] bg-[var(--color-paper-2)] flex gap-3">
                            <button
                                type="button"
                                disabled={isOpeningTable}
                                onClick={() => {
                                    if (!isOpeningTable) setOpenTableModalData(null);
                                }}
                                className="flex-1 min-h-[44px] bg-[var(--color-paper)] border border-[var(--color-rule)] text-[var(--color-neutral)] hover:text-[var(--color-ink)] disabled:opacity-50 py-3 rounded-sm font-mono text-xs font-bold uppercase transition-all cursor-pointer shadow-xs active:scale-98 touch-manipulation"
                            >
                                ยกเลิก (Cancel)
                            </button>
                            <button
                                type="button"
                                disabled={isOpeningTable}
                                onClick={handleConfirmOpenTable}
                                className="flex-1 min-h-[44px] bg-[var(--color-ink)] hover:bg-black disabled:opacity-60 disabled:cursor-not-allowed text-[var(--color-paper)] py-3 rounded-sm font-mono text-xs font-bold uppercase tracking-wider transition-all shadow-md active:scale-98 cursor-pointer flex items-center justify-center gap-2 touch-manipulation"
                            >
                                {isOpeningTable ? (
                                    <span className="flex items-center gap-2">
                                        <RefreshCw size={14} className="animate-spin" /> กำลังเปิดโต๊ะ...
                                    </span>
                                ) : (
                                    openTableModalData?.upcomingReservation && openTableModalData?.reservationDiffMins < 90
                                        ? `เปิดโต๊ะ Walk-in (รอบด่วน ${openTableModalData.reservationDiffMins} นาที)`
                                        : 'เปิดโต๊ะ (Open Table)'
                                )}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Online Reservation Check-in Modal · Hallmark & Dieter Rams Compliant (Zero Decorative Slop) */}
            {/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 · minimal-rams-thai-modern */}
            {onlineReservationModalData && (
                <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4 select-none font-sans animate-in fade-in zoom-in-95 duration-150">
                    <div className="bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-sm w-full max-w-md overflow-hidden shadow-2xl text-[var(--color-ink)]">
                        {/* Header */}
                        <div className="p-4 border-b border-[var(--color-rule)] flex items-center justify-between bg-amber-500/10">
                            <div className="flex items-center gap-2.5">
                                <div className="w-10 h-10 rounded-sm bg-amber-500 text-black flex items-center justify-center font-mono font-black text-base shadow-xs">
                                    {onlineReservationModalData.table.table_name}
                                </div>
                                <div>
                                    <div className="flex items-center gap-2">
                                        <h3 className="font-mono font-bold text-xs uppercase tracking-wider text-amber-950">
                                            คิวจองโต๊ะออนไลน์ (ONLINE RESERVATION)
                                        </h3>
                                        {isHoldExpired(onlineReservationModalData.reservation) ? (
                                            <span className="bg-[var(--brand-plum)] text-white text-[9px] font-mono font-bold px-1.5 py-0.5 rounded-xs leading-none uppercase">
                                                HOLD EXPIRED · เลยเวลาจอง {getBookingHoldMinutes(onlineReservationModalData.reservation) || 30}น.
                                            </span>
                                        ) : (
                                            <span className="bg-amber-500 text-black text-[9px] font-mono font-bold px-1.5 py-0.5 rounded-xs leading-none uppercase">
                                                RESERVED
                                            </span>
                                        )}
                                    </div>
                                    <p className="text-[10px] text-[var(--color-neutral)] font-mono mt-0.5">
                                        ความจุโต๊ะ: {onlineReservationModalData.table.capacity || 2} ที่นั่ง
                                    </p>
                                </div>
                            </div>
                            <button 
                                onClick={() => setOnlineReservationModalData(null)} 
                                className="p-1.5 hover:bg-[var(--color-paper-2)] rounded-sm text-[var(--color-neutral)] hover:text-[var(--color-ink)] transition-colors cursor-pointer"
                            >
                                <X size={18} />
                            </button>
                        </div>

                        {/* Reservation Details */}
                        <div className="p-5 flex flex-col gap-3">
                            <div className="bg-white border border-[var(--color-rule)] rounded-sm p-3.5 flex flex-col gap-2 shadow-xs font-mono">
                                <div className="flex justify-between items-center border-b border-[var(--color-rule)] pb-2">
                                    <span className="text-[10px] font-bold text-[var(--color-neutral)] uppercase tracking-wider">วัน-เวลานัดหมาย</span>
                                    <div className="flex items-center gap-1.5 flex-wrap justify-end">
                                        <span className="text-xs font-black text-amber-950 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded-xs">
                                            {formatPosDateTime(onlineReservationModalData.reservation.booking_time).shortText}
                                        </span>
                                        <span className="text-[10px] text-amber-900 font-bold">
                                            ({formatReservationCountdown(onlineReservationModalData.reservation.booking_time)})
                                        </span>
                                    </div>
                                </div>
                                {onlineReservationModalData.reservation.created_at && (
                                    <div className="flex justify-between items-center text-[11px] text-[var(--color-neutral)] border-b border-[var(--color-rule)]/50 pb-1.5">
                                        <span className="font-sans">ทำรายการจองเมื่อ:</span>
                                        <span className="font-bold">{formatPosDateTime(onlineReservationModalData.reservation.created_at).compactText}</span>
                                    </div>
                                )}
                                <div className="flex justify-between items-center text-xs">
                                    <span className="text-[var(--color-neutral)] font-sans">ชื่อผู้จอง:</span>
                                    <span className="font-bold text-[var(--color-ink)]">
                                        {onlineReservationModalData.reservation.pickup_contact_name || onlineReservationModalData.reservation.customer_name || onlineReservationModalData.reservation.profiles?.display_name || 'ลูกค้าออนไลน์'}
                                    </span>
                                </div>
                                {(onlineReservationModalData.reservation.pickup_contact_phone || onlineReservationModalData.reservation.profiles?.phone_number) && (
                                    <div className="flex justify-between items-center text-xs">
                                        <span className="text-[var(--color-neutral)] font-sans">เบอร์โทร:</span>
                                        <div className="flex items-center gap-2">
                                            <span className="font-bold text-[var(--color-ink)]">
                                                {onlineReservationModalData.reservation.pickup_contact_phone || onlineReservationModalData.reservation.profiles?.phone_number}
                                            </span>
                                            <a
                                                href={`tel:${String(onlineReservationModalData.reservation.pickup_contact_phone || onlineReservationModalData.reservation.profiles?.phone_number || '').replace(/[^\d+]/g, '')}`}
                                                className="px-2 py-0.5 bg-[var(--color-ink)] text-[var(--color-paper)] text-[10px] font-mono font-bold rounded-xs uppercase"
                                            >
                                                CALL
                                            </a>
                                        </div>
                                    </div>
                                )}
                                <div className="flex justify-between items-center text-xs">
                                    <span className="text-[var(--color-neutral)] font-sans">จำนวนแขก:</span>
                                    <span className="font-bold text-[var(--color-ink)]">
                                        {onlineReservationModalData.reservation.pax || onlineReservationModalData.table.capacity || 2} คน
                                    </span>
                                </div>
                                <div className="flex justify-between items-center text-xs">
                                    <span className="text-[var(--color-neutral)] font-sans">สถานะการจอง:</span>
                                    {onlineReservationModalData.reservation.payment_slip_url ? (
                                        <span className="text-emerald-700 font-bold">
                                            [DEPOSIT PAID] ฿{(onlineReservationModalData.reservation.total_amount || 0).toLocaleString()}
                                        </span>
                                    ) : isCallConfirmOrder(onlineReservationModalData.reservation) ? (
                                        <span className="text-[var(--brand-plum)] font-bold">
                                            {onlineReservationModalData.reservation.status === 'pending'
                                                ? `จองฟรี · รอโทรยืนยัน (เก็บโต๊ะ ${getBookingHoldMinutes(onlineReservationModalData.reservation) || 30} นาที)`
                                                : `โทรยืนยันแล้ว · เก็บโต๊ะ ${getBookingHoldMinutes(onlineReservationModalData.reservation) || 30} นาที`}
                                        </span>
                                    ) : (
                                        <span className="text-amber-800 font-bold">
                                            รอชำระหน้าร้าน
                                        </span>
                                    )}
                                </div>
                                {onlineReservationModalData.reservation.customer_note && (
                                    <div className="mt-1 pt-1.5 border-t border-[var(--color-rule)] text-xs text-[var(--brand-plum)] italic font-sans">
                                        "{onlineReservationModalData.reservation.customer_note}"
                                    </div>
                                )}
                                {onlineReservationModalData.reservation.order_items && onlineReservationModalData.reservation.order_items.length > 0 && (
                                    <div className="mt-1 pt-2 border-t border-[var(--color-rule)] text-xs">
                                        <span className="text-[10px] font-bold text-[var(--color-neutral)] uppercase tracking-wider">
                                            สั่งอาหารล่วงหน้า ({onlineReservationModalData.reservation.order_items.length} รายการ):
                                        </span>
                                        <p className="font-sans text-[11px] text-[var(--color-ink)] mt-0.5 truncate">
                                            {onlineReservationModalData.reservation.order_items.map(i => `${i.quantity || 1}x ${i.menu_items?.name || i.name || 'อาหาร'}`).join(', ')}
                                        </p>
                                    </div>
                                )}
                            </div>

                            <p className="text-[11px] text-[var(--color-neutral)] text-center font-mono">
                                ลูกค้ามาถึงร้านแล้ว หรือต้องการเปิดให้ Walk-in นั่งชั่วคราว?
                            </p>
                        </div>

                        {/* Action Buttons */}
                        <div className="p-4 border-t border-[var(--color-rule)] bg-[var(--color-paper-2)] flex flex-col gap-2">
                            {/* Call Confirm Action when still pending */}
                            {onlineReservationModalData.reservation.status === 'pending' && isCallConfirmOrder(onlineReservationModalData.reservation) && (
                                <button
                                    type="button"
                                    onClick={async () => {
                                        const res = onlineReservationModalData.reservation;
                                        const updates = {
                                            status: 'confirmed',
                                            staff_remark: `${res.staff_remark || ''} [STAFF_CONFIRMED]`.trim()
                                        };
                                        const { error } = await supabase.from('bookings').update(updates).eq('id', res.id);
                                        if (!error) {
                                            if (res.tracking_token) {
                                                sendTrackingBroadcast(res.tracking_token, 'order_status_updated', { status: 'confirmed', booking_id: res.id });
                                            }
                                            sendPOSBroadcast('online_order_status_updated', { booking_id: res.id, status: 'confirmed' });
                                            setOnlineReservationModalData(prev => prev ? { ...prev, reservation: { ...prev.reservation, ...updates } } : null);
                                            toast.success('บันทึกสถานะโทรยืนยันคิวจองแล้ว');
                                            checkPendingOrders();
                                            triggerDebouncedRefresh();
                                        }
                                    }}
                                    className="w-full bg-[var(--brand-plum)] hover:opacity-90 text-white py-2.5 rounded-sm font-mono text-xs font-bold uppercase tracking-wider transition-all cursor-pointer"
                                >
                                    ยืนยันทางโทรศัพท์แล้ว (CONFIRM BY PHONE)
                                </button>
                            )}

                            {/* Primary Action: Seat Guest Now */}
                            <button
                                type="button"
                                disabled={isSeatingReservation}
                                onClick={() => handleSeatOnlineReservation(onlineReservationModalData.table, onlineReservationModalData.reservation)}
                                className="w-full bg-[var(--color-ink)] hover:bg-black disabled:opacity-60 disabled:cursor-not-allowed text-[var(--color-paper)] py-3 rounded-sm font-mono text-xs font-bold uppercase tracking-wider transition-all shadow-md active:scale-98 cursor-pointer flex items-center justify-center gap-2"
                            >
                                {isSeatingReservation ? (
                                    <span className="flex items-center gap-2">
                                        <RefreshCw size={14} className="animate-spin" /> กำลังเช็คอิน...
                                    </span>
                                ) : (
                                    'เช็คอินลูกค้านั่งโต๊ะ (SEAT GUEST NOW)'
                                )}
                            </button>

                            {/* Secondary Actions: Walk-in, No-Show, Close */}
                            <div className="flex gap-2">
                                <button
                                    type="button"
                                    onClick={() => {
                                        const res = onlineReservationModalData.reservation;
                                        const tbl = onlineReservationModalData.table;
                                        const diff = onlineReservationModalData.diffMins || getReservationDiffMins(res.booking_time);
                                        setOnlineReservationModalData(null);
                                        setOpenTablePaxInput(String(tbl.capacity || 2));
                                        setOpenTableModalData({ table: tbl, upcomingReservation: res, reservationDiffMins: diff });
                                    }}
                                    className="flex-1 bg-white border border-[var(--color-rule)] text-[var(--color-ink)] hover:bg-[var(--color-paper)] py-2.5 rounded-sm font-mono text-[11px] font-bold transition-all cursor-pointer shadow-xs active:scale-98 text-center"
                                >
                                    เปิด Walk-in ชั่วคราว
                                </button>
                                <button
                                    type="button"
                                    onClick={async () => {
                                        const res = onlineReservationModalData.reservation;
                                        const tbl = onlineReservationModalData.table;
                                        const guestName = res.pickup_contact_name || res.customer_name || res.profiles?.display_name || 'ลูกค้า';
                                        if (!window.confirm(`ยืนยันลูกค้า "${guestName}" ไม่มาตามเวลานัด และต้องการปล่อยโต๊ะ ${tbl.table_name} (NO-SHOW)?`)) return;
                                        const { error } = await supabase.from('bookings').update({ status: 'no_show' }).eq('id', res.id);
                                        if (!error) {
                                            await refundBookingLoyaltyIfNeeded(res, supabase);
                                            if (res.tracking_token) {
                                                sendTrackingBroadcast(res.tracking_token, 'order_status_updated', { status: 'no_show', booking_id: res.id });
                                            }
                                            sendPOSBroadcast('online_order_status_updated', { booking_id: res.id, status: 'no_show' });
                                            setOnlineReservationModalData(null);
                                            toast.success(`บันทึก NO-SHOW และปล่อยโต๊ะ ${tbl.table_name} เรียบร้อยแล้ว`);
                                            checkPendingOrders();
                                            triggerDebouncedRefresh();
                                        }
                                    }}
                                    className="px-3 bg-white border border-[var(--brand-plum)] text-[var(--brand-plum)] hover:bg-[var(--color-paper-2)] py-2.5 rounded-sm font-mono text-[11px] font-bold transition-all cursor-pointer shadow-xs active:scale-98"
                                >
                                    NO-SHOW
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setOnlineReservationModalData(null)}
                                    className="px-4 bg-white border border-[var(--color-rule)] text-[var(--color-neutral)] hover:text-[var(--color-ink)] py-2.5 rounded-sm font-mono text-[11px] font-bold transition-all cursor-pointer shadow-xs active:scale-98"
                                >
                                    ปิด
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* 🔔 Incoming Online Bookings Floating Pop-up Overlay Modal (Dieter Rams Ultra-Minimalist + Thai Modern Style, Hallmark Approved - ZERO ICONS) */}
            {/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 · minimal-rams-zero-icons */}
            {showPendingModal && pendingBookingsList.length > 0 && (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[100] p-4 font-sans select-none animate-in fade-in zoom-in-95 duration-150">
                    <div className="bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-2xl w-full max-w-lg shadow-sm overflow-hidden flex flex-col max-h-[85vh] text-[var(--color-ink)]">
                        {/* Rams Matte Dark Ink Header (No Icons) */}
                        <div className="bg-[var(--color-ink)] px-5 py-4 text-[var(--color-paper)] flex justify-between items-center shrink-0 border-b border-[var(--color-rule)]">
                            <div>
                                <div className="flex items-center gap-2">
                                    <h3 className="font-bold text-sm tracking-tight text-[var(--color-paper)] uppercase">
                                        คิวจอง & ออเดอร์ออนไลน์รอยืนยัน
                                    </h3>
                                    <span className="bg-[var(--brand-plum)] text-white px-2 py-0.5 rounded-md text-xs font-mono font-bold">
                                        {pendingBookingsList.length}
                                    </span>
                                </div>
                                <p className="text-[10px] text-[var(--color-neutral)] font-mono mt-0.5 tracking-tight">
                                    กล่องตรวจสอบส่วนตัว (แยกเดี่ยว ไม่กระทบผังโต๊ะหน้าร้าน)
                                </p>
                            </div>
                            <button
                                onClick={() => setShowPendingModal(false)}
                                className="px-2.5 py-1 text-[11px] font-mono font-bold text-[var(--color-neutral)] hover:text-[var(--color-paper)] hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
                            >
                                [ ปิด ]
                            </button>
                        </div>

                        {/* Scrollable Pending Cards List */}
                        <div className="p-4 overflow-y-auto space-y-3 flex-1 bg-[var(--color-paper-2)] scrollbar-none">
                            {pendingBookingsList.map((item, idx) => {
                                const isPickup = item.booking_type === 'pickup';
                                const isEasySlipVerified = Boolean(item.slip_verified || (item.staff_remark && item.staff_remark.includes('EasySlip')));
                                const isStaffVerified = Boolean(item.staff_remark && item.staff_remark.includes('[SLIP_VERIFIED]'));
                                const isVerified = isEasySlipVerified || isStaffVerified;
                                const hasSlip = Boolean(item.payment_slip_url);
                                const isPayAtStore = isPayAtStoreOrder(item) || isCallConfirmOrder(item);
                                const holdMinutes = getBookingHoldMinutes(item);
                                const guestPhone = item.profiles?.phone_number || item.pickup_contact_phone || item.customer_phone || '';

                                const apptDt = formatPosDateTime(item.booking_time);
                                const createdDt = item.created_at ? formatPosDateTime(item.created_at) : null;

                                return (
                                    <div key={item.id || idx} className="bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xl p-4 shadow-sm flex flex-col gap-3">
                                        {/* Card Top Details (Clean, Complete Date & Time, Zero Icons) */}
                                        <div className="flex flex-col gap-2.5 border-b border-[var(--color-rule)] pb-2.5">
                                            {/* Row 1: Type + Queue ID on left, Order Created Timestamp on right */}
                                            <div className="flex items-center justify-between gap-2 font-mono flex-wrap">
                                                <div className="flex items-center gap-1.5 flex-wrap">
                                                    <span className={`text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded border inline-block ${
                                                        isPickup 
                                                            ? 'bg-blue-100 text-blue-900 border-blue-200' 
                                                            : 'bg-[var(--brand-plum)]/10 text-[var(--brand-plum)] border-[var(--brand-plum)]/20'
                                                    }`}>
                                                        {isPickup ? 'PICKUP · สั่งรับกลับ' : 'DINE-IN · จองโต๊ะ'}
                                                    </span>
                                                    <span className="text-[9px] font-bold uppercase tracking-wider text-[var(--color-muted)] bg-[var(--color-paper-2)] px-2 py-0.5 rounded border border-[var(--color-rule)] inline-block">
                                                        #{getShortBookingId(item)}
                                                    </span>
                                                    {isVerified && (
                                                        <span className="bg-emerald-100 text-emerald-900 border-emerald-200 text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded border inline-block">
                                                            {isEasySlipVerified ? 'EASYSLIP ✓' : 'SLIP VERIFIED'}
                                                        </span>
                                                    )}
                                                </div>
                                                {createdDt && createdDt.valid && (
                                                    <span className="text-[10px] text-[var(--color-neutral)] font-medium">
                                                        สั่งเมื่อ: {createdDt.compactText}
                                                    </span>
                                                )}
                                            </div>

                                            {/* Row 2: Dedicated Appointment Date & Time Strip (Simple & Scannable) */}
                                            <div className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border font-mono ${
                                                apptDt.isFutureDay
                                                    ? 'bg-[var(--brand-plum)]/10 border-[var(--brand-plum)]/30 text-[var(--color-ink)]'
                                                    : 'bg-[var(--color-paper-2)] border-[var(--color-rule)] text-[var(--color-ink)]'
                                            }`}>
                                                <div className="flex flex-col">
                                                    <span className="text-[9px] font-bold uppercase tracking-wider text-[var(--color-neutral)]">
                                                        {isPickup ? 'วัน-เวลานัดรับอาหาร (PICKUP)' : 'วัน-เวลานัดจองโต๊ะ (BOOKING)'}
                                                    </span>
                                                    <span className={`text-sm font-black mt-0.5 ${apptDt.isFutureDay ? 'text-[var(--brand-plum)]' : 'text-[var(--color-ink)]'}`}>
                                                        {apptDt.fullText}
                                                    </span>
                                                </div>
                                                <div className="text-right">
                                                    <span className="text-xs font-bold text-[var(--color-ink)] block">
                                                        {isPickup ? 'รับกลับบ้าน' : `${item.pax || 1} ท่าน`}
                                                    </span>
                                                    {isPayAtStore && (
                                                        <span className="text-[9px] font-bold text-[var(--brand-plum)] block mt-0.5">
                                                            {isPickup ? 'รอโทรยืนยัน · จ่ายที่ร้าน' : `รอโทรยืนยัน · เก็บโต๊ะ ${holdMinutes || 30}น.`}
                                                        </span>
                                                    )}
                                                </div>
                                            </div>

                                            {/* Row 3: Customer Name & Phone Call Action */}
                                            <div className="flex items-center justify-between gap-2 pt-0.5">
                                                <div>
                                                    <h4 className="font-bold text-sm text-[var(--color-ink)] leading-tight">
                                                        {item.profiles?.display_name || item.pickup_contact_name || item.customer_name || (isPickup ? 'ลูกค้าสั่ง Pickup' : 'ลูกค้าออนไลน์')}
                                                    </h4>
                                                    <p className="text-xs text-[var(--color-neutral)] font-mono mt-0.5">
                                                        โทร: {guestPhone || 'ไม่ระบุเบอร์โทร'}
                                                    </p>
                                                </div>
                                                {guestPhone && (
                                                    <a
                                                        href={`tel:${guestPhone.replace(/[^\d+]/g, '')}`}
                                                        className="px-3 py-1.5 bg-[var(--color-ink)] text-[var(--color-paper)] text-[10px] font-mono font-bold rounded-lg uppercase tracking-wider shrink-0"
                                                    >
                                                        [ CALL โทรออก ]
                                                    </a>
                                                )}
                                            </div>
                                        </div>

                                        {/* Pre-ordered Food Items (No Icons) */}
                                        {item.order_items && item.order_items.length > 0 && (
                                            <div className="bg-[var(--color-paper-2)] p-2.5 rounded-lg border border-[var(--color-rule)] space-y-1">
                                                <p className="text-[9px] font-mono font-bold uppercase tracking-wider text-[var(--color-neutral)] mb-1">
                                                    รายการอาหาร ({item.order_items.length} รายการ)
                                                </p>
                                                <div className="space-y-0.5 text-xs text-[var(--color-ink)]">
                                                    {item.order_items.map((oi, i) => (
                                                        <div key={i} className="flex justify-between font-mono text-[11px]">
                                                            <span>{oi.quantity}x {oi.custom_name || oi.menu_items?.name || oi.name || 'รายการอาหาร'}</span>
                                                            <span className="font-bold">฿{(oi.price_at_time || oi.price || 0) * oi.quantity}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        )}

                                        {/* Table Preset Information (Only for Dine-in) */}
                                        {!isPickup && item.tables_layout && (
                                            <div className="text-[10px] font-mono text-[var(--color-neutral)] bg-[var(--color-paper-2)] px-2.5 py-1.5 rounded-lg border border-[var(--color-rule)] flex justify-between items-center">
                                                <span>โต๊ะระบุล่วงหน้า: <strong className="text-[var(--color-ink)]">{item.tables_layout.table_name}</strong></span>
                                                <span className="text-[var(--brand-plum)] font-bold">ยังไม่เปิดโต๊ะหน้าร้าน</span>
                                            </div>
                                        )}

                                        {/* Deposit & Slip Section (Multi-Tier EasySlip & Fallback, Zero-Icon) */}
                                        {(item.deposit_amount > 0 || item.total_amount > 0 || hasSlip || isPayAtStore) && (
                                            <div className={`p-3 rounded-xl border font-mono text-xs flex flex-col gap-2 ${
                                                isVerified 
                                                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-950' 
                                                    : (hasSlip ? 'bg-amber-500/10 border-amber-500/30 text-amber-950' : 'bg-[var(--color-paper-2)] border-[var(--color-rule)] text-[var(--color-ink)]')
                                            }`}>
                                                <div className="flex justify-between items-center flex-wrap gap-1">
                                                    <div className="flex items-center gap-2 font-bold">
                                                        {item.deposit_amount > 0 && <span>มัดจำ: ฿{item.deposit_amount.toLocaleString()}</span>}
                                                        {item.total_amount > 0 ? (
                                                            <span className="text-[var(--color-muted)]">ยอดรวม: ฿{item.total_amount.toLocaleString()}</span>
                                                        ) : (
                                                            <span className="text-[var(--color-muted)]">จองโต๊ะอย่างเดียว (ไม่มีค่ามัดจำ)</span>
                                                        )}
                                                    </div>

                                                    {/* Verification Status Tag */}
                                                    <div>
                                                        {isEasySlipVerified ? (
                                                            <span className="bg-emerald-700 text-white text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded">
                                                                ✓ EASYSLIP VERIFIED
                                                            </span>
                                                        ) : isStaffVerified ? (
                                                            <span className="bg-emerald-600 text-white text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded">
                                                                ✓ SLIP APPROVED
                                                            </span>
                                                        ) : hasSlip ? (
                                                            <span className="bg-amber-600 text-white text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded animate-pulse">
                                                                รอตรวจสลิปโอนเงิน
                                                            </span>
                                                        ) : isPayAtStore ? (
                                                            <span className="bg-[var(--brand-plum)] text-white text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded">
                                                                {isPickup ? 'PAY AT STORE · ชำระที่ร้าน' : `FREE BOOKING · เก็บโต๊ะ ${holdMinutes || 30} นาที`}
                                                            </span>
                                                        ) : (
                                                            <span className="bg-[var(--color-rule)] text-[var(--color-muted)] text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded">
                                                                ยังไม่มีสลิป
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>

                                                {/* Slip Actions & Details */}
                                                {hasSlip && (
                                                    <div className="flex justify-between items-center border-t border-black/10 pt-2 text-[10px]">
                                                        <span className="text-[var(--color-muted)] truncate pr-2">
                                                            {item.slip_trans_ref ? `Ref: ${item.slip_trans_ref}` : (item.slip_provider ? `Provider: ${item.slip_provider}` : 'หลักฐานการโอนเงินแนบมาแล้ว')}
                                                        </span>
                                                        <div className="flex items-center gap-1.5 shrink-0">
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    setViewSlipImageUrl(item.payment_slip_url);
                                                                }}
                                                                className="bg-[var(--color-ink)] hover:bg-black text-white text-[10px] font-bold px-2.5 py-1 rounded transition-all cursor-pointer shadow-2xs uppercase font-mono"
                                                            >
                                                                ตรวจสลิป (VIEW)
                                                            </button>
                                                            {!isVerified && (
                                                                <button
                                                                    type="button"
                                                                    onClick={async () => {
                                                                        const updates = {
                                                                            status: 'confirmed',
                                                                            deposit_amount: item.deposit_amount > 0 ? item.deposit_amount : (item.total_amount || 0),
                                                                            slip_verified: true,
                                                                            slip_verification_status: 'manual_verified',
                                                                            staff_remark: `${item.staff_remark || ''} [SLIP_VERIFIED]`.trim()
                                                                        };
                                                                        const { error } = await supabase.from('bookings').update(updates).eq('id', item.id);
                                                                        if (!error) {
                                                                            if (item.tracking_token) {
                                                                                sendTrackingBroadcast(item.tracking_token, 'order_status_updated', {
                                                                                    status: 'confirmed',
                                                                                    booking_id: item.id
                                                                                });
                                                                            }
                                                                            sendPOSBroadcast('online_order_status_updated', {
                                                                                booking_id: item.id,
                                                                                status: 'confirmed'
                                                                            });
                                                                            if (isPickup && (item.order_items || []).length > 0) {
                                                                                scheduleAutoPrint(item.id, 'PICKUP', 400);
                                                                            }
                                                                            toast.success("อนุมัติสลิปโอนเงินและยืนยันออเดอร์เรียบร้อยแล้ว");
                                                                            checkPendingOrders();
                                                                            triggerDebouncedRefresh();
                                                                        }
                                                                    }}
                                                                    className="bg-emerald-700 hover:bg-emerald-800 text-white text-[10px] font-bold px-2.5 py-1 rounded transition-all cursor-pointer shadow-2xs uppercase font-mono"
                                                                >
                                                                    อนุมัติสลิป ✓
                                                                </button>
                                                            )}
                                                        </div>
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        {/* Card Bottom Actions (No Icons) */}
                                        <div className="flex items-center gap-2 pt-1 border-t border-[var(--color-rule)]">
                                            <button
                                                type="button"
                                                onClick={async () => {
                                                    const { error } = await supabase.from('bookings').update({ status: 'cancelled' }).eq('id', item.id);
                                                    if (!error) {
                                                        await refundBookingLoyaltyIfNeeded(item, supabase);
                                                        if (item.tracking_token) {
                                                            sendTrackingBroadcast(item.tracking_token, 'order_status_updated', {
                                                                status: 'cancelled',
                                                                booking_id: item.id
                                                            });
                                                        }
                                                        sendPOSBroadcast('online_order_status_updated', {
                                                            booking_id: item.id,
                                                            status: 'cancelled'
                                                        });
                                                        toast.success("ยกเลิกรายการเรียบร้อยแล้ว");
                                                        checkPendingOrders();
                                                        triggerDebouncedRefresh();
                                                    }
                                                }}
                                                className="flex-1 py-2.5 bg-white hover:bg-red-50 text-red-700 border border-red-200 rounded-xl font-bold text-xs transition-all active:scale-95 cursor-pointer text-center font-mono uppercase"
                                            >
                                                ปฏิเสธ{isPickup ? 'ออเดอร์' : 'คิว'}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={async () => {
                                                    if (isPickup) {
                                                        const updates = {
                                                            status: 'preparing',
                                                            staff_remark: `${item.staff_remark || ''} ${isPayAtStore ? '[STAFF_CONFIRMED] [STAFF_ACCEPTED]' : '[STAFF_ACCEPTED]'}`.trim()
                                                        };
                                                        const { error } = await supabase.from('bookings').update(updates).eq('id', item.id);
                                                        if (!error) {
                                                            if (item.tracking_token) {
                                                                sendTrackingBroadcast(item.tracking_token, 'order_status_updated', {
                                                                    status: 'preparing',
                                                                    booking_id: item.id
                                                                });
                                                            }
                                                            sendPOSBroadcast('online_order_status_updated', {
                                                                booking_id: item.id,
                                                                status: 'preparing'
                                                            });
                                                            if ((item.order_items || []).length > 0) {
                                                                scheduleAutoPrint(item.id, 'PICKUP', 400);
                                                            }
                                                            toast.success("โทรยืนยันรับออเดอร์เข้าครัวและสั่งพิมพ์ใบครัวแล้ว!");
                                                            checkPendingOrders();
                                                            triggerDebouncedRefresh();
                                                        }
                                                    } else {
                                                        const updates = {
                                                            status: 'confirmed',
                                                            staff_remark: `${item.staff_remark || ''} [STAFF_CONFIRMED]`.trim()
                                                        };
                                                        const { error } = await supabase.from('bookings').update(updates).eq('id', item.id);
                                                        if (!error) {
                                                            if (item.tracking_token) {
                                                                sendTrackingBroadcast(item.tracking_token, 'order_status_updated', {
                                                                    status: 'confirmed',
                                                                    booking_id: item.id
                                                                });
                                                            }
                                                            sendPOSBroadcast('online_order_status_updated', {
                                                                booking_id: item.id,
                                                                status: 'confirmed'
                                                            });
                                                            toast.success("อนุมัติคิวจองเรียบร้อยแล้ว!");
                                                            checkPendingOrders();
                                                            triggerDebouncedRefresh();
                                                        }
                                                    }
                                                }}
                                                className="flex-2 py-2.5 bg-[var(--color-ink)] hover:bg-[oklch(30%_0.012_348.33)] text-[var(--color-paper)] border border-[var(--color-ink)] rounded-xl font-bold text-xs transition-all active:scale-95 cursor-pointer shadow-sm text-center font-mono uppercase tracking-wider"
                                            >
                                                {isPickup
                                                    ? (isPayAtStore ? 'โทรยืนยันแล้ว + สั่งพิมพ์ใบครัวทันที' : 'อนุมัติออเดอร์ (Pickup)')
                                                    : (isPayAtStore ? `โทรยืนยันแล้ว (เก็บโต๊ะ ${holdMinutes || 30} นาที)` : 'อนุมัติ & ยืนยันคิว')}
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>

                        {/* Modal Footer (No Icons) */}
                        <div className="p-3 bg-[var(--color-paper)] border-t border-[var(--color-rule)] flex justify-end">
                            <button
                                onClick={() => setShowPendingModal(false)}
                                className="px-4 py-2 bg-white border border-[var(--color-rule)] hover:bg-[var(--color-paper-2)] rounded-xl text-xs font-mono font-bold text-[var(--color-neutral)] cursor-pointer active:scale-95 transition-all"
                            >
                                ปิดหน้าต่างเตือน (Close Overlay)
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {showMoveModal && (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4 font-sans select-none">
                    <div className="bg-[#F5F5F2] border border-[#D1D1CD] rounded-2xl w-full max-w-sm shadow-xl p-5 flex flex-col gap-4">
                        <div className="flex justify-between items-center pb-2 border-b border-[#D1D1CD]">
                            <div>
                                <h3 className="text-xs font-mono font-bold tracking-widest text-[#767673] uppercase">MOVE TABLE / ย้ายโต๊ะ</h3>
                                <p className="text-sm font-bold text-[#1A1A1A] mt-0.5">เลือกโต๊ะปลายทางที่จะย้ายไป</p>
                            </div>
                            <button 
                                onClick={() => setShowMoveModal(false)}
                                className="w-7 h-7 rounded-full bg-white border border-[#D1D1CD] flex items-center justify-center text-[#767673] hover:text-[#1A1A1A] transition-colors cursor-pointer"
                            >
                                <X size={14} />
                            </button>
                        </div>
                        
                        <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1">
                            {availableTables.length === 0 ? (
                                <p className="text-[10px] text-center text-[#767673] py-8 uppercase font-mono tracking-wider">ไม่มีโต๊ะว่างในขณะนี้</p>
                            ) : (
                                availableTables.map(t => (
                                    <button
                                        key={t.id}
                                        onClick={() => handleExecuteMoveTable(t)}
                                        className="w-full bg-white border border-[#D1D1CD] hover:border-[#1A1A1A] p-3 rounded-xl transition-all cursor-pointer flex items-center justify-between font-bold text-xs text-[#1A1A1A] shadow-sm active:scale-99"
                                    >
                                        <span>โต๊ะ {t.table_name}</span>
                                        <span className="text-[8px] font-mono text-emerald-600 uppercase tracking-widest bg-emerald-50 px-2 py-0.5 rounded border border-emerald-100">FREE</span>
                                    </button>
                                ))
                            )}
                        </div>
                    </div>
                </div>
            )}

            {showMergeModal && (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4 font-sans select-none">
                    <div className="bg-[#F5F5F2] border border-[#D1D1CD] rounded-2xl w-full max-w-sm shadow-xl p-5 flex flex-col gap-4">
                        <div className="flex justify-between items-center pb-2 border-b border-[#D1D1CD]">
                            <div>
                                <h3 className="text-xs font-mono font-bold tracking-widest text-[#767673] uppercase">MERGE BILLS / รวมบิล</h3>
                                <p className="text-sm font-bold text-[#1A1A1A] mt-0.5">เลือกโต๊ะปลายทางที่จะรวมบิลเข้าด้วยกัน</p>
                            </div>
                            <button 
                                onClick={() => setShowMergeModal(false)}
                                className="w-7 h-7 rounded-full bg-white border border-[#D1D1CD] flex items-center justify-center text-[#767673] hover:text-[#1A1A1A] transition-colors cursor-pointer"
                            >
                                <X size={14} />
                            </button>
                        </div>
                        
                        <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1">
                            {availableMergeTables.length === 0 ? (
                                <p className="text-[10px] text-center text-[#767673] py-8 uppercase font-mono tracking-wider">ไม่มีโต๊ะอื่นที่เปิดออเดอร์อยู่</p>
                            ) : (
                                availableMergeTables.map(t => {
                                    const shortId = getShortBookingId(t.booking);
                                    const itemsSum = (t.booking?.order_items || []).reduce((sum, item) => sum + (parseFloat(item.price_at_time || item.price || 0) * (item.quantity || 1)), 0);
                                    const targetAmt = parseFloat(t.booking?.total_amount || t.booking?.total_price || 0) || itemsSum;
                                    const memberName = t.booking?.profiles?.display_name || t.booking?.pickup_contact_name || t.booking?.customer_name || '';
                                    return (
                                        <button
                                            key={t.id}
                                            onClick={() => handleExecuteMergeBill(t)}
                                            className="w-full bg-white border border-[#D1D1CD] hover:border-[#1A1A1A] p-3 rounded-xl transition-all cursor-pointer flex items-center justify-between font-bold text-xs text-[#1A1A1A] shadow-sm active:scale-99"
                                        >
                                            <div className="flex flex-col items-start gap-0.5 text-left">
                                                <div className="flex items-center gap-1.5">
                                                    <span>โต๊ะ {t.table_name}</span>
                                                    {shortId ? <span className="text-[10px] font-mono text-[var(--color-neutral)]">({shortId})</span> : null}
                                                </div>
                                                {memberName ? (
                                                    <span className="text-[10px] font-normal text-[var(--color-muted)]">
                                                        ลูกค้า: {memberName}
                                                    </span>
                                                ) : null}
                                            </div>
                                            <div className="flex items-center gap-2">
                                                <span className="font-mono text-xs text-[var(--color-ink)]">
                                                    ฿{targetAmt.toLocaleString()}
                                                </span>
                                                <span className="text-[8px] font-mono text-amber-700 uppercase tracking-widest bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                                                    ACTIVE
                                                </span>
                                            </div>
                                        </button>
                                    );
                                })
                            )}
                        </div>
                    </div>
                </div>
            )}

            {showSplitModal && (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4 font-sans select-none">
                    <React.Suspense fallback={
                        <div className="bg-[var(--color-paper-2)] border border-[var(--color-rule)] p-6 rounded-md font-mono text-xs text-[var(--color-ink)] flex items-center gap-2">
                            <span className="animate-pulse">LOADING SPLIT PAYMENT...</span>
                        </div>
                    }>
                        <POSSplitPaymentModal 
                            order={currentOrder}
                            activeBooking={activeBooking}
                            includeTax={splitIncludeTax}
                            netTotalOverride={splitNetTotal}
                            onSendToKitchen={() => handleSaveAndOpenSlip('kitchen')}
                            isSendingToKitchen={isSubmittingOrder}
                            onClose={() => setShowSplitModal(false)}
                            onConfirmSplit={handleExecuteSplitPayment}
                            onPrintSplitQr={handlePrintSplitQr}
                        />
                    </React.Suspense>
                </div>
            )}
            {/* Open Shift / PIN Verification Overlay (Full Screen PIN Pad) */}
            {/* Always require PIN on fresh page load, even if shift exists */}
            {(!activeShift || !isPinVerified) && (
                <div className="fixed inset-0 bg-[var(--color-paper)]/95 z-50 flex items-center justify-center p-4">
                    <div className="bg-[var(--color-paper-2)] border border-[var(--color-rule)] rounded-md p-8 max-w-md w-full shadow-xl flex flex-col gap-6 animate-in fade-in zoom-in-95 duration-200">
                        
                        {!showOpeningFloatModal ? (
                            /* Step 1: Enter PIN Code to Identify Staff */
                            <div className="flex flex-col gap-4">
                                <div className="text-center">
                                    {/* Shop mark on the PIN card: the wordmark itself, no circle frame (same 64px row) */}
                                    <div className="h-16 mx-auto mb-2 flex items-center justify-center">
                                        <img src="/logo-inbaan-wordmark-plum-96.png" alt="ในบ้าน In the haus" width="88" height="48" className="h-12 w-auto object-contain" />
                                    </div>
                                    <h2 className="text-lg font-bold font-sans tracking-tight text-[var(--color-ink)]">ระบบลงชื่อเข้าเวร POS</h2>
                                    <p className="text-[10px] text-[var(--color-muted)] font-mono mt-0.5 uppercase tracking-wider">ENTER PIN TO LOGIN</p>
                                </div>

                                {/* Network Status & Offline Notice Card */}
                                {!isOnline() ? (
                                    <div className="border border-[var(--color-rule)] bg-[var(--color-paper-2)] p-2.5 rounded-xs flex flex-col gap-1 text-left select-none">
                                        <div className="flex items-center justify-between">
                                            <span className="text-[9px] font-mono font-bold uppercase tracking-wider text-[var(--color-accent)] flex items-center gap-1.5">
                                                <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-accent)] animate-pulse"></span>
                                                โหมดออฟไลน์ (OFFLINE MODE)
                                            </span>
                                            <span className="text-[8px] font-mono uppercase bg-[var(--color-paper)] border border-[var(--color-rule)] px-1.5 py-0.5 text-[var(--color-muted)]">
                                                OFFLINE PIN READY
                                            </span>
                                        </div>
                                        <p className="text-[10px] font-mono text-[var(--color-neutral)] leading-tight">
                                            {getOfflineStaffCount() > 0 
                                                ? `ไม่มีสัญญาณอินเทอร์เน็ต สามารถใช้ PIN พนักงานที่เคยลงชื่อเข้าใช้บนเครื่องนี้ได้ตามปกติ (${getOfflineStaffCount()} คน)`
                                                : 'ไม่มีสัญญาณอินเทอร์เน็ต (กรุณาต่อเน็ตครั้งแรกเพื่อบันทึกรหัส PIN ลงเครื่อง)'}
                                        </p>
                                    </div>
                                ) : (
                                    <div className="border border-[var(--color-rule)] bg-[var(--color-paper)] px-2.5 py-1.5 rounded-xs flex items-center justify-between select-none">
                                        <span className="text-[9px] font-mono font-bold uppercase tracking-wider text-[var(--color-accent-2)] flex items-center gap-1.5">
                                            <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-accent-2)]"></span>
                                            ONLINE • เซิร์ฟเวอร์พร้อมใช้งาน
                                        </span>
                                        <span className="text-[8px] font-mono uppercase text-[var(--color-muted)]">
                                            CLOUD SYNC ACTIVE
                                        </span>
                                    </div>
                                )}

                                <POSPinPad 
                                    onComplete={async (enteredPin, onError) => {
                                        let staff = null;
                                        let isOfflineAuth = false;

                                        if (isOnline()) {
                                            try {
                                                const { data: verifiedStaff, error } = await supabase.rpc('verify_staff_pin_login', { p_pin: enteredPin });
                                                if (!error && verifiedStaff && verifiedStaff.length > 0) {
                                                    staff = verifiedStaff[0];
                                                    // Proactively cache credential for offline use!
                                                    await saveOfflineStaffCredential(staff, enteredPin);
                                                } else if (error) {
                                                    console.warn("RPC verify error, attempting offline fallback:", error);
                                                    const offlineRes = await verifyPinOffline(enteredPin);
                                                    if (offlineRes.success) {
                                                        staff = offlineRes.staff;
                                                        isOfflineAuth = true;
                                                    }
                                                }
                                            } catch (e) {
                                                console.warn("RPC verify network exception, checking offline credentials:", e);
                                                const offlineRes = await verifyPinOffline(enteredPin);
                                                if (offlineRes.success) {
                                                    staff = offlineRes.staff;
                                                    isOfflineAuth = true;
                                                }
                                            }
                                        } else {
                                            // Explicitly offline
                                            const offlineRes = await verifyPinOffline(enteredPin);
                                            if (offlineRes.success) {
                                                staff = offlineRes.staff;
                                                isOfflineAuth = true;
                                            } else {
                                                toast.error(offlineRes.message || 'รหัส PIN ไม่ถูกต้อง (โหมดออฟไลน์)');
                                                onError();
                                                return;
                                            }
                                        }

                                        if (staff) {
                                            if (isOfflineAuth) {
                                                toast.success(`[OFFLINE] เข้าสู่ระบบโหมดออฟไลน์: ${staff.display_name}`, {
                                                    description: 'ข้อมูลบิลและการสั่งซื้อจะถูกบันทึกในเครื่อง และนำส่งคลาวด์อัตโนมัติเมื่อมีสัญญาณ'
                                                });
                                            } else {
                                                toast.success(`เข้าสู่ระบบสำเร็จ: ${staff.display_name}`);
                                            }
                                            await handlePinLogin(staff);
                                        } else {
                                            toast.error('รหัส PIN ไม่ถูกต้อง กรุณาลองใหม่อีกครั้ง');
                                            onError();
                                        }
                                    }}
                                />
                            </div>
                        ) : (
                            /* Step 3: Enter Cash Float to Open Shift */
                            <div className="flex flex-col gap-5">
                                <div className="text-center border-b border-[var(--color-rule)] pb-4">
                                    <div className="w-10 h-10 bg-[var(--color-accent-2)]/10 text-[var(--color-accent-2)] rounded-full flex items-center justify-center mx-auto mb-2 border border-[var(--color-accent-2)]/20 shadow-xs">
                                        <Key size={20} />
                                    </div>
                                    <h2 className="text-base font-bold font-sans text-[var(--color-ink)]">ยืนยันรหัสถูกต้องเรียบร้อย</h2>
                                    <p className="text-[10px] text-[var(--color-muted)] font-mono leading-none mt-1 uppercase">Enter Cash Float for: {selectedStaffForLogin.display_name}</p>
                                </div>

                                <form 
                                    onSubmit={(e) => {
                                        e.preventDefault();
                                        const newShift = startShift(selectedStaffForLogin.display_name, openShiftForm.openingFloat);
                                        if (newShift) setActiveShift(newShift);
                                        toast.success(`เปิดรอบการขายสำเร็จ: พนักงาน ${selectedStaffForLogin.display_name}`);
                                        setSelectedStaffForLogin(null);
                                        setPinInput('');
                                        setShowOpeningFloatModal(false);
                                        setIsPinVerified(true);
                                    }} 
                                    className="flex flex-col gap-4"
                                >
                                    <div>
                                        <label className="block text-[10px] font-mono font-bold tracking-widest text-[var(--color-muted)] uppercase mb-1.5">
                                            ระบุเงินทอนเริ่มต้นในลิ้นชัก (Opening Float)
                                        </label>
                                        <div className="relative">
                                            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-sm font-mono text-[var(--color-muted)] font-bold">฿</span>
                                            <input
                                                type="number"
                                                required
                                                min="0"
                                                step="any"
                                                value={openShiftForm.openingFloat}
                                                onChange={(e) => setOpenShiftForm(prev => ({ ...prev, openingFloat: e.target.value }))}
                                                className="w-full bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-md pl-9 pr-4 py-3 text-base font-mono font-bold focus:outline-none focus:border-[var(--color-accent)] focus:ring-2 focus:ring-[var(--color-accent)]/15 transition-all text-[var(--color-ink)] shadow-xs"
                                            />
                                        </div>
                                    </div>

                                    <div className="flex gap-2 mt-2">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setShowOpeningFloatModal(false);
                                                setPinInput('');
                                            }}
                                            className="flex-1 min-h-[40px] bg-[var(--color-paper)] border border-[var(--color-rule)] hover:bg-[var(--color-paper-2)] text-[var(--color-ink)] py-2.5 px-4 rounded-md font-bold text-xs uppercase transition-all cursor-pointer shadow-xs active:scale-98 touch-manipulation"
                                        >
                                            ย้อนหลัง (Back)
                                        </button>
                                        <button
                                            type="submit"
                                            className="flex-1 min-h-[40px] bg-[var(--color-accent)] hover:opacity-90 text-[var(--color-paper)] py-2.5 px-4 rounded-md font-bold text-xs uppercase tracking-wide shadow-xs active:scale-98 transition-all flex items-center justify-center gap-1.5 cursor-pointer touch-manipulation"
                                        >
                                            <LogIn size={14} />
                                            <span>เปิดรอบขาย (Start)</span>
                                        </button>
                                    </div>
                                </form>
                            </div>
                        )}
                        
                    </div>
                </div>
            )}

            {/* Close Shift Modal */}
            {showCloseShiftModal && activeShift && (() => {
                const currentShift = getCurrentShift() || activeShift;
                const summary = getShiftSummary();
                const adjustments = currentShift.adjustments || [];
                return (
                    <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
                        <div className="bg-[#F5F5F2] border border-[#D1D1CD] rounded-2xl p-6 max-w-lg w-full shadow-2xl flex flex-col gap-4 animate-in fade-in zoom-in-95 duration-200 max-h-[90vh] overflow-y-auto">
                            <div className="flex items-center justify-between border-b border-[#D1D1CD] pb-3 shrink-0">
                                <div>
                                    <h3 className="text-base font-bold font-sans text-[#1A1A1A]">ปิดรอบการทำงานและตรวจสอบเงินสด</h3>
                                    <p className="text-[10px] text-[#767673] font-mono mt-0.5 uppercase">Shift Closure & Cash Reconciliation</p>
                                </div>
                                <button
                                    onClick={() => setShowCloseShiftModal(false)}
                                    className="text-[#767673] hover:text-[#1A1A1A] text-xl font-bold font-mono p-1"
                                >
                                    ×
                                </button>
                            </div>

                            {/* Shift Information and Stats */}
                            <div className="grid grid-cols-2 gap-3 text-xs bg-white border border-[#D1D1CD] rounded-xl p-4 shadow-sm shrink-0">
                                <div>
                                    <span className="text-[#767673] font-mono font-bold uppercase text-[9px] block">Cashier Staff</span>
                                    <span className="font-bold text-[#1A1A1A]">{currentShift.staffName}</span>
                                </div>
                                <div>
                                    <span className="text-[#767673] font-mono font-bold uppercase text-[9px] block">Opened Date & Time</span>
                                    <span className="font-mono font-bold text-[#1A1A1A]">
                                        {new Date(currentShift.openedAt).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' })} · {new Date(currentShift.openedAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })} น.
                                    </span>
                                </div>
                                <div className="col-span-2 border-t border-[#D1D1CD]/50 pt-2.5 grid grid-cols-2 gap-y-2 gap-x-4">
                                    <div className="flex justify-between">
                                        <span className="text-[#767673] font-mono font-bold uppercase text-[8px]">Opening Float:</span>
                                        <span className="font-mono font-bold">฿{Number(currentShift.openingFloat || 0).toLocaleString(undefined, { minimumFractionDigits: ((currentShift.openingFloat || 0) % 1 !== 0) ? 2 : 0, maximumFractionDigits: 2 })}.-</span>
                                    </div>
                                    <div className="flex justify-between">
                                        <span className="text-[#767673] font-mono font-bold uppercase text-[8px]">Cash Sales:</span>
                                        <span className="font-mono font-bold text-emerald-600">฿{Number(summary.cashSales || 0).toLocaleString(undefined, { minimumFractionDigits: ((summary.cashSales || 0) % 1 !== 0) ? 2 : 0, maximumFractionDigits: 2 })}.-</span>
                                    </div>
                                    <div className="flex justify-between">
                                        <span className="text-[#767673] font-mono font-bold uppercase text-[8px]">QR Sales:</span>
                                        <span className="font-mono font-bold text-blue-600">฿{Number(summary.qrSales || 0).toLocaleString(undefined, { minimumFractionDigits: ((summary.qrSales || 0) % 1 !== 0) ? 2 : 0, maximumFractionDigits: 2 })}.-</span>
                                    </div>
                                    <div className="flex justify-between">
                                        <span className="text-[#767673] font-mono font-bold uppercase text-[8px]">Credit Card:</span>
                                        <span className="font-mono font-bold text-amber-600">฿{Number(summary.creditSales || 0).toLocaleString(undefined, { minimumFractionDigits: ((summary.creditSales || 0) % 1 !== 0) ? 2 : 0, maximumFractionDigits: 2 })}.-</span>
                                    </div>
                                    <div className="flex justify-between border-t border-[#D1D1CD]/30 pt-1">
                                        <span className="text-[#767673] font-mono font-bold uppercase text-[8px]">Petty Cash In/Out:</span>
                                        <span className={`font-mono font-bold ${summary.totalIn - summary.totalOut >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                                            {summary.totalIn - summary.totalOut >= 0 ? '+' : '-'}฿{Number(Math.abs(summary.totalIn - summary.totalOut)).toLocaleString(undefined, { minimumFractionDigits: (Math.abs(summary.totalIn - summary.totalOut) % 1 !== 0) ? 2 : 0, maximumFractionDigits: 2 })}.-
                                        </span>
                                    </div>
                                    <div className="flex justify-between border-t border-[#D1D1CD]/30 pt-1">
                                        <span className="text-[#767673] font-mono font-bold uppercase text-[8px]">Total Shift Sales:</span>
                                        <span className="font-mono font-black text-[#1A1A1A]">฿{Number(summary.totalSales || 0).toLocaleString(undefined, { minimumFractionDigits: ((summary.totalSales || 0) % 1 !== 0) ? 2 : 0, maximumFractionDigits: 2 })}.-</span>
                                    </div>
                                </div>
                            </div>

                            {/* Petty Cash Adjustments Ledger (เบิกจ่ายเงินสด) */}
                            <div className="flex flex-col gap-1.5">
                                <span className="text-[10px] font-mono font-bold tracking-widest text-[#767673] uppercase px-1">ประวัติรายการเบิกจ่ายกะนี้ ({adjustments.length})</span>
                                <div className="border border-[#D1D1CD] rounded-xl bg-white p-2.5 max-h-[110px] overflow-y-auto flex flex-col gap-1 text-[10px] shadow-inner">
                                    {adjustments.length === 0 ? (
                                        <div className="text-center text-[#767673] py-4 italic">ไม่มีรายการเงินเข้า-ออกระหว่างวัน</div>
                                    ) : (
                                        adjustments.map(adj => (
                                            <div key={adj.id} className="flex justify-between items-center py-1 border-b border-[#D1D1CD]/30 last:border-b-0">
                                                <div className="flex items-center gap-1.5">
                                                    <span className={`w-1.5 h-1.5 rounded-full ${adj.type === 'in' ? 'bg-emerald-500' : 'bg-red-500'}`} />
                                                    <span className="text-[#1A1A1A] font-bold">{adj.note}</span>
                                                    <span className="text-[#767673] font-mono text-[8px]">
                                                        ({new Date(adj.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})
                                                    </span>
                                                </div>
                                                <span className={`font-mono font-bold ${adj.type === 'in' ? 'text-emerald-600' : 'text-red-500'}`}>
                                                    {adj.type === 'in' ? '+' : '-'}฿{Number(adj.amount || 0).toLocaleString(undefined, { minimumFractionDigits: (adj.amount % 1 !== 0) ? 2 : 0, maximumFractionDigits: 2 })}.-
                                                </span>
                                            </div>
                                        ))
                                    )}
                                </div>
                            </div>

                            {/* Open Tables Intelligent Guard & Mode Selection (Option 2) */}
                            {openTablesInShift.length > 0 ? (
                                <div className="border border-[oklch(80%_0.04_348.33)] bg-[var(--color-paper)] rounded-xl p-3.5 flex flex-col gap-3 shadow-xs">
                                    <div className="flex items-start justify-between gap-2 border-b border-[var(--color-rule)] pb-2.5">
                                        <div>
                                            <div className="flex items-center gap-1.5">
                                                <span className="w-2 h-2 rounded-full bg-[var(--color-accent)] animate-pulse" />
                                                <span className="font-mono text-[10px] font-bold uppercase text-[var(--color-accent)] tracking-wider">
                                                    ตรวจพบโต๊ะยังไม่เช็คบิล ({openTablesInShift.length} โต๊ะ)
                                                </span>
                                            </div>
                                            <p className="text-xs font-bold text-[var(--color-ink)] mt-0.5">
                                                ยอดรวมค้างชำระประเมิน ฿{openTablesInShift.reduce((sum, b) => sum + (parseFloat(b.total_amount) || 0), 0).toLocaleString()}.-
                                            </p>
                                        </div>
                                        <span className="text-[9px] font-mono font-bold text-[var(--color-neutral)] uppercase bg-white border border-[var(--color-rule)] px-2 py-0.5 rounded">
                                            สถานะหน้าร้าน
                                        </span>
                                    </div>

                                    {/* List of open tables */}
                                    <div className="flex flex-wrap gap-1.5 max-h-[80px] overflow-y-auto">
                                        {openTablesInShift.map(b => {
                                            const tableName = b.tables_layout?.table_name ? `โต๊ะ ${b.tables_layout.table_name}` : (b.pickup_contact_name || b.customer_name || `โต๊ะ ${b.table_id || 'Walk-in'}`);
                                            const amt = parseFloat(b.total_amount) || 0;
                                            return (
                                                <span key={b.id} className="inline-flex items-center gap-1 bg-white border border-[var(--color-rule)] px-2 py-1 rounded text-[10px] font-mono text-[var(--color-ink)] shadow-2xs">
                                                    <span className="font-bold">{tableName}</span>
                                                    <span className="text-[var(--color-neutral)]">· ฿{amt.toLocaleString()}</span>
                                                </span>
                                            );
                                        })}
                                    </div>

                                    {/* Mode Selector Cards */}
                                    <div className="flex flex-col gap-2 pt-1">
                                        <span className="text-[9px] font-mono font-bold tracking-widest text-[var(--color-neutral)] uppercase">
                                            เลือกลักษณะการปิดกะในครั้งนี้:
                                        </span>

                                        {/* Mode 1: Handover */}
                                        <div 
                                            onClick={() => setCloseShiftMode('handover')}
                                            className={`p-3 rounded-xl border text-xs cursor-pointer transition-all flex items-start gap-2.5 ${
                                                closeShiftMode === 'handover' 
                                                ? 'border-[var(--color-accent)] bg-white ring-1 ring-[var(--color-accent)] shadow-xs' 
                                                : 'border-[var(--color-rule)] bg-white/60 hover:bg-white text-[var(--color-muted)]'
                                            }`}
                                        >
                                            <div className={`mt-0.5 w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                                                closeShiftMode === 'handover' ? 'border-[var(--color-accent)] bg-[var(--color-accent)]' : 'border-[var(--color-rule)]'
                                            }`}>
                                                {closeShiftMode === 'handover' && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
                                            </div>
                                            <div className="flex-1">
                                                <div className="flex items-center justify-between">
                                                    <span className={`font-bold ${closeShiftMode === 'handover' ? 'text-[var(--color-ink)]' : 'text-[var(--color-neutral)]'}`}>
                                                        ส่งมอบกะ (เปลี่ยนคนทำงาน)
                                                    </span>
                                                    <span className="text-[8px] font-mono font-bold uppercase bg-[oklch(92%_0.02_140)] text-[oklch(40%_0.08_140)] px-1.5 py-0.5 rounded">
                                                        แนะนำระหว่างวัน
                                                    </span>
                                                </div>
                                                <p className="text-[10px] text-[var(--color-neutral)] mt-0.5 leading-snug">
                                                    คงโต๊ะและออเดอร์ทั้งหมดไว้บนหน้าจอ กะถัดไปมารับช่วงต่อได้ทันที (ยอดที่ยังไม่ชำระจะไม่ถูกบันทึกในกะนี้)
                                                </p>
                                            </div>
                                        </div>

                                        {/* Mode 2: End of Day */}
                                        <div 
                                            onClick={() => setCloseShiftMode('end_of_day')}
                                            className={`p-3 rounded-xl border text-xs cursor-pointer transition-all flex items-start gap-2.5 ${
                                                closeShiftMode === 'end_of_day' 
                                                ? 'border-[var(--color-ink)] bg-white ring-1 ring-[var(--color-ink)] shadow-xs' 
                                                : 'border-[var(--color-rule)] bg-white/60 hover:bg-white text-[var(--color-muted)]'
                                            }`}
                                        >
                                            <div className={`mt-0.5 w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                                                closeShiftMode === 'end_of_day' ? 'border-[var(--color-ink)] bg-[var(--color-ink)]' : 'border-[var(--color-rule)]'
                                            }`}>
                                                {closeShiftMode === 'end_of_day' && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
                                            </div>
                                            <div className="flex-1">
                                                <div className="flex items-center justify-between">
                                                    <span className={`font-bold ${closeShiftMode === 'end_of_day' ? 'text-[var(--color-ink)]' : 'text-[var(--color-neutral)]'}`}>
                                                        เลิกงาน / ปิดร้านสิ้นวัน
                                                    </span>
                                                    <span className="text-[8px] font-mono font-bold uppercase bg-[var(--color-paper-3)] text-[var(--color-ink)] px-1.5 py-0.5 rounded">
                                                        ปิดรอบร้าน
                                                    </span>
                                                </div>
                                                <p className="text-[10px] text-[var(--color-neutral)] mt-0.5 leading-snug">
                                                    สำหรับสิ้นสุดวันทำงาน ต้องไม่มีโต๊ะค้างหน้าร้าน กรุณาเช็คบิลหรือเคลียร์โต๊ะก่อนปิดรอบ
                                                </p>

                                                {/* Guidance button when End of Day is selected with open tables */}
                                                {closeShiftMode === 'end_of_day' && (
                                                    <div className="mt-2.5 pt-2 border-t border-[var(--color-rule)] flex flex-col gap-2">
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setShowCloseShiftModal(false);
                                                                handleBackToTables();
                                                                toast.info('เปิดผังโต๊ะหน้าร้านแล้ว กรุณาเช็คบิลหรือจัดการโต๊ะที่ค้าง');
                                                            }}
                                                            className="w-full bg-[var(--color-ink)] hover:opacity-90 text-[var(--color-paper)] py-2 px-3 rounded-lg font-bold text-[11px] font-sans flex items-center justify-center gap-1.5 cursor-pointer shadow-xs active:scale-98 transition-all"
                                                        >
                                                            <span>กลับไปจัดการโต๊ะหน้าร้าน ({openTablesInShift.length} โต๊ะ)</span>
                                                        </button>

                                                        {/* Secondary force void option for emergency/abandoned test tables */}
                                                        {!showForceVoidConfirm ? (
                                                            <button
                                                                type="button"
                                                                onClick={() => setShowForceVoidConfirm(true)}
                                                                className="text-[9px] font-mono text-[var(--color-neutral)] hover:text-red-600 underline text-center cursor-pointer py-0.5"
                                                            >
                                                                กรณีลูกค้ากลับหมดแล้ว / โต๊ะทดสอบ: บังคับยกเลิกโต๊ะค้าง (Void All)
                                                            </button>
                                                        ) : (
                                                            <div className="bg-red-50 border border-red-200 rounded-lg p-2.5 flex flex-col gap-1.5">
                                                                <span className="text-[10px] font-bold text-red-800">
                                                                    ยืนยันยกเลิกบิล (Void) โต๊ะที่ค้างอยู่ทั้ง {openTablesInShift.length} โต๊ะ ใช่หรือไม่?
                                                                </span>
                                                                <span className="text-[9px] text-red-600">
                                                                    *ระบบจะบันทึกสถานะเป็นยกเลิก (Void) และลง Audit log โดยไม่สร้างยอดขายเท็จ
                                                                </span>
                                                                <div className="flex gap-2 mt-1">
                                                                    <button
                                                                        type="button"
                                                                        disabled={isForceVoiding}
                                                                        onClick={handleForceVoidRemainingTables}
                                                                        className="flex-1 bg-red-600 hover:bg-red-700 text-white font-bold text-[10px] py-1.5 rounded cursor-pointer disabled:opacity-50"
                                                                    >
                                                                        {isForceVoiding ? 'กำลังยกเลิก...' : 'ยืนยันยกเลิกทั้งหมด'}
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setShowForceVoidConfirm(false)}
                                                                        className="px-2 bg-white border border-gray-300 text-gray-700 text-[10px] rounded hover:bg-gray-100 cursor-pointer"
                                                                    >
                                                                        ยกเลิก
                                                                    </button>
                                                                </div>
                                                            </div>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                /* Clean Floor Indicator */
                                <div className="bg-[oklch(96%_0.015_140)] border border-[oklch(85%_0.04_140)] rounded-xl p-3 flex items-center justify-between text-xs text-[oklch(35%_0.08_140)] shadow-xs">
                                    <div className="flex items-center gap-2">
                                        <span className="w-2 h-2 rounded-full bg-[oklch(50%_0.14_140)]" />
                                        <span className="font-bold">หน้าร้านเรียบร้อย: ไม่มีโต๊ะที่ยังไม่เช็คบิลค้างอยู่</span>
                                    </div>
                                    <span className="text-[9px] font-mono font-bold uppercase bg-white/80 border border-[oklch(85%_0.04_140)] px-2 py-0.5 rounded">
                                        0 โต๊ะค้าง
                                    </span>
                                </div>
                            )}

                            {/* Expected Cash reconciliation */}
                            <div className="bg-[#FFF9E6] border border-[#E5A900] rounded-xl p-4 flex justify-between items-center shadow-sm shrink-0">
                                <div>
                                    <span className="text-[#805E00] font-mono font-bold uppercase text-[9px] block">Expected Cash in Drawer</span>
                                    <span className="text-[10px] text-amber-800/80 leading-none">เงินสดตั้งต้น + ยอดขายเงินสด + เข้า - ออก</span>
                                </div>
                                <span className="font-mono font-black text-[#1A1A1A] text-lg">
                                    ฿{Number(summary.expectedCash || 0).toLocaleString(undefined, { minimumFractionDigits: ((summary.expectedCash || 0) % 1 !== 0) ? 2 : 0, maximumFractionDigits: 2 })}.-
                                </span>
                            </div>

                            {stockClosing && !stockClosing.counted && closeShiftMode === 'end_of_day' && (
                                <div className="shrink-0 border border-[var(--color-rule)] bg-[var(--color-paper-2)] px-3 py-2.5 rounded-lg" role="note">
                                    <p className="text-[12px] font-bold leading-5 text-[var(--color-ink)]">ยังไม่ได้นับสต๊อกปิดร้านวันนี้</p>
                                    <p className="text-[11px] leading-5 text-[var(--color-neutral)]">
                                        ปิดกะได้ตามปกติ แต่ควรนับปิดร้านที่หน้าคลัง → นับสต๊อก → ปิดร้าน ก่อนกลับ ไม่อย่างนั้นวันนี้จะไม่มีผลต่างให้ตรวจ
                                    </p>
                                </div>
                            )}

                            {/* Input for Actual cash */}
                            <form onSubmit={handleCloseShiftSubmit} className="flex flex-col gap-4 shrink-0">
                                <div>
                                    <label className="block text-[10px] font-mono font-bold tracking-widest text-[#767673] uppercase mb-1.5">
                                        เงินสดที่ตรวจนับได้จริง (Actual Cash in Drawer)
                                    </label>
                                    <div className="relative">
                                        <span className="absolute left-4 top-1/2 -translate-y-1/2 text-sm font-mono text-[#767673] font-bold">฿</span>
                                        <input
                                            type="number"
                                            required
                                            min="0"
                                            step="any"
                                            placeholder="กรอกเงินสดทั้งหมดที่นับได้ในลิ้นชัก"
                                            value={closeShiftForm.actualCash}
                                            onChange={(e) => setCloseShiftForm(prev => ({ ...prev, actualCash: e.target.value }))}
                                            className="w-full bg-white border border-[#D1D1CD] rounded-xl pl-9 pr-4 py-3 text-base font-mono font-bold focus:outline-none focus:border-[#ff0000] focus:ring-2 focus:ring-[#ff0000]/15 transition-all text-[#1A1A1A] shadow-inner"
                                        />
                                    </div>
                                </div>

                                {/* Live Difference calculation display */}
                                {closeShiftForm.actualCash !== '' && (() => {
                                    const diff = (parseFloat(closeShiftForm.actualCash) || 0) - summary.expectedCash;
                                    return (
                                        <div className={`p-3 rounded-xl border text-xs font-mono font-bold flex justify-between items-center shadow-inner ${
                                            diff === 0 
                                            ? 'bg-emerald-50 border-emerald-200 text-emerald-700' 
                                            : diff > 0 
                                            ? 'bg-blue-50 border-blue-200 text-blue-700' 
                                            : 'bg-red-50 border-red-200 text-red-700'
                                        }`}>
                                            <span>ยอดขาดเกิน (Difference):</span>
                                            <span>
                                                {diff === 0 ? '฿0.- (ยอดเงินสดตรงกะพอดี)' : diff > 0 ? `+฿${diff.toLocaleString()}.- (ยอดเงินเกิน)` : `-฿${Math.abs(diff).toLocaleString()}.- (ยอดเงินขาด)`}
                                            </span>
                                        </div>
                                    );
                                })()}

                                {/* Action Buttons */}
                                <div className="flex gap-2.5 mt-2">
                                    <button
                                        type="button"
                                        onClick={() => setShowCloseShiftModal(false)}
                                        className="flex-1 bg-white border border-[#D1D1CD] hover:bg-[#ECECE9] text-[#1A1A1A] py-3.5 rounded-xl font-bold text-xs tracking-wider uppercase transition-all cursor-pointer shadow-sm active:scale-98"
                                    >
                                        ยกเลิก (Cancel)
                                    </button>
                                    <button
                                        type="submit"
                                        disabled={closeShiftMode === 'end_of_day' && openTablesInShift.length > 0}
                                        className={`flex-1 py-3.5 rounded-xl font-bold text-xs tracking-wider uppercase transition-all shadow-md flex items-center justify-center gap-1.5 active:scale-98 ${
                                            closeShiftMode === 'end_of_day' && openTablesInShift.length > 0
                                            ? 'bg-gray-300 text-gray-500 cursor-not-allowed'
                                            : closeShiftMode === 'handover' && openTablesInShift.length > 0
                                            ? 'bg-[var(--color-ink)] hover:opacity-90 text-[var(--color-paper)] cursor-pointer'
                                            : 'bg-[var(--color-accent)] hover:opacity-90 text-white cursor-pointer'
                                        }`}
                                    >
                                        <Printer size={12} />
                                        <span>
                                            {closeShiftMode === 'end_of_day' && openTablesInShift.length > 0
                                                ? 'กรุณาเคลียร์โต๊ะก่อนปิดร้าน'
                                                : closeShiftMode === 'handover' && openTablesInShift.length > 0
                                                ? `ปิดกะและส่งมอบ (${openTablesInShift.length} โต๊ะคงอยู่)`
                                                : 'ปิดรอบสิ้นวันและพิมพ์สรุปยอด'}
                                        </span>
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                );
            })()}

            {/* Petty Cash Adjustment Modal (เบิกจ่ายระหว่างวัน เข้า-ออก) */}
            {showCashAdjustmentModal && activeShift && (
                <div className="fixed inset-0 bg-[var(--color-ink)]/60 z-50 flex items-center justify-center p-4">
                    <div className="bg-[var(--color-paper-2)] border border-[var(--color-rule)] rounded-md p-6 max-w-md w-full shadow-2xl flex flex-col gap-5 animate-in fade-in zoom-in-95 duration-200">
                        <div className="flex items-center justify-between border-b border-[var(--color-rule)] pb-3">
                            <div>
                                <h3 className="text-base font-bold font-sans text-[var(--color-ink)]">บันทึกรายการเบิกจ่ายเงินสด</h3>
                                <p className="text-[10px] text-[var(--color-muted)] font-mono mt-0.5 uppercase">Petty Cash Deposit / Withdrawal</p>
                            </div>
                            <button
                                onClick={() => {
                                    setShowCashAdjustmentModal(false);
                                    setCashAdjustmentForm({ amount: '', note: '', type: 'out' });
                                }}
                                className="text-[var(--color-muted)] hover:text-[var(--color-ink)] text-xl font-bold font-mono p-1"
                            >
                                ×
                            </button>
                        </div>

                        <form onSubmit={handleCashAdjustmentSubmit} className="flex flex-col gap-4">
                            {/* Adjustment Type Selection */}
                            <div>
                                <label className="block text-[10px] font-mono font-bold tracking-widest text-[var(--color-muted)] uppercase mb-1.5">
                                    ประเภทรายการ (Transaction Type)
                                </label>
                                <div className="flex gap-2">
                                    <button
                                        type="button"
                                        onClick={() => setCashAdjustmentForm(prev => ({ ...prev, type: 'out' }))}
                                        className={`flex-1 min-h-[40px] py-2.5 px-4 rounded-md font-bold text-xs uppercase tracking-wide border transition-all cursor-pointer flex items-center justify-center gap-1.5 touch-manipulation ${
                                            cashAdjustmentForm.type === 'out'
                                            ? 'bg-[var(--color-accent)]/10 border-[var(--color-accent)]/30 text-[var(--color-accent)] shadow-xs'
                                            : 'bg-[var(--color-paper)] border-[var(--color-rule)] hover:bg-[var(--color-paper-2)] text-[var(--color-muted)]'
                                        }`}
                                    >
                                        <Minus size={12} />
                                        <span>เบิกจ่ายเงินสด / เงินออก (Payout)</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setCashAdjustmentForm(prev => ({ ...prev, type: 'in' }))}
                                        className={`flex-1 min-h-[40px] py-2.5 px-4 rounded-md font-bold text-xs uppercase tracking-wide border transition-all cursor-pointer flex items-center justify-center gap-1.5 touch-manipulation ${
                                            cashAdjustmentForm.type === 'in'
                                            ? 'bg-[var(--color-accent-2)]/10 border-[var(--color-accent-2)]/30 text-[var(--color-accent-2)] shadow-xs'
                                            : 'bg-[var(--color-paper)] border-[var(--color-rule)] hover:bg-[var(--color-paper-2)] text-[var(--color-muted)]'
                                        }`}
                                    >
                                        <Plus size={12} />
                                        <span>นำฝากเงินสด / เงินเข้า (Deposit)</span>
                                    </button>
                                </div>
                            </div>

                            {/* Amount Input */}
                            <div>
                                <label className="block text-[10px] font-mono font-bold tracking-widest text-[var(--color-muted)] uppercase mb-1.5">
                                    จำนวนเงินสด (Cash Amount)
                                </label>
                                <div className="relative">
                                    <span className="absolute left-4 top-1/2 -translate-y-1/2 text-sm font-mono text-[var(--color-muted)] font-bold">฿</span>
                                    <input
                                        type="number"
                                        required
                                        min="0"
                                        step="any"
                                        placeholder="0.00"
                                        value={cashAdjustmentForm.amount}
                                        onChange={(e) => setCashAdjustmentForm(prev => ({ ...prev, amount: e.target.value }))}
                                        className="w-full bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-md pl-9 pr-4 py-3 text-base font-mono font-bold focus:outline-none focus:border-[var(--color-accent)] focus:ring-2 focus:ring-[var(--color-accent)]/15 transition-all text-[var(--color-ink)] shadow-xs"
                                    />
                                </div>
                            </div>

                            {/* Notes Input */}
                            <div>
                                <label className="block text-[10px] font-mono font-bold tracking-widest text-[var(--color-muted)] uppercase mb-1.5">
                                    รายละเอียด / เหตุผล (Details & Reason)
                                </label>
                                <input
                                    type="text"
                                    required
                                    placeholder="เช่น ซื้อน้ำแข็ง, ทอนเงินเพิ่ม, จ่ายผู้ผลิต"
                                    value={cashAdjustmentForm.note}
                                    onChange={(e) => setCashAdjustmentForm(prev => ({ ...prev, note: e.target.value }))}
                                    className="w-full bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-md px-4 py-3 text-sm focus:outline-none focus:border-[var(--color-accent)] focus:ring-2 focus:ring-[var(--color-accent)]/15 transition-all text-[var(--color-ink)] font-bold shadow-xs"
                                />
                            </div>

                            {/* Form Submit */}
                            <div className="flex gap-2.5 mt-2">
                                <button
                                    type="button"
                                    onClick={() => {
                                        setShowCashAdjustmentModal(false);
                                        setCashAdjustmentForm({ amount: '', note: '', type: 'out' });
                                    }}
                                    className="flex-1 min-h-[40px] bg-[var(--color-paper)] border border-[var(--color-rule)] hover:bg-[var(--color-paper-2)] text-[var(--color-ink)] py-2.5 rounded-md font-bold text-xs tracking-wider uppercase transition-all cursor-pointer shadow-xs active:scale-98 touch-manipulation"
                                >
                                    ยกเลิก
                                </button>
                                <button
                                    type="submit"
                                    className="flex-1 min-h-[40px] bg-[var(--color-accent)] hover:opacity-90 text-[var(--color-paper)] py-2.5 rounded-md font-bold text-xs tracking-wider uppercase transition-all cursor-pointer shadow-xs active:scale-98 touch-manipulation"
                                >
                                    บันทึกรายการ
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Lock Screen Overlay (Full Screen PIN Pad / Staff Grid) */}
            {isLocked && activeShift && (
                <div className="fixed inset-0 bg-[var(--color-paper)]/95 z-50 flex items-center justify-center p-4">
                    <div className="bg-[var(--color-paper-2)] border border-[var(--color-rule)] rounded-md p-8 max-w-md w-full shadow-xl flex flex-col gap-6 animate-in fade-in zoom-in-95 duration-200">
                        
                        {/* Enter PIN Code to Unlock */}
                        <div className="flex flex-col gap-4">
                            <div className="text-center">
                                <div className="w-14 h-14 bg-[var(--color-accent)]/10 text-[var(--color-accent)] rounded-full flex items-center justify-center mx-auto mb-3 border border-[var(--color-accent)]/20 shadow-xs">
                                    <Lock size={28} />
                                </div>
                                <h2 className="text-lg font-bold font-sans tracking-tight text-[var(--color-ink)]">POS หน้าจอถูกล็อค</h2>
                                <p className="text-[10px] text-[var(--color-muted)] font-mono mt-0.5 uppercase tracking-wider">ENTER PIN TO UNLOCK</p>
                            </div>

                            {/* Network & Offline Status Banner */}
                            {!isOnline() ? (
                                <div className="border border-[var(--color-rule)] bg-[var(--color-paper-2)] p-2.5 rounded-xs flex flex-col gap-1 text-left select-none">
                                    <span className="text-[9px] font-mono font-bold uppercase tracking-wider text-[var(--color-accent)] flex items-center gap-1.5">
                                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-accent)] animate-pulse"></span>
                                        ปลดล็อคโหมดออฟไลน์ (OFFLINE UNLOCK)
                                    </span>
                                    <p className="text-[10px] font-mono text-[var(--color-neutral)] leading-tight">
                                        ไม่มีสัญญาณอินเทอร์เน็ต สามารถใช้ PIN พนักงานที่เคยลงชื่อเข้าใช้เพื่อปลดล็อคได้ทันที
                                    </p>
                                </div>
                            ) : (
                                <div className="border border-[var(--color-rule)] bg-[var(--color-paper)] px-2.5 py-1.5 rounded-xs flex items-center justify-between select-none">
                                    <span className="text-[9px] font-mono font-bold uppercase tracking-wider text-[var(--color-accent-2)] flex items-center gap-1.5">
                                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-accent-2)]"></span>
                                        ONLINE READY
                                    </span>
                                </div>
                            )}

                            <POSPinPad 
                                onComplete={async (enteredPin, onError) => {
                                    let staff = null;
                                    let isOfflineAuth = false;

                                    if (isOnline()) {
                                        try {
                                            const { data: verifiedStaff, error } = await supabase.rpc('verify_staff_pin_login', { p_pin: enteredPin });
                                            if (!error && verifiedStaff && verifiedStaff.length > 0) {
                                                staff = verifiedStaff[0];
                                                await saveOfflineStaffCredential(staff, enteredPin);
                                            } else if (error) {
                                                console.warn("RPC unlock verify error, attempting offline fallback:", error);
                                                const offlineRes = await verifyPinOffline(enteredPin);
                                                if (offlineRes.success) {
                                                    staff = offlineRes.staff;
                                                    isOfflineAuth = true;
                                                }
                                            }
                                        } catch (e) {
                                            console.warn("RPC unlock network exception, checking offline credentials:", e);
                                            const offlineRes = await verifyPinOffline(enteredPin);
                                            if (offlineRes.success) {
                                                staff = offlineRes.staff;
                                                isOfflineAuth = true;
                                            }
                                        }
                                    } else {
                                        const offlineRes = await verifyPinOffline(enteredPin);
                                        if (offlineRes.success) {
                                            staff = offlineRes.staff;
                                            isOfflineAuth = true;
                                        } else {
                                            toast.error(offlineRes.message || 'รหัส PIN ไม่ถูกต้อง (โหมดออฟไลน์)');
                                            onError();
                                            return;
                                        }
                                    }

                                    if (staff) {
                                        if (activeShift?.staffName !== staff.display_name) {
                                            const updatedShift = {
                                                ...activeShift,
                                                staffName: staff.display_name
                                            };
                                            localStorage.setItem('pos_current_shift', JSON.stringify(updatedShift));
                                            setActiveShift(updatedShift);
                                            syncShiftToCloud(updatedShift);
                                            window.dispatchEvent(new Event('pos-shift-changed'));
                                            toast.success(`เปลี่ยนเป็นพนักงาน: ${staff.display_name} ${isOfflineAuth ? '(ออฟไลน์)' : ''}`);
                                        } else {
                                            toast.success(`ปลดล็อคหน้าจอสำเร็จ ${isOfflineAuth ? '(โหมดออฟไลน์)' : ''}`);
                                        }
                                        unlockScreen();
                                        setIsPinVerified(true);
                                    } else {
                                        toast.error('รหัส PIN ไม่ถูกต้อง กรุณาลองใหม่อีกครั้ง');
                                        onError();
                                    }
                                }}
                            />
                        </div>

                    </div>
                </div>
            )}
        </div>
    );
}


