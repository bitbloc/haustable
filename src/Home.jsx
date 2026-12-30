/* Hallmark · component: Home · genre: modern-minimal · theme: dieter-rams-thai-modern
 * states: default · logged-in · guest · loading
 * contrast: pass (APCA / WCAG AAA compliant)
 */
import { useState, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Link } from 'react-router-dom'
import { useHausHome } from './hooks/useHausHome'
import { useUserHistory } from './hooks/useUserHistory'
import { supabase } from './lib/supabaseClient'
import { optimizeImageUrl } from './utils/urlHelper'
import CasualLayout from './components/layout/CasualLayout'
import HomeHeader from './components/home/HomeHeader'
import HomeActions from './components/home/HomeActions'
import HomeNavigation from './components/home/HomeNavigation'
import AuthModal from './components/AuthModal'
import HistoryModal from './components/history/HistoryModal'
import { trackDirectionsClick, trackPhoneClick, trackLineClick } from './utils/analyticsHelper'
import { getClosedDaysLabel, getSpecialDayNotice, getStoreHours } from './utils/storeHours'
import { cleanMenuDescription } from './utils/menuDescription'

export default function Home({ session }) {
    // 1. Logic & App State
    const { 
        t, status, settings, userRole, profile,
        showAuthModal, setShowAuthModal, handleLogout, 
        checkServiceStatus 
    } = useHausHome(session)

    // 2. User History Logic
    const [isHistoryOpen, setIsHistoryOpen] = useState(false)
    const history = useUserHistory(session)
    const { activeOrders } = history || {}

    // 3. Featured Menu Items State & Fetch
    const [featuredItems, setFeaturedItems] = useState([])
    const [faqOpen, setFaqOpen] = useState({})

    useEffect(() => {
        async function fetchFeatured() {
            try {
                const { data } = await supabase
                    .from('menu_items')
                    .select('*')
                    .eq('is_available', true)
                    .eq('is_recommended', true)
                    .order('sort_order', { ascending: true, nullsFirst: false })
                    .limit(4)
                if (data && data.length > 0) {
                    setFeaturedItems(data)
                }
            } catch (err) {
                console.error("Error fetching featured dishes:", err)
            }
        }
        fetchFeatured()
    }, [])

    const toggleFaq = (index) => {
        setFaqOpen(prev => ({
            ...prev,
            [index]: !prev[index]
        }))
    }

    const handleDirectionsClick = () => {
        trackDirectionsClick('/');
    };

    const handleCallClick = () => {
        trackPhoneClick('098-528-4217', '/');
    };

    const handleLineClick = () => {
        trackLineClick('/');
    };

    const defaultMapUrl = "https://maps.app.goo.gl/ZkjCsDkQdJi4g2EN7";
    const rawMapUrl = settings?.link_url_4 || settings?.contact_map_url || defaultMapUrl;
    const mapUrl = (rawMapUrl && !rawMapUrl.includes('3qjFz8N7cK6R4g969') && rawMapUrl !== 'https://maps.google.com') 
        ? rawMapUrl 
        : defaultMapUrl;

    const faqItems = [
        {
            q: "ร้านตั้งอยู่ที่ไหน และมีที่จอดรถไหม?",
            qEn: "Where is the restaurant & is there parking?",
            a: "ร้านตั้งอยู่ริมแม่น้ำโขง อำเภอเมือง จังหวัดนครพนม (ใกล้ลานพญาศรีสัตตนาคราช) มีที่จอดรถริมถนนฝั่งแม่น้ำโขงและบริเวณใกล้เคียงสะดวกสบาย"
        },
        {
            q: "การจองโต๊ะล่วงหน้ามีค่าใช้จ่ายหรือค่ามัดจำไหม?",
            qEn: "Is there a fee or deposit for table reservations?",
            a: "สามารถจองโต๊ะล่วงหน้าได้ฟรี ไม่มีค่าใช้จ่ายครับ (จองเฉพาะโต๊ะแล้วสั่งอาหารที่ร้าน หรือจะเลือกอาหารล่วงหน้าและชำระผ่านระบบก็ได้) โดยต้องได้รับการโทรยืนยันจากทางร้านเสมอ และร้านจะเก็บโต๊ะไว้ให้ 30 นาทีหลังเวลานัดหมาย หากยังไม่ได้รับการติดต่อ กรุณาโทรตามเบอร์ 098-528-4217"
        },
        {
            q: "เปิดให้บริการช่วงเวลาไหน และปิดรับออเดอร์กี่โมง?",
            qEn: "What are the opening and kitchen hours?",
            a: `${getStoreHours().isSpecialDay ? 'วันนี้เปิดให้บริการ' : getClosedDaysLabel() ? 'เปิดให้บริการ' : 'เปิดให้บริการทุกวัน'} ${getStoreHours().open} - ${getStoreHours().close} น. ${getClosedDaysLabel() ? `(${getClosedDaysLabel()}) ` : ''}โดยปิดรับออเดอร์ ${getStoreHours().lastOrder} น. หลังจากนั้นสั่งได้เฉพาะเครื่องดื่มบางเมนูจนถึง ${getStoreHours().close} น.${getSpecialDayNotice() ? ` ส่วนวันที่ ${getSpecialDayNotice()}` : ''}`
        },
        {
            q: "มีบริการสั่งอาหารกลับบ้าน (Pickup) แบบจ่ายที่หน้าร้านไหม?",
            qEn: "Can I pay at the store for pickup orders?",
            a: "มีบริการสั่งอาหารกลับบ้านล่วงหน้า (Pickup) โดยเลือกโอนจ่ายทันที หรือเลือกชำระเงินที่หน้าร้านตอนมารับได้ครับ ทั้งนี้กรณีเลือกจ่ายหน้าร้าน ต้องได้รับการยืนยันจากทางร้านก่อนเริ่มทำอาหารเสมอ หากยังไม่ได้รับการติดต่อ กรุณาโทรแจ้งที่เบอร์ 098-528-4217"
        }
    ]

    const announcementText = settings?.announcement_detail || "IN THE HAUS · จริตจัด รสชัดเจน ริมโขง นครพนม"
    const announcementHeadline = settings?.announcement_headline || "INFO"
    const hoursLines = [settings?.link_hours || getStoreHours().label, getSpecialDayNotice()].filter(Boolean)

    return (
        <CasualLayout backgroundImage={settings?.home_background_url}>
            <div className="haus-home-page min-h-screen w-full relative flex flex-col">
                <div className="w-full flex flex-col text-[var(--color-hallmark-ink)] pt-10 pb-28 flex-grow">
                
                {/* 0. Auth & History Modals */}
                <AuthModal isOpen={showAuthModal} onClose={() => setShowAuthModal(false)} />
                <HistoryModal 
                    isOpen={isHistoryOpen} 
                    onClose={() => setIsHistoryOpen(false)} 
                    history={history}
                />

                {/* 1. Announcement Marquee (High Contrast Neo-Brutalist Top Banner) */}
                <div className="fixed top-0 left-0 w-full z-[60] bg-[var(--brand-plum)] text-[var(--cream)] border-b border-black/20 h-9 flex items-center overflow-hidden select-none shadow-md">
                    <div className="relative w-full flex items-center">
                        <motion.div
                            className="whitespace-nowrap flex gap-8 font-mono text-[10px] font-black uppercase tracking-wider text-[var(--cream)]"
                            animate={{ x: ["0%", "-50%"] }}
                            transition={{
                                repeat: Infinity,
                                duration: 24,
                                ease: "linear"
                            }}
                        >
                            {Array.from({ length: 8 }).map((_, i) => (
                                <div key={i} className="flex items-center gap-3">
                                    <span className="bg-black text-[var(--on-plum-2)] px-1.5 py-0.2 font-mono text-[9px] font-bold tracking-widest">
                                        {announcementHeadline}
                                    </span>
                                    <span>{announcementText}</span>
                                    <span className="w-1.5 h-1.5 bg-black mx-2" />
                                </div>
                            ))}
                        </motion.div>
                    </div>
                </div>

                {/* 2. Main Floating Identity Header (No White Background - Sits Directly on Ambient Canvas) */}
                <div className="w-full px-1 pt-2 pb-3">
                    <HomeHeader t={t} status={status} />
                </div>

                {/* Modular Cards Container with Generous Breathing Room */}
                <div className="w-full flex flex-col space-y-4 sm:space-y-5">

                    {/* 3. Personalized Member Banner / Guest Invite Card */}
                    <div className="w-full bg-[var(--color-hallmark-paper)] border border-[var(--color-hallmark-rule)] shadow-xl overflow-hidden">
                        {session ? (
                            <div className="p-4 bg-[var(--color-hallmark-paper)] flex items-center justify-between gap-3">
                                <div className="flex flex-col min-w-0">
                                    <div className="flex items-center gap-2">
                                        <span className="font-mono text-[9px] font-bold px-1.5 py-0.2 bg-[var(--color-hallmark-ink)] text-[var(--color-hallmark-paper)] uppercase">
                                            {profile?.role === 'admin' || profile?.role === 'staff' ? 'STAFF / VIP' : 'MEMBER'}
                                        </span>
                                        <span className="font-bold text-[14px] text-[var(--color-hallmark-ink)] truncate">
                                            {profile?.nickname || profile?.display_name || session.user.user_metadata?.full_name?.split(' ')[0] || 'MEMBER'}
                                        </span>
                                    </div>
                                    <span className="font-mono text-[11px] font-bold text-[var(--color-brand)] mt-0.5">
                                        {Number(profile?.xhaus_balance || 0)} XHAUS CREDITS
                                    </span>
                                </div>

                                <Link 
                                    to="/member-card"
                                    className="flex-shrink-0 font-mono text-[10px] font-black px-3.5 py-2 bg-[var(--color-hallmark-ink)] text-[var(--color-hallmark-paper)] hover:opacity-90 transition-opacity"
                                >
                                    CARD QR ➔
                                </Link>
                            </div>
                        ) : (
                            <div className="p-4 bg-[var(--color-hallmark-paper)] flex items-center justify-between gap-3">
                                <div className="flex flex-col min-w-0">
                                    <span className="font-mono text-[10px] font-black text-[var(--color-hallmark-ink)] uppercase tracking-wider">
                                        VIP MEMBERSHIP REWARDS
                                    </span>
                                    <span className="text-[12px] text-[var(--color-hallmark-ink-muted)] leading-tight mt-0.5">
                                        สะสมแต้ม xhaus รับสิทธิพิเศษและของขวัญวันเกิด
                                    </span>
                                </div>

                                <button 
                                    onClick={() => setShowAuthModal(true)}
                                    className="flex-shrink-0 font-mono text-[10px] font-black px-3.5 py-2 bg-[var(--color-hallmark-ink)] text-[var(--color-hallmark-paper)] hover:opacity-90 transition-opacity cursor-pointer"
                                >
                                    SIGN IN ➔
                                </button>
                            </div>
                        )}
                    </div>

                    {/* 4. Core Action Controls (3 Hero Dials + 3 Hub Modules) */}
                    <div className="w-full bg-[var(--color-hallmark-paper)] border border-[var(--color-hallmark-rule)] shadow-xl overflow-hidden">
                        <HomeActions 
                            settings={settings}
                            checkStatus={checkServiceStatus}
                            t={t}
                            user={session?.user}
                            profile={profile}
                            setShowAuthModal={setShowAuthModal}
                        />
                    </div>

                    {/* 5. Instrument Panel: Location, Hours, Fast CTAs */}
                    <div className="w-full bg-[var(--color-hallmark-paper)] border border-[var(--color-hallmark-rule)] shadow-xl overflow-hidden font-[var(--font-body)]">
                        <div className="flex items-center justify-between p-3.5 border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper-dark)]">
                            <span className="font-mono text-[11px] font-black text-[var(--color-hallmark-ink)] uppercase tracking-wider">
                                INSTRUMENT PANEL DETAILS
                            </span>
                            <span className="font-mono text-[10px] text-[var(--color-hallmark-ink-muted)]">
                                HAUS STATUS
                            </span>
                        </div>

                        <div className="p-4 flex flex-col gap-3 font-mono text-[12px] text-[var(--color-hallmark-ink)]">
                            <div className="flex items-center justify-between">
                                <span className="text-[var(--color-hallmark-ink-muted)] font-bold flex-shrink-0">
                                    TIME
                                </span>
                                <span className="font-bold text-right">
                                    {hoursLines.map((line) => (
                                        <span key={line} className="block leading-relaxed">
                                            {/* The last-order bracket wraps as one piece, so a Thai word never splits */}
                                            {line.split(/ (?=\()/).map((part) => <span key={part} className="inline-block pl-1">{part}</span>)}
                                        </span>
                                    ))}
                                </span>
                            </div>
                            <div className="flex items-start justify-between">
                                <span className="text-[var(--color-hallmark-ink-muted)] font-bold flex-shrink-0 mt-0.5">
                                    LOC
                                </span>
                                <span className="font-bold text-right pl-4 leading-relaxed">
                                    {settings?.link_location_text || "ริมแม่น้ำโขง · นครพนม (ใกล้ลานพญาศรีสัตตนาคราช)"}
                                </span>
                            </div>
                            <div className="flex items-center justify-between">
                                <span className="text-[var(--color-hallmark-ink-muted)] font-bold flex-shrink-0">
                                    TEL
                                </span>
                                <a 
                                    href="tel:0985284217"
                                    onClick={handleCallClick}
                                    className="font-bold underline hover:opacity-80 transition-opacity"
                                >
                                    098-528-4217
                                </a>
                            </div>
                        </div>

                        {/* Fast Navigation Shortcut Grid */}
                        <div className="grid grid-cols-2 divide-x border-t border-[var(--color-hallmark-rule)] font-mono text-[11px] font-bold">
                            <a
                                href={mapUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={handleDirectionsClick}
                                className="p-3 text-center bg-[var(--color-hallmark-paper)] hover:bg-[var(--color-hallmark-paper-dark)] text-[var(--color-hallmark-ink)] transition-colors flex items-center justify-center gap-1.5"
                            >
                                <span>DIRECTIONS ➔</span>
                            </a>
                            <a
                                href="https://lin.ee/EuzwG7c"
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={handleLineClick}
                                className="p-3 text-center bg-[var(--color-hallmark-paper)] hover:bg-[var(--color-hallmark-paper-dark)] text-[var(--color-hallmark-ink)] transition-colors flex items-center justify-center gap-1.5"
                            >
                                <span>LINE OA ➔</span>
                            </a>
                        </div>
                    </div>

                    {/* 6. Signature Dishes Showcase */}
                    {featuredItems.length > 0 && (
                        <div className="w-full bg-[var(--color-hallmark-paper)] border border-[var(--color-hallmark-rule)] shadow-xl overflow-hidden font-[var(--font-body)]">
                            <div className="flex items-center justify-between p-3.5 border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper-dark)]">
                                <span className="font-mono text-[11px] font-black text-[var(--color-hallmark-ink)] uppercase tracking-wider">
                                    01 SIGNATURE DISHES
                                </span>
                                <span className="font-mono text-[10px] text-[var(--color-brand)] font-bold">
                                    RECOMMENDED
                                </span>
                            </div>

                            <div className="grid grid-cols-2 divide-x divide-y divide-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper)]">
                                {featuredItems.map((item) => (
                                    <div key={item.id} className="flex flex-col justify-between bg-[var(--color-hallmark-paper)]">
                                        <div className="aspect-[4/3] w-full bg-neutral-100 dark:bg-neutral-800 relative overflow-hidden border-b border-[var(--color-hallmark-rule)]">
                                            <img 
                                                src={optimizeImageUrl(item.image_url || '/logo.png', 400)} 
                                                alt={item.name} 
                                                className="w-full h-full object-cover"
                                                loading="lazy"
                                                decoding="async"
                                                onError={(e) => {
                                                    e.target.src = '/logo.png'
                                                }}
                                            />
                                        </div>
                                        <div className="p-3 flex-grow flex flex-col justify-between">
                                            <div>
                                                <span className="font-bold text-[13px] text-[var(--color-hallmark-ink)] leading-tight block line-clamp-1">
                                                    {item.name}
                                                </span>
                                                <span className="text-[11px] text-[var(--color-hallmark-ink-muted)] line-clamp-1 mt-1 block">
                                                    {cleanMenuDescription(item.description) || 'สูตรต้นตำรับจริตจัด รสชัดเจน'}
                                                </span>
                                            </div>
                                            <div className="mt-2.5 pt-2 border-t border-[var(--color-hallmark-rule)] flex items-center justify-between">
                                                <span className="font-mono text-[12px] font-bold text-[var(--color-hallmark-ink)]">
                                                    ฿{item.price}
                                                </span>
                                                <Link 
                                                    to="/pickup" 
                                                    className="font-mono text-[9px] font-bold text-[var(--color-hallmark-ink-muted)] hover:text-[var(--color-hallmark-ink)] underline"
                                                >
                                                    ORDER
                                                </Link>
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>

                            {/* Full Menu Trigger */}
                            {/* Full page load: /link is server-rendered by api/link.js */}
                            <a 
                                href="/link"
                                className="w-full p-3.5 bg-[var(--color-hallmark-paper-dark)] text-[var(--color-hallmark-ink)] hover:bg-[var(--color-hallmark-ink)] hover:text-[var(--color-hallmark-paper)] transition-colors flex items-center justify-between border-t border-[var(--color-hallmark-rule)] cursor-pointer group"
                            >
                                <span className="font-mono text-[10px] font-bold tracking-widest uppercase">
                                    DIGITAL MENU & BOOKLET
                                </span>
                                <span className="font-mono text-[11px] font-bold flex items-center gap-1">
                                    <span>เปิดดูเมนูและราคาอาหารทั้งหมด</span> <span>➔</span>
                                </span>
                            </a>
                        </div>
                    )}

                    {/* 7. How-It-Works Guide (4-Step Timeline) */}
                    <div className="w-full bg-[var(--color-hallmark-paper)] border border-[var(--color-hallmark-rule)] shadow-xl overflow-hidden p-4 flex flex-col gap-3 font-[var(--font-body)]">
                        <div className="flex items-center justify-between border-b border-[var(--color-hallmark-rule)] pb-2">
                            <span className="font-mono text-[11px] font-black text-[var(--color-hallmark-ink)] uppercase tracking-wider">
                                02 HOW IT WORKS
                            </span>
                            <span className="font-mono text-[10px] text-[var(--color-hallmark-ink-muted)]">
                                4 SIMPLE STEPS
                            </span>
                        </div>

                        <div className="flex flex-col gap-3.5 pt-1">
                            {[
                                { step: '01', title: 'เข้าสู่ระบบ LINE / เบอร์โทร', desc: 'ลงทะเบียนง่ายๆ ในหน้าแรกเพื่อบันทึกประวัติ ออเดอร์ และสะสมแต้ม xhaus' },
                                { step: '02', title: 'เลือกบริการที่ต้องการ', desc: 'กดปุ่มจองโต๊ะอาหาร เลือกลาน/โซน หรือสั่งอาหารกลับบ้านล่วงหน้า' },
                                { 
                                    step: '03', 
                                    title: 'เงื่อนไขการจองและสั่งกลับ', 
                                    custom: (
                                        <div className="mt-1 flex flex-col gap-1.5 font-mono text-[11px]">
                                            <div className="bg-[var(--color-hallmark-paper-dark)] border border-[var(--color-hallmark-rule)] p-2.5">
                                                <span className="font-bold text-[var(--color-hallmark-ink)] block mb-1 text-[11px]">
                                                    Dine-in Policy (การจองโต๊ะทานที่ร้าน):
                                                </span>
                                                <ul className="text-[var(--color-hallmark-ink-muted)] space-y-0.5 leading-relaxed text-[11px]">
                                                    <li>• จองโต๊ะล่วงหน้าฟรี ไม่มีค่าใช้จ่าย (สั่งอาหารล่วงหน้าหรือสั่งที่ร้านได้)</li>
                                                    <li>• ร้านเก็บโต๊ะไว้ให้ 30 นาทีหลังเวลานัดหมาย</li>
                                                    <li>• <strong className="text-[var(--color-hallmark-ink)]">ต้องได้รับการยืนยันจากทางร้านเสมอ</strong> หากยังไม่ได้รับการติดต่อ กรุณาโทร 098-528-4217</li>
                                                </ul>
                                            </div>
                                            <div className="bg-[var(--color-hallmark-paper-dark)] border border-[var(--color-hallmark-rule)] p-2.5">
                                                <span className="font-bold text-[var(--color-hallmark-ink)] block mb-1 text-[11px]">
                                                    Pickup Policy (การสั่งกลับบ้าน):
                                                </span>
                                                <ul className="text-[var(--color-hallmark-ink-muted)] space-y-0.5 leading-relaxed text-[11px]">
                                                    <li>• เลือกโอนชำระทันที หรือ ชำระเงินที่หน้าร้านตอนมารับได้</li>
                                                    <li>• กรณีเลือกจ่ายหน้าร้าน <strong className="text-[var(--color-hallmark-ink)]">ต้องได้รับการยืนยันจากทางร้านก่อนเริ่มทำอาหารเสมอ</strong> มิฉะนั้นกรุณาโทร 098-528-4217</li>
                                                </ul>
                                            </div>
                                        </div>
                                    )
                                },
                                { step: '04', title: 'ติดตามสถานะคำสั่งซื้อ', desc: 'ตรวจสอบสถานะอาหาร ตั๋วคิว และใบเสร็จได้แบบเรียลไทม์ผ่านเมนู TICKETS' }
                            ].map((item, idx) => (
                                <div key={idx} className="flex gap-3.5 items-start">
                                    <span className="font-mono text-[11px] font-black text-[var(--color-hallmark-ink)] bg-[var(--color-hallmark-paper-dark)] border border-[var(--color-hallmark-rule)] w-7 h-7 flex items-center justify-center flex-shrink-0 mt-0.5">
                                        {item.step}
                                    </span>
                                    <div className="flex flex-col text-left flex-1 min-w-0">
                                        <span className="font-bold text-[13px] text-[var(--color-hallmark-ink)] leading-none mb-1">
                                            {item.title}
                                        </span>
                                        {item.custom ? (
                                            item.custom
                                        ) : (
                                            <span className="text-[12px] text-[var(--color-hallmark-ink-muted)] leading-relaxed">
                                                {item.desc}
                                            </span>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* 8. Frequently Asked Questions Accordion */}
                    <div className="w-full bg-[var(--color-hallmark-paper)] border border-[var(--color-hallmark-rule)] shadow-xl overflow-hidden p-4 flex flex-col gap-3 font-[var(--font-body)]">
                        <div className="flex items-center justify-between border-b border-[var(--color-hallmark-rule)] pb-2">
                            <span className="font-mono text-[11px] font-black text-[var(--color-hallmark-ink)] uppercase tracking-wider">
                                03 FREQUENTLY ASKED
                            </span>
                            <span className="font-mono text-[10px] text-[var(--color-hallmark-ink-muted)]">
                                Q & A
                            </span>
                        </div>

                        <div className="flex flex-col gap-2 pt-1">
                            {faqItems.map((item, idx) => {
                                const isOpen = faqOpen[idx]
                                return (
                                    <div key={idx} className="border border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper-dark)]">
                                        <button 
                                            onClick={() => toggleFaq(idx)}
                                            className="w-full flex items-center justify-between text-left p-3 text-[13px] font-bold text-[var(--color-hallmark-ink)] cursor-pointer"
                                        >
                                            <span className="pr-2">{item.q}</span>
                                            <span className="font-mono text-[10px] font-extrabold text-[var(--color-hallmark-ink-muted)] flex-shrink-0">
                                                {isOpen ? '−' : '+'}
                                            </span>
                                        </button>
                                        
                                        <AnimatePresence initial={false}>
                                            {isOpen && (
                                                <motion.div
                                                    initial={{ height: 0, opacity: 0 }}
                                                    animate={{ height: 'auto', opacity: 1 }}
                                                    exit={{ height: 0, opacity: 0 }}
                                                    transition={{ duration: 0.2 }}
                                                    className="overflow-hidden"
                                                >
                                                    <div className="px-3 pb-3 pt-1 border-t border-[var(--color-hallmark-rule)] text-[12px] text-[var(--color-hallmark-ink-muted)] leading-relaxed">
                                                        {item.a}
                                                    </div>
                                                </motion.div>
                                            )}
                                        </AnimatePresence>
                                    </div>
                                )
                            })}
                        </div>
                    </div>

                    {/* 9. Live Active Orders Quick Alert Bar */}
                    {activeOrders && activeOrders.length > 0 && (
                        <div className="w-full bg-[var(--color-hallmark-paper)] p-3 border border-[var(--color-hallmark-rule)] shadow-xl">
                            <button
                                onClick={() => setIsHistoryOpen(true)}
                                className="w-full p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-500 text-emerald-900 dark:text-emerald-200 flex items-center justify-between cursor-pointer"
                            >
                                <div className="flex items-center gap-2">
                                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping" />
                                    <span className="font-mono text-[11px] font-bold uppercase">
                                        YOU HAVE {activeOrders.length} ACTIVE ORDER(S)
                                    </span>
                                </div>
                                <span className="font-mono text-[10px] font-extrabold underline">
                                    VIEW STATUS ➔
                                </span>
                            </button>
                        </div>
                    )}

                </div>

            </div>

            {/* 10. Bottom Tabular Navigation */}
            <HomeNavigation 
                session={session}
                userRole={userRole}
                profile={profile}
                history={history}
                setShowAuthModal={setShowAuthModal}
                setIsHistoryOpen={setIsHistoryOpen}
                handleLogout={handleLogout}
            />
            </div>
        </CasualLayout>
    )
}
