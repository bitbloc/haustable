import React, { useState, useEffect, useRef, useCallback } from 'react';
import { supabase } from '../lib/supabaseClient';
import { motion } from 'framer-motion';
import { posCache, isOnline, getOfflineQueue, withUnsentChanges } from '../utils/offlineHelper';
import { 
    ReceiptText, 
    Search, 
    Clock, 
    User, 
    ShoppingBag, 
    Utensils, 
    AlertCircle, 
    CreditCard, 
    Send,
    ChevronRight,
    RefreshCw,
    Ban,
    FileText,
    Image as ImageIcon,
    Layers
} from 'lucide-react';
import ViewSlipModal from '../components/shared/ViewSlipModal';
import { getShortBookingId } from '../utils/printerHelper';
import { parseTableTransferInfo, isGhostPickupBooking, isDuplicateGhostBooking } from '../utils/tableTransferHelper';
import { isAdvanceUnseatedReservation } from '../utils/availabilityUtils';

export function getOrderCategoryType(order) {
    if (!order) return 'direct';
    const sourceLower = (order.source || '').toLowerCase();
    const remarkLower = (order.staff_remark || '').toLowerCase();
    const isLineman = remarkLower.includes('lineman') || sourceLower === 'lineman';
    const hasOnlineMarker = sourceLower === 'online' || sourceLower === 'line' || remarkLower.includes('[online') || remarkLower.includes('easyslip') || !!order.payment_slip_url;
    const isExplicitInHouse = !isLineman && !hasOnlineMarker && (
        sourceLower === 'pos' || 
        sourceLower === 'walk_in' || 
        remarkLower.includes('walk-in') || 
        remarkLower.includes('walk in') || 
        remarkLower.includes('ออเดอร์กลับบ้าน') || 
        (order.pickup_contact_name || '').includes('ออเดอร์กลับบ้าน') ||
        (order.customer_note || '').includes('ออเดอร์กลับบ้าน') ||
        order.booking_type === 'walk_in'
    );

    if (isLineman) return 'lineman';
    if (order.table_id) return 'dine_in';
    if (order.booking_type === 'pickup' || order.order_type === 'hausmade_pickup') {
        if (isExplicitInHouse) return 'takeaway';
        return 'online_pickup';
    }
    return isExplicitInHouse ? 'takeaway' : 'direct';
}

