import { useState, useCallback, useRef } from 'react';
import { logOrderItemRemoval, cancelOrderItemRemoval } from '../utils/orderItemRemoval';
import { supabase } from '../lib/supabaseClient';
import { toast } from 'sonner';
import { isOnline, addToOfflineQueue, posCache, syncOfflineQueue, getOfflineQueue, saveOfflineQueue, checkRealConnectivity } from '../utils/offlineHelper';
import { recordShiftTransaction } from '../utils/shiftHelper';
import { resolveMenuItemId } from '../utils/menuHelper';
import { saveMemberProfile } from '../utils/memberProfileSave';
import { sendTrackingBroadcast, sendPOSBroadcast } from '../utils/realtimeNotifier';
import { isAdvanceUnseatedReservation } from '../utils/availabilityUtils';
import { pickActiveTableSession } from '../utils/tableTransferHelper';
import { extractCarryOverTags } from '../utils/splitPaymentHelper';
import { addLocallyPrintedIds, markItemsPrinted } from '../utils/printClaim';
import { LINEMAN_SOURCE, LINEMAN_PAYMENT_METHOD, isLinemanBooking, linemanContactName, linemanStaffRemark, linemanCloseRemark, priceLinesForBill } from '../utils/linemanHelper';

/**
 * Robust dining session validation: ensures stale bookings from past days do NOT mark table occupied.
 * Strictly separates active seated dining sessions from unseated advance reservations.
 */
function isBookingSessionActive(b, startOfToday, endOfToday, now) {
    if (!b) return false;
    if (['completed', 'void', 'cancelled', 'no_show'].includes(b.status)) return false;

    // Safety age limit: session cannot exceed 16 hours
    const bRawTime = b.booking_time || b.created_at;
    if (bRawTime) {
        const bTime = new Date(bRawTime);
        const ageMs = now.getTime() - bTime.getTime();
        if (ageMs > 16 * 60 * 60 * 1000) return false;
    }

    // If there is no active shift and the booking belongs to a closed shift, it is not an active dining session
    try {
        const activeShiftStr = localStorage.getItem('pos_current_shift');
        if (!activeShiftStr) {
            const historyStr = localStorage.getItem('pos_shift_history');
            if (historyStr) {
                const history = JSON.parse(historyStr);
                const latestClosed = Array.isArray(history) && history.length > 0 ? history[0] : null;
                if (latestClosed?.closedAt) {
                    const bTime = new Date(b.booking_time || b.created_at).getTime();
                    const closedTime = new Date(latestClosed.closedAt).getTime();
                    if (bTime <= closedTime) return false;
                }
            }
        }
    } catch (e) {}

    // Unseated advance reservations (`pending` or `confirmed`) are upcoming reservations,
    // not active seated sessions until checked in (`status === 'seated'`)
    if (isAdvanceUnseatedReservation(b)) {
        return false;
    }

    // 1. Actively seated or confirmed in-store session
    if (['seated', 'confirmed'].includes(b.status)) {
        return true;
    }
    // 2. Kitchen ready items
    if (b.status === 'ready' && b.booking_type !== 'pickup') {
        return true;
    }
    // 3. Pending session with items or walk-in/qr
    if (b.status === 'pending') {
        const isWalkInOrQR = b.booking_type === 'walk_in' || b.booking_type === 'qr' || (b.staff_remark || '').toLowerCase().includes('qr');
        const hasItems = Array.isArray(b.order_items) && b.order_items.length > 0;
        return isWalkInOrQR || hasItems || b.booking_type !== 'pickup';
    }
    return false;
}

/**
 * True when an error means the request never reached the database (offline, DNS, timeout),
 * as opposed to the database answering with a refusal (PostgREST/Postgres error code).
 */
export function isNetworkError(err) {
    if (!err) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
    const msg = String(err.message || err).toLowerCase();
    if (err.name === 'TypeError' && /fetch|network|load failed/.test(msg)) return true;
    if (/failed to fetch|networkerror|network request failed|load failed|timeout|timed out|err_internet|err_network|err_connection/.test(msg)) return true;
    // A Postgres / PostgREST answer carries a code (e.g. 42501, 23514, PGRST204): the server was reached
    if (err.code && String(err.code).length > 0) return false;
    return false;
}

