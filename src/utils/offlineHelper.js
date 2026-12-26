import { supabase } from '../lib/supabaseClient';
import { toast } from 'sonner';
import { resolveMenuItemId } from './menuHelper';
import { saveMemberProfile } from './memberProfileSave';
import { extractCarryOverTags, getBookingSplitRounds } from './splitPaymentHelper';
import { addLocallyPrintedIds, markItemsPrinted } from './printClaim';
import { LINEMAN_PAYMENT_METHOD, linemanCloseRemark } from './linemanHelper';
import { isNetworkError } from './networkError';
import { insertBookingOnce, isUuid, newRequestId } from './sendOnce';

const OFFLINE_QUEUE_KEY = 'pos_offline_queue';
const ID_MAPPING_KEY = 'pos_offline_id_mapping';
const CACHE_MENU_ITEMS = 'pos_cache_menu_items';
const CACHE_MENU_CATS = 'pos_cache_menu_categories';
const CACHE_TABLES = 'pos_cache_tables_layout';
const CACHE_BOOKINGS = 'pos_cache_active_bookings';

const CACHE_PROFILES = 'pos_cache_customer_profiles';
const CACHE_KDS_LIVE = 'kds_cache_live_orders';
const CACHE_KDS_SCHEDULE = 'kds_cache_schedule_orders';

// Helper to check if network is available
let _currentOnlineState = typeof navigator !== 'undefined' ? navigator.onLine : true;

export function isOnline() {
    return _currentOnlineState;
}

export function setNetworkStatus(status, reason = '') {
    const prev = _currentOnlineState;
    _currentOnlineState = Boolean(status);
    if (typeof window !== 'undefined' && prev !== _currentOnlineState) {
        window.dispatchEvent(new CustomEvent('pos-network-status-changed', {
            detail: { isOnline: _currentOnlineState, wasOffline: !prev, reason }
        }));
    }
}

// 1. Get/Set offline queue
export function getOfflineQueue() {
    try {
        return JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY)) || [];
    } catch {
        return [];
    }
}

export function saveOfflineQueue(queue) {
    try {
        localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new Event('offline-queue-changed'));
        }
    } catch (e) {
        console.error('[Offline Storage Error] Failed to save offline queue:', e);
        // Quota safety: if localStorage is full, attempt to save last 50 actions
        if (Array.isArray(queue) && queue.length > 50) {
            try {
                localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue.slice(-50)));
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new Event('offline-queue-changed'));
                }
            } catch (retryErr) {
                console.error('[Offline Storage Error] Hard failure saving pruned queue:', retryErr);
            }
        }
    }
}

// Changes the stored queue as it is right now, so an action added while a sync is running is never
// overwritten by an older copy. Unlike saveOfflineQueue it never prunes: if the write fails, the
// stored queue simply stays as it was.
function updateStoredQueue(change) {
    try {
        localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(change(getOfflineQueue())));
        window.dispatchEvent(new Event('offline-queue-changed'));
    } catch (e) {
        console.error('[Offline Storage Error] Failed to update offline queue:', e);
    }
}

const removeFromOfflineQueue = (actionId) => updateStoredQueue(queue => queue.filter(a => a.id !== actionId));

const saveRetryCount = (actionId, retryCount) => updateStoredQueue(
    queue => queue.map(a => (a.id === actionId ? { ...a, retryCount } : a))
);

// requestId: the id this was already sent under, when the answer to that try never came back
export function addToOfflineQueue(actionType, payload, requestId = newRequestId()) {
    const queue = getOfflineQueue();
    const newAction = {
        id: requestId,
        type: actionType,
        payload,
        timestamp: new Date().toISOString()
    };
    queue.push(newAction);
    saveOfflineQueue(queue);
    console.log(`[Offline Queue] Added action: ${actionType}`, newAction);
    
    // Broadcast status to UI
    window.dispatchEvent(new Event('offline-queue-changed'));
}

// 1.1 Dead Letter Queue (DLQ) - Preserves failed actions permanently to eliminate financial data loss
const OFFLINE_DLQ_KEY = 'pos_offline_dlq';

export function getDeadLetterQueue() {
    try {
        return JSON.parse(localStorage.getItem(OFFLINE_DLQ_KEY)) || [];
    } catch {
        return [];
    }
}

export function saveDeadLetterQueue(dlq) {
    try {
        localStorage.setItem(OFFLINE_DLQ_KEY, JSON.stringify(dlq));
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new Event('offline-dlq-changed'));
        }
    } catch (e) {
        console.error('[Offline DLQ] Failed to save dead letter queue:', e);
    }
}

export function addToDeadLetterQueue(action, failureReason = '') {
    const dlq = getDeadLetterQueue();
    const dlqEntry = {
        ...action,
        failedAt: new Date().toISOString(),
        failureReason: String(failureReason || 'Exceeded retry limit')
    };
    dlq.push(dlqEntry);
    saveDeadLetterQueue(dlq);
    console.warn('[Offline DLQ] Preserved failed action into Dead Letter Queue:', dlqEntry);
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('offline-dlq-alert', { detail: dlqEntry }));
        window.dispatchEvent(new Event('offline-dlq-changed'));
    }
}

