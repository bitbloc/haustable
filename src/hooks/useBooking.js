import { useCallback } from 'react'
import { getClosedDaysLabel, isClosedDate } from '../utils/storeHours'
import { useBookingContext } from '../context/BookingContext'
import { supabase } from '../lib/supabaseClient'
import { toThaiISO } from '../utils/timeUtils'
import { isBookingOverlap, withPublicHoldTag } from '../utils/availabilityUtils'
import { useOrderSubmission } from './useOrderSubmission'
import { getLiffIdToken } from '../utils/liffLoader'
import { isTableTooSmall } from '../utils/tableCapacity'

export function useBooking() {
    const { state, dispatch, requestBookingData, retryBookingData, requestMenu, setLiveScope } = useBookingContext()
    const { submitOrder } = useOrderSubmission()

    // --- Actions ---
    const setStep = useCallback((step) => dispatch({ type: 'GO_TO_STEP', payload: step }), [dispatch])
    const nextStep = useCallback(() => dispatch({ type: 'NEXT_STEP' }), [dispatch])
    const prevStep = useCallback(() => dispatch({ type: 'PREV_STEP' }), [dispatch])

    const setDate = useCallback((date) => dispatch({ type: 'SET_DATE', payload: date }), [dispatch])
    const setTime = useCallback((time) => dispatch({ type: 'SET_TIME', payload: time }), [dispatch])
    const setPax = useCallback((pax) => dispatch({ type: 'SET_PAX', payload: pax }), [dispatch])

    const selectTable = useCallback((table) => dispatch({ type: 'SELECT_TABLE', payload: table }), [dispatch])

    // Cart Actions
    const addToCart = useCallback((item) => {
        if (item.menu_item_options && item.menu_item_options.length > 0) {
            dispatch({ type: 'OPEN_OPTION_MODAL', payload: item })
        } else {
            dispatch({ type: 'ADD_TO_CART', payload: item })
        }
    }, [dispatch])
    
    const removeFromCart = useCallback((item) => dispatch({ type: 'REMOVE_FROM_CART', payload: item }), [dispatch])
    const openOptionModal = useCallback((item) => dispatch({ type: 'OPEN_OPTION_MODAL', payload: item }), [dispatch])
    const closeOptionModal = useCallback(() => dispatch({ type: 'CLOSE_OPTION_MODAL' }), [dispatch])
    const confirmOptionSelection = useCallback((item) => {
        dispatch({ type: 'ADD_CUSTOM_ITEM', payload: item })
        closeOptionModal()
    }, [dispatch, closeOptionModal])

    const setCheckoutMode = useCallback((isCheckout) => dispatch({ type: 'SET_CHECKOUT_MODE', payload: isCheckout }), [dispatch])
    const setBookingMode = useCallback((mode) => dispatch({ type: 'SET_BOOKING_MODE', payload: mode }), [dispatch])

    // Free = table only, no payment, staff call to confirm. Shops that require a deposit only offer prepaid.
    const isFreeBooking = !state.settings.bookingDepositRequired && state.bookingMode !== 'prepaid'

    const updateForm = useCallback((field, value) => dispatch({ type: 'UPDATE_FORM', payload: { field, value } }), [dispatch])

    // --- Side Effects (Business Logic) ---

    // Check Availability for a specific table (used in Floorplan)
    const checkTableAvailability = async (tableId, date, time) => {
        // Stub: Implement real check if needed, or rely on `bookedTableIds`
        // The reducer/context usually loads `bookedTableIds` for the whole floorplan.
        // This function might be for specific double-checks.
        console.log("Checking...", tableId)
    }

    // Refresh Availability (Booked Tables)
    const refreshAvailability = async () => {
        if (!state.date || !state.time) return

        try {
            const requestedTime = toThaiISO(state.date, state.time)
            // Default block duration for online bookings is 2 hours if not specified
            const requestedStart = new Date(requestedTime)
            const requestedEnd = new Date(requestedStart.getTime() + (2 * 60 * 60 * 1000))

            // Fetch ALL active bookings for this date (Simple optimized fetch)
            // We fetch the whole day to ensure we catch any overlapping "Long" bookings or "Multi-slot" bookings.
            // staff_remark is internal staff text and is not read on the public page; the free-booking
            // hold ([HOLD:n]) is rebuilt from source / booking_type / deposit_amount instead.
            const dateStr = state.date // YYYY-MM-DD
            const dayStart = `${dateStr}T00:00:00+07:00`
            const dayEnd = `${dateStr}T23:59:59+07:00`

            const { data, error } = await supabase
                .from('bookings')
                .select('table_id, booking_time, end_time, booking_type, status, source, deposit_amount')
                .in('status', ['pending', 'confirmed', 'seated', 'ready', 'approved', 'paid'])
                .gte('booking_time', dayStart)
                .lte('booking_time', dayEnd)

            if (error) throw error

            const bookedIds = []
            const statuses = {}
            const now = new Date()

            const holdMinutes = state.settings.bookingHoldMinutes || 30
            data.map(row => withPublicHoldTag(row, holdMinutes)).forEach(b => {
                // Smart Dynamic Turn & Live Seated Protection
                if (isBookingOverlap(requestedStart, requestedEnd, b, { now, defaultDurationHours: 2, liveBufferMinutes: 30, occupiedBlocksRestOfDay: true })) {
                    bookedIds.push(b.table_id)
                    // Priority: Walk-in overrides Online (for display purpose if multiple? actually just taking last one is fine or first)
                    statuses[b.table_id] = { type: b.booking_type }
                }
            })

            dispatch({ type: 'SET_BOOKED_TABLES', payload: { ids: bookedIds, statuses } })
        } catch (err) {
            console.error("Availability Check Failed", err)
        }
    }

    // Submit Booking
    const submitBooking = async (promotionData = null, depositAmount = 0, overrides = {}) => { // Modified to accept promotion, deposit, and overrides
        try {
            const finalContactName = (overrides.contactName || state.contactName || '').trim()
            const finalContactPhone = (overrides.contactPhone || state.contactPhone || '').trim()
            const cleanPhone = finalContactPhone.replace(/\D/g, '')
            const holdMinutes = state.settings.bookingHoldMinutes || 30
            const finalSlipFile = isFreeBooking ? null : (overrides.slipFile || state.slipFile)

            if (!finalContactName) throw new Error('กรุณาระบุชื่อผู้จองโต๊ะ (Customer Name is required)')
            if (!finalContactPhone || cleanPhone.length < 9) throw new Error('กรุณาระบุเบอร์โทรศัพท์ติดต่อที่ถูกต้องอย่างน้อย 9-10 หลัก (Valid Phone Number is required)')
            if (!state.isAgreed) throw new Error('กรุณากดยอมรับเงื่อนไขการจองก่อน')
            if (!isFreeBooking && !finalSlipFile) throw new Error('กรุณาแนบสลิปการโอน')
            if (!state.selectedTable?.id) throw new Error('กรุณาเลือกโต๊ะที่ต้องการจอง')
            if (isTableTooSmall(state.selectedTable, state.pax)) {
                throw new Error(`โต๊ะนี้นั่งได้ ${state.selectedTable.capacity} ท่าน น้อยกว่าจำนวนลูกค้า ${state.pax} ท่าน กรุณาเลือกโต๊ะใหม่`)
            }

            // Weekly closed day: the calendar never offers it, this stops a date that slipped through
            if (isClosedDate(state.date)) {
                throw new Error(`ขออภัย ร้าน${getClosedDaysLabel('th')} กรุณาเลือกวันอื่น (${getClosedDaysLabel('en')})`)
            }

            // Security Check: Blocked Date
            const { count: blockedCount } = await supabase
                .from('blocked_dates')
                .select('id', { count: 'exact', head: true })
                .eq('blocked_date', state.date)

            if (blockedCount > 0) {
                throw new Error('ขออภัย วันดังกล่าวเพิ่งถูกปิดรับจอง (This date is now closed)')
            }

            // Min Spend Check
            const cartTotal = state.cart.reduce((sum, item) => sum + ((item.totalPricePerUnit || item.price) * item.qty), 0)
            const MIN_SPEND_PER_PAX = 150;
            const requiredSpend = MIN_SPEND_PER_PAX * state.pax;
            
            if (!isFreeBooking && cartTotal < requiredSpend) {
                throw new Error(`ยอดขั้นต่ำต่อท่านคือ ${MIN_SPEND_PER_PAX} บาท (ขาดอีก ${requiredSpend - cartTotal} บาท)`)
            }

            // Pre-flight Conflict Check (Double-Booking Prevention with Live Seated Protection)
            const bookingDateTime = toThaiISO(state.date, state.time)
            const requestedStart = new Date(bookingDateTime)
            const requestedEnd = new Date(requestedStart.getTime() + (2 * 60 * 60 * 1000))

            const { data: conflictBookings } = await supabase
                .from('bookings')
                .select('id, booking_time, end_time, status, booking_type, source, deposit_amount')
                .eq('table_id', state.selectedTable.id)
                .in('status', ['pending', 'confirmed', 'seated', 'ready', 'approved', 'paid'])
                .gte('booking_time', `${state.date}T00:00:00+07:00`)
                .lte('booking_time', `${state.date}T23:59:59+07:00`)

            if (conflictBookings && conflictBookings.length > 0) {
                const now = new Date()
                const hasOverlap = conflictBookings.map(row => withPublicHoldTag(row, holdMinutes)).some(b => {
                    return isBookingOverlap(requestedStart, requestedEnd, b, { now, defaultDurationHours: 2, liveBufferMinutes: 30, occupiedBlocksRestOfDay: true })
                })
                if (hasOverlap) {
                    throw new Error('ขออภัย โต๊ะนี้เพิ่งมีผู้ทำรายการจองเข้ามาในช่วงเวลาดังกล่าว กรุณาเลือกโต๊ะอื่น (Table was just reserved by another guest)')
                }
            }
            
            const promoDiscount = promotionData?.discountAmount || 0
            const xhausDiscount = overrides.xhausDiscount || 0
            const freeDrinkDiscount = overrides.freeDrinkDiscount || 0
            const totalDiscountAmount = promoDiscount + xhausDiscount + freeDrinkDiscount
            const finalTotal = overrides.finalTotal !== undefined 
                ? overrides.finalTotal 
                : Math.max(0, cartTotal - totalDiscountAmount)

            let extraCrmNote = ''
            if (overrides.xhausRedeemed > 0) {
                extraCrmNote += `\n[ใช้แต้ม xhaus: ${overrides.xhausRedeemed} เหรียญ (-฿${xhausDiscount})]`
            }
            if (overrides.useFreeDrinkQuota) {
                extraCrmNote += `\n[ใช้สิทธิ์แก้วฟรี 10 แถม 1 (-฿${freeDrinkDiscount})]`
            }
            const customerNoteContent = `Booking ${state.selectedTable?.table_name || ''} (${state.pax} Pax)` + (state.specialRequest ? `\nNote: ${state.specialRequest}` : '') + extraCrmNote

            const actualDepositPaid = overrides.actualDepositPaid !== undefined 
                ? Number(overrides.actualDepositPaid) 
                : Number(depositAmount || 0)
            const isFullPaid = overrides.isFullPaid || (actualDepositPaid >= finalTotal && finalTotal > 0)
            const isAutoVerified = Boolean(overrides.isAutoVerified ?? overrides.slipVerifyResult?.verified)
            const bankLabel = typeof overrides.slipVerifyResult?.bankName === 'object' 
                ? (overrides.slipVerifyResult?.bankName?.th || overrides.slipVerifyResult?.bankName?.en || '') 
                : (overrides.slipVerifyResult?.bankName || '')

            let crmTag = ''
            if (overrides.xhausRedeemed > 0) crmTag += ` | xhaus -฿${xhausDiscount}`
            if (overrides.useFreeDrinkQuota) crmTag += ` | แก้วฟรี -฿${freeDrinkDiscount}`

            const staffRemarkContent = isFreeBooking
                ? `[ONLINE] [CALL_CONFIRM] [HOLD:${holdMinutes}] จองโต๊ะ ไม่มีค่าจอง (โทรยืนยัน, เก็บโต๊ะ ${holdMinutes} นาที)${crmTag}`
                : isAutoVerified
                ? `[ONLINE] จองโต๊ะล่วงหน้า (${isFullPaid ? `ชำระเต็มจำนวน ฿${actualDepositPaid}` : `ตรวจมัดจำ Auto EasySlip ✓ ฿${actualDepositPaid}`}${bankLabel ? ' ' + bankLabel : ''}${crmTag})`
                : (isFullPaid ? `[ONLINE] จองโต๊ะล่วงหน้า (โอนเต็มจำนวน ฿${actualDepositPaid}${crmTag})` : `[ONLINE] จองโต๊ะล่วงหน้า${crmTag}`)

            const bookingPayload = {
                source: 'online',
                booking_type: 'dine_in',
                status: !isFreeBooking && isAutoVerified ? 'confirmed' : 'pending',
                booking_time: bookingDateTime,
                table_id: state.selectedTable.id,
                total_amount: finalTotal,
                payment_slip_url: null, // Will be handled by submitOrder
                pickup_contact_name: finalContactName,
                pickup_contact_phone: finalContactPhone,
                customer_note: customerNoteContent,
                staff_remark: staffRemarkContent,
                pax: state.pax,
                promotion_code_id: promotionData?.id || null, 
                discount_amount: totalDiscountAmount,
                deposit_amount: isFreeBooking ? 0 : actualDepositPaid,
                tracking_token: crypto.randomUUID(),
                xhaus_redeemed: overrides.xhausRedeemed || 0,
                xhaus_discount: xhausDiscount,
                use_free_drink_quota: Boolean(overrides.useFreeDrinkQuota),
                ...(isFreeBooking ? {} : {
                    slip_verified: isAutoVerified,
                    slip_provider: overrides.slipVerifyResult?.provider || overrides.paymentMethod || 'bank',
                    slip_trans_ref: overrides.slipVerifyResult?.transRef || null,
                    slip_verification_status: isAutoVerified ? 'auto_verified' : (overrides.slipVerifyResult ? 'manual_pending' : 'pending'),
                    slip_verified_data: overrides.slipVerifyResult?.rawSlip || null
                })
            }

            // Free bookings never carry pre-ordered food (the menu step is skipped)
            const orderItemsPayload = (isFreeBooking ? [] : state.cart).map(item => ({
                menu_item_id: item.id,
                name: item.name || item.title || item.custom_name || 'รายการอาหาร',
                quantity: item.qty,
                price_at_time: item.totalPricePerUnit || item.price,
                price: item.totalPricePerUnit || item.price,
                selected_options: item.optionsSummary || item.selected_options || item.selectedOptions || []
            }))

            // Resolve Line Token
            const { data: { user } } = await supabase.auth.getUser()
            const lineIdToken = !user && (state.lineIdToken || getLiffIdToken())

            const result = await submitOrder({
                bookingPayload,
                orderItemsPayload,
                slipFile: finalSlipFile,
                lineIdToken
            })
            
            if (!result.success) throw new Error(result.error)

            return { success: true, data: result.data }

        } catch (error) {
            return { success: false, error: error.message }
        }
    }

    return {
        // State Shortcuts
        ...state,
        dispatch, // escape hatch

        // Actions
        setStep, nextStep, prevStep,
        setDate, setTime, setPax,
        selectTable,
        addToCart, removeFromCart, openOptionModal, closeOptionModal, confirmOptionSelection,
        setCheckoutMode, updateForm, // Added updateForm to return
        setBookingMode, isFreeBooking,

        // Data loading (booking data is fetched only when a booking page asks)
        requestBookingData, retryBookingData, requestMenu, setLiveScope,

        // Async
        refreshAvailability,
        submitBooking
    }
}
