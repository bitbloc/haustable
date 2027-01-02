import { useState, useRef } from 'react'
import { supabase } from '../lib/supabaseClient'
import { getAppOrigin } from '../utils/urlHelper'
import { sendPOSBroadcast } from '../utils/realtimeNotifier'
import { sendOrderNotificationEmail } from '../utils/orderNotificationHelper'
import { bookingAttribution } from '../utils/adAttribution'
import { BOOKING_AD_COLUMNS, insertWithAttribution, normalizeBookingAttribution } from '../../supabase/functions/_shared/bookingAttribution.js'
import { compressImageFile } from '../utils/imageOptimizer'

// Payment slips: stored at most 1600px (WebP, JPEG where the browser cannot write it), enough for
// staff and the QR reader. Phone photos and screenshots were stored as is, ~820 KB on average (2026-12-19).
async function shrinkSlip(file) {
    try {
        const out = await compressImageFile(file, 1600, 1600, 0.85)
        return out && out.size && out.size < file.size ? out : file
    } catch {
        return file
    }
}

// A still-running older LINE function forwards all booking fields as-is. Never send
// new fields to it until a bounded, body-free read confirms the schema is ready.
// Failed checks fall back to the existing staff remark, with no second order attempt.
async function supportedAttribution(tags) {
    if (!tags.attributed_at) return {}
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 450)
    try {
        const { error } = await supabase.from('bookings')
            .select(BOOKING_AD_COLUMNS.join(','), { head: true })
            .limit(0).abortSignal(controller.signal)
        return error ? {} : tags
    } catch {
        return {}
    } finally {
        clearTimeout(timer)
    }
}