export function retryDeadLetterAction(actionId) {
    const dlq = getDeadLetterQueue();
    const targetIdx = dlq.findIndex(a => a.id === actionId);
    if (targetIdx === -1) return false;
    
    const [actionToRetry] = dlq.splice(targetIdx, 1);
    saveDeadLetterQueue(dlq);
    
    // Reset retryCount and re-insert into main offline queue
    actionToRetry.retryCount = 0;
    delete actionToRetry.failedAt;
    delete actionToRetry.failureReason;
    
    const queue = getOfflineQueue();
    queue.push(actionToRetry);
    saveOfflineQueue(queue);
    
    toast.info(`🔄 ส่งรายการ (${actionToRetry.type}) กลับเข้าคิวเพื่อ Sync ใหม่`);
    return true;
}

export function removeDeadLetterAction(actionId) {
    const dlq = getDeadLetterQueue();
    const updated = dlq.filter(a => a.id !== actionId);
    saveDeadLetterQueue(updated);
    return true;
}

export function clearDeadLetterQueue() {
    saveDeadLetterQueue([]);
}

// 2. In-Memory Cache Layer (Eliminates repeated synchronous JSON.parse / localStorage reads)
const memoryCache = new Map();

export function cacheData(key, data) {
    if (data !== undefined) {
        memoryCache.set(key, data);
        
        // Persist to disk asynchronously to prevent blocking the UI thread on tablet POS
        const persist = () => {
            try {
                localStorage.setItem(key, JSON.stringify(data));
            } catch (err) {
                console.warn(`[Offline Cache] Quota or storage write error for key ${key}:`, err);
            }
        };

        if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
            window.requestIdleCallback(persist, { timeout: 1000 });
        } else {
            setTimeout(persist, 0);
        }
    }
}

export function getCachedData(key) {
    if (memoryCache.has(key)) {
        return memoryCache.get(key);
    }
    try {
        const item = localStorage.getItem(key);
        const parsed = item ? JSON.parse(item) : null;
        if (parsed !== null) {
            memoryCache.set(key, parsed);
        }
        return parsed;
    } catch (err) {
        console.warn(`[Offline Cache] Error parsing key ${key}:`, err);
        return null;
    }
}

// Specialized caches
export const posCache = {
    getMenuItems: () => getCachedData(CACHE_MENU_ITEMS) || [],
    setMenuItems: (data) => cacheData(CACHE_MENU_ITEMS, data),
    
    getCategories: () => getCachedData(CACHE_MENU_CATS) || [],
    setCategories: (data) => cacheData(CACHE_MENU_CATS, data),
    
    getTables: () => getCachedData(CACHE_TABLES) || [],
    setTables: (data) => cacheData(CACHE_TABLES, data),
    
    getBookings: () => getCachedData(CACHE_BOOKINGS) || [],
    setBookings: (data) => cacheData(CACHE_BOOKINGS, data),

    getProfiles: () => getCachedData(CACHE_PROFILES) || [],
    setProfiles: (data) => cacheData(CACHE_PROFILES, data)
};

export const kdsCache = {
    getLiveOrders: () => getCachedData(CACHE_KDS_LIVE) || [],
    setLiveOrders: (data) => cacheData(CACHE_KDS_LIVE, data),
    getScheduleOrders: () => getCachedData(CACHE_KDS_SCHEDULE) || [],
    setScheduleOrders: (data) => cacheData(CACHE_KDS_SCHEDULE, data)
};

// 3. Sync offline queue to Supabase
let isSyncing = false;

export async function verifyConnection() {
    try {
        const { error } = await supabase.from('tables_layout').select('id', { count: 'exact', head: true }).limit(1);
        return !error;
    } catch {
        return false;
    }
}

export async function checkRealConnectivity() {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setNetworkStatus(false, 'NAVIGATOR_OFFLINE');
        return false;
    }
    const ok = await verifyConnection();
    setNetworkStatus(ok, ok ? 'SERVER_VERIFIED' : 'SERVER_UNREACHABLE');
    return ok;
}

const isCreateAction = (action) => action.type === 'create_walkin' || action.type === 'create_pickup';

// The database id of a booking opened on this device: the id of its queued create. Undefined when an
// older version queued it without a uuid, and the database then chooses the id.
const bookingIdFor = (createAction) => (isUuid(createAction?.id) ? createAction.id : undefined);

// A made-up member id would make the database refuse the whole bill: save the bill without the member
const memberIdFor = (userId) => (isUuid(userId) ? userId : null);

export const getQueuedBookingId = (tempBookingId) => bookingIdFor(
    getOfflineQueue().find(a => isCreateAction(a) && a.payload.tempBookingId === tempBookingId)
);

// The next stored action this sync has not tried yet. Walk-in / takeaway creation always goes
// before the actions that belong to it.
function nextQueuedAction(triedIds) {
    const waiting = getOfflineQueue().filter(a => !triedIds.has(a.id));
    return waiting.find(isCreateAction) || waiting[0];
}

function readIdMapping() {
    try {
        return JSON.parse(localStorage.getItem(ID_MAPPING_KEY)) || {};
    } catch {
        return {};
    }
}

// Finds a bill in posCache. A bill opened offline gets its database id there when it is synced, while
// the open screen may still hold the local one, so both ids mean the same bill.
export function isSameBooking(bookingId) {
    const databaseId = readIdMapping()[bookingId];
    return (booking) => booking.id === bookingId || Boolean(databaseId && booking.id === databaseId);
}

