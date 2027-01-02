/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 · macrostructure: Workbench · theme: Atelier (Thai Modern OKLCH) */
import React, { useState, useEffect, useMemo } from 'react'
import { supabase } from '../../../lib/supabaseClient'
import { 
    ExternalLink, 
    Copy, 
    Check, 
    Navigation, 
    Phone, 
    MessageCircle, 
    Calendar, 
    ShoppingBag, 
    Eye, 
    Layers, 
    Sparkles, 
    RefreshCw,
    TrendingUp,
    DollarSign,
    Calculator,
    AlertCircle,
    ToggleLeft,
    ToggleRight
} from 'lucide-react'
import { toast } from 'sonner'
import { campaignRow, addSettledBookings, campaignUrl } from '../../../utils/adCampaignReport'
import { getThaiDate } from '../../../utils/timeUtils'

export default function AdLandingAnalyticsTab() {
    const [events, setEvents] = useState([])
    const [attributedBookings, setAttributedBookings] = useState([])
    const [reportNotice, setReportNotice] = useState('')
    const [loading, setLoading] = useState(true)
    const [timeRange, setTimeRange] = useState('7d') // 'today', 'yesterday', '7d', '30d', 'all'
    const [copiedUrl, setCopiedUrl] = useState(null)
    const [demoMode, setDemoMode] = useState(false)

    // Ad Spend Budget & Unit Economics State (Persisted in localStorage per timeRange)
    const [adSpendInput, setAdSpendInput] = useState(() => {
        try {
            return localStorage.getItem('onhaus_ad_spend_7d') ?? ''
        } catch {
            return ''
        }
    })

    // Campaign Link Builder State
    const [customSource, setCustomSource] = useState('facebook')
    const [customMedium, setCustomMedium] = useState('cpc')
    const [customCampaign, setCustomCampaign] = useState('dinner_promo')
    const [customContent, setCustomContent] = useState('')

    // Date range calculator aligned with Asia/Bangkok time
    const dateBounds = useMemo(() => {
        const todayStr = getThaiDate()
        const now = new Date()

        if (timeRange === 'today') {
            return {
                start: `${todayStr}T00:00:00+07:00`,
                end: `${todayStr}T23:59:59+07:00`,
                label: `วันนี้ (${todayStr})`
            }
        }
        if (timeRange === 'yesterday') {
            const d = new Date()
            d.setDate(d.getDate() - 1)
            const yStr = d.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' })
            return {
                start: `${yStr}T00:00:00+07:00`,
                end: `${yStr}T23:59:59+07:00`,
                label: `เมื่อวาน (${yStr})`
            }
        }
        if (timeRange === '7d') {
            const since = new Date(now.getTime() - 7 * 24 * 3600 * 1000).toISOString()
            return { start: since, end: null, label: '7 วันย้อนหลัง' }
        }
        if (timeRange === '30d') {
            const since = new Date(now.getTime() - 30 * 24 * 3600 * 1000).toISOString()
            return { start: since, end: null, label: '30 วันย้อนหลัง' }
        }
        return { start: null, end: null, label: 'ข้อมูลทั้งหมดสะสม' }
    }, [timeRange])

    // Load saved spend when timeRange switches
    useEffect(() => {
        try {
            const saved = localStorage.getItem(`onhaus_ad_spend_${timeRange}`)
            setAdSpendInput(saved ?? '')
        } catch {
            setAdSpendInput('')
        }
    }, [timeRange])

    const handleAdSpendChange = (val) => {
        setAdSpendInput(val)
        try {
            localStorage.setItem(`onhaus_ad_spend_${timeRange}`, val)
        } catch {
            // ignore storage error
        }
    }

    useEffect(() => {
        fetchAdAnalytics()

        let debounceTimer = null
        const debouncedFetch = () => {
            if (debounceTimer) clearTimeout(debounceTimer)
            debounceTimer = setTimeout(() => {
                fetchAdAnalytics()
            }, 5000)
        }

        // Realtime sync for live ad interaction radar (throttled to max 1 request per 5s)
        const channelName = `ad-analytics-radar-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`
        const channel = supabase
            .channel(channelName)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'ad_events' }, debouncedFetch)
            .subscribe()

        return () => {
            if (debounceTimer) clearTimeout(debounceTimer)
            supabase.removeChannel(channel)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [timeRange, dateBounds])

    const fetchAdAnalytics = async () => {
        setLoading(true)
        try {
            // 1. Fetch Ad Events within date bounds
            let query = supabase.from('ad_events').select('*').order('created_at', { ascending: false })

            if (dateBounds.start) {
                query = query.gte('created_at', dateBounds.start)
            }
            if (dateBounds.end) {
                query = query.lte('created_at', dateBounds.end)
            }

            const eventsReq = query.limit(5000)

            // Fetch only the labels and totals required for this report, never click IDs.
            const getBills = async (legacy = false) => {
                const fields = 'id,total_amount,status,created_at,source,staff_remark'
                const filters = 'source.ilike.%online:%,source.ilike.%ad:%,staff_remark.ilike.%[AD:%'
                let query = supabase.from('bookings')
                    .select(legacy ? fields : fields + ',utm_source,utm_medium,utm_campaign,attributed_at')
                    .or(legacy ? filters : filters + ',attributed_at.not.is.null')
                    .order('created_at', { ascending: false })
                if (dateBounds.start) query = query.gte('created_at', dateBounds.start)
                if (dateBounds.end) query = query.lte('created_at', dateBounds.end)
                return query.limit(1000)
            }
            const [eventsRes, initial] = await Promise.all([eventsReq, getBills()])
            const legacy = ['42703', 'PGRST204'].includes(initial.error?.code)
            const bills = legacy ? await getBills(true) : initial
            const notices = []
            if (eventsRes.error) notices.push('อ่านข้อมูลกิจกรรมไม่ได้')
            else if (eventsRes.data?.length >= 1000) notices.push('กิจกรรมอาจแสดงเพียงบางส่วน โปรดเลือกช่วงเวลาสั้นลง')
            if (bills.error) notices.push('อ่านข้อมูลบิลไม่ได้')
            else if (legacy) notices.push('ยังไม่มีคอลัมน์ UTM แสดงข้อมูลเดิมจากหมายเหตุ')
            if (bills.data?.length === 1000) notices.push('แสดงเฉพาะ 1,000 บิลล่าสุด')
            setReportNotice(notices.join(' · '))
            setEvents(eventsRes.data || [])
            setAttributedBookings(bills.data || [])
        } catch (err) {
            setReportNotice('โหลดรายงานไม่สำเร็จ กรุณาลองใหม่')
            console.warn('[AdAnalytics] Fetch error:', err?.message)
            setEvents([])
            setAttributedBookings([])
        } finally {
            setLoading(false)
        }
    }

    // Process Comprehensive 6-Dimension Metrics (Real Ground Truth + Demo Mode switch)
    const metrics = useMemo(() => {
        const totalEvents = events.length
        const isLive = !demoMode

        // 1. Core Page Views
        const pageviews = isLive 
            ? events.filter(e => e.event_name === 'page_view').length 
            : 1420

        // 2. Direct Travel & Call (Immediate Walk-in Intent)
        const mapClicks = isLive 
            ? events.filter(e => ['find_location', 'click_directions', 'directions'].includes(e.event_name)).length 
            : 215
        const phoneClicks = isLive 
            ? events.filter(e => ['contact', 'click_phone', 'click_call', 'call'].includes(e.event_name)).length 
            : 64

        // 3. Direct Contact & Messaging
        const lineClicks = isLive 
            ? events.filter(e => ['generate_lead', 'click_line', 'line'].includes(e.event_name)).length 
            : 184

        // 4. Direct Online Services & Transactions (Table Booking & Self-Pickup)
        const bookingClicks = isLive 
            ? events.filter(e => ['click_booking_link', 'click_booking', 'booking'].includes(e.event_name)).length 
            : 98
        const pickupClicks = isLive 
            ? events.filter(e => ['click_pickup_link', 'click_pickup', 'pickup'].includes(e.event_name)).length 
            : 42

        // Completed transactions (fired on the booking / pickup success step)
        const bookingCompletes = isLive
            ? events.filter(e => e.event_name === 'booking_complete').length
            : 31
        const pickupCompletes = isLive
            ? events.filter(e => e.event_name === 'pickup_complete').length
            : 12

        // 5. Deep Exploration (Full Menu, Starter Sets, Classic Booklet, Atmosphere / Vibe)
        const fullMenuViews = isLive
            ? events.filter(e => ['view_full_menu', 'full_menu', 'explore_menu'].includes(e.event_name)).length
            : 312
        const starterSetViews = isLive
            ? events.filter(e => ['click_starter_set', 'select_starter_set'].includes(e.event_name)).length
            : 145
        const bookletViews = isLive 
            ? events.filter(e => ['view_booklet_menu', 'lightbox_open', 'click_booklet', 'booklet'].includes(e.event_name)).length 
            : 218
        const atmosphereViews = isLive
            ? events.filter(e => ['view_atmosphere', 'atmosphere', 'view_vibe'].includes(e.event_name)).length
            : 175

        // Aggregates
        const totalExplorations = fullMenuViews + starterSetViews + bookletViews + atmosphereViews
        const directOrders = bookingClicks + pickupClicks
        const directContacts = lineClicks + phoneClicks
        const totalDirectActions = mapClicks + directContacts + directOrders
        const totalHighIntentActions = totalDirectActions + totalExplorations

        const cvrOverall = pageviews > 0 ? ((totalHighIntentActions / pageviews) * 100).toFixed(1) : '0.0'
        const cvrDirect = pageviews > 0 ? ((totalDirectActions / pageviews) * 100).toFixed(1) : '0.0'

        // 4-Stage Conversion Funnel
        const funnel = [
            { 
                stage: '01. เข้าชมหน้า Ad Landing (/link)', 
                sub: 'จำนวนการเปิดหน้าเว็บทั้งหมดจากทุกช่องทางโฆษณา',
                count: pageviews, 
                pct: 100, 
                color: 'bg-[var(--color-ink)]' 
            },
            { 
                stage: '02. สำรวจเมนูและบรรยากาศ (Consideration)', 
                sub: 'เปิดดูเมนูเต็ม เซ็ตเมนูแนะนำ พลิกดูเล่ม PDF หรือเปิดดูวิวร้านริมโขง',
                count: totalExplorations, 
                pct: Math.min(100, Math.round((totalExplorations / (pageviews || 1)) * 100)), 
                color: 'bg-[oklch(35%_0.06_250)]' 
            },
            { 
                stage: '03. มีสัญญาณความสนใจเชิงรุก (Active Intent)', 
                sub: 'คลิกขอเส้นทาง Maps, โทรหาร้าน, หรือทักแชท LINE OA',
                count: mapClicks + directContacts, 
                pct: Math.min(100, Math.round(((mapClicks + directContacts) / (pageviews || 1)) * 100)), 
                color: 'bg-[var(--brand-plum)]' 
            },
            { 
                stage: '04. สั่งซื้อและจองโต๊ะ (Direct Transactions)', 
                sub: 'คลิกจองโต๊ะล่วงหน้า หรือคลิกสั่งอาหารรับหน้าร้าน',
                count: directOrders, 
                pct: Math.min(100, Math.round((directOrders / (pageviews || 1)) * 100)), 
                color: 'bg-[oklch(45%_0.08_140)]' 
            },
        ]

        // Source Attribution Map
        const sourceMap = {}
        if (isLive) {
            events.forEach(e => {
                const group = campaignRow(sourceMap, e)
                const ev = e.event_name || ''
                if (ev === 'page_view') group.visits++
                else if (['find_location', 'click_directions', 'directions'].includes(ev)) {
                    group.directions++
                    group.conversions++
                } else if (['generate_lead', 'click_line', 'line', 'contact', 'click_phone', 'click_call', 'call'].includes(ev)) {
                    group.contacts++
                    group.conversions++
                } else if (['click_booking_link', 'click_pickup_link', 'click_booking', 'click_pickup', 'booking', 'pickup', 'booking_complete', 'pickup_complete'].includes(ev)) {
                    group.orders++
                    group.conversions++
                } else if (['view_full_menu', 'view_booklet_menu', 'click_booklet', 'view_atmosphere', 'view_food_photo', 'lightbox_open', 'view_vibe', 'explore_menu', 'click_starter_set', 'select_starter_set', 'view_reviews'].includes(ev) || ev.startsWith('select_mood_')) {
                    group.explores++
                    group.conversions++
                }
            })
        } else {
            sourceMap['facebook_ads'] = { source: 'facebook_ads', visits: 620, directions: 95, contacts: 88, orders: 62, explores: 230, conversions: 475, medium: 'cpc', campaign: 'dinner_vibe_boost' }
            sourceMap['tiktok_ads'] = { source: 'tiktok_ads', visits: 380, directions: 42, contacts: 38, orders: 28, explores: 180, conversions: 288, medium: 'video', campaign: 'signature_dishes' }
            sourceMap['google_search'] = { source: 'google_search', visits: 240, directions: 64, contacts: 32, orders: 40, explores: 95, conversions: 231, medium: 'search', campaign: 'local_restaurant' }
            sourceMap['instagram_bio'] = { source: 'instagram_bio', visits: 110, directions: 12, contacts: 16, orders: 8, explores: 72, conversions: 108, medium: 'social_profile', campaign: 'haus_riverside' }
            sourceMap['direct_qr_table'] = { source: 'direct_qr_table', visits: 70, directions: 2, contacts: 10, orders: 4, explores: 48, conversions: 64, medium: 'print_standee', campaign: 'standee_qr_01' }
        }

        const sales = addSettledBookings(sourceMap, isLive ? attributedBookings : [])
        const sources = Object.values(sourceMap).map(s => ({
            ...s,
            cvr: s.visits > 0 ? ((s.conversions / s.visits) * 100).toFixed(1) : '0.0'
        })).sort((a, b) => b.visits - a.visits)

        // Financial & Unit Economics Calculations
        const adSpend = parseFloat(adSpendInput) || 0
        const costPerVisit = adSpend > 0 && pageviews > 0 ? (adSpend / pageviews).toFixed(1) : null
        const costPerIntent = adSpend > 0 && totalHighIntentActions > 0 ? (adSpend / totalHighIntentActions).toFixed(1) : null
        const costPerBooking = adSpend > 0 && (bookingCompletes + pickupCompletes) > 0 ? (adSpend / (bookingCompletes + pickupCompletes)).toFixed(1) : null

        // Attributed Revenue from bookings
        const attributedRevenue = sales.revenue
        const roas = adSpend > 0 && attributedRevenue > 0 ? (attributedRevenue / adSpend).toFixed(2) : null

        return {
            pageviews,
            mapClicks,
            phoneClicks,
            lineClicks,
            bookingClicks,
            pickupClicks,
            bookingCompletes,
            pickupCompletes,
            fullMenuViews,
            starterSetViews,
            bookletViews,
            atmosphereViews,
            totalExplorations,
            directOrders,
            directContacts,
            totalDirectActions,
            totalHighIntentActions,
            cvrOverall,
            cvrDirect,
            funnel,
            sources,
            adSpend,
            costPerVisit,
            costPerIntent,
            costPerBooking,
            attributedRevenue,
            settledAttributedCount: sales.count,
            totalAttributedCount: attributedBookings.length,
            roas,
            isLive,
            hasData: totalEvents > 0 || sales.count > 0
        }
    }, [events, demoMode, adSpendInput, attributedBookings])

    const generatedLink = useMemo(() => {
        const base = `${typeof window !== 'undefined' ? window.location.origin : ''}/link`
        const p = new URLSearchParams()
        if (customSource) p.set('utm_source', customSource)
        if (customMedium) p.set('utm_medium', customMedium)
        if (customCampaign) p.set('utm_campaign', customCampaign)
        if (customContent) p.set('utm_content', customContent)
        const qs = p.toString()
        return qs ? `${base}?${qs}` : base
    }, [customSource, customMedium, customCampaign, customContent])

    const copyToClipboard = (text) => {
        if (typeof navigator !== 'undefined') {
            navigator.clipboard.writeText(text)
            setCopiedUrl(text)
            toast.success('คัดลอกลิงก์พร้อม UTM Tracking เรียบร้อยแล้ว')
            setTimeout(() => setCopiedUrl(null), 2500)
        }
    }

    const applyPreset = (src, med, camp, cont = '') => {
        setCustomSource(src)
        setCustomMedium(med)
        setCustomCampaign(camp)
        setCustomContent(cont)
        toast.info(`โหลดเทมเพลต: ${src} / ${med}`)
    }

    return (
        <div className="space-y-6 text-[var(--color-ink)] font-sans">
            {/* Header Toolbar */}
            <div className="border border-[var(--color-rule)] bg-[var(--color-paper)] divide-y divide-[var(--color-rule)] ">
                <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[var(--color-paper-2)]">
                    <div>
                        <div className="flex items-center gap-2">
                            <span className="px-2 py-0.5 text-[11px] tabular-nums font-bold bg-[var(--color-ink)] text-[var(--color-paper)] ">
                                ADS // ATTRIBUTION RADAR
                            </span>
                            <h2 className="font-bold text-base md:text-lg text-[var(--color-ink)] tracking-tight">
                                สถิติและประสิทธิภาพ Ad Landing Page (/link)
                            </h2>
                        </div>
                        <p className="text-[13px] tabular-nums text-[var(--color-muted)] mt-0.5">
                            วิเคราะห์พฤติกรรมลูกค้า 6 มิติ (แผนที่, โทร, LINE, จองโต๊ะ, สั่ง Pick-up, เมนูและบรรยากาศ)
                        </p>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                        {/* Demo Mode Toggle */}
                        <button
                            type="button"
                            onClick={() => {
                                setDemoMode(!demoMode)
                                toast.info(!demoMode ? 'เปิดโหมดข้อมูลตัวอย่างจำลอง (DEMO)' : 'กลับสู่โหมดข้อมูลจริง (LIVE DATA)')
                            }}
                            className={`px-2.5 py-1 text-xs tabular-nums font-bold rounded-xs border transition-colors flex items-center gap-1.5 cursor-pointer ${
                                demoMode 
                                    ? 'bg-[oklch(93%_0.04_65)] text-[oklch(28%_0.10_65)] border-[oklch(80%_0.06_65)]' 
                                    : 'bg-[var(--color-paper-2)] text-[var(--color-muted)] border-[var(--color-rule)] hover:bg-[var(--color-paper-3)]'
                            }`}
                            title="สลับโหมดเพื่อดูตัวอย่างหน้าจอรายงานที่มีทราฟฟิกสูง"
                        >
                            {demoMode ? <ToggleRight size={14} className="text-amber-700" /> : <ToggleLeft size={14} />}
                            <span>{demoMode ? 'DEMO ACTIVE' : 'DEMO PREVIEW'}</span>
                        </button>

                        {/* Thai Calendar Time Range Filter Buttons */}
                        <div className="flex items-center gap-1 bg-[var(--color-paper-2)] border border-[var(--color-rule)] p-1 tabular-nums text-xs">
                            {[
                                { id: 'today', label: 'วันนี้' },
                                { id: 'yesterday', label: 'เมื่อวาน' },
                                { id: '7d', label: '7 วัน' },
                                { id: '30d', label: '30 วัน' },
                                { id: 'all', label: 'ทั้งหมด' },
                            ].map(t => (
                                <button
                                    key={t.id}
                                    onClick={() => setTimeRange(t.id)}
                                    className={`px-2.5 py-1 text-xs font-bold rounded-xs transition-colors cursor-pointer ${
                                        timeRange === t.id
                                            ? 'bg-[var(--color-ink)] text-[var(--color-paper)]'
                                            : 'text-[var(--color-muted)] hover:bg-[var(--color-paper-3)]'
                                    }`}
                                >
                                    {t.label}
                                </button>
                            ))}
                        </div>

                        {/* Refresh Button */}
                        <button
                            onClick={fetchAdAnalytics}
                            disabled={loading}
                            title="รีเฟรชข้อมูลล่าสุด"
                            className="p-1.5 bg-[var(--color-paper-2)] hover:bg-[var(--color-paper-3)] border border-[var(--color-rule)] text-[var(--color-ink)] rounded-xs cursor-pointer disabled:opacity-50 transition-colors"
                        >
                            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                        </button>
                    </div>
                </div>

                {/* Quick Live Status Alert */}
                <div className="px-4 py-2 bg-[var(--color-paper-2)] flex items-center justify-between text-xs tabular-nums">
                    <div className="flex items-center gap-2">
                        <span className={`w-2 h-2 rounded-full ${demoMode ? 'bg-amber-500' : metrics.hasData ? 'bg-[oklch(45%_0.08_140)] ' : 'bg-[var(--color-neutral)]'}`} />
                        <span className="font-bold">
                            {demoMode 
                                ? 'DEMO SIMULATION // กำลังแสดงข้อมูลตัวอย่างแคมเปญ' 
                                : metrics.hasData 
                                    ? `LIVE SYNC // พบ ${events.length} Events ในช่วงเวลา: ${dateBounds.label}` 
                                    : `LIVE SYNC // ยังไม่มี Event ในช่วงเวลา: ${dateBounds.label}`}
                        </span>
                    </div>
                    <a
                        href="/link"
                        target="_blank"
                        rel="noreferrer"
                        className="text-[var(--brand-plum)] font-bold flex items-center gap-1 hover:underline"
                    >
                        <span>เปิดทดสอบหน้า /link</span>
                        <ExternalLink size={12} />
                    </a>
                </div>
            </div>

            {/* Empty State Banner (If live data has 0 events and not in demo mode) */}
            {!demoMode && reportNotice && <p role="status" className="p-3 text-sm text-amber-900 bg-amber-50">{reportNotice}</p>}
            {!demoMode && !metrics.hasData && !reportNotice && (
                <div className="border border-[var(--color-rule)] bg-[var(--color-paper-2)] p-4 rounded-xs tabular-nums text-xs text-[var(--color-muted)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                        <AlertCircle size={16} className="text-[var(--error-red)] shrink-0 mt-0.5" />
                        <div>
                            <span className="font-bold text-[var(--color-ink)] block">
                                ไม่มีบันทึก Event ในช่วงเวลาที่เลือก ({dateBounds.label})
                            </span>
                            <span className="text-xs block mt-0.5 text-[var(--color-neutral)]">
                                ระบบจะบันทึกอัตโนมัติเมื่อมีผู้เข้าชมคลิกเปิดหน้า /link ผ่าน Facebook, TikTok, Instagram หรือ QR บนโต๊ะ
                            </span>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={() => setDemoMode(true)}
                        className="px-3 py-1.5 bg-[var(--color-ink)] hover:bg-[oklch(28%_0.012_348.33)] text-[var(--color-paper)] text-xs font-bold rounded-xs whitespace-nowrap self-start sm:self-auto cursor-pointer"
                    >
                        เปิดดูตัวอย่างข้อมูลจำลอง (Demo)
                    </button>
                </div>
            )}

            {/* 1. Top 6 KPI Cards (Dieter Rams Tabular Grid) */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 border border-[var(--color-rule)] divide-x divide-y md:divide-y-0 divide-[var(--color-rule)] bg-[var(--color-paper-2)] ">
                {/* 1. Pageviews */}
                <div className="p-3.5 space-y-1 bg-[var(--color-paper)] tabular-nums">
                    <span className="text-xs text-[var(--color-neutral)] block font-bold">TOTAL VISITS</span>
                    <div className="text-xl md:text-2xl font-bold text-[var(--color-ink)] tabular-nums">
                        {metrics.pageviews.toLocaleString()}
                    </div>
                    <span className="text-xs text-[var(--color-muted)] block">เปิดชมหน้า /link</span>
                </div>

                {/* 2. Total Intent Leads */}
                <div className="p-3.5 space-y-1 bg-[var(--color-paper)] tabular-nums">
                    <span className="text-xs text-[var(--color-neutral)] block font-bold">ALL INTENT LEADS</span>
                    <div className="text-xl md:text-2xl font-bold text-[oklch(45%_0.08_140)] tabular-nums">
                        {metrics.totalHighIntentActions.toLocaleString()}
                    </div>
                    <span className="text-xs text-[var(--color-muted)] block">รวม 6 พฤติกรรมสนใจ</span>
                </div>

                {/* 3. Overall CVR */}
                <div className="p-3.5 space-y-1 bg-[var(--color-paper)] tabular-nums">
                    <span className="text-xs text-[var(--color-neutral)] block font-bold">OVERALL CVR (%)</span>
                    <div className="text-xl md:text-2xl font-bold text-[var(--brand-plum)] tabular-nums">
                        {metrics.cvrOverall}%
                    </div>
                    <span className="text-xs text-[var(--color-muted)] block">อัตราแปลงเป็น Lead</span>
                </div>

                {/* 4. Maps & Calls */}
                <div className="p-3.5 space-y-1 bg-[var(--color-paper)] tabular-nums">
                    <span className="text-xs text-[var(--color-neutral)] block font-bold">MAPS & CALLS</span>
                    <div className="text-xl md:text-2xl font-bold text-[var(--color-ink)] tabular-nums">
                        {(metrics.mapClicks + metrics.phoneClicks).toLocaleString()}
                    </div>
                    <span className="text-xs text-[var(--color-muted)] block">ขอทาง {metrics.mapClicks} · โทร {metrics.phoneClicks}</span>
                </div>

                {/* 5. Online Book & Pickup */}
                <div className="p-3.5 space-y-1 bg-[var(--color-paper)] tabular-nums">
                    <span className="text-xs text-[var(--color-neutral)] block font-bold">BOOK & PICKUP</span>
                    <div className="text-xl md:text-2xl font-bold text-[var(--color-ink)] tabular-nums">
                        {metrics.directOrders.toLocaleString()}
                    </div>
                    <span className="text-xs text-[var(--color-muted)] block">คลิกจอง {metrics.bookingClicks} · รับกลับ {metrics.pickupClicks}</span>
                    <span className="text-xs text-[oklch(45%_0.08_140)] block font-bold">สำเร็จจริง: จอง {metrics.bookingCompletes} · รับกลับ {metrics.pickupCompletes}</span>
                </div>

                {/* 6. Menu & Vibe Exploration */}
                <div className="p-3.5 space-y-1 bg-[var(--color-paper)] tabular-nums">
                    <span className="text-xs text-[var(--color-neutral)] block font-bold">MENU & VIBE</span>
                    <div className="text-xl md:text-2xl font-bold text-[oklch(35%_0.06_250)] tabular-nums">
                        {metrics.totalExplorations.toLocaleString()}
                    </div>
                    <span className="text-xs text-[var(--color-muted)] block">เมนู {metrics.fullMenuViews} · เซ็ต {metrics.starterSetViews} · วิว {metrics.atmosphereViews}</span>
                </div>
            </div>

            {/* 1.5 Unit Economics & Ad Spend ROI Calculator Strip */}
            <div className="border border-[var(--color-rule)] bg-[var(--color-paper)] divide-y divide-[var(--color-rule)] ">
                <div className="p-3 bg-[var(--color-paper-2)] tabular-nums text-xs font-bold text-[var(--color-ink)] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                        <Calculator size={14} className="text-[var(--brand-plum)]" />
                        <span>AD SPEND & UNIT ECONOMICS // เครื่องคำนวณต้นทุนต่อผลลัพธ์ ({dateBounds.label})</span>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                        <span className="text-[var(--color-neutral)] font-normal">งบโฆษณาที่ใช้:</span>
                        <div className="flex items-center border border-[var(--color-rule)] bg-[var(--color-paper)] px-2 py-0.5 rounded-xs">
                            <span className="text-[var(--color-neutral)] text-xs mr-1">฿</span>
                            <input
                                type="number"
                                value={adSpendInput}
                                onChange={(e) => handleAdSpendChange(e.target.value)}
                                placeholder="0"
                                className="w-20 tabular-nums font-bold text-xs text-[var(--color-ink)] focus:outline-none"
                            />
                        </div>
                    </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-[var(--color-rule)] bg-[var(--color-paper)] tabular-nums text-xs">
                    {/* Cost Per Visit */}
                    <div className="p-3 space-y-0.5">
                        <span className="text-xs text-[var(--color-neutral)] block font-bold">COST PER VISIT (CPV)</span>
                        <div className="text-base sm:text-lg font-bold text-[var(--color-ink)] tabular-nums">
                            {metrics.costPerVisit ? `฿${metrics.costPerVisit}` : '-'}
                        </div>
                        <span className="text-xs text-[var(--color-muted)] block">ต้นทุน/เปิดชมหน้าเว็บ</span>
                    </div>

                    {/* Cost Per Lead */}
                    <div className="p-3 space-y-0.5">
                        <span className="text-xs text-[var(--color-neutral)] block font-bold">COST PER LEAD (CPL)</span>
                        <div className="text-base sm:text-lg font-bold text-[var(--brand-plum)] tabular-nums">
                            {metrics.costPerIntent ? `฿${metrics.costPerIntent}` : '-'}
                        </div>
                        <span className="text-xs text-[var(--color-muted)] block">ต้นทุน/ลูกค้าที่มีเจตนาจริง</span>
                    </div>

                    {/* Cost Per Acquisition */}
                    <div className="p-3 space-y-0.5">
                        <span className="text-xs text-[var(--color-neutral)] block font-bold">COST PER BOOKING (CPA)</span>
                        <div className="text-base sm:text-lg font-bold text-[oklch(45%_0.08_140)] tabular-nums">
                            {metrics.costPerBooking ? `฿${metrics.costPerBooking}` : '-'}
                        </div>
                        <span className="text-xs text-[var(--color-muted)] block">ต้นทุน/การจองหรือสั่งซื้อสำเร็จ</span>
                    </div>

                    {/* Attributed Revenue & ROAS */}
                    <div className="p-3 space-y-0.5">
                        <span className="text-xs text-[var(--color-neutral)] block font-bold">ATTRIBUTED REVENUE & ROAS</span>
                        <div className="text-base sm:text-lg font-bold text-[var(--color-ink)] tabular-nums">
                            ฿{metrics.attributedRevenue.toLocaleString()}
                            {metrics.roas && (
                                <span className="ml-1.5 text-xs text-[var(--brand-plum)] font-bold">({metrics.roas}x)</span>
                            )}
                        </div>
                        <span className="text-xs text-[var(--color-muted)] block">
                            {metrics.settledAttributedCount} บิลปิดยอดที่มีข้อมูลแหล่งที่มา
                        </span>
                    </div>
                </div>
            </div>

            {/* 2. Full-Funnel Visualizer & Direct Action Breakdown */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                {/* Stepped Conversion Funnel (7 cols) */}
                <div className="lg:col-span-7 border border-[var(--color-rule)] bg-[var(--color-paper)] divide-y divide-[var(--color-rule)] ">
                    <div className="p-3 bg-[var(--color-paper-2)] tabular-nums text-xs font-bold text-[var(--color-ink)] flex items-center justify-between">
                        <span>CONVERSION FUNNEL // ลำดับ 4 ขั้นตอนการแปลงเป็นลูกค้า</span>
                        <span className="text-[var(--brand-plum)]">FULL FUNNEL FLOW</span>
                    </div>

                    <div className="p-4 space-y-5 tabular-nums text-xs">
                        {metrics.funnel.map((step, idx) => (
                            <div key={idx} className="space-y-1.5">
                                <div className="flex justify-between items-start text-xs gap-2">
                                    <div>
                                        <span className="font-bold text-[var(--color-ink)] font-sans block">{step.stage}</span>
                                        <span className="text-xs text-[var(--color-muted)] block mt-0.5">{step.sub}</span>
                                    </div>
                                    <span className="tabular-nums font-bold text-[var(--color-ink)] text-right shrink-0">
                                        {step.count.toLocaleString()} ครั้ง ({step.pct}%)
                                    </span>
                                </div>
                                <div className="w-full bg-[var(--color-paper-2)] h-3.5 border border-[var(--color-rule)] overflow-hidden relative">
                                    <div className={`${step.color} h-full transition-all duration-500`} style={{ width: `${Math.max(3, step.pct)}%` }} />
                                </div>
                            </div>
                        ))}
                    </div>

                    {/* Executive Insight Note */}
                    <div className="p-3 bg-[var(--color-paper-2)] text-xs tabular-nums text-[var(--color-muted)] leading-relaxed">
                        <strong className="text-[var(--color-ink)] font-bold">ข้อสังเกตฝ่ายการตลาด:</strong> ลูกค้าส่วนใหญ่จะผ่านขั้นตอนสำรวจเมนูและบรรยากาศ (Stage 02) ก่อนตัดสินใจกดขอทางหรือจองโต๊ะ (Stage 03-04) จึงไม่ควรประเมินสัญญาณ Ads จากแค่ Google Maps เพียงอย่างเดียว
                    </div>
                </div>

                {/* Detailed Action Breakdown Matrix (5 cols) */}
                <div className="lg:col-span-5 border border-[var(--color-rule)] bg-[var(--color-paper)] divide-y divide-[var(--color-rule)] ">
                    <div className="p-3 bg-[var(--color-paper-2)] tabular-nums text-xs font-bold text-[var(--color-ink)] flex items-center justify-between">
                        <span>BEHAVIOR MATRIX // แจกแจงการคลิกทั้ง 8 พฤติกรรม</span>
                        <span className="text-[var(--color-muted)]">{metrics.totalHighIntentActions} TOTAL</span>
                    </div>

                    <div className="p-3 space-y-1.5 tabular-nums text-xs max-h-[440px] overflow-y-auto">
                        {/* 1. Google Maps */}
                        <div className="p-2 hover:bg-[var(--color-paper-2)] transition-colors rounded-xs flex items-center justify-between gap-2">
                            <div>
                                <div className="flex items-center gap-1.5">
                                    <Navigation size={13} className="text-[oklch(45%_0.08_140)]" />
                                    <span className="font-bold text-[var(--color-ink)] font-sans">ขอเส้นทาง Google Maps</span>
                                </div>
                                <span className="text-xs text-[var(--color-muted)] block">เปิด GPS มาร้านริมแม่น้ำโขง</span>
                            </div>
                            <div className="text-right">
                                <span className="font-bold text-sm text-[oklch(45%_0.08_140)] tabular-nums">{metrics.mapClicks}</span>
                                <span className="text-xs text-[var(--color-neutral)] block">{metrics.pageviews > 0 ? ((metrics.mapClicks / metrics.pageviews) * 100).toFixed(1) : 0}%</span>
                            </div>
                        </div>

                        {/* 2. Phone Call */}
                        <div className="p-2 hover:bg-[var(--color-paper-2)] transition-colors rounded-xs flex items-center justify-between gap-2">
                            <div>
                                <div className="flex items-center gap-1.5">
                                    <Phone size={13} className="text-[var(--brand-plum)]" />
                                    <span className="font-bold text-[var(--color-ink)] font-sans">โทรศัพท์ติดต่อร้าน (098-528-4217)</span>
                                </div>
                                <span className="text-xs text-[var(--color-muted)] block">โทรสดถามโต๊ะว่างหรือสั่งล่วงหน้า</span>
                            </div>
                            <div className="text-right">
                                <span className="font-bold text-sm text-[var(--brand-plum)] tabular-nums">{metrics.phoneClicks}</span>
                                <span className="text-xs text-[var(--color-neutral)] block">{metrics.pageviews > 0 ? ((metrics.phoneClicks / metrics.pageviews) * 100).toFixed(1) : 0}%</span>
                            </div>
                        </div>

                        {/* 3. LINE Official */}
                        <div className="p-2 hover:bg-[var(--color-paper-2)] transition-colors rounded-xs flex items-center justify-between gap-2">
                            <div>
                                <div className="flex items-center gap-1.5">
                                    <MessageCircle size={13} className="text-[#06C755]" />
                                    <span className="font-bold text-[var(--color-ink)] font-sans">LINE Official Account</span>
                                </div>
                                <span className="text-xs text-[var(--color-muted)] block">แอดเพื่อน / แชทสอบถามเมนู</span>
                            </div>
                            <div className="text-right">
                                <span className="font-bold text-sm text-[var(--color-ink)] tabular-nums">{metrics.lineClicks}</span>
                                <span className="text-xs text-[var(--color-neutral)] block">{metrics.pageviews > 0 ? ((metrics.lineClicks / metrics.pageviews) * 100).toFixed(1) : 0}%</span>
                            </div>
                        </div>

                        {/* 4. Table Booking */}
                        <div className="p-2 hover:bg-[var(--color-paper-2)] transition-colors rounded-xs flex items-center justify-between gap-2">
                            <div>
                                <div className="flex items-center gap-1.5">
                                    <Calendar size={13} className="text-[var(--color-ink)]" />
                                    <span className="font-bold text-[var(--color-ink)] font-sans">จองโต๊ะล่วงหน้า (/booking)</span>
                                </div>
                                <span className="text-xs text-[var(--color-muted)] block">คลิกเข้าสู่ระบบจองโต๊ะอาหาร</span>
                            </div>
                            <div className="text-right">
                                <span className="font-bold text-sm text-[var(--color-ink)] tabular-nums">{metrics.bookingClicks}</span>
                                <span className="text-xs text-[var(--color-neutral)] block">{metrics.pageviews > 0 ? ((metrics.bookingClicks / metrics.pageviews) * 100).toFixed(1) : 0}%</span>
                            </div>
                        </div>

                        {/* 5. Online Pickup */}
                        <div className="p-2 hover:bg-[var(--color-paper-2)] transition-colors rounded-xs flex items-center justify-between gap-2">
                            <div>
                                <div className="flex items-center gap-1.5">
                                    <ShoppingBag size={13} className="text-[#b89b14]" />
                                    <span className="font-bold text-[var(--color-ink)] font-sans">สั่งรับหน้าร้าน (/pickup)</span>
                                </div>
                                <span className="text-xs text-[var(--color-muted)] block font-semibold text-[var(--brand-plum)]">
                                    *เจตนาซื้อจริง แม้ระบบออนไลน์ปิดอยู่
                                </span>
                            </div>
                            <div className="text-right">
                                <span className="font-bold text-sm text-[#b89b14] tabular-nums">{metrics.pickupClicks}</span>
                                <span className="text-xs text-[var(--color-neutral)] block">{metrics.pageviews > 0 ? ((metrics.pickupClicks / metrics.pageviews) * 100).toFixed(1) : 0}%</span>
                            </div>
                        </div>

                        {/* 6. Full Menu & Starter Sets */}
                        <div className="p-2 hover:bg-[var(--color-paper-2)] transition-colors rounded-xs flex items-center justify-between gap-2">
                            <div>
                                <div className="flex items-center gap-1.5">
                                    <Layers size={13} className="text-[oklch(35%_0.06_250)]" />
                                    <span className="font-bold text-[var(--color-ink)] font-sans">เปิดดูเมนูเต็ม & เซ็ตแนะนำ</span>
                                </div>
                                <span className="text-xs text-[var(--color-muted)] block">กดขยายรายการอาหารทั้งหมด ({metrics.fullMenuViews} เมนู · {metrics.starterSetViews} เซ็ต)</span>
                            </div>
                            <div className="text-right">
                                <span className="font-bold text-sm text-[oklch(35%_0.06_250)] tabular-nums">{metrics.fullMenuViews + metrics.starterSetViews}</span>
                                <span className="text-xs text-[var(--color-neutral)] block">{metrics.pageviews > 0 ? (((metrics.fullMenuViews + metrics.starterSetViews) / metrics.pageviews) * 100).toFixed(1) : 0}%</span>
                            </div>
                        </div>

                        {/* 7. Classic Booklet */}
                        <div className="p-2 hover:bg-[var(--color-paper-2)] transition-colors rounded-xs flex items-center justify-between gap-2">
                            <div>
                                <div className="flex items-center gap-1.5">
                                    <Eye size={13} className="text-[var(--color-muted)]" />
                                    <span className="font-bold text-[var(--color-ink)] font-sans">เปิดดูเมนูเล่ม (Booklet PDF)</span>
                                </div>
                                <span className="text-xs text-[var(--color-muted)] block">พลิกดูเมนูเล่มทางการใน Lightbox</span>
                            </div>
                            <div className="text-right">
                                <span className="font-bold text-sm text-[var(--color-ink)] tabular-nums">{metrics.bookletViews}</span>
                                <span className="text-xs text-[var(--color-neutral)] block">{metrics.pageviews > 0 ? ((metrics.bookletViews / metrics.pageviews) * 100).toFixed(1) : 0}%</span>
                            </div>
                        </div>

                        {/* 8. Atmosphere Gallery */}
                        <div className="p-2 hover:bg-[var(--color-paper-2)] transition-colors rounded-xs flex items-center justify-between gap-2">
                            <div>
                                <div className="flex items-center gap-1.5">
                                    <Sparkles size={13} className="text-[var(--brand-plum)]" />
                                    <span className="font-bold text-[var(--color-ink)] font-sans">ชมบรรยากาศร้าน (Vibe Gallery)</span>
                                </div>
                                <span className="text-xs text-[var(--color-muted)] block">ดูรูปมุมร้านและวิวริมแม่น้ำโขง</span>
                            </div>
                            <div className="text-right">
                                <span className="font-bold text-sm text-[var(--brand-plum)] tabular-nums">{metrics.atmosphereViews}</span>
                                <span className="text-xs text-[var(--color-neutral)] block">{metrics.pageviews > 0 ? ((metrics.atmosphereViews / metrics.pageviews) * 100).toFixed(1) : 0}%</span>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {!demoMode && <p className="text-xs text-[var(--color-muted)]">
                ยอดขายแยกตาม UTM ของบิลที่สร้างในช่วงที่เลือกและชำระแล้ว บิลเก่าอาจมีเฉพาะแหล่งที่มา
                ยอดนี้รวมทุกช่องทางที่ติดแท็ก ควรใช้ค่าโฆษณาของช่วงและช่องทางเดียวกัน
            </p>}
            <div className="border border-[var(--color-rule)] bg-[var(--color-paper)] divide-y divide-[var(--color-rule)] ">
                <div className="p-3 bg-[var(--color-paper-2)] tabular-nums text-xs font-bold text-[var(--color-ink)] flex items-center justify-between">
                    <span>ATTRIBUTION MATRIX // แหล่งที่มาแคมเปญโฆษณาและการแปลงพฤติกรรม ({dateBounds.label})</span>
                    <span className="text-[var(--color-muted)]">{metrics.sources.length} แหล่งที่มา</span>
                </div>

                <div className="overflow-x-auto">
                    <table className="w-full text-left tabular-nums text-[13px] border-collapse">
                        <thead>
                            <tr className="bg-[var(--color-paper-2)] border-b border-[var(--color-rule)] text-xs text-[var(--color-muted)]">
                                <th className="p-3 sticky left-0 bg-[var(--color-paper-2)] z-10">UTM SOURCE / CAMPAIGN</th>
                                <th className="p-3 text-right">VISITS</th>
                                <th className="p-3 text-right">MAPS</th>
                                <th className="p-3 text-right">โทร / LINE</th>
                                <th className="p-3 text-right">จอง / สั่งรับ</th>
                                <th className="p-3 text-right">บิลปิดยอด</th>
                                <th className="p-3 text-right">ยอดขาย (บาท)</th>
                                <th className="p-3 text-right">ดูเมนู / วิว</th>
                                <th className="p-3 text-right">TOTAL INTENT</th>
                                <th className="p-3 text-right">CVR (%)</th>
                                <th className="p-3 text-right">ACTION</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--color-rule)]">
                            {metrics.sources.length === 0 ? (
                                <tr>
                                    <td colSpan={11} className="p-6 text-center text-[var(--color-neutral)]">
                                        ไม่มีแหล่งที่มาในระบบสำหรับช่วงเวลาที่เลือก
                                    </td>
                                </tr>
                            ) : (
                                metrics.sources.map((s, idx) => (
                                    <tr key={idx} className="hover:bg-[var(--color-paper-2)] transition-colors">
                                        <td className="p-3 sticky left-0 bg-[var(--color-paper)] z-10 border-r border-[var(--color-paper-3)] sm:border-r-0">
                                            <div className="font-bold text-[var(--color-ink)] font-sans">{s.source}</div>
                                            <div className="text-xs text-[var(--color-neutral)]">
                                                {s.campaign || 'ไม่ระบุแคมเปญ'} {s.medium ? `· ${s.medium}` : ''}
                                            </div>
                                        </td>
                                        <td className="p-3 text-right font-bold tabular-nums">{s.visits.toLocaleString()}</td>
                                        <td className="p-3 text-right font-bold text-[oklch(45%_0.08_140)] tabular-nums">{s.directions || 0}</td>
                                        <td className="p-3 text-right tabular-nums">{s.contacts || 0}</td>
                                        <td className="p-3 text-right tabular-nums">{s.orders || 0}</td>
                                        <td className="p-3 text-right tabular-nums">{s.settled ?? '—'}</td>
                                        <td className="p-3 text-right tabular-nums">{s.revenue?.toLocaleString('th-TH', { maximumFractionDigits: 2 }) ?? '—'}</td>
                                        <td className="p-3 text-right tabular-nums text-[oklch(35%_0.06_250)]">{s.explores || 0}</td>
                                        <td className="p-3 text-right font-bold text-[var(--color-ink)] tabular-nums">{s.conversions.toLocaleString()}</td>
                                        <td className="p-3 text-right font-bold text-[var(--brand-plum)] tabular-nums">{s.cvr}%</td>
                                        <td className="p-3 text-right">
                                            <button
                                                onClick={() => copyToClipboard(campaignUrl(s))}
                                                className="px-2 py-1 bg-[var(--color-paper-2)] hover:bg-[var(--color-paper-3)] border border-[var(--color-rule)] text-xs font-bold rounded-xs cursor-pointer"
                                            >
                                                COPY
                                            </button>
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* 4. Campaign Link & UTM Generator Widget */}
            <div className="border border-[var(--color-rule)] bg-[var(--color-paper)] divide-y divide-[var(--color-rule)] ">
                <div className="p-3 bg-[var(--color-paper-2)] tabular-nums text-xs font-bold text-[var(--color-ink)] flex items-center justify-between">
                    <span>TRACKING BUILDER // เครื่องมือสร้างลิงก์โฆษณาพร้อม UTM สากล</span>
                    <span className="text-[var(--color-muted)]">AUTO PRESERVE ATTRIBUTION</span>
                </div>

                <div className="p-4 space-y-4">
                    {/* Quick Presets */}
                    <div className="flex items-center gap-2 flex-wrap tabular-nums text-xs">
                        <span className="font-bold text-[var(--color-neutral)]">พรีเซ็ตแนะนำ:</span>
                        <button 
                            type="button"
                            onClick={() => applyPreset('facebook', 'cpc', 'dinner_rush', 'photo_specialty')}
                            className="px-2 py-0.5 border border-[var(--color-rule)] bg-[var(--color-paper-2)] hover:bg-[var(--color-paper-3)] rounded-xs cursor-pointer"
                        >
                            Facebook Ad (มื้อค่ำ)
                        </button>
                        <button 
                            type="button"
                            onClick={() => applyPreset('tiktok', 'video', 'river_vibe', 'clip_sunset')}
                            className="px-2 py-0.5 border border-[var(--color-rule)] bg-[var(--color-paper-2)] hover:bg-[var(--color-paper-3)] rounded-xs cursor-pointer"
                        >
                            TikTok Video (วิวริมโขง)
                        </button>
                        <button 
                            type="button"
                            onClick={() => applyPreset('instagram', 'bio', 'haus_profile', 'profile_link')}
                            className="px-2 py-0.5 border border-[var(--color-rule)] bg-[var(--color-paper-2)] hover:bg-[var(--color-paper-3)] rounded-xs cursor-pointer"
                        >
                            Instagram Bio
                        </button>
                        <button 
                            type="button"
                            onClick={() => applyPreset('qr_table', 'print', 'standee_qr', 'table_tent')}
                            className="px-2 py-0.5 border border-[var(--color-rule)] bg-[var(--color-paper-2)] hover:bg-[var(--color-paper-3)] rounded-xs cursor-pointer"
                        >
                            QR บนโต๊ะอาหาร
                        </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums text-xs">
                        <div>
                            <label className="text-xs text-[var(--color-neutral)] font-bold block mb-1">
                                UTM_SOURCE (แหล่งที่มา เช่น facebook, tiktok)
                            </label>
                            <input
                                type="text"
                                value={customSource}
                                onChange={(e) => setCustomSource(e.target.value)}
                                className="w-full px-2.5 py-1.5 bg-[var(--color-paper)] border border-[var(--color-rule)] text-[var(--color-ink)] focus:outline-none focus:border-[var(--color-ink)]"
                            />
                        </div>
                        <div>
                            <label className="text-xs text-[var(--color-neutral)] font-bold block mb-1">
                                UTM_MEDIUM (ประเภทสื่อ เช่น cpc, video, bio)
                            </label>
                            <input
                                type="text"
                                value={customMedium}
                                onChange={(e) => setCustomMedium(e.target.value)}
                                className="w-full px-2.5 py-1.5 bg-[var(--color-paper)] border border-[var(--color-rule)] text-[var(--color-ink)] focus:outline-none focus:border-[var(--color-ink)]"
                            />
                        </div>
                        <div>
                            <label className="text-xs text-[var(--color-neutral)] font-bold block mb-1">
                                UTM_CAMPAIGN (ชื่อแคมเปญโปรโมท)
                            </label>
                            <input
                                type="text"
                                value={customCampaign}
                                onChange={(e) => setCustomCampaign(e.target.value)}
                                className="w-full px-2.5 py-1.5 bg-[var(--color-paper)] border border-[var(--color-rule)] text-[var(--color-ink)] focus:outline-none focus:border-[var(--color-ink)]"
                            />
                        </div>
                        <div>
                            <label className="text-xs text-[var(--color-neutral)] font-bold block mb-1">
                                UTM_CONTENT (ระบุเนื้อหา/ชิ้นงานโฆษณา)
                            </label>
                            <input
                                type="text"
                                value={customContent}
                                placeholder="เช่น photo_01, video_vibe"
                                onChange={(e) => setCustomContent(e.target.value)}
                                className="w-full px-2.5 py-1.5 bg-[var(--color-paper)] border border-[var(--color-rule)] text-[var(--color-ink)] focus:outline-none focus:border-[var(--color-ink)]"
                            />
                        </div>
                    </div>

                    {/* Result Link Bar */}
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-2 border-t border-[var(--color-rule)]">
                        <div className="flex-1 bg-[var(--color-paper-2)] border border-[var(--color-rule)] px-3 py-2 tabular-nums text-xs text-[var(--color-ink)] truncate select-all">
                            {generatedLink}
                        </div>
                        <button
                            onClick={() => copyToClipboard(generatedLink)}
                            className="px-4 py-2 bg-[var(--color-ink)] hover:bg-[oklch(28%_0.012_348.33)] text-[var(--color-paper)] tabular-nums text-xs font-bold rounded-xs flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                            {copiedUrl === generatedLink ? <Check size={14} /> : <Copy size={14} />}
                            <span>{copiedUrl === generatedLink ? 'COPIED!' : 'COPY URL'}</span>
                        </button>
                    </div>
                </div>
            </div>
        </div>
    )
}