export function usePOSOrder() {
    const [loading, setLoading] = useState(false);
    const walkInInFlightPromisesRef = useRef(new Map());

    const getActiveBooking = useCallback(async (tableId) => {
        const now = new Date();
        const today = new Date();
        const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0).toISOString();
        const endOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59, 999).toISOString();

        if (!isOnline()) {
            console.log('[Offline Mode] Fetching active booking from local cache for table:', tableId);
            const bookings = posCache.getBookings();
            return pickActiveTableSession(
                bookings.filter(b => String(b.table_id) === String(tableId)),
                now,
                b => isBookingSessionActive(b, startOfToday, endOfToday, now)
            );
        }

        try {
            const { data: candidates, error } = await supabase
                .from('bookings')
                .select('*, tables_layout(*), profiles(*), order_items(*, menu_items(name, category_id, is_drink_stamp_eligible, menu_categories(name, is_drink_stamp_eligible)))')
                .eq('table_id', tableId)
                .in('status', ['pending', 'confirmed', 'seated', 'ready'])
                .order('booking_time', { ascending: false });

            if (error) {
                if (error.code !== 'PGRST116') {
                    console.error('[getActiveBooking] Query error, falling back to cache:', error);
                    throw error;
                }
            }

            const validCandidates = (candidates || []).filter(b => isBookingSessionActive(b, startOfToday, endOfToday, now));
            
            // A session already in progress beats one booked for later, then seated beats pending
            const data = pickActiveTableSession(validCandidates, now, () => true);

            if (data) {
                // Self-healing: if booking is already seated, strip any lingering GPS approval markers
                if (data.status === 'seated' && ((data.staff_remark || '').includes('WAITING_APPROVAL') || (data.staff_remark || '').includes('GPS_UNVERIFIED'))) {
                    const cleaned = (data.staff_remark || '')
                        .replace(/\[WAITING_APPROVAL\]/gi, '')
                        .replace(/\[GPS_UNVERIFIED\]/gi, '')
                        .replace(/\s+/g, ' ')
                        .trim();
                    data.staff_remark = cleaned;
                    supabase.from('bookings').update({ staff_remark: cleaned }).eq('id', data.id).then(() => {});
                }

                // Update local bookings cache
                const currentBookings = posCache.getBookings().filter(b => String(b.table_id) !== String(tableId));
                currentBookings.push(data);
                posCache.setBookings(currentBookings);
            } else {
                // Table is free / booking closed or voided -> remove from posCache
                const currentBookings = posCache.getBookings().filter(b => String(b.table_id) !== String(tableId));
                posCache.setBookings(currentBookings);
            }
            return data;
        } catch (err) {
            console.error('Network error fetching booking, fallback to cache:', err);
            const bookings = posCache.getBookings();
            return pickActiveTableSession(
                bookings.filter(b => String(b.table_id) === String(tableId)),
                now,
                b => isBookingSessionActive(b, startOfToday, endOfToday, now)
            );
        }
    }, []);

    const createWalkIn = async (table = null, customPax = null, userId = null, extraRemark = '') => {
        const tableId = table ? table.id : null;

        // In-flight deduplication: prevent double-clicks/rapid concurrent calls from inserting duplicate rows
        const dedupKey = tableId ? `walkin_table_${tableId}` : null;
        if (dedupKey && walkInInFlightPromisesRef.current.has(dedupKey)) {
            return await walkInInFlightPromisesRef.current.get(dedupKey);
        }

        const capacity = customPax ? parseInt(customPax) : (table ? (table.capacity || 2) : 2);
        const now = new Date();
        const nowIso = now.toISOString();
        const durationHours = 2;
        const endIso = new Date(now.getTime() + (durationHours * 60 * 60 * 1000)).toISOString();
        const staffRemark = `Walk-in Guest${extraRemark || ''}`;

        // Existing active session guard: if this table was seated in the last 45 seconds with 0 items, reuse it
        if (tableId) {
            const cachedBookings = posCache.getBookings() || [];
            const recentEmptySeated = cachedBookings.find(b => 
                String(b.table_id) === String(tableId) &&
                b.status === 'seated' &&
                (!b.order_items || b.order_items.length === 0) &&
                (now.getTime() - new Date(b.booking_time || b.created_at || now).getTime() < 45000)
            );
            if (recentEmptySeated) {
                console.warn(`[createWalkIn] Reusing existing empty seated session for table ${tableId}:`, recentEmptySeated.id);
                return recentEmptySeated;
            }
        }

        const executeCreate = async () => {
            if (!isOnline()) {
                console.log('[Offline Mode] Creating offline walk-in session');
                const tempId = `local_${Date.now()}`;
                const mockBooking = {
                    id: tempId,
                    table_id: tableId,
                    status: 'seated',
                    booking_type: 'walk_in',
                    booking_time: nowIso,
                    end_time: endIso,
                    pax: capacity,
                    user_id: userId || null,
                    staff_remark: `${staffRemark} (Offline)`,
                    tables_layout: table || null
                };

                // Save to active bookings cache
                const bookings = posCache.getBookings().filter(b => tableId ? String(b.table_id) !== String(tableId) : true);
                bookings.push(mockBooking);
                posCache.setBookings(bookings);

                // Queue sync action
                addToOfflineQueue('create_walkin', {
                    tableId: tableId,
                    tempBookingId: tempId,
                    pax: mockBooking.pax,
                    user_id: userId || null,
                    status: 'seated',
                    bookingTime: mockBooking.booking_time,
                    endTime: mockBooking.end_time,
                    staffRemark: mockBooking.staff_remark
                });

                toast.info('เปิดโต๊ะเรียบร้อยแล้ว (โหมดออฟไลน์)');
                return mockBooking;
            }

            try {
                const { data, error } = await supabase
                    .from('bookings')
                    .insert({
                        table_id: tableId,
                        status: 'seated',
                        booking_type: 'walk_in',
                        booking_time: nowIso,
                        end_time: endIso,
                        pax: capacity,
                        user_id: userId || null,
                        staff_remark: staffRemark
                    })
                    .select('*, tables_layout(*), profiles(*)')
                    .single();

                if (error) throw error;
                
                // Cache locally
                const bookings = posCache.getBookings().filter(b => tableId ? String(b.table_id) !== String(tableId) : true);
                bookings.push(data);
                posCache.setBookings(bookings);

                return data;
            } catch (err) {
                console.error('Failed to create walk-in online, fallback to offline queue:', err);
                const tempId = `local_${Date.now()}`;
                const mockBooking = {
                    id: tempId,
                    table_id: tableId,
                    status: 'seated',
                    booking_type: 'walk_in',
                    booking_time: nowIso,
                    end_time: endIso,
                    pax: capacity,
                    staff_remark: `${staffRemark} (Offline Fallback)`,
                    tables_layout: table || null
                };

                const bookings = posCache.getBookings().filter(b => tableId ? String(b.table_id) !== String(tableId) : true);
                bookings.push(mockBooking);
                posCache.setBookings(bookings);

                addToOfflineQueue('create_walkin', {
                    tableId: tableId,
                    tempBookingId: tempId,
                    pax: mockBooking.pax,
                    user_id: userId || null,
                    status: 'seated',
                    bookingTime: mockBooking.booking_time,
                    endTime: mockBooking.end_time,
                    staffRemark: mockBooking.staff_remark
                });

                toast.info('เปิดโต๊ะเรียบร้อยแล้ว (โหมดออฟไลน์)');
                return mockBooking;
            }
        };

        if (dedupKey) {
            const promise = executeCreate();
            walkInInFlightPromisesRef.current.set(dedupKey, promise);
            try {
                return await promise;
            } finally {
                walkInInFlightPromisesRef.current.delete(dedupKey);
            }
        }

        return await executeCreate();
    };

    const updateGuestCount = async (bookingId, newPax) => {
        const paxNum = parseInt(newPax) || 1;
        if (!isOnline() || (typeof bookingId === 'string' && bookingId.startsWith('local_'))) {
            const bookings = posCache.getBookings();
            const idx = bookings.findIndex(b => b.id === bookingId);
            if (idx !== -1) {
                bookings[idx].pax = paxNum;
                posCache.setBookings(bookings);
            }
            addToOfflineQueue('update_pax', { bookingId, pax: paxNum });
            toast.success(`อัปเดตจำนวนลูกค้าเป็น ${paxNum} คนเรียบร้อย (ออฟไลน์)`);
            return true;
        }

        try {
            const { error } = await supabase
                .from('bookings')
                .update({ pax: paxNum })
                .eq('id', bookingId);
                
            if (error) throw error;
            
            const bookings = posCache.getBookings();
            const idx = bookings.findIndex(b => b.id === bookingId);
            if (idx !== -1) {
                bookings[idx].pax = paxNum;
                posCache.setBookings(bookings);
            }
            toast.success(`อัปเดตจำนวนลูกค้าเป็น ${paxNum} คนเรียบร้อย`);
            return true;
        } catch (err) {
            console.error('Failed to update pax online:', err);
            toast.error('ไม่สามารถอัปเดตจำนวนคนได้: ' + err.message);
            return false;
        }
    };

    // opts.lineman = { code }: a LINE MAN bill (stock and slips only, never shop sales).
    // Same path as take-away; only source, remark and contact differ, and no member is attached.
    const createWalkInPickup = async (note = 'Walk-in Pick-up', userId = null, opts = {}) => {
        const lineman = opts && opts.lineman ? opts.lineman : null;
        const source = lineman ? LINEMAN_SOURCE : 'pos';
        const contact = lineman ? linemanContactName(lineman.code) : note;
        const baseRemark = lineman ? linemanStaffRemark(lineman.code) : 'Walk-in Pick-up';
        const memberId = lineman ? null : (userId || null);

        if (!isOnline()) {
            console.log('[Offline Mode] Creating offline walk-in pickup');
            const tempId = `local_pickup_${Date.now()}`;
            const mockBooking = {
                id: tempId,
                table_id: null,
                source,
                status: 'seated',
                booking_type: 'pickup',
                booking_time: new Date().toISOString(),
                pax: 1,
                customer_note: contact,
                pickup_contact_name: contact,
                staff_remark: `${baseRemark} (Offline)`,
                user_id: memberId
            };

            const bookings = posCache.getBookings();
            bookings.push(mockBooking);
            posCache.setBookings(bookings);

            addToOfflineQueue('create_pickup', {
                tempBookingId: tempId,
                customerNote: contact,
                status: 'seated',
                bookingTime: mockBooking.booking_time,
                userId: memberId,
                source,
                staffRemark: lineman ? mockBooking.staff_remark : undefined
            });

            toast.warning(lineman ? 'ออฟไลน์: เปิดบิล LINE MAN ในเครื่องแล้ว' : '⚠️ ออฟไลน์: เปิดบิลรับกลับบ้านในเครื่องแล้ว');
            return mockBooking;
        }

        try {
            const { data, error } = await supabase
                .from('bookings')
                .insert({
                    table_id: null,
                    source,
                    status: 'seated',
                    booking_type: 'pickup',
                    booking_time: new Date().toISOString(),
                    pax: 1,
                    customer_note: contact,
                    pickup_contact_name: contact,
                    staff_remark: baseRemark,
                    user_id: memberId
                })
                .select('*, profiles(*)')
                .single();

            if (error) throw error;
            
            const bookings = posCache.getBookings();
            bookings.push(data);
            posCache.setBookings(bookings);

            return data;
        } catch (err) {
            console.error('Failed to create walk-in pickup online, falling back to offline queue:', err);
            const tempId = `local_pickup_${Date.now()}`;
            const mockBooking = {
                id: tempId,
                table_id: null,
                source,
                status: 'seated',
                booking_type: 'pickup',
                booking_time: new Date().toISOString(),
                pax: 1,
                customer_note: contact,
                pickup_contact_name: contact,
                staff_remark: `${baseRemark} (Offline Fallback)`
            };

            const bookings = posCache.getBookings();
            bookings.push(mockBooking);
            posCache.setBookings(bookings);

            addToOfflineQueue('create_pickup', {
                tempBookingId: tempId,
                customerNote: contact,
                status: 'seated',
                bookingTime: mockBooking.booking_time,
                source,
                staffRemark: lineman ? mockBooking.staff_remark : undefined
            });

            toast.warning(lineman ? 'บันทึกการเปิดบิล LINE MAN เข้าคิวออฟไลน์' : '⚠️ บันทึกการเปิดบิลรับกลับบ้านเข้าคิวออฟไลน์');
            return mockBooking;
        }
    };

    // opts.lineman: the bill is LINE MAN, so every line is saved at price 0 (stock only).
    // The cached booking is checked as well, so a caller that forgets the flag cannot put money on it.
    const submitOrderItems = async (bookingId, rawItems, opts = {}) => {
        if (!rawItems || rawItems.length === 0) return true;
        const cachedForPricing = (posCache.getBookings() || []).find(b => b && b.id === bookingId);
        const isLinemanBill = Boolean(opts?.lineman) || isLinemanBooking(cachedForPricing);
        const items = priceLinesForBill(rawItems, isLinemanBill);

        // If booking is a local temporary booking but network is available, attempt to sync booking online first
        if (typeof bookingId === 'string' && bookingId.startsWith('local_') && isOnline()) {
            try {
                const bookings = posCache.getBookings();
                const localBooking = bookings.find(b => b.id === bookingId);
                if (localBooking) {
                    const { data: newBooking, error: createErr } = await supabase
                        .from('bookings')
                        .insert({
                            table_id: localBooking.table_id || null,
                            status: localBooking.status || 'seated',
                            booking_type: localBooking.booking_type || 'walk_in',
                            booking_time: localBooking.booking_time || new Date().toISOString(),
                            pax: localBooking.pax || 2,
                            user_id: localBooking.user_id || null,
                            staff_remark: localBooking.staff_remark || 'Walk-in Guest',
                            // Keep what tells a take-away or LINE MAN bill apart (undefined is not sent)
                            source: localBooking.source || undefined,
                            customer_note: localBooking.customer_note || undefined,
                            pickup_contact_name: localBooking.pickup_contact_name || undefined
                        })
                        .select('*, tables_layout(*)')
                        .single();
                        
                    if (!createErr && newBooking) {
                        // Record local temp ID mapping so offline queue actions (like attach_customer) can map smoothly
                        try {
                            const idMapping = JSON.parse(localStorage.getItem('pos_offline_id_mapping')) || {};
                            idMapping[bookingId] = newBooking.id;
                            localStorage.setItem('pos_offline_id_mapping', JSON.stringify(idMapping));
                        } catch (mapErr) {}

                        // Replace the local booking in posCache with the new online booking
                        const idx = bookings.findIndex(b => b.id === bookingId);
                        if (idx !== -1) {
                            bookings[idx] = newBooking;
                            posCache.setBookings(bookings);
                        } else {
                            bookings.push(newBooking);
                            posCache.setBookings(bookings);
                        }
                        
                        const queue = getOfflineQueue();
                        const newQueue = queue.filter(q => 
                            !((q.type === 'create_walkin' || q.type === 'create_pickup') && q.payload.tempBookingId === bookingId)
                        );
                        if (queue.length !== newQueue.length) {
                            saveOfflineQueue(newQueue);
                        }

                        bookingId = newBooking.id;
                    }
                }
            } catch (syncErr) {
                console.warn("[submitOrderItems] Could not auto-sync local booking before inserting items:", syncErr);
            }
        }

        if (!isOnline() || (typeof bookingId === 'string' && bookingId.startsWith('local_'))) {
            console.log('[Offline Mode] Submitting items to offline queue');
            // Save order items inside booking cache for local UI consistency
            const newOrderItems = items.map((item, i) => {
                const finalOpts = [...(item.selected_options || [])];
                if (item.item_note) {
                    finalOpts.push({ name: `Note: ${item.item_note}` });
                }
                const isCustom = Boolean(item.is_custom === true || item.is_emergency === true || String(item.id).startsWith('custom_'));
                const resolvedName = item.custom_name || item.name || (isCustom ? 'เมนูเพิ่มเติม' : 'Item');
                const resolvedDest = item.destination 
                    || (item.selected_options?.find(o => o.destination)?.destination)
                    || (item.selected_options?.some(o => (typeof o === 'string' ? o : o.name || '').includes('บาร์')) ? 'bar' : (item.category_id === '7524bb8a-4698-45c6-aa17-d8ccc296f667' ? 'bar' : 'kitchen'));
                return {
                    id: `local_item_${Date.now()}_${i}`,
                    booking_id: bookingId,
                    menu_item_id: resolveMenuItemId(item),
                    quantity: item.quantity,
                    price_at_time: item.price,
                    ...(item.channel ? { channel: item.channel } : {}),
                    selected_options: finalOpts,
                    name: resolvedName,
                    custom_name: isCustom ? resolvedName : null,
                    is_custom: isCustom,
                    destination: resolvedDest,
                    category_id: item.category_id || '',
                    category_name: item.category_name || (resolvedDest === 'bar' ? 'เครื่องดื่ม' : 'อาหาร'),
                    item_note: item.item_note || '',
                    menu_items: { 
                        name: resolvedName,
                        category_id: item.category_id || '',
                        menu_categories: { name: item.category_name || (resolvedDest === 'bar' ? 'เครื่องดื่ม' : 'อาหาร') }
                    }
                };
            });

            const bookings = posCache.getBookings();
            const idx = bookings.findIndex(b => b.id === bookingId);
            if (idx !== -1) {
                const existingOrderItems = bookings[idx].order_items || [];
                bookings[idx].order_items = [...existingOrderItems, ...newOrderItems];
                posCache.setBookings(bookings);
            }

            addToOfflineQueue('submit_items', { bookingId, items });
            toast.info('บันทึกรายการอาหารเข้าคิวเรียบร้อยแล้ว (โหมดออฟไลน์)');
            return { bookingId, insertedItems: newOrderItems };
        }

        try {
            const itemsToInsert = items.map(item => {
                const finalOpts = [...(item.selected_options || [])];
                if (item.item_note) {
                    finalOpts.push({ name: `Note: ${item.item_note}` });
                }
                const isCustom = Boolean(item.is_custom === true || item.is_emergency === true || String(item.id).startsWith('custom_'));
                const customName = item.custom_name || item.name || null;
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
                    destination: resolvedDest
                };
            });

            const { data: insertedData, error } = await supabase
                .from('order_items')
                .insert(itemsToInsert)
                .select('*, menu_items(name, category_id, menu_categories(name))');
            if (error) throw error;

            const enrichedInserted = (insertedData || []).map((row, index) => {
                const sourceItem = items[index] || {};
                const isItemCustom = Boolean(row.is_custom === true || sourceItem.is_custom === true || sourceItem.is_emergency === true || String(sourceItem.id).startsWith('custom_'));
                const resolvedDest = row.destination 
                    || sourceItem.destination 
                    || (sourceItem.selected_options?.find(o => o.destination)?.destination) 
                    || (row.selected_options?.find(o => o.destination)?.destination) 
                    || (sourceItem.category_id === '7524bb8a-4698-45c6-aa17-d8ccc296f667' ? 'bar' : 'kitchen');
                const menuItemsObj = row.menu_items || {
                    name: row.custom_name || sourceItem.name || (isItemCustom ? 'เมนูเพิ่มเติม' : 'Item'),
                    category_id: sourceItem.category_id || '',
                    menu_categories: { name: sourceItem.category_name || (resolvedDest === 'bar' ? 'เครื่องดื่ม' : 'อาหาร') }
                };
                const finalName = row.custom_name || row.name || menuItemsObj.name || sourceItem.name || (isItemCustom ? 'เมนูเพิ่มเติม' : 'Item');
                return {
                    ...row,
                    name: finalName,
                    custom_name: isItemCustom ? (row.custom_name || finalName) : null,
                    category_id: row.category_id || menuItemsObj.category_id || sourceItem.category_id || '',
                    category_name: row.category_name || menuItemsObj.menu_categories?.name || sourceItem.category_name || (resolvedDest === 'bar' ? 'เครื่องดื่ม' : 'อาหาร'),
                    menu_items: menuItemsObj,
                    selected_options: row.selected_options || sourceItem.selected_options || [],
                    item_note: sourceItem.item_note || '',
                    destination: resolvedDest,
                    is_custom: isItemCustom
                };
            });

            // Immediately track inserted items in localStorage so realtime listeners don't double print
            if (enrichedInserted && enrichedInserted.length > 0 && bookingId && typeof window !== 'undefined') {
                const insertedIds = enrichedInserted.map(r => r.id).filter(Boolean);
                addLocallyPrintedIds(bookingId, insertedIds);
                // This terminal prints these items itself. Flag them in the database right away so
                // no other POS device (or its safety heartbeat) auto-prints the same slips again.
                await markItemsPrinted(insertedIds);
            }

            if (isOnline() && typeof bookingId === 'string' && !bookingId.startsWith('local_')) {
                try {
                    const { data: allItems } = await supabase
                        .from('order_items')
                        .select('price_at_time, quantity')
                        .eq('booking_id', bookingId);
                    if (allItems && allItems.length > 0) {
                        const newTotal = allItems.reduce((s, i) => s + ((Number(i.price_at_time) || 0) * (Number(i.quantity) || 1)), 0);
                        await supabase.from('bookings').update({ total_amount: newTotal }).eq('id', bookingId);
                    }
                } catch (tErr) {
                    console.warn('[submitOrderItems] Total recalculate error:', tErr);
                }
            }

            return { bookingId, insertedItems: enrichedInserted };
        } catch (err) {
            console.error('Failed to submit items online, fallback to offline queue:', err);
            
            const newOrderItems = items.map((item, i) => {
                const finalOpts = [...(item.selected_options || [])];
                if (item.item_note) {
                    finalOpts.push({ name: `Note: ${item.item_note}` });
                }
                const isCustom = Boolean(item.is_custom || item.is_emergency || (!item.menu_item_id && !item.id && item.custom_name) || String(item.id).startsWith('custom_'));
                const resolvedName = item.custom_name || item.name || (isCustom ? 'เมนูเพิ่มเติม' : 'Item');
                const catId = item.category_id || '';
                const DEFAULT_BAR_CATS = [
                    '7524bb8a-4698-45c6-aa17-d8ccc296f667',
                    '912683ef-fdc3-40a3-8dd8-b09507791240',
                    'b441665e-2f23-4df3-a11d-63485e1690dc',
                    'a2c783fc-975b-4779-b9eb-67391eeafd1f',
                    '1983955d-5787-4351-b729-51b95761f125',
                    '1407d869-4eed-489e-aeeb-ba7ef19f57bd',
                    '8a3dcc6b-9eff-42b2-83d5-1e02dd0a98cd'
                ];
                let resolvedDest = DEFAULT_BAR_CATS.includes(catId) || item.destination === 'bar' ? 'bar' : (item.destination === 'other' ? 'other' : 'kitchen');

                return {
                    id: `local_item_${Date.now()}_${i}`,
                    booking_id: bookingId,
                    menu_item_id: resolveMenuItemId(item),
                    quantity: item.quantity,
                    price_at_time: item.price,
                    ...(item.channel ? { channel: item.channel } : {}),
                    selected_options: finalOpts,
                    name: resolvedName,
                    custom_name: isCustom ? (item.custom_name || resolvedName) : null,
                    is_custom: isCustom,
                    destination: resolvedDest,
                    category_id: item.category_id || '',
                    category_name: item.category_name || (resolvedDest === 'bar' ? 'เครื่องดื่ม' : 'อาหาร'),
                    item_note: item.item_note || '',
                    menu_items: { 
                        name: resolvedName, 
                        category_id: item.category_id || '',
                        menu_categories: { name: item.category_name || (resolvedDest === 'bar' ? 'เครื่องดื่ม' : 'อาหาร') }
                    }
                };
            });

            // Local cache update
            const bookings = posCache.getBookings();
            const idx = bookings.findIndex(b => b.id === bookingId);
            if (idx !== -1) {
                const existingOrderItems = bookings[idx].order_items || [];
                bookings[idx].order_items = [...existingOrderItems, ...newOrderItems];
                posCache.setBookings(bookings);
            }

            addToOfflineQueue('submit_items', { bookingId, items });
            toast.info('บันทึกรายการอาหารเข้าคิวเรียบร้อยแล้ว (โหมดออฟไลน์)');
            return { bookingId, insertedItems: newOrderItems };
        }
    };

    const completeCheckout = async (
        bookingId, 
        totalAmount, 
        paymentMethod = 'cash', 
        discountAmount = 0,
        xhausEarned = 0,
        xhausRedeemed = 0,
        xhausDiscount = 0,
        rewardCode = null,
        rewardId = null,
        profileId = null,
        cashReceived = 0,
        changeDue = 0,
        settledAmount = null
    ) => {
        setLoading(true);
        
        const isCashMethod = String(paymentMethod || '').toLowerCase() === 'cash';
        const numCashRecv = Number(cashReceived) || 0;
        const actualShiftAmount = (settledAmount !== null && settledAmount !== undefined && !isNaN(Number(settledAmount)))
            ? Math.max(0, Number(settledAmount))
            : (Number(totalAmount) || 0);
        const numChangeDue = Number(changeDue) || (isCashMethod && numCashRecv > 0 ? Math.max(0, numCashRecv - actualShiftAmount) : 0);
        const cashTag = isCashMethod && numCashRecv > 0 ? ` [CASH: RECV=${numCashRecv}, CHANGE=${numChangeDue}]` : '';

        if (!isOnline() || (typeof bookingId === 'string' && bookingId.startsWith('local_'))) {
            console.log('[Offline Mode] Checking out table offline');
            const bookings = posCache.getBookings();
            const updatedBookings = bookings.map(b => {
                if (b.id === bookingId) {
                    const transferTags = extractCarryOverTags(b.staff_remark);
                    const baseRemark = rewardCode 
                        ? `Paid by ${paymentMethod.toUpperCase()} | Reward: ${rewardCode}${cashTag}`
                        : `Paid by ${paymentMethod.toUpperCase()}${cashTag}`;
                    const remarkText = transferTags ? `${baseRemark} ${transferTags}`.trim() : baseRemark;

                    return { 
                        ...b, 
                        status: 'completed', 
                        total_amount: totalAmount, 
                        discount_amount: discountAmount, 
                        xhaus_earned: xhausEarned,
                        xhaus_redeemed: xhausRedeemed,
                        xhaus_discount: xhausDiscount,
                        xhaus_reward_id: rewardId,
                        user_id: profileId || b.user_id,
                        cash_received: numCashRecv > 0 ? numCashRecv : null,
                        cash_change: numCashRecv > 0 ? numChangeDue : null,
                        staff_remark: remarkText
                    };
                }
                return b;
            });
            posCache.setBookings(updatedBookings);

            addToOfflineQueue('complete_checkout', { 
                bookingId, 
                totalAmount, 
                paymentMethod, 
                discountAmount, 
                xhausEarned, 
                xhausRedeemed, 
                xhausDiscount,
                rewardCode,
                rewardId,
                profileId,
                cashReceived: numCashRecv,
                changeDue: numChangeDue
            });
            recordShiftTransaction(bookingId, actualShiftAmount, paymentMethod);
            
            setLoading(false);
            toast.success('✅ เช็คบิลเรียบร้อยแล้ว (บันทึกออฟไลน์ในเครื่อง)');
            return true;
        }

        try {
            // 1. Fetch current remark and tracking_token to preserve transfer tags (e.g. [MERGED_FROM:...], [MOVED:...])
            let existingRemark = '';
            let existingTrackingToken = null;
            try {
                const { data: curB } = await supabase.from('bookings').select('staff_remark, tracking_token').eq('id', bookingId).maybeSingle();
                existingRemark = curB?.staff_remark || '';
                existingTrackingToken = curB?.tracking_token || null;
            } catch (e) {}

            const transferTags = extractCarryOverTags(existingRemark);

            const baseRemark = rewardCode 
                ? `Paid by ${paymentMethod.toUpperCase()} | Reward: ${rewardCode}${cashTag}`
                : `Paid by ${paymentMethod.toUpperCase()}${cashTag}`;

            const remarkText = transferTags ? `${baseRemark} ${transferTags}`.trim() : baseRemark;

            const updatePayload = {
                status: 'completed',
                total_amount: totalAmount,
                discount_amount: discountAmount,
                staff_remark: remarkText,
                xhaus_earned: parseFloat(xhausEarned) || 0,
                xhaus_redeemed: parseFloat(xhausRedeemed) || 0,
                xhaus_discount: parseFloat(xhausDiscount) || 0
            };
            if (rewardId) {
                updatePayload.xhaus_reward_id = rewardId;
            }
            if (profileId) {
                updatePayload.user_id = profileId;
            }

            const { error: bookingErr } = await supabase
                .from('bookings')
                .update(updatePayload)
                .eq('id', bookingId);

            if (bookingErr) throw bookingErr;

            if (existingTrackingToken) {
                sendTrackingBroadcast(existingTrackingToken, 'order_status_updated', {
                    status: 'completed',
                    booking_id: bookingId
                });
            }
            sendPOSBroadcast('online_order_status_updated', {
                booking_id: bookingId,
                status: 'completed'
            });

            // 1.5 Increment reward used_count quota if rewardId is present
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
                } catch (rwErr) {
                    console.warn('Failed to increment reward used_count:', rwErr);
                }
            }

            // 2. Process xhaus transaction in database (updates profile points & booking xhaus columns)
            const earned = parseFloat(xhausEarned) || 0;
            const redeemed = parseFloat(xhausRedeemed) || 0;

            if (earned > 0 || redeemed > 0 || profileId) {
                let rpcSucceeded = false;
                try {
                    const { error: rpcErr } = await supabase.rpc('process_checkout_xhaus', {
                        p_booking_id: bookingId,
                        p_xhaus_earned: earned,
                        p_xhaus_redeemed: redeemed,
                        p_xhaus_discount: parseFloat(xhausDiscount) || 0,
                        p_user_id: profileId || null
                    });
                    if (!rpcErr) rpcSucceeded = true;
                    else console.warn('process_checkout_xhaus RPC returned error:', rpcErr);
                } catch (rpcEx) {
                    console.warn('process_checkout_xhaus RPC call exception:', rpcEx);
                }

                // JS fallback profile update if RPC failed
                const targetProfileId = profileId;
                if (!rpcSucceeded && targetProfileId) {
                    let pointsSaved = false;
                    try {
                        const { data: pData } = await supabase.from('profiles')
                            .select('xhaus_balance, total_earned_xhaus, total_redeemed_xhaus')
                            .eq('id', targetProfileId).maybeSingle();
                        if (pData) {
                            const currentBal = parseFloat(pData.xhaus_balance) || 0;
                            const newBalance = Math.max(0, currentBal + earned - redeemed);
                            const newEarned = (parseFloat(pData.total_earned_xhaus) || 0) + earned;
                            const newRedeemed = (parseFloat(pData.total_redeemed_xhaus) || 0) + redeemed;

                            await saveMemberProfile(supabase, targetProfileId, {
                                xhaus_balance: newBalance,
                                total_earned_xhaus: newEarned,
                                total_redeemed_xhaus: newRedeemed
                            });
                            pointsSaved = true;
                        }
                    } catch (e) {
                        console.error('JS fallback xhaus update failed:', e);
                    }
                    // The bill itself is closed; only the member's points are missing
                    if (!pointsSaved && (earned > 0 || redeemed > 0)) {
                        toast.error('ปิดบิลแล้ว แต่บันทึกแต้มของลูกค้าไม่สำเร็จ ให้แอดมินเช็กที่หลังร้าน', { duration: 8000 });
                    }
                }
            }

            setLoading(false);
            
            // Remove from local active bookings cache (including any stale bookings on that table)
            const currentCached = posCache.getBookings() || [];
            const targetB = currentCached.find(b => b.id === bookingId);
            const targetTableId = targetB?.table_id;
            const bookings = currentCached.filter(b => {
                if (b.id === bookingId) return false;
                if (targetTableId && String(b.table_id) === String(targetTableId)) return false;
                return true;
            });
            posCache.setBookings(bookings);

            // Record in current shift
            recordShiftTransaction(bookingId, actualShiftAmount, paymentMethod);

            toast.success('Order completed successfully');
            return true;
        } catch (err) {
            // Only a lost connection may fall back to the offline queue. A database refusal (permission,
            // constraint, bad column) would fail again on every sync and must not count money in the shift.
            if (!isNetworkError(err)) {
                console.error('Checkout rejected by the database (not queued):', err);
                setLoading(false);
                toast.error(`ปิดบิลไม่สำเร็จ: ${err?.message || 'ฐานข้อมูลไม่รับข้อมูล'} (ยังไม่ได้บันทึกการชำระ)`);
                return false;
            }
            console.error('Network lost during checkout, queueing offline checkout:', err);

            const bookings = posCache.getBookings();
            const updatedBookings = bookings.map(b => {
                if (b.id === bookingId) {
                    return { 
                        ...b, 
                        status: 'completed', 
                        total_amount: totalAmount, 
                        discount_amount: discountAmount, 
                        xhaus_earned: xhausEarned,
                        xhaus_redeemed: xhausRedeemed,
                        xhaus_discount: xhausDiscount,
                        xhaus_reward_id: rewardId,
                        user_id: profileId || b.user_id,
                        cash_received: numCashRecv > 0 ? numCashRecv : null,
                        cash_change: numCashRecv > 0 ? numChangeDue : null,
                        staff_remark: (() => {
                            const tags = extractCarryOverTags(b.staff_remark);
                            const base = rewardCode
                                ? `Paid by ${paymentMethod.toUpperCase()} | Reward: ${rewardCode}${cashTag}`
                                : `Paid by ${paymentMethod.toUpperCase()}${cashTag}`;
                            return tags ? `${base} ${tags}`.trim() : base;
                        })()
                    };
                }
                return b;
            });
            posCache.setBookings(updatedBookings);

            addToOfflineQueue('complete_checkout', { 
                bookingId, 
                totalAmount, 
                paymentMethod, 
                discountAmount, 
                xhausEarned, 
                xhausRedeemed, 
                xhausDiscount,
                rewardCode,
                rewardId,
                profileId,
                cashReceived: numCashRecv,
                changeDue: numChangeDue
            });
            recordShiftTransaction(bookingId, actualShiftAmount, paymentMethod);

            setLoading(false);
            toast.success('✅ เช็คบิลเรียบร้อยแล้ว (เข้าคิวรอส่งเซิร์ฟเวอร์)');
            return true;
        }
    };

    // Close a LINE MAN bill: no payment modal, no money, no shift transaction, no points.
    // Total and discounts are 0; payment_method 'lineman' and source 'lineman' keep it out of
    // every shop figure. Stock was already deducted when the lines were saved.
    const completeLinemanCheckout = async (bookingId, booking = null) => {
        if (!bookingId) return false;
        setLoading(true);
        const zeroPayload = {
            status: 'completed',
            total_amount: 0,
            discount_amount: 0,
            xhaus_earned: 0,
            xhaus_redeemed: 0,
            xhaus_discount: 0,
            payment_method: LINEMAN_PAYMENT_METHOD
        };

        const queueOffline = () => {
            const bookings = posCache.getBookings();
            posCache.setBookings(bookings.map(b => (b.id === bookingId
                ? { ...b, ...zeroPayload, staff_remark: linemanCloseRemark(b, extractCarryOverTags(b.staff_remark)) }
                : b)));
            addToOfflineQueue('complete_checkout', {
                bookingId,
                totalAmount: 0,
                paymentMethod: LINEMAN_PAYMENT_METHOD,
                discountAmount: 0,
                xhausEarned: 0,
                xhausRedeemed: 0,
                xhausDiscount: 0,
                rewardCode: null,
                rewardId: null,
                profileId: null,
                cashReceived: 0,
                changeDue: 0
            });
            setLoading(false);
            toast.success('ปิดบิล LINE MAN แล้ว (บันทึกออฟไลน์ในเครื่อง)');
            return true;
        };

        if (!isOnline() || (typeof bookingId === 'string' && bookingId.startsWith('local_'))) {
            return queueOffline();
        }

        try {
            let current = booking;
            try {
                const { data: curB } = await supabase.from('bookings')
                    .select('staff_remark, pickup_contact_name, customer_note, source, tracking_token')
                    .eq('id', bookingId).maybeSingle();
                if (curB) current = { ...(booking || {}), ...curB };
            } catch (e) {}

            const { error } = await supabase
                .from('bookings')
                .update({ ...zeroPayload, staff_remark: linemanCloseRemark(current, extractCarryOverTags(current?.staff_remark || '')) })
                .eq('id', bookingId);
            if (error) throw error;

            sendPOSBroadcast('online_order_status_updated', { booking_id: bookingId, status: 'completed' });

            const currentCached = posCache.getBookings() || [];
            posCache.setBookings(currentCached.filter(b => b.id !== bookingId));
            setLoading(false);
            toast.success('ปิดบิล LINE MAN แล้ว');
            return true;
        } catch (err) {
            if (!isNetworkError(err)) {
                console.error('LINE MAN close rejected by the database (not queued):', err);
                setLoading(false);
                toast.error(`ปิดบิล LINE MAN ไม่สำเร็จ: ${err?.message || 'ฐานข้อมูลไม่รับข้อมูล'}`);
                return false;
            }
            return queueOffline();
        }
    };

    const acceptOrder = async (bookingId) => {
        setLoading(true);
        const cleanRemark = (str = '') => (str || '')
            .replace(/\[WAITING_APPROVAL\]/gi, '')
            .replace(/\[GPS_UNVERIFIED\]/gi, '')
            .replace(/\s+/g, ' ')
            .trim();

        if (!isOnline() || (typeof bookingId === 'string' && bookingId.startsWith('local_'))) {
            console.log('[Offline Mode] Accepting order offline');
            const bookings = posCache.getBookings();
            let targetTableId = null;
            const updated = bookings.map(b => {
                if (b.id !== bookingId) return b;
                targetTableId = b.table_id;
                return { ...b, status: 'seated', staff_remark: cleanRemark(b.staff_remark) };
            });
            posCache.setBookings(updated);
            if (targetTableId) {
                window.dispatchEvent(new CustomEvent('pos_table_occupied', { 
                    detail: { 
                        tableId: targetTableId, 
                        booking: { id: bookingId, table_id: targetTableId, status: 'seated', staff_remark: cleanRemark(bookings.find(b => b.id === bookingId)?.staff_remark) } 
                    } 
                }));
            }
            setLoading(false);
            toast.success('อนุมัติออเดอร์เรียบร้อยแล้ว (ออฟไลน์)');
            return true;
        }

        try {
            const { data: currentB } = await supabase
                .from('bookings')
                .select('id, table_id, staff_remark, tracking_token')
                .eq('id', bookingId)
                .maybeSingle();

            const cleanedRemark = cleanRemark(currentB?.staff_remark);

            const { error } = await supabase
                .from('bookings')
                .update({ 
                    status: 'seated',
                    staff_remark: cleanedRemark
                })
                .eq('id', bookingId);
            setLoading(false);
            if (error) throw error;
            
            if (currentB?.tracking_token) {
                sendTrackingBroadcast(currentB.tracking_token, 'order_status_updated', {
                    status: 'seated',
                    booking_id: bookingId
                });
            }
            sendPOSBroadcast('online_order_status_updated', {
                booking_id: bookingId,
                status: 'seated'
            });

            const bookings = posCache.getBookings();
            const updated = bookings.map(b => b.id === bookingId ? { ...b, status: 'seated', staff_remark: cleanedRemark } : b);
            posCache.setBookings(updated);

            const targetTableId = currentB?.table_id;
            if (targetTableId) {
                window.dispatchEvent(new CustomEvent('pos_table_occupied', { 
                    detail: { 
                        tableId: targetTableId, 
                        booking: { id: bookingId, table_id: targetTableId, status: 'seated', staff_remark: cleanedRemark } 
                    } 
                }));
            }

            toast.success('อนุมัติออเดอร์เรียบร้อยแล้ว');
            return true;
        } catch (err) {
            console.error('Failed to accept order online:', err);
            const bookings = posCache.getBookings();
            const updated = bookings.map(b => b.id === bookingId ? { ...b, status: 'seated', staff_remark: cleanRemark(b.staff_remark) } : b);
            posCache.setBookings(updated);
            setLoading(false);
            toast.success('อนุมัติออเดอร์เรียบร้อยแล้ว (ออฟไลน์สำรอง)');
            return true;
        }
    };

    const uploadPaymentSlip = async (bookingId, slipFile) => {
        setLoading(true);
        if (!isOnline()) {
            setLoading(false);
            toast.error('❌ ออฟไลน์: ไม่สามารถอัปโหลดสลิปได้ในขณะนี้');
            return false;
        }

        try {
            const fileExt = slipFile.name.split('.').pop();
            const fileName = `slip_${bookingId}_${Date.now()}.${fileExt}`;
            const { error: uploadError } = await supabase.storage
                .from('slips')
                .upload(fileName, slipFile, {
                    cacheControl: '15552000'
                });
            
            if (uploadError) throw new Error('Upload Slip Failed: ' + uploadError.message);

            const { error: updateError } = await supabase
                .from('bookings')
                .update({ 
                    payment_slip_url: fileName
                })
                .eq('id', bookingId);

            if (updateError) throw updateError;
            
            toast.success('Slip uploaded successfully');
            return true;
        } catch (err) {
            console.error(err);
            toast.error(err.message);
            return false;
        } finally {
            setLoading(false);
        }
    };
    const attachCustomerToBooking = async (bookingId, userId) => {
        if (!bookingId) {
            toast.success(userId ? 'ผูกสมาชิกกับออเดอร์เรียบร้อยแล้ว' : 'ยกเลิกการผูกสมาชิกเรียบร้อยแล้ว');
            return true;
        }
        
        if (!isOnline() || (typeof bookingId === 'string' && bookingId.startsWith('local_'))) {
            console.log('[Offline Mode] Attaching customer profile to local booking cache');
            const bookings = posCache.getBookings();
            const updated = bookings.map(b => b.id === bookingId ? { ...b, user_id: userId } : b);
            posCache.setBookings(updated);

            addToOfflineQueue('attach_customer', { bookingId, userId });
            toast.success('ผูกสมาชิกกับออเดอร์เรียบร้อยแล้ว');
            return true;
        }
        try {
            const { error } = await supabase
                .from('bookings')
                .update({ user_id: userId })
                .eq('id', bookingId);
            if (error) throw error;
            toast.success(userId ? 'ผูกสมาชิกเรียบร้อยแล้ว' : 'ยกเลิกการผูกสมาชิกเรียบร้อยแล้ว');
            return true;
        } catch (err) {
            console.error(err);
            toast.error('Failed to update customer profile: ' + err.message);
            return false;
        }
    };

    // The offline flag can be left over from a brief network drop while the device is online
    // again. Before an edit to an item that already exists in the database is treated as
    // "offline", re-check the real connection once.
    const confirmOnlineForWrite = async () => {
        if (isOnline()) return true;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
        try {
            return await checkRealConnectivity();
        } catch (e) {
            return false;
        }
    };

    // Returns true only when the item is really gone. Deleting a saved item is never queued
    // offline, so when the database cannot be reached it returns false and leaves the bill as is;
    // the caller tells staff and restores the row instead of pretending it was deleted.
    // removal = { reason: 'not_made' | 'made_wasted', removedBy, note } for an item that was
    // already sent. It is logged first; if the bill change then fails the log is cancelled.
    const recordRemoval = async (cleanId, newQuantity, removal) => {
        if (!removal?.reason) return null;
        const res = await logOrderItemRemoval({ orderItemId: cleanId, newQuantity, ...removal });
        if (!res.ok && !res.rpcMissing) console.warn('[removal] reason was not saved', res.error);
        return res.removalId;
    };

    const deleteOrderItem = async (orderItemId, bookingId = null, removal = null) => {
        if (!orderItemId) return true;
        try {
            const cleanId = String(orderItemId).replace(/^db_/, '');
            const isLocal = typeof cleanId === 'string' && cleanId.startsWith('local_');
            if (!isLocal) {
                if (!(await confirmOnlineForWrite())) {
                    console.warn('[deleteOrderItem] Offline: saved item was not deleted', cleanId);
                    return false;
                }
                const removalId = await recordRemoval(cleanId, 0, removal);
                const { data: deletedRows, error } = await supabase
                    .from('order_items')
                    .delete()
                    .eq('id', cleanId)
                    .select('id');
                if (error) {
                    console.warn("Supabase deleteOrderItem error:", error);
                    await cancelOrderItemRemoval(removalId);
                    return false;
                }
                if (!deletedRows || deletedRows.length === 0) {
                    // 0 rows: already deleted (fine) or silently blocked (not fine). Check which.
                    const { data: stillThere } = await supabase
                        .from('order_items')
                        .select('id')
                        .eq('id', cleanId)
                        .maybeSingle();
                    if (stillThere) {
                        console.warn('[deleteOrderItem] Delete affected 0 rows; item still exists', cleanId);
                        await cancelOrderItemRemoval(removalId);
                        return false;
                    }
                }

                if (bookingId && typeof bookingId === 'string' && !bookingId.startsWith('local_')) {
                    const { data: allItems } = await supabase
                        .from('order_items')
                        .select('price_at_time, quantity')
                        .eq('booking_id', bookingId);
                    const newTotal = (allItems || []).reduce((s, i) => s + ((Number(i.price_at_time) || 0) * (Number(i.quantity) || 1)), 0);
                    await supabase.from('bookings').update({ total_amount: newTotal }).eq('id', bookingId);
                }
            }
            if (bookingId) {
                const bookings = posCache.getBookings();
                const booking = bookings.find(b => b.id === bookingId);
                if (booking && booking.order_items) {
                    booking.order_items = booking.order_items.filter(i => String(i.id).replace(/^db_/, '') !== cleanId);
                    booking.total_amount = booking.order_items.reduce((s, i) => s + ((Number(i.price_at_time || i.price) || 0) * (Number(i.quantity) || 1)), 0);
                    posCache.setBookings(bookings);
                }
                // Also update localStorage pos_cache_active_bookings
                try {
                    const localActive = JSON.parse(localStorage.getItem('pos_cache_active_bookings') || '[]');
                    const bIdx = localActive.findIndex(b => b.id === bookingId);
                    if (bIdx !== -1 && localActive[bIdx].order_items) {
                        localActive[bIdx].order_items = localActive[bIdx].order_items.filter(i => String(i.id).replace(/^db_/, '') !== cleanId);
                        localActive[bIdx].total_amount = localActive[bIdx].order_items.reduce((s, i) => s + ((Number(i.price_at_time || i.price) || 0) * (Number(i.quantity) || 1)), 0);
                        localStorage.setItem('pos_cache_active_bookings', JSON.stringify(localActive));
                    }
                } catch (e) {}
            }
            return true;
        } catch (err) {
            console.error("Error deleting order item:", err);
            return false;
        }
    };

    // Same contract as deleteOrderItem: true only when the new quantity is saved.
    const updateOrderItemDbQty = async (orderItemId, newQty, bookingId = null, removal = null) => {
        if (!orderItemId || newQty <= 0) return true;
        try {
            const cleanId = String(orderItemId).replace(/^db_/, '');
            const isLocal = typeof cleanId === 'string' && cleanId.startsWith('local_');
            if (!isLocal) {
                if (!(await confirmOnlineForWrite())) {
                    console.warn('[updateOrderItemDbQty] Offline: quantity was not saved', cleanId);
                    return false;
                }
                const removalId = await recordRemoval(cleanId, newQty, removal);
                const { data: updatedRows, error } = await supabase
                    .from('order_items')
                    .update({ quantity: newQty })
                    .eq('id', cleanId)
                    .select('id');
                if (error || !updatedRows || updatedRows.length === 0) {
                    console.warn("Supabase updateOrderItemDbQty error:", error || 'no row updated');
                    await cancelOrderItemRemoval(removalId);
                    return false;
                }

                if (bookingId && typeof bookingId === 'string' && !bookingId.startsWith('local_')) {
                    const { data: allItems } = await supabase
                        .from('order_items')
                        .select('price_at_time, quantity')
                        .eq('booking_id', bookingId);
                    const newTotal = (allItems || []).reduce((s, i) => s + ((Number(i.price_at_time) || 0) * (Number(i.quantity) || 1)), 0);
                    await supabase.from('bookings').update({ total_amount: newTotal }).eq('id', bookingId);
                }
            }
            if (bookingId) {
                const bookings = posCache.getBookings();
                const booking = bookings.find(b => b.id === bookingId);
                if (booking && booking.order_items) {
                    const item = booking.order_items.find(i => String(i.id).replace(/^db_/, '') === cleanId);
                    if (item) item.quantity = newQty;
                    booking.total_amount = booking.order_items.reduce((s, i) => s + ((Number(i.price_at_time || i.price) || 0) * (Number(i.quantity) || 1)), 0);
                    posCache.setBookings(bookings);
                }
            }
            return true;
        } catch (err) {
            console.error("Error updating order item qty:", err);
            return false;
        }
    };

    return {
        loading,
        getActiveBooking,
        createWalkIn,
        createWalkInPickup,
        submitOrderItems,
        completeCheckout,
        completeLinemanCheckout,
        acceptOrder,
        uploadPaymentSlip,
        attachCustomerToBooking,
        updateGuestCount,
        deleteOrderItem,
        updateOrderItemDbQty
    };
}