// What a waiting action changed on its bill. The rest of the bill still comes from the database.
const CHANGED_FIELDS = {
    update_pax: ['pax'],
    attach_customer: ['user_id'],
    move_table: ['table_id', 'tables_layout', 'staff_remark'],
    update_discount: ['discount_amount', 'staff_remark'],
    split_payment: ['total_amount', 'staff_remark'],
    merge_bills: ['total_amount', 'staff_remark']
};
const MEMBER_FIELDS = ['user_id', 'profiles', 'pickup_contact_name', 'pickup_contact_phone'];

// Items keyed on this device keep a local id in posCache, and the id of the order they were sent with.
// Once the database has that order, its rows replace the local ones, so no item is shown twice.
function mergeOrderItems(deviceItems = [], databaseItems = []) {
    const rows = new Map(databaseItems.map(i => [i.id, i]));
    const savedOrders = new Set(databaseItems.map(i => i.client_request_id).filter(Boolean));
    const onDevice = deviceItems
        .filter(i => rows.has(i.id) || !savedOrders.has(i.client_request_id))
        .map(i => {
            const row = rows.get(i.id);
            rows.delete(i.id);
            return { ...i, ...row, ...(i.menu_items ? { menu_items: { ...i.menu_items, ...row?.menu_items } } : {}) };
        });
    return [...onDevice, ...rows.values()];
}

/**
 * Puts what is still waiting in the queue back on open bills that were just loaded. The database does
 * not know it yet, so without this a refresh hides an unsent bill and shows a paid one as unpaid.
 *
 * queueBefore is the queue from before the bills were asked for: an action can be sent while the answer
 * is on its way, and the answer can be older than that action.
 */
export function withUnsentChanges(databaseBills, queueBefore = []) {
    const waiting = [...new Map([...queueBefore, ...getOfflineQueue()].map(a => [a.id, a])).values()];
    if (waiting.length === 0) return databaseBills;

    const idMapping = readIdMapping();
    const databaseId = (id) => idMapping[id]
        || bookingIdFor(waiting.find(a => isCreateAction(a) && a.payload.tempBookingId === id))
        || id;

    const closed = new Set();
    const changes = new Map(); // bill id -> its waiting actions
    waiting.forEach(action => {
        const { bookingId, tempBookingId, sourceBookingId, targetBookingId, isFullySettled } = action.payload || {};
        if (action.type === 'complete_checkout' || action.type === 'void_booking' || (action.type === 'split_payment' && isFullySettled)) {
            closed.add(databaseId(bookingId));
        }
        if (action.type === 'merge_bills') closed.add(databaseId(sourceBookingId));
        const billId = databaseId(targetBookingId || tempBookingId || bookingId);
        changes.set(billId, [...(changes.get(billId) || []), action]);
    });

    const deviceBills = new Map(posCache.getBookings().map(b => [databaseId(b.id), b]));
    const applyChanges = (billId, row) => {
        const device = deviceBills.get(billId);
        const actions = changes.get(billId);
        if (!device || !actions) return row;
        const isUnsent = !row || actions.some(isCreateAction);
        const bill = isUnsent ? { ...row, ...device } : { ...row };
        actions.forEach(({ type, payload }) => {
            const fields = [...(CHANGED_FIELDS[type] || []), ...(type === 'merge_bills' && payload.dominantMember ? MEMBER_FIELDS : [])];
            fields.filter(field => field in device).forEach(field => { bill[field] = device[field]; });
        });
        if (isUnsent || actions.some(a => a.type === 'submit_items' || a.type === 'merge_bills')) {
            bill.order_items = mergeOrderItems(device.order_items, row?.order_items);
        }
        return bill;
    };

    // Not in the answer because it is not saved yet, or because the database still has it on its old table.
    // Any other bill that is missing was closed on another device.
    const answered = new Set(databaseBills.map(b => b.id));
    const missing = [...changes.keys()].filter(billId => !answered.has(billId) && deviceBills.has(billId)
        && changes.get(billId).some(a => isCreateAction(a) || a.type === 'move_table'));

    return [
        ...missing.filter(billId => !closed.has(billId)).map(billId => applyChanges(billId)),
        ...databaseBills.filter(b => !closed.has(b.id)).map(b => applyChanges(b.id, b))
    ];
}

// An error code means the database answered, so the connection is fine (e.g. a statement timeout)
function isConnectionLost(err) {
    if (!isOnline()) return true;
    if (err?.code) return false;
    return isNetworkError(err) || /network/i.test(err?.message || '');
}

export async function syncOfflineQueue(isManual = false) {
    if (isSyncing) return;
    if (!isOnline()) return;
    if (getOfflineQueue().length === 0) return;

    isSyncing = true;
    try {
        await runOfflineSync(isManual);
    } finally {
        isSyncing = false;
    }
}

