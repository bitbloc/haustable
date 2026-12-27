import { useState, useEffect, useCallback, useRef } from 'react'
import { supabase } from '../lib/supabaseClient'

function isValidToken(tok) {
  if (!tok || typeof tok !== 'string') return false
  const clean = tok.trim()
  return /^[a-zA-Z0-9_-]{4,64}$/.test(clean)
}

export function useTrackingLogic(token) {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [timeLeft, setTimeLeft] = useState('')
  const [isDataLoaded, setIsDataLoaded] = useState(false)
  const isFetchingRef = useRef(false)
  const pendingRefetchRef = useRef(false)

  const fetchTrackingInfo = useCallback(async () => {
    if (!token || !isValidToken(token)) {
      if (token && !isValidToken(token)) {
        setError('ไม่พบรหัสติดตามออเดอร์ที่ถูกต้อง (Invalid Tracking Link)')
        setLoading(false)
      }
      return
    }
    if (isFetchingRef.current) {
      pendingRefetchRef.current = true
      return
    }
    isFetchingRef.current = true

    try {
      // The function checks the token and masks the phone number; guests cannot read bookings directly
      const { data: resData, error: apiError } = await supabase.functions.invoke('get-tracking-info', {
        body: { token: token.trim() },
      })
      const trackingResult = !apiError && resData && !resData.error ? resData : null

      if (!trackingResult) {
        throw new Error('ไม่พบข้อมูลคำสั่งซื้อ หรือลิงก์นี้ไม่ถูกต้อง (Order not found)')
      }

      setData(trackingResult)
      setIsDataLoaded(true)
      setError(null) 
    } catch (err) {
      console.error('Tracking Error:', err)
      setError(err.message || 'ไม่สามารถโหลดข้อมูลคำสั่งซื้อได้')
    } finally {
      setLoading(false)
      isFetchingRef.current = false
      if (pendingRefetchRef.current) {
        pendingRefetchRef.current = false
        setTimeout(() => {
          fetchTrackingInfo()
        }, 80)
      }
    }
  }, [token])

  const currentStatusRef = useRef(data?.status)
  useEffect(() => {
    currentStatusRef.current = data?.status
  }, [data?.status])

  // Realtime broadcast room + polling
  useEffect(() => {
    fetchTrackingInfo()

    if (!token || !isValidToken(token)) return

    // 1. Dedicated Instant Realtime Broadcast Room for this tracking token (< 50ms)
    const cleanToken = token.trim()
    const channel = supabase
      .channel(`tracking_room_${cleanToken}`)
      .on('broadcast', { event: 'order_status_updated' }, (payload) => {
        console.log('⚡ [Realtime Tracking] Instant broadcast received:', payload)
        const newStatus = payload?.payload?.status
        if (newStatus) {
          // Instant optimistic UI transition
          setData(prev => prev ? { ...prev, status: newStatus } : prev)
        }
        fetchTrackingInfo()
      })
      .subscribe((status, err) => {
        if (status === 'CHANNEL_ERROR' || err) console.warn('[Realtime Tracking] Channel error:', status, err)
      })

    // 2. Active Tab Focus / Visibility Listener (Instant sync on resume, debounced)
    let visibilityDebounceTimer = null
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        if (visibilityDebounceTimer) clearTimeout(visibilityDebounceTimer)
        visibilityDebounceTimer = setTimeout(() => {
          fetchTrackingInfo()
        }, 300)
      }
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('focus', handleVisibilityChange)

    // 3. Polling while visible: the POS broadcast above is instant, this covers a missed one
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      
      // Stop polling completely if order reached terminal state
      const currentStatus = currentStatusRef.current
      if (currentStatus && ['completed', 'cancelled', 'void'].includes(currentStatus.toLowerCase())) {
        clearInterval(interval)
        return
      }

      fetchTrackingInfo()
    }, 15000)

    return () => {
      if (visibilityDebounceTimer) clearTimeout(visibilityDebounceTimer)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('focus', handleVisibilityChange)
      supabase.removeChannel(channel)
      clearInterval(interval)
    }
  }, [token, fetchTrackingInfo])

  // Countdown Logic for Arrival / Ready time
  useEffect(() => {
    if (!data?.booking_time) return
    const updateTime = () => {
        const now = new Date()
        const target = new Date(data.booking_time)
        const diff = target - now
        
        if (diff > 0) {
            const hours = Math.floor(diff / (1000 * 60 * 60))
            const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60))
            setTimeLeft(`${hours}h ${minutes}m`)
        } else {
            setTimeLeft('Arrived')
        }
    }
    updateTime()
    const timer = setInterval(updateTime, 60000)
    return () => clearInterval(timer)
  }, [data?.booking_time])

  return { data, loading, error, timeLeft, isDataLoaded, refetch: fetchTrackingInfo }
}