export function useOrderSubmission() {
    const [isSubmitting, setIsSubmitting] = useState(false)
    const submittingRef = useRef(false)
    const [error, setError] = useState(null)

    const registerSlipSafely = async (bookingId, fileName, amount) => {
        if (!bookingId || !fileName) return
        try {
            const { error: slipErr } = await supabase.rpc('register_payment_slip', {
                p_booking_id: bookingId,
                p_file_name: fileName,
                p_amount: amount || 0
            })
            if (slipErr) {
                console.warn('Slips registry error:', slipErr)
            }
        } catch (err) {
            console.warn('Slips registry exception:', err)
        }
    }

    const deductStockSafely = async (bookingId, orderItems) => {
        if (!orderItems || orderItems.length === 0) return
        try {
            // 1. Try atomic RPC if available in database
            if (bookingId) {
                const { error: rpcErr } = await supabase.rpc('deduct_order_stock', { p_booking_id: bookingId })
                if (!rpcErr) return
                console.warn('[useOrderSubmission] deduct_order_stock RPC fallback to client-side decrement:', rpcErr.message)
            }

            // 2. Resilient Client-Side stock deduction
            for (const item of orderItems) {
                const menuItemId = item.menu_item_id || item.id
                const qty = Number(item.quantity) || 1
                if (!menuItemId) continue

                const { data: currentItem } = await supabase
                    .from('menu_items')
                    .select('id, stock_quantity, remaining_stock, is_preorder')
                    .eq('id', menuItemId)
                    .maybeSingle()

                if (currentItem) {
                    const currentStock = currentItem.remaining_stock ?? currentItem.stock_quantity
                    if (currentStock !== null && currentStock !== undefined) {
                        const newStock = Math.max(0, currentStock - qty)
                        await supabase
                            .from('menu_items')
                            .update({
                                remaining_stock: newStock,
                                stock_quantity: newStock
                            })
                            .eq('id', menuItemId)
                    }
                }
            }
        } catch (err) {
            console.warn('[useOrderSubmission] Stock deduction exception:', err)
        }
    }

    // A guest may create a booking but not read the table back, so the id and the tracking token are
    // made here and the row is kept as sent. A signed-in member reads their own row back as before.
    const insertBooking = async (row) => {
        if (row.user_id) return supabase.from('bookings').insert(row).select().single()
        const guestRow = { ...row, id: crypto.randomUUID(), tracking_token: row.tracking_token || crypto.randomUUID() }
        const { error } = await supabase.from('bookings').insert(guestRow)
        return { data: error ? null : guestRow, error }
    }

    const insertBookingWithFallback = async (payload, attribution) => {
        const { use_free_drink_quota, ...cleanPayload } = payload || {}
        const { data, error } = await insertWithAttribution(insertBooking, cleanPayload)
        if (['42703', 'PGRST204'].includes(error?.code)) {
            console.warn('[useOrderSubmission] bookings column missing, using resilient fallback insert:', error.message)
            
            let extraNote = ''
            if (payload.shipping_address) extraNote += ` [ที่อยู่: ${payload.shipping_address}]`
            if (payload.shipping_fee) extraNote += ` [ค่าส่ง: ฿${payload.shipping_fee}]`
            if (payload.order_type) extraNote += ` [ประเภท: ${payload.order_type}]`

            const fallbackPayload = {
                user_id: payload.user_id || null,
                source: payload.source || 'online',
                booking_type: payload.booking_type || 'hausmade',
                status: payload.status || 'pending',
                table_id: payload.table_id || null,
                pax: payload.pax || null,
                booking_time: payload.booking_time,
                total_amount: payload.total_amount,
                deposit_amount: payload.deposit_amount !== undefined ? payload.deposit_amount : payload.total_amount,
                discount_amount: payload.discount_amount || 0,
                promotion_code_id: payload.promotion_code_id || null,
                pickup_contact_name: payload.pickup_contact_name,
                pickup_contact_phone: payload.pickup_contact_phone,
                customer_note: ((payload.customer_note || '') + extraNote).trim(),
                staff_remark: payload.staff_remark || null,
                payment_slip_url: payload.payment_slip_url,
                tracking_token: payload.tracking_token,
                xhaus_earned: payload.xhaus_earned || 0,
                xhaus_redeemed: payload.xhaus_redeemed || 0,
                xhaus_discount: payload.xhaus_discount || 0
            }

            // Include slip verification columns if present and avoid failing if column not migrated
            if (payload.slip_verified !== undefined) fallbackPayload.slip_verified = payload.slip_verified
            if (payload.slip_trans_ref) fallbackPayload.slip_trans_ref = payload.slip_trans_ref
            if (payload.slip_provider) fallbackPayload.slip_provider = payload.slip_provider
            if (payload.slip_verification_status) fallbackPayload.slip_verification_status = payload.slip_verification_status
            if (payload.slip_verified_data) fallbackPayload.slip_verified_data = payload.slip_verified_data

            const fallbackRes = await insertWithAttribution(insertBooking, { ...fallbackPayload, ...attribution })
            if (fallbackRes.error) {
                if (!['42703', 'PGRST204'].includes(fallbackRes.error.code)) throw fallbackRes.error
                // If slip columns caused error, retry without slip columns
                const { slip_verified, slip_trans_ref, slip_provider, slip_verification_status, slip_verified_data, source, ...safePayload } = fallbackPayload
                const safeRes = await insertWithAttribution(insertBooking, { ...safePayload, ...attribution })
                if (safeRes.error) throw safeRes.error
                return safeRes.data
            }
            return fallbackRes.data
        }
        if (error) throw error
        return data
    }

    const submitOrder = async ({
        bookingPayload,
        orderItemsPayload,
        slipFile,
        lineIdToken = null,
        onSuccess
    }) => {
        if (submittingRef.current || isSubmitting) return { success: false, error: 'In progress' }
        submittingRef.current = true
        setIsSubmitting(true)
        setError(null)
        try {
            // 1. Upload Slip (if provided)
            let finalSlipUrl = bookingPayload.payment_slip_url
            
            if (slipFile) {
                const storedSlip = await shrinkSlip(slipFile)
                const fileExt = storedSlip.name.split('.').pop()
                const fileName = `slip_${Date.now()}_${Math.random().toString(36).substr(2, 9)}.${fileExt}`
                
                let uploadSuccess = false

                // Strategy 1: Attempt standard upload to 'slips' bucket
                try {
                    const { error: uploadError } = await supabase.storage.from('slips').upload(fileName, storedSlip, {
                        cacheControl: '15552000',
                        contentType: storedSlip.type || undefined
                    })
                    if (!uploadError) {
                        finalSlipUrl = fileName
                        uploadSuccess = true
                    } else {
                        console.warn('[useOrderSubmission] slips bucket upload blocked, falling back to receipts bucket:', uploadError.message)
                    }
                } catch (slipErr) {
                    console.warn('[useOrderSubmission] slips bucket exception:', slipErr)
                }

                // Strategy 2: Resilient fallback to 'receipts' bucket (confirmed public insert permissions)
                if (!uploadSuccess) {
                    try {
                        const { error: receiptsError } = await supabase.storage.from('receipts').upload(fileName, storedSlip, {
                            cacheControl: '15552000',
                            contentType: storedSlip.type || undefined
                        })
                        if (!receiptsError) {
                            finalSlipUrl = `receipts/${fileName}`
                            uploadSuccess = true
                            console.log('[useOrderSubmission] Successfully saved slip via receipts storage fallback')
                        } else {
                            console.warn('[useOrderSubmission] receipts bucket fallback error:', receiptsError.message)
                        }
                    } catch (recErr) {
                        console.warn('[useOrderSubmission] receipts bucket exception:', recErr)
                    }
                }

                // Strategy 3: Resilience guarantee - If both buckets fail, preserve booking if slip already verified
                if (!uploadSuccess) {
                    if (bookingPayload.slip_verified) {
                        finalSlipUrl = fileName
                        console.warn('[useOrderSubmission] Storage upload failed but slip was auto-verified; proceeding without blocking booking.')
                    } else {
                        throw new Error('ไม่สามารถอัปโหลดไฟล์สลิปได้ชั่วคราว กรุณาลองใหม่อีกครั้ง หรือเลือก "ส่งให้เจ้าหน้าที่ตรวจสอบด้วยตนเอง"')
                    }
                }
            }

            // Keep operational source and existing staff notes. The legacy tag also
            // preserves the campaign and medium before the optional migration.
            const tags = bookingAttribution(bookingPayload)
            const [attribution, { data: { user } }] = await Promise.all([
                supportedAttribution(tags),
                supabase.auth.getUser()
            ])
            let remark = bookingPayload.staff_remark || ''
            if (tags.utm_source && !remark.includes('[AD:')) {
                const label = [tags.utm_source, tags.utm_campaign, tags.utm_medium]
                    .map(v => (v || '').replace(/[[\]·]/g, '').trim())
                    .join(' · ').replace(/( · )+$/, '').slice(0, 160)
                remark = (remark + ' [AD: ' + label + ']').trim()
            }
            const finalBookingPayload = normalizeBookingAttribution({
                ...bookingPayload,
                source: bookingPayload.source || 'online',
                staff_remark: remark,
                payment_slip_url: finalSlipUrl,
                ...attribution
            })

            // 3. Submit using the existing auth and payment flows.
            
            let resultData = null
            let trackingToken = bookingPayload.tracking_token

            if (user) {
                // --- AUTHENTICATED USER (Direct Insert) ---
                console.log("Submitting as Authenticated User:", user.id)

                const bookingData = await insertBookingWithFallback({
                    ...finalBookingPayload,
                    user_id: user.id
                }, attribution)

                resultData = bookingData
                trackingToken = bookingData.tracking_token

                if (finalSlipUrl) {
                    await registerSlipSafely(bookingData.id, finalSlipUrl, bookingData.total_amount)
                }

                if (orderItemsPayload && orderItemsPayload.length > 0) {
                    const items = orderItemsPayload.map(item => ({
                        booking_id: bookingData.id,
                        menu_item_id: item.menu_item_id || item.id,
                        quantity: Number(item.quantity || item.qty || 1),
                        price_at_time: Number(item.price_at_time ?? item.price ?? 0),
                        selected_options: item.selected_options || null,
                        ...(item.custom_name ? { custom_name: item.custom_name } : {}),
                        ...(item.status ? { status: item.status } : {}),
                        ...(item.destination ? { destination: item.destination } : {})
                    }))
                    const { error: itemsError } = await supabase.from('order_items').insert(items)
                    if (itemsError) throw itemsError

                    // Immediate Stock Deduction (ตัดสต๊อกทันที)
                    await deductStockSafely(bookingData.id, orderItemsPayload)
                }

            } else if (lineIdToken) {
                // --- LINE USER (Edge Function) ---
                console.warn("Submitting via Edge Function (LINE LIFF Session)...")
                const { use_free_drink_quota, ...cleanEdgeBookingData } = finalBookingPayload || {}
                const { data, error: fnError } = await supabase.functions.invoke('manage-booking', {
                    body: { 
                        action: 'create_booking', 
                        idToken: lineIdToken,
                        bookingData: { ...cleanEdgeBookingData, orderItems: orderItemsPayload }
                    }
                })

                if (fnError) throw fnError
                if (!data.success) throw new Error(data.error || 'Booking Failed')
                resultData = data.data || data.booking
                trackingToken = resultData?.tracking_token || bookingPayload.tracking_token

                if (finalSlipUrl && resultData?.id) {
                    await registerSlipSafely(resultData.id, finalSlipUrl, resultData.total_amount)
                }

                if (resultData?.id && orderItemsPayload && orderItemsPayload.length > 0) {
                    await deductStockSafely(resultData.id, orderItemsPayload)
                }

            } else {
                // --- GUEST / DIRECT INSERT (Auto-linked by DB Trigger if phone matches member) ---
                console.log("Submitting as Guest Order...")
                const bookingData = await insertBookingWithFallback({
                    ...finalBookingPayload,
                    user_id: null
                }, attribution)

                resultData = bookingData
                trackingToken = bookingData.tracking_token

                if (finalSlipUrl) {
                    await registerSlipSafely(bookingData.id, finalSlipUrl, bookingData.total_amount)
                }

                if (orderItemsPayload && orderItemsPayload.length > 0) {
                    const items = orderItemsPayload.map(item => ({
                        booking_id: bookingData.id,
                        menu_item_id: item.menu_item_id || item.id,
                        quantity: Number(item.quantity || item.qty || 1),
                        price_at_time: Number(item.price_at_time ?? item.price ?? 0),
                        selected_options: item.selected_options || null,
                        ...(item.custom_name ? { custom_name: item.custom_name } : {}),
                        ...(item.status ? { status: item.status } : {}),
                        ...(item.destination ? { destination: item.destination } : {})
                    }))
                    const { error: itemsError } = await supabase.from('order_items').insert(items)
                    if (itemsError) throw itemsError

                    // Immediate Stock Deduction (ตัดสต๊อกทันที)
                    await deductStockSafely(bookingData.id, orderItemsPayload)
                }
            }

            if (resultData) {
                // Deduct xhaus coins and free drink quota if redeemed by member
                const memberUserId = resultData?.user_id || bookingPayload.user_id;
                const numXhausRedeemed = parseFloat(bookingPayload.xhaus_redeemed) || 0;
                const isFreeDrinkUsed = Boolean(bookingPayload.use_free_drink_quota);

                if (memberUserId && (numXhausRedeemed > 0 || isFreeDrinkUsed)) {
                    try {
                        if (numXhausRedeemed > 0) {
                            const { data: prof } = await supabase
                                .from('profiles')
                                .select('xhaus_balance, total_redeemed_xhaus')
                                .eq('id', memberUserId)
                                .maybeSingle();
                            if (prof) {
                                const curBal = parseFloat(prof.xhaus_balance) || 0;
                                const curRedeemed = parseFloat(prof.total_redeemed_xhaus) || 0;
                                await supabase
                                    .from('profiles')
                                    .update({
                                        xhaus_balance: Math.max(0, curBal - numXhausRedeemed),
                                        total_redeemed_xhaus: curRedeemed + numXhausRedeemed
                                    })
                                    .eq('id', memberUserId);
                            }
                        }

                        if (isFreeDrinkUsed) {
                            const { error: stampErr } = await supabase.rpc('process_drink_stamps', {
                                p_user_id: memberUserId,
                                p_stamp_count: 0,
                                p_quota_used: 1
                            });
                            if (stampErr) {
                                console.warn('[useOrderSubmission] process_drink_stamps fallback:', stampErr);
                                const { data: prof } = await supabase
                                    .from('profiles')
                                    .select('free_drink_quota, drink_stamp_count')
                                    .eq('id', memberUserId)
                                    .maybeSingle();
                                if (prof) {
                                    if ((prof.free_drink_quota || 0) > 0) {
                                        await supabase.from('profiles').update({ free_drink_quota: prof.free_drink_quota - 1 }).eq('id', memberUserId);
                                    } else if ((prof.drink_stamp_count || 0) >= 10) {
                                        await supabase.from('profiles').update({ drink_stamp_count: prof.drink_stamp_count - 10 }).eq('id', memberUserId);
                                    }
                                }
                            }
                        }
                    } catch (crmErr) {
                        console.warn('[useOrderSubmission] CRM redemption deduction exception:', crmErr);
                    }
                }

                // Instantly broadcast to all connected POS terminals (< 50ms)
                try {
                    const custName = resultData.pickup_contact_name || resultData.customer_name || 'Guest'
                    const custPhone = resultData.pickup_contact_phone || resultData.customer_phone || ''
                    const broadcastPromises = [
                        sendPOSBroadcast('online_order_created', {
                            booking_id: resultData.id,
                            booking_type: resultData.booking_type || bookingPayload.booking_type,
                            order_type: resultData.order_type || bookingPayload.order_type || null,
                            status: resultData.status || bookingPayload.status || 'pending',
                            table_id: resultData.table_id || null,
                            customer_name: custName,
                            phone: custPhone,
                            total_amount: resultData.total_amount || 0,
                            has_slip: !!finalSlipUrl,
                            slip_verified: Boolean(resultData.slip_verified),
                            slip_provider: resultData.slip_provider || null,
                            booking_time: resultData.booking_time,
                            tracking_token: trackingToken,
                            items_count: orderItemsPayload?.length || 0
                        })
                    ]

                    if (finalSlipUrl) {
                        broadcastPromises.push(
                            sendPOSBroadcast('payment_slip_uploaded', {
                                booking_id: resultData.id,
                                booking_type: resultData.booking_type || bookingPayload.booking_type,
                                slip_url: finalSlipUrl,
                                slip_verified: Boolean(resultData.slip_verified),
                                slip_provider: resultData.slip_provider || null,
                                total_amount: resultData.total_amount || 0
                            })
                        )
                    }

                    await Promise.race([
                        Promise.all(broadcastPromises),
                        new Promise(resolve => setTimeout(resolve, 600))
                    ])
                } catch (bErr) {
                    console.warn('[useOrderSubmission] POS broadcast error:', bErr)
                }

                try {
                    const profileId = resultData?.user_id
                    let lineUserId = null
                    let customerName = resultData?.customer_name || 'Guest'

                    if (profileId) {
                        const { data: profile } = await supabase.from('profiles').select('line_user_id, display_name').eq('id', profileId).maybeSingle()
                        if (profile?.line_user_id) {
                            lineUserId = profile.line_user_id
                            customerName = profile.display_name || customerName
                        }
                    }

                    // For a guest, the LINE account behind the phone number is looked up on the server
                    // from the tracking token; the browser never sees it.
                    if (lineUserId || (!profileId && resultData.tracking_token)) {
                        const origin = getAppOrigin()
                        const shopLogoUrl = `${origin}/logo-inbaan.png` // LINE message to the customer: the square plum ในบ้าน mark
                        
                        const itemsSummary = orderItemsPayload && orderItemsPayload.length > 0
                            ? orderItemsPayload.map(i => `${i.quantity || i.qty || 1}x ${i.name || i.custom_name || 'Item'}`).join(', ') 
                            : 'No items'

                        await supabase.functions.invoke('send-booking-ticket', {
                            body: {
                                lineUserId,
                                bookingId: resultData.id,
                                trackingToken: resultData.tracking_token,
                                customerName,
                                dateTime: new Date(resultData.booking_time).toLocaleString('th-TH', { dateStyle: 'long', timeStyle: 'short' }),
                                tableName: resultData.table_name || 'TBA',
                                itemsSummary,
                                totalAmount: resultData.total_amount,
                                shopLogoUrl
                            }
                        })
                    }
                } catch(e) {
                    console.error("Failed to trigger ticket:", e)
                }

                // Automatically trigger notification (Email, LINE, Webhook) for online orders (Hausmade, Food Pickup, Bookings)
                try {
                    const isOnlineOrder = resultData.booking_type === 'hausmade' || 
                        resultData.booking_type === 'pickup' || resultData.booking_type === 'dine_in' || resultData.source === 'online' || 
                        resultData.order_type?.includes('hausmade') || 
                        resultData.order_type?.includes('pickup') || 
                        Boolean(resultData.shipping_address) ||
                        (orderItemsPayload && orderItemsPayload.length > 0)
                    
                    if (isOnlineOrder) {
                        sendOrderNotificationEmail(resultData, orderItemsPayload)
                    }
                } catch (emailErr) {
                    console.warn('[useOrderSubmission] Failed to dispatch order notification:', emailErr)
                }
            }

            if (onSuccess) onSuccess(resultData)
            return { success: true, data: resultData, trackingToken }

        } catch (err) {
            console.error("Submission Error:", err)
            setError(err.message)
            return { success: false, error: err.message }
        } finally {
            submittingRef.current = false
            setIsSubmitting(false)
        }
    }

    return { submitOrder, isSubmitting, error }
}