async function runOfflineSync(isManual) {
    // Verify actual server connectivity before triggering toasts or sync queries
    const connected = await verifyConnection();
    if (!connected) {
        console.log('[Offline Sync] Supabase server is unreachable. Postponing sync.');
        return;
    }
    
    const queue = getOfflineQueue();
    console.log(`[Offline Sync] Starting sync for ${queue.length} actions...`);
    if (isManual) {
        toast.info(`🔄 ตรวจพบข้อมูลค้างในเครื่อง ${queue.length} รายการ กำลังเชื่อมโยงข้อมูลกับเซิร์ฟเวอร์...`);
    }

    const idMapping = {}; // Maps local temp IDs to database real IDs
    const rememberId = (tempId, realId) => {
        // The order screen saves ids here too, so add to what is stored now
        Object.assign(idMapping, readIdMapping(), { [tempId]: realId });
        try { localStorage.setItem(ID_MAPPING_KEY, JSON.stringify(idMapping)); } catch { /* still known for this sync */ }
    };

    // Each action leaves the stored queue as soon as the database has it, and the queue is read again
    // before the next one. Whenever a sync stops, what is stored is exactly what was not confirmed yet.
    const triedIds = new Set();
    let action;

    while ((action = nextQueuedAction(triedIds))) {
        triedIds.add(action.id);
        Object.assign(idMapping, readIdMapping());
        try {
            console.log(`[Offline Sync] Processing: ${action.type}`, action.payload);
            
            if (isCreateAction(action) && idMapping[action.payload.tempBookingId]) {
                console.log('[Offline Sync] Booking already created:', action.payload.tempBookingId);
            }

            else if (action.type === 'create_walkin') {
                const { tableId, tempBookingId, pax, user_id: userId, status, bookingTime, endTime, staffRemark } = action.payload;
                
                const data = await insertBookingOnce({
                    id: bookingIdFor(action),
                    table_id: tableId,
                    status: status || 'seated',
                    booking_type: 'walk_in',
                    source: 'pos',
                    booking_time: bookingTime || new Date().toISOString(),
                    end_time: endTime || null,
                    pax: pax || 2,
                    user_id: memberIdFor(userId),
                    staff_remark: staffRemark || 'Offline Walk-in'
                });
                
                // Save mapping
                rememberId(tempBookingId, data.id);
                console.log(`[Offline Sync] Mapped booking local ID ${tempBookingId} -> remote ID ${data.id}`);
                
                // Replace in posCache
                const bookings = posCache.getBookings();
                const idx = bookings.findIndex(b => b.id === tempBookingId);
                if (idx !== -1) {
                    bookings[idx] = { ...bookings[idx], ...data };
                    posCache.setBookings(bookings);
                }
            }

            else if (action.type === 'create_pickup') {
                const { tempBookingId, customerNote, userId, status, bookingTime, source, staffRemark } = action.payload;
                // A LINE MAN bill keeps source 'lineman' and its remark (code + POS tag); take-away stays as before
                const isLinemanSync = source === 'lineman';

                const data = await insertBookingOnce({
                    id: bookingIdFor(action),
                    table_id: null,
                    status: status || 'pending',
                    booking_type: 'pickup',
                    source: isLinemanSync ? 'lineman' : 'pos',
                    booking_time: bookingTime || new Date().toISOString(),
                    pax: 1,
                    user_id: isLinemanSync ? null : memberIdFor(userId), // no points or visits on a LINE MAN bill
                    customer_note: customerNote,
                    pickup_contact_name: customerNote,
                    staff_remark: isLinemanSync && staffRemark ? `${staffRemark} (Offline Sync)` : 'Walk-in Pick-up (Offline Sync)'
                });

                rememberId(tempBookingId, data.id);
                console.log(`[Offline Sync] Mapped pickup local ID ${tempBookingId} -> remote ID ${data.id}`);
                
                // Replace in posCache
                const bookings = posCache.getBookings();
                const idx = bookings.findIndex(b => b.id === tempBookingId);
                if (idx !== -1) {
                    bookings[idx] = { ...bookings[idx], ...data };
                    posCache.setBookings(bookings);
                }
            }

            else if (action.type === 'update_pax') {
                let { bookingId, pax } = action.payload;
                if (idMapping[bookingId]) {
                    bookingId = idMapping[bookingId];
                }
                if (typeof bookingId === 'string' && bookingId.startsWith('local_')) {
                    throw new Error(`Cannot find database ID mapping for local booking: ${bookingId}`);
                }
                const { error } = await supabase
                    .from('bookings')
                    .update({ pax })
                    .eq('id', bookingId);
                if (error) throw error;
            }

            else if (action.type === 'attach_customer') {
                let { bookingId, userId } = action.payload;
                if (idMapping[bookingId]) {
                    bookingId = idMapping[bookingId];
                }
                if (typeof bookingId === 'string' && bookingId.startsWith('local_')) {
                    throw new Error(`Cannot find database ID mapping for local booking: ${bookingId}`);
                }
                const { error } = await supabase
                    .from('bookings')
                    .update({ user_id: userId })
                    .eq('id', bookingId);
                if (error) throw error;
            }
            
            else if (action.type === 'submit_items') {
                let { bookingId, items } = action.payload;
                
                if (idMapping[bookingId]) {
                    bookingId = idMapping[bookingId];
                }
                
                if (typeof bookingId === 'string' && bookingId.startsWith('local_')) {
                    throw new Error(`Cannot find database ID mapping for local booking: ${bookingId}`);
                }

                // Saved on every row, so rows whose answer was lost can be found again (the column is a uuid)
                const requestId = isUuid(action.id) ? action.id : null;
                // The slip came out when the staff sent the order. The rows can be in the database before
                // their ids reach this device, and the safety check must not print them in between.
                addLocallyPrintedIds(bookingId, [requestId]);

                const itemsToInsert = items.map(item => {
                    const finalOpts = [...(item.selected_options || [])];
                    if (item.item_note) {
                        finalOpts.push({ name: `Note: ${item.item_note}` });
                    }
                    const customName = item.custom_name || item.name || null;
                    const isCustom = item.is_custom || item.is_emergency || !resolveMenuItemId(item) || String(item.id).startsWith('custom_');
                    const resolvedDest = item.destination 
                        || (item.selected_options?.find(o => o.destination)?.destination)
                        || (item.selected_options?.some(o => (typeof o === 'string' ? o : o.name || '').includes('บาร์')) ? 'bar' : (item.category_id === '7524bb8a-4698-45c6-aa17-d8ccc296f667' ? 'bar' : 'kitchen'));
                    return {
                        booking_id: bookingId,
                        menu_item_id: resolveMenuItemId(item),
                        quantity: item.quantity,
                        price_at_time: item.price,
                        ...(item.channel ? { channel: item.channel } : {}),
                        selected_options: finalOpts,
                        custom_name: isCustom ? customName : null,
                        is_custom: isCustom,
                        destination: resolvedDest,
                        ...(requestId ? { client_request_id: requestId } : {})
                    };
                });

                // An earlier try may have reached the database without its answer reaching this device.
                // One insert is all or nothing, so finding any row means the whole order is there.
                let syncedRows = null;
                if (requestId) {
                    const { data: earlierRows, error: findErr } = await supabase
                        .from('order_items')
                        .select('id')
                        .eq('client_request_id', requestId);
                    if (findErr) throw findErr;
                    if (earlierRows?.length > 0) syncedRows = earlierRows;
                }
                if (!syncedRows) {
                    const { data, error } = await supabase.from('order_items').insert(itemsToInsert).select('id');
                    if (error) throw error;
                    syncedRows = data;
                }
                // Off the queue before anything else is awaited: sending it again would add the items twice
                removeFromOfflineQueue(action.id);

                // Their kitchen/bar slips were printed at the moment the staff sent the order offline.
                // The rows only now receive real database ids, so register those ids as printed
                // BEFORE any realtime listener or safety heartbeat can treat them as new and reprint.
                const syncedIds = (syncedRows || []).map(r => r.id).filter(Boolean);
                if (syncedIds.length > 0) {
                    addLocallyPrintedIds(bookingId, syncedIds);
                    await markItemsPrinted(syncedIds);
                }
            } 
            
            else if (action.type === 'complete_checkout') {
                let { bookingId, totalAmount, paymentMethod, rewardCode, rewardId, discountAmount, xhausEarned, xhausRedeemed, xhausDiscount, profileId, cashReceived, changeDue } = action.payload;
                
                if (idMapping[bookingId]) {
                    bookingId = idMapping[bookingId];
                }
                
                if (typeof bookingId === 'string' && bookingId.startsWith('local_')) {
                    throw new Error(`Cannot find database ID mapping for local booking: ${bookingId}`);
                }

                const updatePayload = {
                    status: 'completed',
                    total_amount: totalAmount,
                    discount_amount: discountAmount || 0,
                    xhaus_earned: xhausEarned || 0,
                    xhaus_redeemed: xhausRedeemed || 0,
                    xhaus_discount: xhausDiscount || 0,
                    staff_remark: rewardCode 
                        ? `Paid by ${paymentMethod.toUpperCase()} | Reward: ${rewardCode} (Offline Sync)`
                        : `Paid by ${paymentMethod.toUpperCase()} (Offline Sync)`
                };
                if (rewardId) {
                    updatePayload.xhaus_reward_id = rewardId;
                }
                if (profileId) {
                    updatePayload.user_id = profileId;
                }
                try {
                    const { data: curB } = await supabase.from('bookings').select('staff_remark, pickup_contact_name, customer_note').eq('id', bookingId).maybeSingle();
                    const transferTags = extractCarryOverTags(curB?.staff_remark || '');
                    const isCashMethod = String(paymentMethod || '').toLowerCase() === 'cash';
                    const numCashRecv = Number(cashReceived) || 0;
                    const numChangeDue = Number(changeDue) || 0;
                    const cashTag = isCashMethod && numCashRecv > 0 ? ` [CASH: RECV=${numCashRecv}, CHANGE=${numChangeDue}]` : '';
                    const baseRemark = rewardCode 
                        ? `Paid by ${paymentMethod.toUpperCase()} | Reward: ${rewardCode}${cashTag} (Offline Sync)`
                        : `Paid by ${paymentMethod.toUpperCase()}${cashTag} (Offline Sync)`;
                    updatePayload.staff_remark = transferTags ? `${baseRemark} ${transferTags}`.trim() : baseRemark;
                    if (String(paymentMethod || '').toLowerCase() === LINEMAN_PAYMENT_METHOD) {
                        updatePayload.staff_remark = `${linemanCloseRemark(curB || {}, transferTags)} (Offline Sync)`;
                    }
                } catch (e) {
                }
                // LINE MAN close: no money and the payment method that keeps it out of shop figures
                if (String(paymentMethod || '').toLowerCase() === LINEMAN_PAYMENT_METHOD) {
                    updatePayload.total_amount = 0;
                    updatePayload.discount_amount = 0;
                    updatePayload.payment_method = LINEMAN_PAYMENT_METHOD;
                }

                const { error } = await supabase
                    .from('bookings')
                    .update(updatePayload)
                    .eq('id', bookingId);
                
                if (error) throw error;

                if (rewardId) {
                    try {
                        const { data: rw } = await supabase
                            .from('xhaus_rewards')
                            .select('used_count')
                            .eq('id', rewardId)
                            .maybeSingle();
                        if (rw) {
                            await supabase
                                .from('xhaus_rewards')
                                .update({ used_count: (rw.used_count || 0) + 1 })
                                .eq('id', rewardId);
                        }
                    } catch (e) {}
                }

                // Sync xhaus points if redeemed/earned or profile attached
                if (xhausEarned || xhausRedeemed || profileId) {
                    try {
                        const { error: rpcErr } = await supabase.rpc('process_checkout_xhaus', {
                            p_booking_id: bookingId,
                            p_xhaus_earned: xhausEarned || 0,
                            p_xhaus_redeemed: xhausRedeemed || 0,
                            p_xhaus_discount: xhausDiscount || 0,
                            p_user_id: profileId || null
                        });
                        if (rpcErr) throw rpcErr;
                    } catch (err) {
                        console.warn('Failed RPC process_checkout_xhaus during sync, falling back to JS update:', err);
                        if (profileId) {
                            let pointsSaved = false;
                            try {
                                const { data: pData } = await supabase.from('profiles')
                                    .select('xhaus_balance, total_earned_xhaus, total_redeemed_xhaus')
                                    .eq('id', profileId).single();
                                if (pData) {
                                    await saveMemberProfile(supabase, profileId, {
                                        xhaus_balance: (parseFloat(pData.xhaus_balance) || 0) + (xhausEarned || 0) - (xhausRedeemed || 0),
                                        total_earned_xhaus: (parseFloat(pData.total_earned_xhaus) || 0) + (xhausEarned || 0),
                                        total_redeemed_xhaus: (parseFloat(pData.total_redeemed_xhaus) || 0) + (xhausRedeemed || 0)
                                    });
                                    pointsSaved = true;
                                }
                            } catch (e) {
                                console.error('JS fallback xhaus update also failed during sync:', e);
                            }
                            // The bill itself is synced; only the member's points are missing
                            if (!pointsSaved && (xhausEarned > 0 || xhausRedeemed > 0)) {
                                toast.error('ซิงก์บิลแล้ว แต่บันทึกแต้มของลูกค้าไม่สำเร็จ ให้แอดมินเช็กที่หลังร้าน', { duration: 8000 });
                            }
                        }
                    }
                }
            }

            else if (action.type === 'void_booking') {
                let { bookingId } = action.payload;
                if (idMapping[bookingId]) {
                    bookingId = idMapping[bookingId];
                }
                if (typeof bookingId === 'string' && bookingId.startsWith('local_')) {
                    throw new Error(`Cannot find database ID mapping for local booking: ${bookingId}`);
                }
                const { error } = await supabase
                    .from('bookings')
                    .update({ status: 'void', staff_remark: 'Voided by Staff (Offline Sync)' })
                    .eq('id', bookingId);
                if (error) throw error;
            }

            else if (action.type === 'drink_stamp_update') {
                let { bookingId, profileId, eligibleDrinkCount, useFreeDrinkQuota } = action.payload;
                if (idMapping[bookingId]) {
                    bookingId = idMapping[bookingId];
                }
                if (typeof bookingId === 'string' && bookingId.startsWith('local_')) {
                    throw new Error(`Cannot find database ID mapping for local booking: ${bookingId}`);
                }
                const stamps = {
                    p_user_id: profileId,
                    p_stamp_count: eligibleDrinkCount || 0,
                    p_quota_used: useFreeDrinkQuota ? 1 : 0
                };
                // Counted once per bill, so sending it again after a lost answer is safe. Actions queued
                // by an older version carry no bill and can only go through the old function.
                const { error } = bookingId
                    ? await supabase.rpc('award_booking_drink_stamps', { p_booking_id: bookingId, ...stamps })
                    : await supabase.rpc('process_drink_stamps', stamps);
                if (error) throw error;
            }

            else if (action.type === 'split_payment') {
                let { bookingId, splitMode, paymentMethod, totalAmount, isFullySettled, bookingMetadata, pointsMemberId, requestedPoints } = action.payload;
                if (idMapping[bookingId]) {
                    bookingId = idMapping[bookingId];
                }
                if (typeof bookingId === 'string' && bookingId.startsWith('local_')) {
                    throw new Error(`Cannot find database ID mapping for local booking: ${bookingId}`);
                }

                const updatedRemark = bookingMetadata?.staff_remark;
                const resolvedTotal = Number(action.payload.fullOrderTotal ?? bookingMetadata?.total_amount) || 0;

                // Errors must throw so the action stays queued (a swallowed error used to drop the payment).
                // bookings has no completed_at column: writing it made every offline final round fail.
                if (isFullySettled) {
                    const rounds = getBookingSplitRounds({ staff_remark: updatedRemark || '' });
                    const methods = [...new Set(rounds.map(r => (r.method || 'qr').toLowerCase()))];
                    const resolvedMethod = methods.length === 1 ? methods[0] : (methods.length > 1 ? 'split' : (paymentMethod || 'qr'));
                    const { error } = await supabase
                        .from('bookings')
                        .update({
                            status: 'completed',
                            payment_method: resolvedMethod,
                            ...(resolvedTotal > 0 ? { total_amount: resolvedTotal } : {}),
                            staff_remark: updatedRemark
                        })
                        .eq('id', bookingId);
                    if (error) throw error;

                    // Paid once per bill by the database, so a retry of this action cannot pay twice
                    if (pointsMemberId) {
                        const { error: pointsErr } = await supabase.rpc('process_checkout_xhaus', {
                            p_booking_id: bookingId,
                            p_xhaus_earned: requestedPoints || 0,
                            p_xhaus_redeemed: 0,
                            p_xhaus_discount: 0,
                            p_user_id: pointsMemberId
                        });
                        if (pointsErr) throw pointsErr;
                    }
                } else {
                    const { error } = await supabase
                        .from('bookings')
                        .update({
                            ...(resolvedTotal > 0 ? { total_amount: resolvedTotal } : {}),
                            staff_remark: updatedRemark
                        })
                        .eq('id', bookingId);
                    if (error) throw error;
                }
            }
            
            else if (action.type === 'call_staff') {
                let { bookingId, staffRemark } = action.payload;
                
                if (idMapping[bookingId]) {
                    bookingId = idMapping[bookingId];
                }
                
                if (typeof bookingId === 'string' && bookingId.startsWith('local_')) {
                    throw new Error(`Cannot find database ID mapping for local booking: ${bookingId}`);
                }

                const { error } = await supabase
                    .from('bookings')
                    .update({ staff_remark: staffRemark })
                    .eq('id', bookingId);
                    
                if (error) throw error;
            }

            else if (action.type === 'move_table') {
                let { bookingId, tableId, staff_remark } = action.payload;
                if (idMapping[bookingId]) {
                    bookingId = idMapping[bookingId];
                }
                if (typeof bookingId === 'string' && bookingId.startsWith('local_')) {
                    throw new Error(`Cannot find database ID mapping for local booking: ${bookingId}`);
                }
                const updatePayload = { table_id: tableId };
                if (staff_remark) updatePayload.staff_remark = staff_remark;
                const { error } = await supabase
                    .from('bookings')
                    .update(updatePayload)
                    .eq('id', bookingId);
                if (error) throw error;
            }
            
            else if (action.type === 'merge_bills') {
                let { sourceBookingId, targetBookingId, sourceRemark, targetRemark, sourceOriginalTotal } = action.payload;
                if (idMapping[sourceBookingId]) {
                    sourceBookingId = idMapping[sourceBookingId];
                }
                if (idMapping[targetBookingId]) {
                    targetBookingId = idMapping[targetBookingId];
                }
                if (typeof sourceBookingId === 'string' && sourceBookingId.startsWith('local_')) {
                    throw new Error(`Cannot find database ID mapping for local source booking: ${sourceBookingId}`);
                }
                if (typeof targetBookingId === 'string' && targetBookingId.startsWith('local_')) {
                    throw new Error(`Cannot find database ID mapping for local target booking: ${targetBookingId}`);
                }
                
                // Move items
                const { error: itemsErr } = await supabase
                    .from('order_items')
                    .update({ booking_id: targetBookingId })
                    .eq('booking_id', sourceBookingId);
                if (itemsErr) throw itemsErr;
                
                // Void source booking with clear amount
                const { error: voidErr } = await supabase
                    .from('bookings')
                    .update({ 
                        status: 'void', 
                        staff_remark: sourceRemark || 'Merged offline',
                        total_amount: 0
                    })
                    .eq('id', sourceBookingId);
                if (voidErr) throw voidErr;

                // Update target booking remark and dominant CRM member if provided
                const targetUpdate = {};
                if (targetRemark) targetUpdate.staff_remark = targetRemark;
                if (action.payload.dominantMember) {
                    const dom = action.payload.dominantMember;
                    const chosenId = dom.id || dom.user_id;
                    if (chosenId) targetUpdate.user_id = chosenId;
                    if (dom.display_name) targetUpdate.pickup_contact_name = dom.display_name;
                    if (dom.phone_number) targetUpdate.pickup_contact_phone = dom.phone_number;
                }
                if (Object.keys(targetUpdate).length > 0) {
                    const { error: targetErr } = await supabase
                        .from('bookings')
                        .update(targetUpdate)
                        .eq('id', targetBookingId);
                    if (targetErr) throw targetErr;
                }
            }

            else if (action.type === 'toggle_item_check') {
                const { itemId, isChecked } = action.payload;
                const { error } = await supabase
                    .from('order_items')
                    .update({ is_checked: isChecked })
                    .eq('id', itemId);
                if (error) throw error;
            }

            else if (action.type === 'update_order_status') {
                let { bookingId, status, staffRemark } = action.payload;
                if (idMapping[bookingId]) {
                    bookingId = idMapping[bookingId];
                }
                if (typeof bookingId === 'string' && bookingId.startsWith('local_')) {
                    throw new Error(`Cannot find database ID mapping for local booking: ${bookingId}`);
                }
                const updatePayload = { status };
                if (staffRemark) updatePayload.staff_remark = staffRemark;
                const { error } = await supabase
                    .from('bookings')
                    .update(updatePayload)
                    .eq('id', bookingId);
                if (error) throw error;
            }

            else if (action.type === 'update_discount') {
                let { bookingId, discount_amount, staff_remark } = action.payload;
                if (idMapping[bookingId]) {
                    bookingId = idMapping[bookingId];
                }
                if (typeof bookingId === 'string' && bookingId.startsWith('local_')) {
                    throw new Error(`Cannot find database ID mapping for local booking: ${bookingId}`);
                }
                const updatePayload = { discount_amount: Number(discount_amount) || 0 };
                if (staff_remark !== undefined) updatePayload.staff_remark = staff_remark;
                const { error } = await supabase
                    .from('bookings')
                    .update(updatePayload)
                    .eq('id', bookingId);
                if (error) throw error;
            }

            else if (action.type === 'sync_shift') {
                const shift = action.payload;
                const corePayload = {
                    id: String(shift.id),
                    staff_name: String(shift.staffName || 'Staff'),
                    opened_at: shift.openedAt ? new Date(shift.openedAt).toISOString() : new Date().toISOString(),
                    closed_at: shift.closedAt ? new Date(shift.closedAt).toISOString() : null,
                    opening_float: Number(shift.openingFloat) || 0,
                    closed_cash: Number(shift.closedCash) || 0,
                    expected_cash: Number(shift.expectedCash) || 0,
                    difference: Number(shift.difference) || 0,
                    status: String(shift.status || 'open'),
                    transactions: Array.isArray(shift.transactions) ? shift.transactions : [],
                    adjustments: Array.isArray(shift.adjustments) ? shift.adjustments : [],
                    cash_sales: Number(shift.cashSales) || 0,
                    qr_sales: Number(shift.qrSales) || 0,
                    credit_sales: Number(shift.creditSales) || 0,
                    total_sales: Number(shift.totalSales) || 0,
                    total_in: Number(shift.totalIn) || 0,
                    total_out: Number(shift.totalOut) || 0
                };
                const { error } = await supabase.from('pos_shifts').upsert(corePayload);
                if (error) throw error;
                console.log('[Offline Sync] Shift synced successfully to cloud:', shift.id);
            }

            removeFromOfflineQueue(action.id);
        } catch (err) {
            console.error(`[Offline Sync] Failed to sync action (${action.type}):`, action, err);
            toast.error(`Sync Error (${action.type}): ${err.message || 'Unknown error'}`);
            
            if (isConnectionLost(err)) {
                setNetworkStatus(false, 'SYNC_NETWORK_ERROR');
                console.warn('[Offline Sync] Connection lost mid-sync. Aborting sync loop and preserving remaining queue items.');
                toast.warning('⚠️ การเชื่อมต่อสัญญาณหลุดขณะ Sync ข้อมูล ถูกบันทึกไว้ในเครื่องรอเชื่อมต่ออีกครั้ง');
                break;
            }

            toast.error(`Sync error (${action.type}): ${err.message || JSON.stringify(err)}`);
            action.retryCount = (action.retryCount || 0) + 1;
            if (action.retryCount < 5) {
                saveRetryCount(action.id, action.retryCount);
            } else {
                console.warn(`[Offline Sync] Action (${action.type}) reached retry limit. Moving to Dead Letter Queue (Zero Data Loss):`, action);
                addToDeadLetterQueue(action, err.message || 'Exceeded retry limit');
                // Storage can be full: only let go of the action once the dead letter queue really has it
                if (!getDeadLetterQueue().some(a => a.id === action.id)) {
                    saveRetryCount(action.id, action.retryCount);
                    continue;
                }
                removeFromOfflineQueue(action.id);
                toast.error(`⚠️ รายการ (${action.type}) ถูกย้ายเข้าคิวตรวจสอบ (DLQ) กรุณาตรวจสอบในเมนูคิว`);
            }
        }
    }

    const remaining = getOfflineQueue().length;
    if (isManual) {
        if (remaining === 0) {
            toast.success(`✅ เชื่อมโยงข้อมูลออฟไลน์เรียบร้อยแล้ว!`);
        } else {
            toast.error(`⚠️ การเชื่อมต่อไม่สมบูรณ์: เหลือ ${remaining} รายการที่กำลังลองใหม่`);
        }
    }
    
    window.dispatchEvent(new Event('offline-queue-changed'));
}