export default function POSOpenBillsGrid({ onSelectOrder, onOpenSlip, refreshKey, isActive = true }) {
    const [orders, setOrders] = useState([]);
    const [loading, setLoading] = useState(true);
    const [searchQuery, setSearchQuery] = useState('');
    const [channelFilter, setChannelFilter] = useState('all'); // 'all', 'table', 'takeaway', 'online'
    const [statusMode, setStatusMode] = useState('active'); // 'active', 'stale', 'void', 'all'
    const [unsentOnly, setUnsentOnly] = useState(false);
    const [viewSlipUrl, setViewSlipUrl] = useState(null);

    const fetchOpenBills = async () => {
        if (!isActive) return;
        try {
            setLoading(true);
            if (!isOnline()) {
                const cachedBookings = posCache.getBookings() || [];
                setOrders(cachedBookings);
                setLoading(false);
                return;
            }

            const today = new Date();
            const startOfYesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, 0, 0, 0, 0).toISOString();

            const queueBefore = getOfflineQueue();
            const { data, error } = await supabase
                .from('bookings')
                .select('*, tables_layout(*), profiles(*), order_items(*, menu_items(name, category_id, is_drink_stamp_eligible, menu_categories(name, is_drink_stamp_eligible)))')
                .or(`status.in.(pending,confirmed,seated,ready),and(status.in.(void,cancelled),booking_time.gte.${startOfYesterday})`)
                .order('booking_time', { ascending: false });

            if (error) throw error;

            setOrders(withUnsentChanges(data || [], queueBefore));
        } catch (err) {
            console.error('Failed to fetch open & voided bills:', err);
            try {
                const cachedBookings = posCache.getBookings() || [];
                setOrders(cachedBookings);
            } catch (e) {}
        } finally {
            setLoading(false);
        }
    };

    const fetchDebounceRef = useRef(null);

    const triggerDebouncedFetch = useCallback(() => {
        if (!isActive) return;
        if (fetchDebounceRef.current) clearTimeout(fetchDebounceRef.current);
        fetchDebounceRef.current = setTimeout(() => {
            fetchOpenBills();
        }, 300);
    }, [isActive]);

    useEffect(() => {
        if (!isActive) return;
        fetchOpenBills();

        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible' && isActive) {
                fetchOpenBills();
            }
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        window.addEventListener('online', fetchOpenBills);

        return () => {
            if (fetchDebounceRef.current) clearTimeout(fetchDebounceRef.current);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            window.removeEventListener('online', fetchOpenBills);
        };
    }, [isActive]);

    useEffect(() => {
        if (isActive && refreshKey > 0) {
            fetchOpenBills();
        }
    }, [isActive, refreshKey]);

    // Active & Stale (>48h) bills (filtering out empty 0-item ghost pickup bills, duplicate ghost table sessions, and unseated advance reservations)
    const activeOrders = orders.filter(o => {
        if (o.status === 'completed' || o.status === 'void' || o.status === 'cancelled' || o.status === 'no_show') return false;
        if (isAdvanceUnseatedReservation(o)) return false;
        return !isGhostPickupBooking(o) && !isDuplicateGhostBooking(o, orders);
    });
    
    // Categorize void vs merged
    const mergedOrders = orders.filter(o => parseTableTransferInfo(o).isMergedSource);
    const pureVoidOrders = orders.filter(o => (o.status === 'void' || o.status === 'cancelled') && !parseTableTransferInfo(o).isMergedSource);
    const voidOrders = orders.filter(o => o.status === 'void' || o.status === 'cancelled');

    const staleOrders = activeOrders.filter(o => {
        const startMins = Math.max(0, Math.floor((Date.now() - new Date(o.booking_time).getTime()) / 60000));
        return startMins >= 2880; // >48h (2 days)
    });

    // Calculate metrics
    const totalOpenBills = activeOrders.length;
    const totalUnclearedAmount = activeOrders.reduce((sum, order) => {
        const itemsTotal = (order.order_items || []).reduce((iSum, item) => iSum + ((item.price_at_time || item.price || 0) * (item.quantity || 1)), 0);
        return sum + (order.total_amount || itemsTotal);
    }, 0);

    const totalVoidCount = pureVoidOrders.length;
    const totalVoidAmount = pureVoidOrders.reduce((sum, order) => {
        const itemsTotal = (order.order_items || []).reduce((iSum, item) => iSum + ((item.price_at_time || item.price || 0) * (item.quantity || 1)), 0);
        return sum + (order.total_amount || itemsTotal);
    }, 0);

    const unsentKitchenCount = activeOrders.filter(order => {
        return (order.order_items || []).some(item => 
            item.status === 'pending' || 
            (!item.db_id && typeof item.id === 'string' && item.id.startsWith('local_'))
        );
    }).length;

    const filteredOrders = orders.filter(order => {
        const transfer = parseTableTransferInfo(order);
        const isVoid = order.status === 'void' || order.status === 'cancelled';
        const startMins = Math.max(0, Math.floor((Date.now() - new Date(order.booking_time).getTime()) / 60000));
        const isStale = startMins >= 2880;
        const isGhost = isGhostPickupBooking(order) || isDuplicateGhostBooking(order, orders);

        // Status mode filter
        if (statusMode === 'active' && (isVoid || isGhost || order.status === 'no_show' || isAdvanceUnseatedReservation(order))) return false;
        if (statusMode === 'void' && (!isVoid || transfer.isMergedSource)) return false;
        if (statusMode === 'merged' && !transfer.isMergedSource) return false;
        if (statusMode === 'stale' && (!isStale || isVoid)) return false;

        const catType = getOrderCategoryType(order);

        // Channel filter
        if (channelFilter === 'table' && catType !== 'dine_in') return false;
        if (channelFilter === 'takeaway' && catType !== 'takeaway' && catType !== 'direct') return false;
        if (channelFilter === 'online' && catType !== 'online_pickup' && catType !== 'lineman') return false;
        if (channelFilter === 'pickup' && catType !== 'takeaway' && catType !== 'online_pickup') return false;
        if (channelFilter === 'walk_in' && catType !== 'takeaway' && catType !== 'direct') return false;

        // Unsent filter
        if (unsentOnly) {
            const hasUnsent = (order.order_items || []).some(item => 
                item.status === 'pending' || 
                (!item.db_id && typeof item.id === 'string' && item.id.startsWith('local_'))
            );
            if (!hasUnsent) return false;
        }

        // Search query
        if (!searchQuery.trim()) return true;
        const q = searchQuery.toLowerCase().trim().replace(/^#/, '');
        const shortId = getShortBookingId(order).toLowerCase();
        const tokenStr = (order.tracking_token || '').toLowerCase();
        const tableName = order.tables_layout?.table_name?.toLowerCase() || '';
        const custName = (order.profiles?.display_name || order.customer_name || order.pickup_contact_name || order.customer_note || '').toLowerCase();
        const remark = (order.staff_remark || '').toLowerCase();
        const idStr = String(order.id).toLowerCase();
        const itemsList = order.order_items || [];
        const itemsStr = itemsList.map(i => i.menu_items?.name || i.name || '').join(' ').toLowerCase();

        return tableName.includes(q) || custName.includes(q) || remark.includes(q) || idStr.includes(q) || tokenStr.includes(q) || shortId.includes(q) || itemsStr.includes(q);
    });

    const formatElapsedTime = (isoString) => {
        if (!isoString) return '';
        const diffMs = new Date() - new Date(isoString);
        const diffMins = Math.max(0, Math.floor(diffMs / 60000));
        if (diffMins < 60) return `${diffMins}m ago`;
        const hours = Math.floor(diffMins / 60);
        const mins = diffMins % 60;
        return `${hours}h ${mins}m ago`;
    };

    return (
        <div className="h-full flex flex-col bg-[#ECECE9] overflow-hidden select-none font-sans text-[#1A1A1A]">
            
            {/* Header Toolbar & Summary Cards */}
            <div className="p-4 bg-[#F5F5F2] border-b border-[#D1D1CD] flex flex-col gap-3 shrink-0 shadow-sm">
                {/* Metrics Summary Row */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 font-mono">
                    <div className="bg-white border border-[#D1D1CD] p-3 rounded-xl flex flex-col justify-between shadow-xs">
                        <div className="text-[10px] text-[#767673] font-bold uppercase tracking-wider">OPEN BILLS / บิลค้างชำระ</div>
                        <div className="text-xl font-bold text-[#1A1A1A] mt-1 flex items-baseline justify-between">
                            <span>{totalOpenBills}</span>
                            <span className="text-[10px] font-normal text-[#767673]">active orders</span>
                        </div>
                    </div>

                    <div className="bg-white border border-[#D1D1CD] p-3 rounded-xl flex flex-col justify-between shadow-xs">
                        <div className="text-[10px] text-[#767673] font-bold uppercase tracking-wider">OUTSTANDING / ยอดรอเคลียร์</div>
                        <div className="text-xl font-bold text-[var(--brand-plum)] mt-1 flex items-baseline justify-between">
                            <span>฿{totalUnclearedAmount.toLocaleString()}</span>
                            <span className="text-[10px] font-normal text-[#767673]">THB total</span>
                        </div>
                    </div>

                    <div className="bg-red-50 border border-red-200 p-3 rounded-xl flex flex-col justify-between shadow-xs text-red-900">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-red-700">VOIDED / บิลยกเลิก (VOID)</div>
                        <div className="text-xl font-bold mt-1 flex items-baseline justify-between">
                            <span className="text-red-700">{totalVoidCount}</span>
                            <span className="text-[10px] font-mono text-red-600 font-normal">฿{totalVoidAmount.toLocaleString()}</span>
                        </div>
                    </div>

                    <div className={`border p-3 rounded-xl flex flex-col justify-between shadow-xs transition-colors ${
                        unsentKitchenCount > 0 ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-white border-[#D1D1CD]'
                    }`}>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-[#767673]">UNSENT KITCHEN / ยังไม่ส่งครัว</div>
                        <div className="text-xl font-bold mt-1 flex items-baseline justify-between">
                            <span className={unsentKitchenCount > 0 ? 'text-amber-600 font-extrabold' : 'text-[#1A1A1A]'}>
                                {unsentKitchenCount}
                            </span>
                            <span className="text-[10px] font-normal text-[#767673]">orders pending</span>
                        </div>
                    </div>
                </div>

                {/* Filter and Search Bar */}
                <div className="flex flex-col md:flex-row gap-3 items-center justify-between pt-1">
                    {/* Search Input */}
                    <div className="relative w-full md:w-60">
                        <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-neutral)]" size={15} />
                        <input 
                            type="search" 
                            placeholder="ค้นหาเลขโต๊ะ, ชื่อลูกค้า, บิล..." 
                            className="w-full bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-lg py-2 pl-9 pr-4 text-xs text-[var(--color-ink)] placeholder-[var(--color-neutral)] focus:outline-none focus:border-[var(--color-ink)] font-medium transition-colors"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                        />
                    </div>

                    {/* Status & Channel Filters */}
                    <div className="flex items-center gap-2 overflow-x-auto w-full md:w-auto font-mono text-[10px] font-bold uppercase tracking-wider scrollbar-none">
                        {/* Status Toggle (ACTIVE / STALE / MERGED / VOID / ALL) */}
                        <div className="flex bg-[var(--color-paper-2)] p-0.5 rounded-lg border border-[var(--color-rule)]">
                            <button 
                                type="button"
                                onClick={() => setStatusMode('active')}
                                className={`px-2.5 py-1.5 rounded-md transition-[background-color,color] duration-150 cursor-pointer ${statusMode === 'active' ? 'bg-[var(--color-paper)] text-[var(--color-ink)] shadow-xs font-bold' : 'text-[var(--color-neutral)] hover:text-[var(--color-ink)]'}`}
                            >
                                ACTIVE ({activeOrders.length})
                            </button>
                            <button 
                                type="button"
                                onClick={() => setStatusMode('stale')}
                                className={`px-2.5 py-1.5 rounded-md transition-[background-color,color] duration-150 cursor-pointer flex items-center gap-1 ${statusMode === 'stale' ? 'bg-amber-600 text-white shadow-xs font-extrabold' : 'text-amber-800 hover:text-amber-950 font-bold'}`}
                            >
                                [!] ค้าง (&gt;2วัน) ({staleOrders.length})
                            </button>
                            <button 
                                type="button"
                                onClick={() => setStatusMode('merged')}
                                className={`px-2.5 py-1.5 rounded-md transition-[background-color,color] duration-150 cursor-pointer flex items-center gap-1 ${statusMode === 'merged' ? 'bg-[var(--brand-plum)] text-[var(--color-paper)] shadow-xs font-black' : 'text-[var(--brand-plum)] hover:text-[var(--color-ink)] font-bold'}`}
                            >
                                MERGED ({mergedOrders.length})
                            </button>
                            <button 
                                type="button"
                                onClick={() => setStatusMode('void')}
                                className={`px-2.5 py-1.5 rounded-md transition-[background-color,color] duration-150 cursor-pointer flex items-center gap-1 ${statusMode === 'void' ? 'bg-red-600 text-white shadow-xs font-bold' : 'text-red-700 hover:text-red-900'}`}
                            >
                                VOID ({pureVoidOrders.length})
                            </button>
                            <button 
                                type="button"
                                onClick={() => setStatusMode('all')}
                                className={`px-2.5 py-1.5 rounded-md transition-[background-color,color] duration-150 cursor-pointer ${statusMode === 'all' ? 'bg-[var(--color-paper)] text-[var(--color-ink)] shadow-xs font-bold' : 'text-[var(--color-neutral)] hover:text-[var(--color-ink)]'}`}
                            >
                                ALL ({orders.length})
                            </button>
                        </div>

                        {/* Channel Selector */}
                        <div className="flex bg-[var(--color-paper-2)] p-0.5 rounded-lg border border-[var(--color-rule)]">
                            <button 
                                type="button"
                                onClick={() => setChannelFilter('all')}
                                className={`px-2.5 py-1.5 rounded-md transition-[background-color,color] duration-150 cursor-pointer ${channelFilter === 'all' ? 'bg-[var(--color-paper)] text-[var(--color-ink)] shadow-xs font-bold' : 'text-[var(--color-neutral)] hover:text-[var(--color-ink)]'}`}
                            >
                                ทั้งหมด
                            </button>
                            <button 
                                type="button"
                                onClick={() => setChannelFilter('table')}
                                className={`px-2.5 py-1.5 rounded-md transition-[background-color,color] duration-150 cursor-pointer ${channelFilter === 'table' ? 'bg-[var(--color-paper)] text-[var(--color-ink)] shadow-xs font-bold' : 'text-[var(--color-neutral)] hover:text-[var(--color-ink)]'}`}
                            >
                                ทานที่ร้าน
                            </button>
                            <button 
                                type="button"
                                onClick={() => setChannelFilter('takeaway')}
                                className={`px-2.5 py-1.5 rounded-md transition-[background-color,color] duration-150 cursor-pointer ${channelFilter === 'takeaway' ? 'bg-[var(--color-paper)] text-[var(--color-ink)] shadow-xs font-bold' : 'text-[var(--color-neutral)] hover:text-[var(--color-ink)]'}`}
                            >
                                ออเดอร์กลับบ้าน
                            </button>
                            <button 
                                type="button"
                                onClick={() => setChannelFilter('online')}
                                className={`px-2.5 py-1.5 rounded-md transition-[background-color,color] duration-150 cursor-pointer ${channelFilter === 'online' ? 'bg-[var(--color-paper)] text-[var(--color-ink)] shadow-xs font-bold' : 'text-[var(--color-neutral)] hover:text-[var(--color-ink)]'}`}
                            >
                                ออนไลน์
                            </button>
                        </div>

                        <button
                            type="button"
                            onClick={() => setUnsentOnly(prev => !prev)}
                            className={`px-3 py-1.5 rounded-lg border transition-[background-color,color] duration-150 cursor-pointer flex items-center gap-1.5 ${
                                unsentOnly 
                                ? 'bg-amber-500 border-amber-600 text-white font-bold shadow-xs' 
                                : 'bg-[var(--color-paper)] border-[var(--color-rule)] text-[var(--color-neutral)] hover:text-[var(--color-ink)]'
                            }`}
                        >
                            UNSENT ONLY
                        </button>

                        <button
                            type="button"
                            onClick={fetchOpenBills}
                            className="p-1.5 bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-lg text-[var(--color-neutral)] hover:text-[var(--color-ink)] transition-colors cursor-pointer"
                            title="Refresh Open & Voided Bills"
                        >
                            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
                        </button>
                    </div>
                </div>
            </div>

            {/* Main Bills Grid */}
            <div className="flex-1 p-5 overflow-y-auto scrollbar-none">
                {loading && orders.length === 0 ? (
                    <div className="flex flex-col h-full items-center justify-center text-[#767673] gap-2">
                        <div className="animate-spin rounded-full h-7 w-7 border-b-2 border-[#1A1A1A]"></div>
                        <span className="font-mono text-xs font-bold uppercase tracking-wider">Loading open and voided bills...</span>
                    </div>
                ) : filteredOrders.length === 0 ? (
                    <div className="flex flex-col h-64 items-center justify-center text-[#767673] gap-2 font-mono text-xs font-bold uppercase tracking-wider">
                        <AlertCircle size={24} />
                        <span>No bills match current filter criteria</span>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4">
                        {filteredOrders.map((order) => {
                            const transfer = parseTableTransferInfo(order, orders);
                            const isVoid = (order.status === 'void' || order.status === 'cancelled') && !transfer.isMergedSource;
                            const isMerged = transfer.isMergedSource;
                            const catType = getOrderCategoryType(order);
                            const isTable = catType === 'dine_in';
                            const tableName = order.tables_layout?.table_name || 'WALK-IN';
                            const items = order.order_items || [];
                            const itemCount = items.reduce((sum, i) => sum + (i.quantity || 1), 0);
                            const itemsTotal = items.reduce((sum, i) => sum + ((i.price_at_time || i.price || 0) * (i.quantity || 1)), 0);
                            const totalAmount = order.total_amount || itemsTotal;
                            const orderDeposit = Number(order.deposit_amount || 0);
                            const orderNetTotal = Number(order.total_amount || itemsTotal || 0);
                            const orderIsPaid = !isVoid && !isMerged && ((order.status === 'completed' || order.status === 'paid' || order.status === 'success') || (orderNetTotal > 0 && orderDeposit >= orderNetTotal));
                            const orderIsPartial = !isVoid && !isMerged && !orderIsPaid && orderDeposit > 0;
                            const hasUnsentItems = !isVoid && !isMerged && items.some(i => 
                                i.status === 'pending' || 
                                (!i.db_id && typeof i.id === 'string' && i.id.startsWith('local_'))
                            );

                            const defaultWalkIns = ['walk-in guest', 'walk-in pick-up', 'walk-in customer', 'walk-in', 'walk-in customer (offline)', 'walk-in pick-up (offline)', 'anonymous user', 'walk-in-customer', 'ออเดอร์กลับบ้าน'];
                            const customerName = order.profiles?.display_name 
                                 || (order.customer_name && !defaultWalkIns.includes(order.customer_name.toLowerCase().trim()) ? order.customer_name : null)
                                 || (order.pickup_contact_name && !defaultWalkIns.includes(order.pickup_contact_name.toLowerCase().trim()) ? order.pickup_contact_name : null)
                                 || (catType === 'takeaway' ? 'ลูกค้าสั่งกลับบ้าน' : (catType === 'dine_in' ? `ลูกค้าโต๊ะ ${tableName}` : 'ลูกค้าทั่วไป'));

                            return (
                                <motion.div
                                    key={order.id}
                                    whileHover={{ scale: 1.01 }}
                                    onClick={() => onSelectOrder && onSelectOrder(order)}
                                    className={`border rounded-2xl p-4 transition-[border-color,box-shadow] duration-150 shadow-xs flex flex-col justify-between gap-3 group relative overflow-hidden cursor-pointer ${
                                        isMerged
                                        ? 'bg-[var(--color-paper)] border-[var(--brand-plum)]/50 hover:border-[var(--brand-plum)]'
                                        : isVoid 
                                            ? 'bg-red-50/50 border-red-200 hover:border-red-400 opacity-90' 
                                            : 'bg-[var(--color-paper)] border-[var(--color-rule)] hover:border-[var(--color-ink)]'
                                    }`}
                                >
                                    {/* Card Header: Channel Badge, Status & Time */}
                                    <div className="flex items-center justify-between pb-2 border-b border-[var(--color-rule)]">
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                            {isMerged ? (
                                                <span className="bg-[var(--brand-plum)] text-[var(--color-paper)] font-mono text-[10px] font-black px-2 py-0.5 rounded-md uppercase tracking-wider">
                                                    รวมโต๊ะ ➔ {transfer.targetTableDisplay || `โต๊ะ ${transfer.mergedToTable}`}
                                                </span>
                                            ) : isVoid ? (
                                                <span className="bg-red-600 text-white font-mono text-[10px] font-bold px-2 py-0.5 rounded-md uppercase tracking-wider">
                                                    VOID / ยกเลิก
                                                </span>
                                            ) : catType === 'lineman' ? (
                                                <span className="bg-[#00B14F] text-white font-mono text-[10px] font-black px-2 py-0.5 rounded-md uppercase tracking-wider">
                                                    LINE MAN
                                                </span>
                                            ) : isTable ? (
                                                <span className="bg-[var(--color-ink)] text-[var(--color-paper)] font-mono text-[10px] font-bold px-2 py-0.5 rounded-md uppercase tracking-wider flex items-center gap-1">
                                                    ทานที่ร้าน : โต๊ะ {tableName}
                                                    {transfer.isMergedTarget && (
                                                        <span className="ml-0.5 bg-[oklch(45%_0.08_140)] text-white text-[8px] px-1 py-0.2 rounded">
                                                            +{transfer.mergedFromTableDisplay || transfer.mergedFromTables.join(',')}
                                                        </span>
                                                    )}
                                                    {transfer.isMoved && (
                                                        <span className="ml-0.5 bg-blue-600 text-white text-[8px] px-1 py-0.2 rounded">
                                                            ย้ายจาก {transfer.movedFromTable}
                                                        </span>
                                                    )}
                                                </span>
                                            ) : catType === 'takeaway' ? (
                                                <span className="bg-[var(--brand-plum)] text-[var(--color-paper)] font-mono text-[10px] font-black px-2 py-0.5 rounded-md uppercase tracking-wider">
                                                    ออเดอร์กลับบ้าน
                                                </span>
                                            ) : catType === 'online_pickup' ? (
                                                <span className="bg-sky-700 text-white font-mono text-[10px] font-bold px-2 py-0.5 rounded-md uppercase tracking-wider">
                                                    รับกลับออนไลน์
                                                </span>
                                            ) : (
                                                <span className="bg-slate-700 text-white font-mono text-[10px] font-bold px-2 py-0.5 rounded-md uppercase tracking-wider">
                                                    บิลหน้าร้าน
                                                </span>
                                            )}

                                            {orderIsPaid && (
                                                <span className="bg-emerald-100 text-emerald-800 border border-emerald-300 font-mono text-[8px] font-bold px-1.5 py-0.5 rounded uppercase tracking-wider">
                                                    ชำระแล้ว · PAID
                                                </span>
                                            )}

                                            {orderIsPartial && (
                                                <span className="bg-amber-100 text-amber-800 border border-amber-300 font-mono text-[8px] font-bold px-1.5 py-0.5 rounded uppercase tracking-wider">
                                                    มัดจำ ฿{orderDeposit.toLocaleString()}
                                                </span>
                                            )}

                                            {/* Advance Booking / Online indicator */}
                                            {new Date(order.booking_time) > new Date(Date.now() + 2 * 3600 * 1000) && !isVoid && !isMerged && (
                                                <span className="bg-amber-100 text-amber-900 border border-amber-300 font-mono text-[8px] font-bold px-1.5 py-0.5 rounded uppercase tracking-wider">
                                                    จองล่วงหน้า
                                                </span>
                                            )}

                                            {(order.staff_remark?.includes('[ONLINE]') || order.source === 'online') && !isVoid && !isMerged && (
                                                <span className="bg-blue-50 text-blue-700 border border-blue-200 font-mono text-[8px] font-bold px-1.5 py-0.5 rounded uppercase tracking-wider">
                                                    ONLINE
                                                </span>
                                            )}

                                            <span className="font-mono text-[10px] font-bold text-[var(--brand-plum)] bg-[var(--brand-plum)]/10 px-1.5 py-0.5 rounded border border-[var(--brand-plum)]/20">
                                                #{getShortBookingId(order)}
                                            </span>

                                            {hasUnsentItems && (
                                                <span className="bg-red-100 text-red-700 border border-red-200 text-[8px] font-mono font-bold px-1.5 py-0.5 rounded uppercase tracking-wider animate-pulse">
                                                    UNSENT
                                                </span>
                                            )}
                                        </div>

                                        <span className="text-[10px] font-mono text-[#767673] flex items-center gap-1 shrink-0">
                                            <Clock size={11} /> {formatElapsedTime(order.booking_time)}
                                        </span>
                                    </div>

                                    {/* Customer & Remark */}
                                    <div className="space-y-1">
                                        <div className="flex items-center gap-1.5 text-xs font-bold text-[#1A1A1A] truncate">
                                            <User size={13} className="text-[#767673] shrink-0" />
                                            <span className="truncate">{customerName}</span>
                                        </div>
                                        {isMerged ? (
                                            <p className="text-[10px] font-mono font-bold text-[var(--brand-plum)] truncate">
                                                ➔ รวมรายการเข้า {transfer.targetTableDisplay || `โต๊ะ ${transfer.mergedToTable}`}
                                            </p>
                                        ) : transfer.cleanRemark ? (
                                            <p className={`text-[10px] font-mono pl-5 font-medium truncate ${isVoid ? 'text-red-700 italic' : 'text-[#767673]'}`}>
                                                Note: {transfer.cleanRemark}
                                            </p>
                                        ) : null}
                                    </div>

                                    {/* Items Preview */}
                                    <div className="bg-[#F5F5F2] border border-[#E0E0DC] rounded-xl p-2.5 text-[11px] space-y-1 font-sans min-h-16 flex flex-col justify-center">
                                        {isMerged ? (
                                            <span className="text-[10px] font-mono text-[var(--brand-plum)] text-center font-bold">
                                                โอนรายการอาหารไปที่ {transfer.targetTableDisplay || `โต๊ะ ${transfer.mergedToTable}`}
                                            </span>
                                        ) : items.length === 0 ? (
                                            <span className="text-[10px] font-mono text-[#767673] text-center italic">ไม่มีรายการอาหารในคาร์ท</span>
                                        ) : (
                                            items.slice(0, 3).map((item, idx) => (
                                                <div key={idx} className="flex justify-between items-center text-[#1A1A1A] text-xs">
                                                    <span className="truncate pr-2 font-medium">
                                                        <strong className="font-mono text-[11px] mr-1">{item.quantity}x</strong>
                                                        {item.custom_name || item.menu_items?.name || item.name || 'เมนูเพิ่มเติม'}
                                                    </span>
                                                    <span className="font-mono text-[10px] text-[#767673] shrink-0">
                                                        ฿{((item.price_at_time || item.price || 0) * (item.quantity || 1)).toLocaleString()}
                                                    </span>
                                                </div>
                                            ))
                                        )}
                                        {items.length > 3 && !isMerged && (
                                            <div className="text-[9px] font-mono text-[#767673] pt-0.5 text-right font-bold">
                                                + อีก {items.length - 3} รายการ...
                                            </div>
                                        )}
                                    </div>

                                    {/* Footer Total Amount */}
                                    <div className="flex items-center justify-between pt-1 border-t border-[#ECECE9]">
                                        <span className="text-[10px] font-mono font-bold text-[#767673] uppercase tracking-wider">
                                            {isMerged ? 'TRANSFERRED' : `${itemCount} ITEMS TOTAL`}
                                        </span>
                                        <span className={`text-sm font-mono font-bold ${
                                            isMerged 
                                            ? 'text-[var(--brand-plum)]' 
                                            : isVoid 
                                                ? 'text-red-600 line-through' 
                                                : orderIsPaid
                                                    ? 'text-emerald-700'
                                                    : 'text-[var(--brand-plum)]'
                                        }`}>
                                            {isMerged ? `฿0 (โอนไป ${transfer.targetTableDisplay || transfer.mergedToTable})` : `฿${totalAmount.toLocaleString()}${orderIsPaid ? ' (ชำระแล้ว)' : ''}`}
                                        </span>
                                    </div>

                                    {/* Action Buttons */}
                                    <div className={`grid ${order.payment_slip_url ? 'grid-cols-3' : 'grid-cols-2'} gap-1.5 pt-1 font-mono text-[9px] font-bold uppercase tracking-wider`}>
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                const slipType = (order.status === 'completed' || order.status === 'paid' || order.status === 'success' || orderIsPaid) ? 'receipt' : 'kitchen';
                                                onOpenSlip && onOpenSlip(order, slipType);
                                            }}
                                            className="w-full bg-[var(--color-paper)] hover:bg-[var(--color-paper-2)] border border-[var(--color-rule)] text-[var(--color-ink)] py-1.5 rounded-lg transition-[background-color,transform] duration-150 flex items-center justify-center gap-1 shadow-2xs active:scale-98 cursor-pointer truncate"
                                        >
                                            <ReceiptText size={10} /> SLIP
                                        </button>

                                        {order.payment_slip_url && (
                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setViewSlipUrl(order.payment_slip_url);
                                                }}
                                                className="w-full bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-emerald-800 py-1.5 rounded-lg transition-[background-color,transform] duration-150 flex items-center justify-center gap-1 shadow-2xs active:scale-98 cursor-pointer truncate"
                                                title="ดูสลิปหลักฐานโอนเงิน"
                                            >
                                                <ImageIcon size={10} /> PROOF
                                            </button>
                                        )}

                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                onSelectOrder && onSelectOrder(order);
                                            }}
                                            className={`w-full py-1.5 rounded-lg transition-[background-color,transform] duration-150 flex items-center justify-center gap-1 shadow-2xs active:scale-98 cursor-pointer truncate ${
                                                isMerged
                                                ? 'bg-[var(--color-paper-2)] hover:bg-[oklch(88%_0.03_348.33)] border border-[var(--brand-plum)] text-[var(--brand-plum)] font-bold'
                                                : isVoid 
                                                    ? 'bg-red-100 hover:bg-red-200 border border-red-300 text-red-800' 
                                                    : 'bg-[var(--color-ink)] hover:bg-black text-[var(--color-paper)]'
                                            }`}
                                        >
                                            <span>{isMerged ? 'MERGED' : isVoid ? 'INSPECT' : 'MANAGE'}</span>
                                            <ChevronRight size={10} />
                                        </button>
                                    </div>
                                </motion.div>
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
}