// 4. Register online listener
if (typeof window !== 'undefined') {
    window.addEventListener('online', async () => {
        console.log('[Network] Internet restored. Verifying connectivity...');
        const ok = await checkRealConnectivity();
        if (ok) {
            syncOfflineQueue();
            window.dispatchEvent(new Event('pos-online-restored'));
        }
    });

    window.addEventListener('offline', () => {
        console.log('[Network] Internet lost event received.');
        setNetworkStatus(false, 'OFFLINE_EVENT');
    });

    // Background interval check to auto-sync offline queue when internet connection drops/restores silently
    setInterval(async () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            setNetworkStatus(false, 'NAVIGATOR_OFFLINE');
            return;
        }
        // Self-heal: the offline flag can be set by a failed request or a server hiccup while the
        // browser never reports "offline", so no 'online' event ever arrives to clear it. Re-check
        // the real connection every tick while flagged offline, even with an empty queue;
        // otherwise the POS stays stuck in offline mode and edits silently stay on this device.
        if (!isOnline()) {
            const ok = await checkRealConnectivity();
            if (ok) {
                syncOfflineQueue();
                window.dispatchEvent(new Event('pos-online-restored'));
            }
            return;
        }
        const queue = getOfflineQueue();
        if (queue.length > 0) {
            const ok = await checkRealConnectivity();
            if (ok) {
                console.log('[Network] Background polling: offline queue has items. Syncing...');
                syncOfflineQueue();
            }
        }
    }, 15000);
}
