/* Hallmark · component: CustomerOrderLanding · genre: modern-minimal · theme: Atelier (Dieter Rams + Thai Modern OKLCH)
 * states: default · hover · focus · active · loading · error · success
 * contrast: pass (APCA / WCAG compliant)
 * Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5
 */

import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { supabase } from '../lib/supabaseClient';
import { 
    Search, ShoppingBag, MapPin, X, Plus, Minus, AlertTriangle, 
    ShieldCheck, Check, Bell, Receipt, Smartphone, CheckCircle, 
    Clock, Crown, UserCheck, Phone, Gamepad2, UserPlus, Music, 
    ChevronRight, ChevronLeft, Sparkles, RefreshCw, Layers, Star
} from 'lucide-react';
import { motion, AnimatePresence, MotionConfig, useReducedMotion } from 'framer-motion';
import { Toaster, toast } from 'sonner';
import OptionSelectionModal from '../components/shared/OptionSelectionModal';
import { getShortBookingId } from '../utils/printerHelper';
import { sendPOSBroadcast, prewarmPOSBroadcastChannel } from '../utils/realtimeNotifier';
import { recordTableStaffCall } from '../utils/tableStaffCalls';
import { isValidUuid, safeUuid } from '../utils/urlHelper';
import { resolveTableIdentifier } from '../utils/tableResolver';
import CustomerGoogleReviewCard from '../components/pos/CustomerGoogleReviewCard';
import { detectDeviceLanguage } from '../utils/languageHelper';
import { useTableStrings, translateTable, TABLE_LANGUAGES } from './customerOrderStrings';
import { hideStaffOnly } from '../utils/menuHelper';
import './customerOrderMotion.css';

// Number pop-in (transitions.dev 02): only the digits that changed swap; the leading ones both numbers share stay still.
// The group is keyed by value, so a new value remounts it and the animation replays without a manual reflow.
const PopNumber = ({ value }) => {
    const str = String(value);
    const state = useRef({ cur: str, old: null });
    if (state.current.cur !== str) state.current = { cur: str, old: state.current.cur };
    const old = state.current.old;

    if (old === null) return <span className="t-digit-group">{str}</span>;

    let same = 0;
    while (same < old.length && same < str.length && old[same] === str[same]) same++;

    return (
        <span key={str} className="t-digit-group is-animating">
            {[...str].map((ch, i) => {
                if (i < same || !/\d/.test(ch)) {
                    return <span key={i} className="t-digit" data-same="">{ch}</span>;
                }
                const fromEnd = str.length - 1 - i;
                const oldCh = old[old.length - (str.length - i)];
                return (
                    <span key={i} className="t-digit-slot" data-stagger={fromEnd === 1 ? '1' : fromEnd === 0 ? '2' : undefined}>
                        {oldCh && /\d/.test(oldCh) && <span className="t-digit-old" aria-hidden="true">{oldCh}</span>}
                        <span className="t-digit">{ch}</span>
                    </span>
                );
            })}
        </span>
    );
};

// Haversine Distance Formula
function getDistance(lat1, lon1, lat2, lon2) {
    const R = 6371e3; // Earth's radius in meters
    const phi1 = lat1 * Math.PI / 180;
    const phi2 = lat2 * Math.PI / 180;
    const deltaPhi = (lat2 - lat1) * Math.PI / 180;
    const deltaLambda = (lon2 - lon1) * Math.PI / 180;

    const a = Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
              Math.cos(phi1) * Math.cos(phi2) *
              Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return R * c; // Distance in meters
}

// Search aliases: menu names are mostly Thai, so common English / Thai terms map to each other
const SEARCH_ALIASES = {
    'กาแฟ': ['coffee'],
    'coffee': ['กาแฟ'],
    'latte': ['ลาเต้'],
    'americano': ['อเมริกาโน่'],
    'cappuccino': ['คาปูชิโน่'],
    'mocha': ['มอคค่า'],
    'espresso': ['เอสเปรสโซ่'],
    'tea': ['ชา'],
    'thai tea': ['ชาไทย'],
    'matcha': ['มัทฉะ'],
    'cocoa': ['โกโก้'],
    'beer': ['เบียร์'],
    'เบียร์': ['beer'],
    'cocktail': ['ค็อกเทล'],
    'water': ['น้ำเปล่า', 'น้ำแร่'],
    'ice': ['น้ำแข็ง'],
    'soda': ['โซดา'],
    'coke': ['โค้ก'],
    'rice': ['ข้าว'],
    'egg': ['ไข่'],
    'curry': ['แกง'],
    'beef': ['เนื้อ'],
    'shrimp': ['กุ้ง'],
    'spaghetti': ['สปาเก็ตตี้'],
    'fries': ['เฟรนช์ฟรายส์'],
    'dessert': ['ของหวาน', 'ไอศกรีม', 'บราวนี่'],
    'ice cream': ['ไอศกรีม'],
    'iced': ['เย็น'],
    'hot': ['ร้อน'],
    'เย็น': ['iced'],
    'ร้อน': ['hot'],
    // Common misspellings
    'มัชฉะ': ['มัทฉะ'],
    'มัจฉะ': ['มัทฉะ'],
    'มัจชะ': ['มัทฉะ'],
};

// ── Search matching ──
// Thai has no spaces and guests often skip tone marks, so both sides are normalized:
// lower-case, spaces and punctuation removed. A query typed without any tone mark / ไม้ไต่คู้ / การันต์
// is compared with marks stripped (โกโก → โกโก้, คอกเทล → ค็อกเทล); a query that has marks is compared
// strictly, so น้ำ does not turn into นำ and match แนะนำ.
const THAI_MARKS = /[็-์]/g;
const HAS_THAI_MARK = /[็-์]/;
const NON_WORD = /[\s\p{P}\p{S}]+/gu;
const normalizeSearch = (text, stripMarks = false) => {
    const base = String(text || '').normalize('NFC').toLowerCase().replace(NON_WORD, '');
    return stripMarks ? base.replace(THAI_MARKS, '') : base;
};

const thaiSegmenter = (() => {
    try { return typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('th', { granularity: 'word' }) : null; }
    catch { return null; }
})();

// "ชาไทยเย็น" → ["ชา", "ไทย", "เย็น"]; "iced latte" → ["iced", "latte"]
const tokenizeSearch = (query) => {
    const tokens = [];
    query.trim().toLowerCase().split(/\s+/).filter(Boolean).forEach(chunk => {
        if (thaiSegmenter && /[฀-๿]/.test(chunk)) {
            for (const seg of thaiSegmenter.segment(chunk)) {
                if (seg.isWordLike) tokens.push(seg.segment);
            }
        } else {
            tokens.push(chunk);
        }
    });
    return tokens;
};

const buildSearchMatcher = (query) => {
    const raw = query.trim().toLowerCase();
    if (!raw) return null;
    const loose = !HAS_THAI_MARK.test(raw);
    // Each term matches as itself or any of its aliases
    const expandTerm = (term) => [term, ...(SEARCH_ALIASES[term] || [])].map(t => normalizeSearch(t, loose)).filter(Boolean);
    const whole = expandTerm(raw);
    const tokens = tokenizeSearch(raw).map(expandTerm).filter(variants => variants.length > 0);
    const hasAll = (text) => tokens.length > 0 && tokens.every(variants => variants.some(v => text.includes(v)));
    const hasWhole = (text) => whole.some(v => text.includes(v));

    // Rank: name starts with the query → name contains it → name has every word → description / category contains it
    return (entry) => {
        const nameText = loose ? entry.nameLoose : entry.nameText;
        const fullText = loose ? entry.fullLoose : entry.fullText;
        if (whole.some(v => nameText.startsWith(v))) return 0;
        if (hasWhole(nameText)) return 1;
        if (hasAll(nameText)) return 2;
        // Descriptions need the whole query: word-by-word on long text finds ชา in รสชาติ and ไทย in ของไทย
        if (hasWhole(fullText)) return 3;
        return -1;
    };
};

// An unseated advance table reservation (dine_in, pending/confirmed) is not a live table session:
// QR orders must never merge into it. Mirrors submit_customer_qr_order in the DB.
const QR_SESSION_EXCLUDE_ADVANCE_RESERVATIONS = 'status.in.(seated,ready),booking_type.is.null,booking_type.neq.dine_in';

// Session freshness validator (Discards sessions older than 16 hours from previous days)
function isBookingActiveAndFresh(booking) {
    if (!booking) return false;
    if (!['pending', 'confirmed', 'seated', 'ready'].includes(booking.status)) return false;
    if (booking.booking_type === 'dine_in' && ['pending', 'confirmed'].includes(booking.status)) return false;
    if (booking.booking_time) {
        const bookingAgeMs = Date.now() - new Date(booking.booking_time).getTime();
        const MAX_SESSION_AGE_MS = 16 * 60 * 60 * 1000; // 16 hours
        if (bookingAgeMs > MAX_SESSION_AGE_MS) {
            console.warn('[Landing] Stale booking session detected (>16h):', booking.id);
            return false;
        }
    }
    return true;
}

// One timing set for the page, inside the brand range (.agents/AGENTS.md 5: 120-180ms, transform and opacity only).
// Opening is a little slower than closing; the ease is front-loaded and never overshoots.
const MOTION_EASE = [0.22, 1, 0.36, 1];
const SHEET_OPEN = { duration: 0.18, ease: MOTION_EASE };
const SHEET_CLOSE = { duration: 0.15, ease: MOTION_EASE };
const MODAL_OPEN = { duration: 0.18, ease: MOTION_EASE };
const MODAL_CLOSE = { duration: 0.15, ease: MOTION_EASE };

// Tabs sliding (transitions.dev 16): one fill slides between options instead of each option repainting.
// The fill takes its box from whichever child carries data-pill-active="true". First placement, resizes and
// font loads are written without a transition so it never animates in from the corner; no active child hides it.
const useSlidingPill = (containerRef, pillRef, mounted, deps) => {
    const placed = useRef(false);
    const move = useCallback((animate) => {
        const container = containerRef.current;
        const pill = pillRef.current;
        if (!container || !pill) return;
        const target = container.querySelector('[data-pill-active="true"]');
        if (!target) {
            pill.style.opacity = '0';
            placed.current = false;
            return;
        }
        const write = () => {
            // Width rides on scaleX of a 100px fill so the slide animates transform only
            pill.style.transform = `translateX(${target.offsetLeft}px) scaleX(${target.offsetWidth / 100})`;
            pill.style.top = `${target.offsetTop}px`;
            pill.style.height = `${target.offsetHeight}px`;
            pill.style.opacity = '1';
        };
        if (animate && placed.current) {
            write();
        } else {
            const prev = pill.style.transition;
            pill.style.transition = 'none';
            write();
            void pill.offsetWidth;
            pill.style.transition = prev;
        }
        placed.current = true;
    }, [containerRef, pillRef]);

    // eslint-disable-next-line react-hooks/exhaustive-deps
    useLayoutEffect(() => { move(true); }, deps);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return undefined;
        let alive = true;
        document.fonts?.ready?.then(() => { if (alive) move(false); });
        if (typeof ResizeObserver === 'undefined') return () => { alive = false; };
        const observer = new ResizeObserver(() => move(false));
        observer.observe(container);
        return () => { alive = false; observer.disconnect(); };
        // Only when the row mounts: a new observer reports at once, and that snap would cut a slide short
    }, [mounted, containerRef, move]);
};

// Centred dialog shell (transitions.dev 06): scales up from 0.96 on open, a quicker scale-down on close
const CenterModal = ({ open, dim = 'bg-charcoal/50', children }) => (
    <AnimatePresence>
        {open && (
            <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, transition: MODAL_OPEN }}
                exit={{ opacity: 0, transition: MODAL_CLOSE }}
                className={`fixed inset-0 ${dim} backdrop-blur-xs z-50 flex items-center justify-center p-4`}
            >
                <motion.div
                    initial={{ scale: 0.96 }}
                    animate={{ scale: 1, transition: MODAL_OPEN }}
                    exit={{ scale: 0.96, transition: MODAL_CLOSE }}
                    className="bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-sm w-full max-w-sm overflow-hidden shadow-2xl font-[var(--font-body)] text-[var(--color-ink)]"
                >
                    {children}
                </motion.div>
            </motion.div>
        )}
    </AnimatePresence>
);

export default function CustomerOrderLanding() {
    const { tableId } = useParams();
    const { lang, setLanguage, hasChosenLanguage, loc } = useTableStrings();
    // Read the language through a ref so toasts fired from long-lived callbacks use the current choice
    const langRef = useRef(lang);
    langRef.current = lang;
    const tt = useCallback((key, vars) => translateTable(langRef.current, key, vars), []);

    // First visit without a saved choice: follow the phone's language
    useEffect(() => {
        if (!hasChosenLanguage) setLanguage(detectDeviceLanguage(), { remember: false });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const navigate = useNavigate();

    // UI States
    const reduceMotion = useReducedMotion();
    const [loading, setLoading] = useState(true);
    const [submitting, setSubmitting] = useState(false);
    const [orderSent, setOrderSent] = useState(null); // success message shown in the cart sheet before leaving for the status page
    const submittingRef = useRef(false);
    const [search, setSearch] = useState('');
    const [activeSection, setActiveSection] = useState(null);
    const [cartOpen, setCartOpen] = useState(false);
    const [selectedItem, setSelectedItem] = useState(null);

    // Tracking & Checkout States
    const [trackingOpen, setTrackingOpen] = useState(false);
    const [requestingBill, setRequestingBill] = useState(false);
    const [callingStaff, setCallingStaff] = useState(false);

    // Business Data
    const [table, setTable] = useState(null);
    const [activeBooking, setActiveBooking] = useState(null);
    const activeBookingRef = useRef(activeBooking);
    useEffect(() => {
        activeBookingRef.current = activeBooking;
    }, [activeBooking]);
    const [paxCount, setPaxCount] = useState(2);
    const [showPaxModal, setShowPaxModal] = useState(false);
    const [categories, setCategories] = useState([]);
    const [menuItems, setMenuItems] = useState([]);
    const [cart, setCart] = useState([]);

    // Member Flow States
    const [memberProfile, setMemberProfile] = useState(null);
    const [tierDetails, setTierDetails] = useState({ current_tier: 'Haus Common', multiplier: 1.00 });
    const [showMemberModal, setShowMemberModal] = useState(false);
    const [memberPhoneInput, setMemberPhoneInput] = useState('');
    const [memberLookupLoading, setMemberLookupLoading] = useState(false);
    const [isNewMemberForm, setIsNewMemberForm] = useState(false);
    const [newMemberForm, setNewMemberForm] = useState({ display_name: '', phone_number: '' });
    const [tableRemarkInput, setTableRemarkInput] = useState('');

    // Geofencing and Security States
    const [gpsChecking, setGpsChecking] = useState(true);
    const [gpsError, setGpsError] = useState(null);
    const [gpsStatus, setGpsStatus] = useState('pending'); // 'pending', 'verified', 'failed'
    const [gpsDistance, setGpsDistance] = useState(0);
    const [showStaffActivationModal, setShowStaffActivationModal] = useState(false);
    const [isCallingStaffOpen, setIsCallingStaffOpen] = useState(false);
    const [settings, setSettings] = useState({
        qr_ordering_enabled: 'true',
        qr_gps_enabled: 'true',
        qr_latitude: '17.390086',
        qr_longitude: '104.792934',
        qr_radius: '250',
        qr_kitchen_open_time: '11:00',
        qr_kitchen_close_time: '20:45',
        qr_kitchen_cutoff_enabled: 'true',
        qr_kitchen_mode: 'auto',
        qr_kitchen_closed_categories: '[]',
        google_review_url: 'https://g.page/r/CXmnpQhwM5MYEBM/review'
    });
    const [currentTimeTick, setCurrentTimeTick] = useState(Date.now());

    // Pre-warm the POS Realtime broadcast channel so instant order sync has 0ms connection latency
    useEffect(() => {
        prewarmPOSBroadcastChannel();
    }, []);

    // 15-second interval ticker to evaluate kitchen closing time in real-time
    useEffect(() => {
        const interval = setInterval(() => {
            setCurrentTimeTick(Date.now());
        }, 15000);
        return () => clearInterval(interval);
    }, []);

    // Ref to prevent circular triggers in profile sync
    const currentMemberIdRef = useRef(null);
    useEffect(() => {
        currentMemberIdRef.current = memberProfile?.id || null;
    }, [memberProfile?.id]);

    // Pre-warm POS Realtime broadcast channel immediately on page mount (< 5ms instant order transmission)
    useEffect(() => {
        prewarmPOSBroadcastChannel();
    }, []);

    // Fetch Tier details dynamically when memberProfile changes
    useEffect(() => {
        if (!memberProfile?.id) {
            setTierDetails({ current_tier: 'Haus Common', multiplier: 1.00 });
            return;
        }
        const fetchTier = async () => {
            try {
                const { data } = await supabase.rpc('get_member_tier_details', { p_user_id: memberProfile.id });
                if (data && data.length > 0) {
                    setTierDetails(data[0]);
                }
            } catch (e) {
                console.warn('Fetch tier details error:', e);
            }
        };
        fetchTier();
    }, [memberProfile?.id]);

    // Live Realtime listener for member profile changes (points, drink stamps, free quota)
    useEffect(() => {
        if (!memberProfile?.id || !isValidUuid(memberProfile.id)) return;

        const channel = supabase
            .channel(`realtime_landing_profile_${memberProfile.id}`)
            .on('postgres_changes', {
                event: '*',
                schema: 'public',
                table: 'profiles',
                filter: `id=eq.${memberProfile.id}`
            }, (payload) => {
                if (payload.new) {
                    setMemberProfile(prev => ({ ...prev, ...payload.new }));
                    localStorage.setItem('customer_member_profile', JSON.stringify(payload.new));
                }
            })
            .subscribe();

        return () => {
            supabase.removeChannel(channel);
        };
    }, [memberProfile?.id]);

    // Cross-tab and window storage sync
    useEffect(() => {
        const handleProfileSync = () => {
            const saved = localStorage.getItem('customer_member_profile');
            if (saved) {
                try {
                    const parsed = JSON.parse(saved);
                    if (parsed?.id && parsed.id !== currentMemberIdRef.current) {
                        fetchFreshProfile(parsed.id);
                    }
                } catch (err) {
                    console.warn('Storage sync parse error:', err);
                }
            } else if (currentMemberIdRef.current) {
                setMemberProfile(null);
            }
        };

        window.addEventListener('storage', handleProfileSync);
        return () => {
            window.removeEventListener('storage', handleProfileSync);
        };
    }, []);

    const fetchFreshProfile = async (userId) => {
        if (!userId) return null;
        try {
            const { data, error } = await supabase
                .from('profiles')
                .select('*')
                .eq('id', userId)
                .maybeSingle();

            if (!error && data) {
                setMemberProfile(data);
                currentMemberIdRef.current = data.id;
                localStorage.setItem('customer_member_profile', JSON.stringify(data));
                return data;
            }
        } catch (err) {
            console.warn('Failed to fetch fresh profile:', err);
        }
        return null;
    };

    // Live Fetch Menu Items & Categories
    const fetchMenuData = useCallback(async () => {
        const timeoutPromise = new Promise((_, reject) => 
            setTimeout(() => reject(new Error('Fetch menu timeout (12s)')), 12000)
        );

        try {
            const queryPromise = Promise.all([
                supabase.from('menu_categories').select('*').order('display_order'),
                supabase.from('menu_items').select('*, menu_item_options(*, option_groups(*, option_choices(*)))').eq('is_available', true).order('name')
            ]);

            const [catRes, itemRes] = await Promise.race([queryPromise, timeoutPromise]);
            // Guests ordering from the table QR never see the staff-only categories
            const visible = hideStaffOnly(itemRes?.data, catRes?.data);

            if (catRes?.data && Array.isArray(catRes.data) && catRes.data.length > 0) {
                setCategories(visible.categories);
            }
            if (itemRes?.data && Array.isArray(itemRes.data) && itemRes.data.length > 0) {
                const sortedItems = visible.menuItems.sort((a, b) => {
                    const recA = a.is_recommended === true;
                    const recB = b.is_recommended === true;
                    if (recA !== recB) return recA ? -1 : 1;

                    const orderA = a.sort_order ?? a.display_order ?? 999999;
                    const orderB = b.sort_order ?? b.display_order ?? 999999;
                    if (orderA !== orderB) return orderA - orderB;

                    return (a.name || '').localeCompare(b.name || '');
                });
                setMenuItems(sortedItems);
            }
        } catch (err) {
            console.warn('Failed to fetch menu data:', err);
        }
    }, []);

    // Live Fetch App Settings
    const fetchSettings = useCallback(async () => {
        try {
            const { data: settingsData } = await supabase.from('app_settings').select('key, value').not('key', 'in', '("tax_signature_image")');
            if (settingsData) {
                const map = settingsData.reduce((acc, item) => ({ ...acc, [item.key]: item.value }), {});
                setSettings(prev => ({ ...prev, ...map }));

                // If admin disabled GPS in settings, immediately verify and dismiss waiting modal
                if (map.qr_gps_enabled === 'false') {
                    setGpsStatus('verified');
                    setGpsChecking(false);
                    setGpsError(null);
                    setShowStaffActivationModal(false);
                }
            }
        } catch (err) {
            console.warn('Failed to fetch settings:', err);
        }
    }, []);

    // Refresh Table's Active Booking (and cleanup stale sessions)
    const refreshActiveBooking = useCallback(async (resolvedId) => {
        const targetId = resolvedId || table?.id || (tableId && /^\d+$/.test(tableId) ? parseInt(tableId) : null);
        if (!targetId) return;
        try {
            const { data: bookingData } = await supabase
                .from('bookings')
                .select('*, order_items(*, menu_items(*))')
                .eq('table_id', targetId)
                .in('status', ['pending', 'confirmed', 'seated', 'ready'])
                .or(QR_SESSION_EXCLUDE_ADVANCE_RESERVATIONS)
                .order('booking_time', { ascending: false })
                .limit(1)
                .maybeSingle();

            if (bookingData && isBookingActiveAndFresh(bookingData)) {
                setActiveBooking(bookingData);
                if (bookingData.pax) {
                    setPaxCount(bookingData.pax);
                }
                // If table is active in POS (seated/confirmed/ready), instantly verify customer
                if (['confirmed', 'seated', 'ready'].includes(bookingData.status)) {
                    setGpsStatus('verified');
                    setGpsChecking(false);
                    setGpsError(null);
                    setShowStaffActivationModal(false);
                    setIsCallingStaffOpen(false);
                }
            } else {
                // Table session is free or was closed/completed in POS -> Clean stale tokens
                setActiveBooking(null);
                if (tableId) localStorage.removeItem(`table_${tableId}_token`);
                if (table?.id) localStorage.removeItem(`table_${table.id}_token`);
            }
        } catch (err) {
            console.error('Error refreshing active booking:', err);
        }
    }, [table?.id, tableId]);

    // Realtime Postgres Listeners for Table Session & Catalog Changes
    useEffect(() => {
        if (!table?.id) return;

        // 1. Table Session Channel (Live Orders, Bill Changes, Calling Staff)
        let bookingDebounceTimer = null;
        const debouncedRefreshBooking = () => {
            if (bookingDebounceTimer) clearTimeout(bookingDebounceTimer);
            bookingDebounceTimer = setTimeout(() => {
                refreshActiveBooking(table.id);
            }, 400);
        };

        const tableChannel = supabase.channel(`realtime_landing_table_${table.id}`)
            .on('postgres_changes', {
                event: '*',
                schema: 'public',
                table: 'bookings',
                filter: `table_id=eq.${table.id}`
            }, (payload) => {
                const b = payload?.new;
                if (b && ['void', 'cancelled', 'completed', 'no_show'].includes(b.status)) {
                    setActiveBooking(null);
                    if (tableId) localStorage.removeItem(`table_${tableId}_token`);
                    if (table?.id) localStorage.removeItem(`table_${table.id}_token`);
                    if (b.status === 'void') {
                        toast.info(tt('toastBillVoided'));
                    }
                } else {
                    debouncedRefreshBooking();
                }
            })
            .on('postgres_changes', {
                event: '*',
                schema: 'public',
                table: 'order_items'
            }, (payload) => {
                const bId = payload.new?.booking_id || payload.old?.booking_id;
                // Only refresh if this specific table already has an active session and the item matches its booking ID
                if (activeBookingRef.current?.id && bId && String(bId) === String(activeBookingRef.current.id)) {
                    debouncedRefreshBooking();
                }
            })
            .on('postgres_changes', {
                event: 'UPDATE',
                schema: 'public',
                table: 'tables_layout',
                filter: `id=eq.${table.id}`
            }, (payload) => {
                if (payload.new) {
                    setTable(prev => ({ ...prev, ...payload.new }));
                    localStorage.setItem('active_customer_table_name', payload.new.table_name || `Table ${payload.new.id}`);
                }
            })
            .on('postgres_changes', {
                event: 'DELETE',
                schema: 'public',
                table: 'tables_layout',
                filter: `id=eq.${table.id}`
            }, () => {
                toast.error(tt('toastTableCancelled'));
                setTable(null);
            })
            .subscribe((status, err) => {
                if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || err) {
                    console.warn(`[Realtime Landing Table] Channel: ${status}`, err || '');
                }
            });

        // 2. Realtime Menu Catalog & App Settings Sync (Instant admin price/status/cutoff updates, debounced)
        let menuDebounceTimer = null;
        const debouncedFetchMenu = () => {
            if (menuDebounceTimer) clearTimeout(menuDebounceTimer);
            menuDebounceTimer = setTimeout(() => {
                fetchMenuData();
            }, 500);
        };

        let settingsDebounceTimer = null;
        const debouncedFetchSettings = () => {
            if (settingsDebounceTimer) clearTimeout(settingsDebounceTimer);
            settingsDebounceTimer = setTimeout(() => {
                fetchSettings();
            }, 500);
        };

        const catalogChannel = supabase.channel(`realtime_landing_catalog_${table.id}`)
            .on('postgres_changes', {
                event: '*',
                schema: 'public',
                table: 'menu_items'
            }, debouncedFetchMenu)
            .on('postgres_changes', {
                event: '*',
                schema: 'public',
                table: 'menu_categories'
            }, debouncedFetchMenu)
            .on('postgres_changes', {
                event: '*',
                schema: 'public',
                table: 'app_settings'
            }, debouncedFetchSettings)
            .subscribe();

        return () => {
            if (bookingDebounceTimer) clearTimeout(bookingDebounceTimer);
            if (menuDebounceTimer) clearTimeout(menuDebounceTimer);
            if (settingsDebounceTimer) clearTimeout(settingsDebounceTimer);
            supabase.removeChannel(tableChannel);
            supabase.removeChannel(catalogChannel);
        };
    }, [table?.id, refreshActiveBooking, fetchMenuData, fetchSettings]);

    useEffect(() => {
        initPage();
    }, [tableId]);

    const initPage = async () => {
        setLoading(true);
        try {
            // 1. Fetch Table Layout using smart table resolver (handles "H9", "9", "table 9", etc.)
            const tableData = await resolveTableIdentifier(tableId, supabase);

            if (!tableData) {
                toast.error(tt('toastTableNotFound', { table: tableId }));
                setLoading(false);
                return;
            }
            setTable(tableData);

            // Save tableId and table_name for arcade and return navigation
            localStorage.setItem('active_customer_table_id', tableData.id.toString());
            localStorage.setItem('active_customer_table_name', tableData.table_name || `Table ${tableData.id}`);

            // If accessed via numeric ID (e.g. /table/9) but table's canonical name is different (e.g. "H9"), normalize URL
            const cleanParam = (tableId || '').trim();
            if (tableData.table_name && tableData.table_name.toLowerCase() !== cleanParam.toLowerCase()) {
                navigate(`/table/${encodeURIComponent(tableData.table_name)}`, { replace: true });
            }

            // 2. Fetch App Settings
            const { data: settingsData } = await supabase
                .from('app_settings')
                .select('key, value')
                .not('key', 'in', '("tax_signature_image")');
            
            let loadedSettings = { ...settings };
            if (settingsData) {
                const map = settingsData.reduce((acc, item) => ({ ...acc, [item.key]: item.value }), {});
                loadedSettings = { ...loadedSettings, ...map };
                setSettings(loadedSettings);
            }

            // Check if QR ordering is disabled globally
            if (loadedSettings.qr_ordering_enabled === 'false') {
                setGpsStatus('failed');
                setGpsError('QR Ordering is currently closed by the restaurant.');
                setGpsChecking(false);
                setLoading(false);
                return;
            }

            // Restore saved member profile from local storage if present
            let loadedMember = null;
            const savedMemberStr = localStorage.getItem('customer_member_profile');
            if (savedMemberStr) {
                try {
                    loadedMember = JSON.parse(savedMemberStr);
                    setMemberProfile(loadedMember);
                } catch (e) {
                    console.error('Error parsing member profile:', e);
                }
            }

            // 3. Fetch Active Table Session
            const { data: bookingData } = await supabase
                .from('bookings')
                .select('*, order_items(*, menu_items(*))')
                .eq('table_id', tableData.id)
                .in('status', ['pending', 'confirmed', 'seated', 'ready'])
                .or(QR_SESSION_EXCLUDE_ADVANCE_RESERVATIONS)
                .order('booking_time', { ascending: false })
                .limit(1)
                .maybeSingle();

            // Resolve effective member profile (Auth session > LocalStorage profile > Table booking user_id)
            const { data: { session } } = await supabase.auth.getSession();
            let effectiveUserId = null;

            if (session?.user?.id) {
                effectiveUserId = session.user.id;
            } else if (loadedMember?.id) {
                effectiveUserId = loadedMember.id;
            } else if (bookingData?.user_id) {
                effectiveUserId = bookingData.user_id;
            }

            if (effectiveUserId) {
                const freshProf = await fetchFreshProfile(effectiveUserId);
                // Only claim a bill that has no member yet. Anyone at the table (a friend, or a phone
                // still holding last visit's profile) opening the QR must not take over someone
                // else's bill, its points or its receipt name. Same rule as submitting an order.
                if (freshProf && bookingData && !bookingData.user_id) {
                    const { error: linkErr } = await supabase
                        .from('bookings')
                        .update({ user_id: effectiveUserId })
                        .eq('id', bookingData.id)
                        .is('user_id', null); // re-checked in the database, in case two phones race
                    if (!linkErr) bookingData.user_id = effectiveUserId;
                }
            }

            if (bookingData && isBookingActiveAndFresh(bookingData)) {
                setActiveBooking(bookingData);
                if (bookingData.pax) setPaxCount(bookingData.pax);
                // Table is already seated/opened in POS -> Instant bypass GPS
                if (['confirmed', 'seated', 'ready'].includes(bookingData.status)) {
                    setGpsStatus('verified');
                    setGpsChecking(false);
                } else if (loadedSettings.qr_gps_enabled === 'true') {
                    performGeofenceCheck(loadedSettings);
                } else {
                    setGpsStatus('verified');
                    setGpsChecking(false);
                }
            } else {
                // Table is free or booking is stale -> Clear stale tracking token
                setActiveBooking(null);
                if (tableId) localStorage.removeItem(`table_${tableId}_token`);
                if (tableData.id) localStorage.removeItem(`table_${tableData.id}_token`);
                if (tableData?.capacity) setPaxCount(tableData.capacity);
                setShowPaxModal(true);

                // 4. Geofencing check for new table
                if (loadedSettings.qr_gps_enabled === 'true') {
                    performGeofenceCheck(loadedSettings);
                } else {
                    setGpsStatus('verified');
                    setGpsChecking(false);
                }
            }

            // 5. Fetch Menu Catalog
            await fetchMenuData();
            
        } catch (err) {
            console.error('Initialization error:', err);
            toast.error(tt('toastConnectFailed'));
        } finally {
            setLoading(false);
        }
    };

    // Member lookup & Registration Handlers
    const handleMemberPhoneLookup = async (e) => {
        if (e) e.preventDefault();
        const cleanPhone = memberPhoneInput.replace(/\D/g, '');
        if (cleanPhone.length < 9) {
            toast.error(tt('toastPhoneRequired'));
            return;
        }
        setMemberLookupLoading(true);
        try {
            const { data, error } = await supabase
                .from('profiles')
                .select('*')
                .eq('phone_number', cleanPhone)
                .limit(1)
                .maybeSingle();

            if (error) throw error;

            if (data) {
                setMemberProfile(data);
                localStorage.setItem('customer_member_profile', JSON.stringify(data));
                window.dispatchEvent(new Event('customer_profile_updated'));
                if (activeBooking && !activeBooking.user_id) {
                    const { error: linkErr } = await supabase.from('bookings').update({ user_id: data.id }).eq('id', activeBooking.id).is('user_id', null);
                    if (!linkErr) setActiveBooking(prev => prev ? { ...prev, user_id: data.id } : null);
                }
                toast.success(tt('toastMemberWelcome', { name: data.display_name || tt('toastMemberFallback') }));
                setShowMemberModal(false);
                setIsNewMemberForm(false);
            } else {
                toast.info(tt('toastMemberNotFound'));
                setIsNewMemberForm(true);
                setNewMemberForm({ display_name: '', phone_number: cleanPhone });
            }
        } catch (err) {
            console.error('Member lookup error:', err);
            toast.error(tt('toastMemberLookupFailed', { error: err.message }));
        } finally {
            setMemberLookupLoading(false);
        }
    };

    const handleRegisterMember = async (e) => {
        if (e) e.preventDefault();
        const nameTrim = newMemberForm.display_name?.trim();
        const cleanPhone = (newMemberForm.phone_number || '').trim().replace(/\D/g, '');

        if (!nameTrim) {
            toast.error(tt('toastNameRequired'));
            return;
        }
        if (cleanPhone.length < 9) {
            toast.error(tt('toastPhoneRequired'));
            return;
        }

        setMemberLookupLoading(true);
        try {
            const defaultEmail = `${cleanPhone}@inthehaus.com`;
            const defaultPassword = 'inthehaus';

            const { data: resData, error: fnError } = await supabase.functions.invoke('manage-booking', {
                body: {
                    action: 'register_account',
                    email: defaultEmail,
                    password: defaultPassword,
                    profileData: {
                        display_name: nameTrim,
                        phone_number: cleanPhone
                    }
                }
            });

            if (fnError) throw fnError;
            if (resData?.error || resData?.success === false) {
                throw new Error(resData?.error || 'Failed to register member');
            }

            const newUserId = resData?.userId;
            let savedProfile = null;
            if (newUserId) {
                const { data: createdProf } = await supabase
                    .from('profiles')
                    .select('*')
                    .eq('id', newUserId)
                    .maybeSingle();
                savedProfile = createdProf;
            }

            if (!savedProfile) {
                savedProfile = {
                    id: newUserId || Date.now().toString(),
                    display_name: nameTrim,
                    phone_number: cleanPhone,
                    role: 'customer',
                    xhaus_balance: 0,
                    drink_stamp_count: 0,
                    free_drink_quota: 0
                };
            }

            setMemberProfile(savedProfile);
            localStorage.setItem('customer_member_profile', JSON.stringify(savedProfile));
            window.dispatchEvent(new Event('customer_profile_updated'));
            if (activeBooking && !activeBooking.user_id) {
                try {
                    const { error: linkErr } = await supabase.from('bookings').update({ user_id: savedProfile.id }).eq('id', activeBooking.id).is('user_id', null);
                    if (linkErr) throw linkErr;
                    setActiveBooking(prev => prev ? { ...prev, user_id: savedProfile.id } : null);
                } catch (bErr) {
                    console.warn('Booking user_id update warning:', bErr);
                }
            }
            toast.success(tt('toastMemberRegistered', { name: savedProfile.display_name }));
            setShowMemberModal(false);
            setIsNewMemberForm(false);
        } catch (err) {
            console.error('Register member error:', err);
            toast.error(tt('toastMemberRegisterFailed', { error: err.message }));
        } finally {
            setMemberLookupLoading(false);
        }
    };

    const handleUnlinkMember = () => {
        setMemberProfile(null);
        localStorage.removeItem('customer_member_profile');
        window.dispatchEvent(new Event('customer_profile_updated'));
        toast.info(tt('toastMemberUnlinked'));
    };

    const performGeofenceCheck = (loadedSettings, isRetry = false) => {
        setGpsChecking(true);
        setGpsError(null);

        // Instant bypass if table is already active in POS
        if (activeBooking && ['confirmed', 'seated', 'ready'].includes(activeBooking.status)) {
            setGpsStatus('verified');
            setGpsChecking(false);
            return;
        }

        if (!navigator.geolocation) {
            setGpsStatus('failed');
            setGpsError({ key: 'gpsUnsupported' });
            setGpsChecking(false);
            return;
        }

        const rawLat = loadedSettings?.qr_latitude;
        const rawLon = loadedSettings?.qr_longitude;
        const rawRadius = loadedSettings?.qr_radius;

        const shopLat = !isNaN(parseFloat(rawLat)) ? parseFloat(rawLat) : 17.390086;
        const shopLon = !isNaN(parseFloat(rawLon)) ? parseFloat(rawLon) : 104.792934;
        const allowedRadius = !isNaN(parseFloat(rawRadius)) ? parseFloat(rawRadius) : 250;

        const handlePositionSuccess = (position) => {
            const userLat = position.coords.latitude;
            const userLon = position.coords.longitude;
            const accuracy = position.coords?.accuracy || 0;

            const distance = getDistance(userLat, userLon, shopLat, shopLon);
            setGpsDistance(distance);

            // Deduct accuracy margin (capped at 150m) to accommodate indoor cellular/Wi-Fi drift
            const effectiveDistance = Math.max(0, distance - Math.min(accuracy, 150));

            if (effectiveDistance <= allowedRadius) {
                setGpsStatus('verified');
                setGpsError(null);
                setShowStaffActivationModal(false);
            } else {
                setGpsStatus('failed');
                setGpsError({ key: 'gpsOutOfArea', vars: { distance: Math.round(distance), accuracy: Math.round(accuracy) } });
            }
            setGpsChecking(false);
        };

        const handlePositionError = (error) => {
            // If high accuracy times out, try fast low-accuracy fallback (cellular / Wi-Fi)
            if (error?.code === error?.TIMEOUT && !isRetry) {
                navigator.geolocation.getCurrentPosition(
                    handlePositionSuccess,
                    (fallbackErr) => {
                        console.warn('GPS low-accuracy fallback error:', fallbackErr);
                        setGpsStatus('failed');
                        setGpsError({ key: 'gpsFailed' });
                        setGpsChecking(false);
                    },
                    { enableHighAccuracy: false, timeout: 8000, maximumAge: 120000 }
                );
                return;
            }

            console.warn('GPS error:', error);
            setGpsStatus('failed');
            let errKey = 'gpsGeneric';
            if (error?.code === error?.PERMISSION_DENIED) {
                errKey = 'gpsDenied';
            } else if (error?.code === error?.POSITION_UNAVAILABLE) {
                errKey = 'gpsUnavailable';
            } else if (error?.code === error?.TIMEOUT) {
                errKey = 'gpsTimeout';
            }
            setGpsError({ key: errKey });
            setGpsChecking(false);
        };

        const options = {
            enableHighAccuracy: true,
            timeout: 12000,
            maximumAge: 60000
        };

        navigator.geolocation.getCurrentPosition(
            handlePositionSuccess,
            handlePositionError,
            options
        );
    };

    const handleCallStaffToOpenTable = async () => {
        setIsCallingStaffOpen(true);
        try {
            await handleCallStaff();
            toast.success(tt('toastStaffSignalSent'));
        } catch (e) {
            console.error('Call staff error:', e);
            toast.error(tt('toastCallStaffFailed'));
        }
    };

    // Quick Staff Service Handlers
    const handleCallStaff = async () => {
        const effectiveNumericTableId = table?.id || (tableId && /^\d+$/.test(tableId) ? parseInt(tableId) : null);
        if (!effectiveNumericTableId || callingStaff) return;

        setCallingStaff(true);
        try {
            // Guard against calling staff on a voided or cancelled table/session
            const { data: latestBooking } = await supabase
                .from('bookings')
                .select('id, status, staff_remark, created_at, booking_time')
                .eq('table_id', effectiveNumericTableId)
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();

            if (latestBooking && ['void', 'cancelled'].includes(latestBooking.status)) {
                setActiveBooking(null);
                if (tableId) localStorage.removeItem(`table_${tableId}_token`);
                if (table?.id) localStorage.removeItem(`table_${table.id}_token`);
                toast.error(tt('toastBillVoidedRescan'));
                setCallingStaff(false);
                return;
            }

            let currentBooking = activeBooking;
            
            // If table already has an active session, update its staff_remark
            if (currentBooking) {
                if (['void', 'cancelled', 'completed', 'no_show'].includes(currentBooking.status)) {
                    setActiveBooking(null);
                    if (tableId) localStorage.removeItem(`table_${tableId}_token`);
                    if (table?.id) localStorage.removeItem(`table_${table.id}_token`);
                    toast.error(tt('toastBillVoidedStartOver'));
                    setCallingStaff(false);
                    return;
                }

                const currentRemark = currentBooking.staff_remark || '';
                const baseRemark = currentRemark.replace(/\[CALL_STAFF\]/g, '').trim();
                const newRemark = `[CALL_STAFF] ${baseRemark}`.trim();

                // If [CALL_STAFF] was already present, briefly clear it first so postgres_changes UPDATE diff always fires on repeat calls
                if (currentRemark.includes('[CALL_STAFF]')) {
                    await supabase
                        .from('bookings')
                        .update({ staff_remark: baseRemark })
                        .eq('id', currentBooking.id);
                }

                const { error } = await supabase
                    .from('bookings')
                    .update({ staff_remark: newRemark })
                    .eq('id', currentBooking.id);

                if (error) throw error;

                setActiveBooking({
                    ...currentBooking,
                    staff_remark: newRemark
                });
            }

            // A table without a bill has no booking to tag, so the broadcast below used to be the
            // only signal: if the POS missed it, the call was gone. Record it so the POS heartbeat
            // can recover it. (Tables with a bill are covered by the [CALL_STAFF] tag above.)
            if (!currentBooking && effectiveNumericTableId) {
                await Promise.race([
                    recordTableStaffCall(effectiveNumericTableId, table?.table_name || null),
                    new Promise((resolve) => setTimeout(resolve, 2500))
                ]);
            }

            // Instant Realtime Broadcast to POS (< 50ms) with timeout protection
            // Works for both active tables and free tables requesting staff to open
            await Promise.race([
                sendPOSBroadcast('call_staff', {
                    table_id: effectiveNumericTableId,
                    table_name: table?.table_name || `โต๊ะ #${effectiveNumericTableId}`,
                    booking_id: currentBooking?.id || null
                }),
                new Promise((resolve) => setTimeout(resolve, 1500))
            ]);

            toast.success(tt('toastStaffCalled'));
        } catch (err) {
            console.error("Failed to call staff:", err);
            toast.error(tt('toastCallStaffRetry'));
        } finally {
            setCallingStaff(false);
        }
    };

    const handleRequestBill = async () => {
        const effectiveNumericTableId = table?.id || (tableId && /^\d+$/.test(tableId) ? parseInt(tableId) : null);
        if (!effectiveNumericTableId || requestingBill) return;

        // Guard against requesting bill on a voided session
        if (activeBooking && ['void', 'cancelled', 'completed', 'no_show'].includes(activeBooking.status)) {
            setActiveBooking(null);
            if (tableId) localStorage.removeItem(`table_${tableId}_token`);
            if (table?.id) localStorage.removeItem(`table_${table.id}_token`);
            toast.error(tt('toastBillVoided'));
            return;
        }

        const { data: latestBooking } = await supabase
            .from('bookings')
            .select('id, status')
            .eq('table_id', effectiveNumericTableId)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();

        if (latestBooking && ['void', 'cancelled'].includes(latestBooking.status)) {
            setActiveBooking(null);
            if (tableId) localStorage.removeItem(`table_${tableId}_token`);
            if (table?.id) localStorage.removeItem(`table_${table.id}_token`);
            toast.error(tt('toastBillVoided'));
            return;
        }

        if (!activeBooking) return;
        setRequestingBill(true);
        try {
            const currentRemark = activeBooking.staff_remark || '';
            const baseRemark = currentRemark.replace(/\[CALL_BILL\]/g, '').trim();
            const newRemark = `[CALL_BILL] ${baseRemark}`.trim();

            if (currentRemark.includes('[CALL_BILL]')) {
                await supabase
                    .from('bookings')
                    .update({ staff_remark: baseRemark })
                    .eq('id', activeBooking.id);
            }

            const { error } = await supabase
                .from('bookings')
                .update({ staff_remark: newRemark })
                .eq('id', activeBooking.id);

            if (error) throw error;

            // Instant Realtime Broadcast to POS (< 50ms) with timeout protection
            await Promise.race([
                sendPOSBroadcast('call_bill', {
                    table_id: effectiveNumericTableId || activeBooking.table_id,
                    table_name: table?.table_name || `โต๊ะ #${effectiveNumericTableId || activeBooking.table_id}`,
                    booking_id: activeBooking.id
                }),
                new Promise((resolve) => setTimeout(resolve, 1500))
            ]);

            toast.success(tt('toastBillRequested'));
            refreshActiveBooking();
        } catch (err) {
            console.error('Request bill failed:', err);
            toast.error(tt('toastFailed', { error: err.message }));
        } finally {
            setRequestingBill(false);
        }
    };

    // Evaluate if kitchen is closed based on settings, cutoff time, and current clock
    const checkIsKitchenClosed = (currentSettings) => {
        if (!currentSettings) return false;
        const mode = currentSettings.qr_kitchen_mode || 'auto';
        if (mode === 'force_close') return true;
        if (mode === 'force_open') return false;
        if (currentSettings.qr_kitchen_cutoff_enabled === 'false') return false;

        const openTimeStr = currentSettings.qr_kitchen_open_time || currentSettings.opening_time || '11:00';
        const [openHour, openMin] = openTimeStr.split(':').map(Number);
        const openTotalMins = (openHour ?? 10) * 60 + (openMin || 0);

        const closeTimeStr = currentSettings.qr_kitchen_close_time || '20:45';
        const [closeHour, closeMin] = closeTimeStr.split(':').map(Number);
        const closeTotalMins = (closeHour ?? 22) * 60 + (closeMin || 0);

        const now = new Date();
        const currentHour = now.getHours();
        const currentMinute = now.getMinutes();
        const currentTotalMins = currentHour * 60 + currentMinute;

        if (closeTotalMins > openTotalMins) {
            // Same-day operating window: e.g. Open 10:00 - 22:00 -> Closed before 10:00 or after 22:00
            return currentTotalMins < openTotalMins || currentTotalMins >= closeTotalMins;
        } else {
            // Overnight operating window: e.g. Open 17:00 - 02:00 -> Closed between 02:00 and 17:00
            return currentTotalMins >= closeTotalMins && currentTotalMins < openTotalMins;
        }
    };

    const isKitchenClosed = checkIsKitchenClosed(settings);

    // Closed category identifiers set (IDs and lowercase names)
    const closedCategoryIdentifiers = useMemo(() => {
        const set = new Set();
        if (settings?.qr_kitchen_closed_categories) {
            try {
                const parsed = typeof settings.qr_kitchen_closed_categories === 'string'
                    ? JSON.parse(settings.qr_kitchen_closed_categories)
                    : settings.qr_kitchen_closed_categories;
                if (Array.isArray(parsed)) {
                    parsed.forEach(id => {
                        if (id) {
                            set.add(String(id));
                            set.add(String(id).toLowerCase());
                        }
                    });
                }
            } catch (e) {
                console.warn('Error parsing qr_kitchen_closed_categories:', e);
            }
        }
        if (categories && Array.isArray(categories)) {
            categories.forEach(cat => {
                if (cat.hide_on_kitchen_close === true) {
                    set.add(String(cat.id));
                    if (cat.name) {
                        set.add(cat.name.trim().toLowerCase());
                    }
                }
            });
        }
        return set;
    }, [settings?.qr_kitchen_closed_categories, categories, currentTimeTick]);

    // Check if an item belongs to a closed kitchen category
    const isItemKitchenClosed = useCallback((item) => {
        if (!isKitchenClosed) return false;
        if (!item) return false;

        const catId = item.category_id ? String(item.category_id) : '';
        const catName = (item.category || item.category_name || '').trim().toLowerCase();

        if (catId && closedCategoryIdentifiers.has(catId)) return true;
        if (catName && closedCategoryIdentifiers.has(catName)) return true;

        if (catId && categories.length > 0) {
            const matchedCat = categories.find(c => String(c.id) === catId);
            if (matchedCat && matchedCat.hide_on_kitchen_close === true) return true;
        }
        if (catName && categories.length > 0) {
            const matchedCat = categories.find(c => (c.name || '').trim().toLowerCase() === catName);
            if (matchedCat && matchedCat.hide_on_kitchen_close === true) return true;
        }

        return false;
    }, [isKitchenClosed, closedCategoryIdentifiers, categories]);

    // Filter categories based on kitchen cutoff
    const visibleCategories = useMemo(() => {
        if (!isKitchenClosed) return categories;
        return categories.filter(cat => {
            const idStr = String(cat.id);
            const nameStr = (cat.name || '').trim().toLowerCase();
            return !closedCategoryIdentifiers.has(idStr) && !closedCategoryIdentifiers.has(nameStr) && cat.hide_on_kitchen_close !== true;
        });
    }, [categories, isKitchenClosed, closedCategoryIdentifiers]);

    // Filter menu items based on kitchen cutoff
    const visibleMenuItems = useMemo(() => {
        if (!isKitchenClosed) return menuItems;
        return menuItems.filter(item => !isItemKitchenClosed(item));
    }, [menuItems, isKitchenClosed, isItemKitchenClosed]);

    // Recommended Menu Items (Filtered by active kitchen status)
    const recommendedMenuItems = useMemo(() => {
        return visibleMenuItems.filter(item => item.is_recommended === true);
    }, [visibleMenuItems]);

    const isItemInCategory = useCallback((item, cat) => {
        const iCatId = item.category_id ? String(item.category_id) : '';
        const iCatName = (item.category || item.category_name || '').trim().toLowerCase();
        return iCatId === String(cat.id) || iCatName === (cat.name || '').trim().toLowerCase();
    }, []);

    // Search results (the menu itself is one continuous list; categories are jump targets, not filters)
    const isSearching = search.trim().length > 0;
    // Normalized text per item, built once per menu load rather than on every keystroke
    const searchIndex = useMemo(() => visibleMenuItems.map(item => {
        const itemCat = categories.find(c => isItemInCategory(item, c));
        const name = [item.name, item.name_en, item.name_zh, item.name_lo].filter(Boolean).join(' ');
        const full = [item.name, item.name_en, item.name_zh, item.name_lo, item.description, item.description_en, item.description_zh, item.description_lo, item.category, itemCat?.name, itemCat?.name_en, itemCat?.name_zh, itemCat?.name_lo].filter(Boolean).join(' ');
        return {
            item,
            nameText: normalizeSearch(name),
            fullText: normalizeSearch(full),
            nameLoose: normalizeSearch(name, true),
            fullLoose: normalizeSearch(full, true),
        };
    }), [visibleMenuItems, categories, isItemInCategory]);

    const filteredItems = useMemo(() => {
        const match = buildSearchMatcher(search);
        if (!match) return visibleMenuItems;

        return searchIndex
            .map((entry, index) => ({ item: entry.item, index, rank: match(entry) }))
            .filter(result => result.rank >= 0)
            .sort((a, b) => a.rank - b.rank || a.index - b.index)
            .map(result => result.item);
    }, [visibleMenuItems, search, searchIndex]);

    // Category sections in menu order; items without a known category fall into "Other"
    const groupedItems = useMemo(() => {
        const groups = visibleCategories
            .map(cat => ({ key: String(cat.id), title: cat.name, cat, items: visibleMenuItems.filter(item => isItemInCategory(item, cat)) }))
            .filter(group => group.items.length > 0);
        const groupedIds = new Set(groups.flatMap(group => group.items.map(item => item.id)));
        const ungrouped = visibleMenuItems.filter(item => !groupedIds.has(item.id));
        if (ungrouped.length > 0) groups.push({ key: 'other', title: tt('otherGroup'), items: ungrouped });
        return groups;
    }, [visibleCategories, visibleMenuItems, isItemInCategory, tt]);

    // Recommended rail shows at most 6; the chip count matches what the rail shows
    const recommendedRail = useMemo(() => recommendedMenuItems.slice(0, 6), [recommendedMenuItems]);

    // Jump targets in page order: the chip row mirrors this list
    const sectionKeys = useMemo(() => [
        ...(recommendedRail.length > 0 ? ['recommended'] : []),
        ...groupedItems.map(group => group.key),
    ], [recommendedRail.length, groupedItems]);

    // Cart Operations
    const handleAddToCart = (item) => {
        if (isItemKitchenClosed(item)) {
            toast.error(tt('toastKitchenClosed', { open: settings.qr_kitchen_open_time || '11:00', close: settings.qr_kitchen_close_time || '20:45' }));
            return;
        }
        setSelectedItem(item);
    };

    const handleConfirmOptions = (configuredItem) => {
        setCart(prev => {
            const matchIndex = prev.findIndex(cartItem => {
                if (cartItem.id !== configuredItem.id) return false;
                return JSON.stringify(cartItem.selectedOptions) === JSON.stringify(configuredItem.selectedOptions);
            });

            if (matchIndex > -1) {
                return prev.map((cartItem, idx) => 
                    idx === matchIndex 
                    ? { ...cartItem, qty: cartItem.qty + configuredItem.qty }
                    : cartItem
                );
            }
            return [...prev, configuredItem];
        });
        // No toast: the row count, the cart row and its total answer the tap, and a toast covered the table header
        setSelectedItem(null);
    };

    const handleUpdateQty = (index, delta) => {
        setCart(prev => prev.map((item, idx) => {
            if (idx === index) {
                const newQty = Math.max(0, item.qty + delta);
                return { ...item, qty: newQty };
            }
            return item;
        }).filter(item => item.qty > 0));
    };

    const handleCheckout = async ({ isAutoSubmit = false } = {}) => {
        if (cart.length === 0 || submittingRef.current || submitting) return;

        // Check if table is activated in POS or verified via GPS
        const isTableSeatedInPOS = activeBooking && ['confirmed', 'seated', 'ready'].includes(activeBooking.status);
        const isGeofenceVerified = settings.qr_gps_enabled === 'false' || gpsStatus === 'verified' || isTableSeatedInPOS;

        if (!isGeofenceVerified && !isAutoSubmit) {
            setShowStaffActivationModal(true);
            return;
        }

        submittingRef.current = true;
        setSubmitting(true);

        const effectiveNumericTableId = table?.id || (tableId && /^\d+$/.test(tableId) ? parseInt(tableId) : null);
        if (!effectiveNumericTableId) {
            toast.error(tt('toastInvalidTable'));
            submittingRef.current = false;
            setSubmitting(false);
            return;
        }

        // Cart validation against kitchen closed categories
        if (isKitchenClosed) {
            const invalidItems = cart.filter(item => isItemKitchenClosed(item));
            if (invalidItems.length > 0) {
                toast.error(tt('toastItemsRemovedKitchenClosed', { items: invalidItems.map(i => i.name).join(', '), open: settings.qr_kitchen_open_time || '11:00', close: settings.qr_kitchen_close_time || '20:45' }));
                setCart(prev => prev.filter(item => !isItemKitchenClosed(item)));
                submittingRef.current = false;
                setSubmitting(false);
                return;
            }
        }

        try {
            const DEFAULT_BAR_CATS = [
                '7524bb8a-4698-45c6-aa17-d8ccc296f667',
                '912683ef-fdc3-40a3-8dd8-b09507791240',
                'b441665e-2f23-4df3-a11d-63485e1690dc',
                'a2c783fc-975b-4779-b9eb-67391eeafd1f',
                '1983955d-5787-4351-b729-51b95761f125',
                '1407d869-4eed-489e-aeeb-ba7ef19f57bd',
                '8a3dcc6b-9eff-42b2-83d5-1e02dd0a98cd'
            ];

            const itemsToInsert = cart.map(item => {
                const isCustom = Boolean(item.is_custom === true || item.is_emergency === true || String(item.id).startsWith('custom_'));
                const catId = item.category_id || '';
                let resolvedDest = 'kitchen';
                if (DEFAULT_BAR_CATS.includes(catId)) {
                    resolvedDest = 'bar';
                } else if (item.destination === 'bar' || item.destination === 'drinks') {
                    resolvedDest = 'bar';
                } else if (item.destination === 'other') {
                    resolvedDest = 'other';
                } else if (item.optionsSummary?.some(o => (typeof o === 'string' ? o : o.name || '').includes('บาร์') || o.destination === 'bar')) {
                    resolvedDest = 'bar';
                }

                return {
                    menu_item_id: isCustom ? null : item.id,
                    quantity: item.qty,
                    price_at_time: item.totalPricePerUnit,
                    destination: resolvedDest,
                    custom_name: isCustom ? (item.custom_name || item.name) : null,
                    is_custom: isCustom,
                    selected_options: (item.optionsSummary && item.optionsSummary.length > 0) 
                        ? item.optionsSummary 
                        : item.selectedOptions || {}
                };
            });

            let finalBookingId = null;
            let finalTrackingToken = null;
            let finalTotalAmount = cartSubtotal;
            let rpcSucceeded = false;

            // 1. Primary Ultra-Fast Path: Atomic PostgreSQL RPC
            try {
                const rawExistingToken = activeBooking?.tracking_token || localStorage.getItem(`table_${tableId}_token`) || localStorage.getItem(`table_${effectiveNumericTableId}_token`);
                const existingToken = safeUuid(rawExistingToken);
                const { data: rpcResult, error: rpcError } = await supabase.rpc('submit_customer_qr_order', {
                    p_table_id: effectiveNumericTableId,
                    p_items: itemsToInsert,
                    p_user_id: safeUuid(memberProfile?.id),
                    p_pax: paxCount || table?.capacity || 2,
                    p_customer_note: tableRemarkInput.trim(),
                    p_tracking_token: existingToken || null
                });

                if (!rpcError && rpcResult?.success) {
                    finalBookingId = rpcResult.booking_id;
                    finalTrackingToken = rpcResult.tracking_token;
                    finalTotalAmount = rpcResult.total_amount;
                    rpcSucceeded = true;

                    // If GPS is unverified, explicitly enforce pending status and audit remark
                    if (!isGeofenceVerified && finalBookingId) {
                        const unverifiedRemark = tableRemarkInput.trim() 
                            ? `[QR:AUTO-SUBMIT] [GPS_UNVERIFIED] [WAITING_APPROVAL] [NOTE: ${tableRemarkInput.trim()}]`
                            : `[QR:AUTO-SUBMIT] [GPS_UNVERIFIED] [WAITING_APPROVAL]`;
                        await supabase.from('bookings').update({
                            status: 'pending',
                            staff_remark: unverifiedRemark
                        }).eq('id', finalBookingId);
                    }
                } else if (rpcError && rpcError.code !== 'PGRST202') {
                    console.warn('[Checkout] RPC execution warning:', rpcError);
                }
            } catch (rpcEx) {
                console.warn('[Checkout] RPC not available, falling back to direct batch operations:', rpcEx);
            }

            // 2. Resilient Fallback: Optimized Direct Queries
            if (!rpcSucceeded) {
                const { data: latestTableSession } = await supabase
                    .from('bookings')
                    .select('*')
                    .eq('table_id', effectiveNumericTableId)
                    .in('status', ['pending', 'confirmed', 'seated', 'ready'])
                    .or(QR_SESSION_EXCLUDE_ADVANCE_RESERVATIONS)
                    .order('booking_time', { ascending: false })
                    .limit(1)
                    .maybeSingle();

                let currentBooking = (latestTableSession && isBookingActiveAndFresh(latestTableSession)) 
                    ? latestTableSession 
                    : (activeBooking && isBookingActiveAndFresh(activeBooking) ? activeBooking : null);

                let remarkStr = 'QR Walk-in Guest';
                if (tableRemarkInput.trim()) {
                    remarkStr += ` [NOTE: ${tableRemarkInput.trim()}]`;
                }

                const targetStatus = isGeofenceVerified ? 'seated' : 'pending';

                if (!currentBooking) {
                    const trackingToken = crypto.randomUUID();
                    const newBookingPayload = {
                        table_id: effectiveNumericTableId,
                        status: targetStatus,
                        booking_type: 'walk_in',
                        booking_time: new Date().toISOString(),
                        pax: paxCount || table?.capacity || 2,
                        staff_remark: !isGeofenceVerified ? `[QR:AUTO-SUBMIT] [GPS_UNVERIFIED] [WAITING_APPROVAL] ${remarkStr}` : remarkStr,
                        tracking_token: trackingToken,
                        total_amount: 0,
                        user_id: memberProfile?.id || null
                    };

                    const { data: newBooking, error: createError } = await supabase
                        .from('bookings')
                        .insert(newBookingPayload)
                        .select()
                        .single();

                    if (createError) throw createError;
                    currentBooking = newBooking;
                }

                let updatedRemark = currentBooking.staff_remark || 'QR Walk-in Guest';
                if (!isGeofenceVerified) {
                    if (!updatedRemark.includes('GPS_UNVERIFIED')) {
                        updatedRemark = `[QR:AUTO-SUBMIT] [GPS_UNVERIFIED] [WAITING_APPROVAL] ${updatedRemark}`;
                    }
                } else if (!updatedRemark.toLowerCase().includes('qr')) {
                    updatedRemark = `[QR] ${updatedRemark}`;
                }
                if (tableRemarkInput.trim() && !updatedRemark.includes(tableRemarkInput.trim())) {
                    updatedRemark += ` [NOTE: ${tableRemarkInput.trim()}]`;
                }

                const initialTotal = Number(currentBooking.total_amount || currentBooking.total_price || 0);
                const estimatedTotal = initialTotal + cartSubtotal;

                const updateData = {
                    status: targetStatus,
                    total_amount: estimatedTotal,
                    staff_remark: updatedRemark
                };
                if (memberProfile?.id && !currentBooking.user_id) {
                    updateData.user_id = memberProfile.id;
                }

                // 1. Update booking FIRST with [QR] remark so POS Postgres Realtime identifies it as QR order immediately
                const { error: bookingUpdateError } = await supabase
                    .from('bookings')
                    .update(updateData)
                    .eq('id', currentBooking.id);

                if (bookingUpdateError) throw bookingUpdateError;

                // 2. Insert order items (now guaranteed to match QR booking in DB)
                const dbItemsToInsert = itemsToInsert.map(item => ({
                    ...item,
                    booking_id: currentBooking.id
                }));

                const { error: itemsError } = await supabase
                    .from('order_items')
                    .insert(dbItemsToInsert);

                if (itemsError) throw itemsError;

                // 3. Re-calculate exact total from order_items
                const { data: allBookingItems } = await supabase
                    .from('order_items')
                    .select('price_at_time, quantity')
                    .eq('booking_id', currentBooking.id);

                const recalculatedTotal = (allBookingItems && allBookingItems.length > 0)
                    ? allBookingItems.reduce((sum, i) => sum + ((Number(i.price_at_time) || 0) * (Number(i.quantity) || 1)), 0)
                    : estimatedTotal;

                if (recalculatedTotal !== estimatedTotal) {
                    await supabase
                        .from('bookings')
                        .update({ total_amount: recalculatedTotal })
                        .eq('id', currentBooking.id);
                }

                finalBookingId = currentBooking.id;
                finalTrackingToken = currentBooking.tracking_token;
                finalTotalAmount = recalculatedTotal;
            }

            // 3. Instant Realtime WebSocket Broadcast to POS with timeout protection before navigation
            const displayTableName = table?.table_name || `โต๊ะ #${effectiveNumericTableId}`;
            try {
                await Promise.race([
                    sendPOSBroadcast('qr_order_created', {
                        booking_id: finalBookingId,
                        table_id: effectiveNumericTableId,
                        table_name: displayTableName,
                        items_count: cartCount,
                        total_amount: finalTotalAmount,
                        source: 'qr',
                        gps_verified: Boolean(isGeofenceVerified),
                        needs_approval: !isGeofenceVerified,
                        is_auto_submit: !isGeofenceVerified
                    }),
                    new Promise((resolve) => setTimeout(resolve, 4000))
                ]);
            } catch (broadcastErr) {
                console.warn('[Checkout] Broadcast delivery non-fatal warning:', broadcastErr);
            }

            // Confirm inside the cart sheet, then leave. A toast here was lost at once: the page navigates away and its Toaster unmounts.
            const sentMessage = isGeofenceVerified ? tt('toastOrderSentKitchen') : tt('toastOrderSentPos');
            if (cartOpen) {
                setOrderSent(sentMessage);
                await new Promise((resolve) => setTimeout(resolve, reduceMotion ? 700 : 1300));
            } else {
                toast.success(sentMessage);
            }
            setCart([]);
            setCartOpen(false);
            setTableRemarkInput('');
            
            // Save active tracking token to local storage
            if (finalTrackingToken && isValidUuid(finalTrackingToken)) {
                if (tableId) localStorage.setItem(`table_${tableId}_token`, finalTrackingToken);
                localStorage.setItem(`table_${effectiveNumericTableId}_token`, finalTrackingToken);
            }

            // Redirect to status page immediately with ordered flag
            navigate(`/table/${encodeURIComponent(table?.table_name || tableId)}/status?ordered=1`);

        } catch (err) {
            console.error('Checkout error:', err);
            toast.error(tt('toastOrderFailed', { error: err.message }));
        } finally {
            submittingRef.current = false;
            setSubmitting(false);
        }
    };

    // Removing the last item closes the sheet instead of leaving an empty cart with a send button
    useEffect(() => {
        if (cartOpen && cart.length === 0 && !orderSent) setCartOpen(false);
    }, [cart.length, cartOpen, orderSent]);

    const cartCount = cart.reduce((sum, item) => sum + item.qty, 0);
    const cartSubtotal = cart.reduce((sum, item) => sum + (item.totalPricePerUnit * item.qty), 0);

    // "View cart · 3 items" split around the count so only the number animates; wording stays in the string tables
    const cartLabelParts = (() => {
        const label = tt('viewCart', { n: cartCount });
        const at = label.indexOf(String(cartCount));
        return at < 0
            ? { before: label, after: '', hasNumber: false }
            : { before: label.slice(0, at), after: label.slice(at + String(cartCount).length), hasNumber: true };
    })();

    // Category chip row: track overflow so the edge arrows only show when there is more to scroll
    const chipRowRef = useRef(null);
    const chipPillRef = useRef(null);
    const langRowRef = useRef(null);
    const langPillRef = useRef(null);
    const [chipScroll, setChipScroll] = useState({ left: false, right: false });
    const chipNudgedRef = useRef(false);

    const updateChipScroll = useCallback(() => {
        const row = chipRowRef.current;
        if (!row) return;
        const left = row.scrollLeft > 4;
        const right = row.scrollLeft + row.clientWidth < row.scrollWidth - 4;
        setChipScroll(prev => (prev.left === left && prev.right === right ? prev : { left, right }));
    }, []);

    const scrollChips = (direction) => {
        const row = chipRowRef.current;
        if (!row) return;
        row.scrollBy({ left: direction * row.clientWidth * 0.7, behavior: 'smooth' });
    };

    useEffect(() => {
        updateChipScroll();
        window.addEventListener('resize', updateChipScroll);
        return () => window.removeEventListener('resize', updateChipScroll);
    }, [updateChipScroll, visibleCategories.length, loading]);

    // One-time nudge after load so customers see the row moves sideways (skipped for reduced motion).
    // It waits for any dialog to close: played behind the guest-count dialog it was a blurred twitch, and the hint was lost.
    const dialogOpen = showPaxModal || showMemberModal || showStaffActivationModal;
    useEffect(() => {
        const row = chipRowRef.current;
        if (loading || dialogOpen || chipNudgedRef.current || !row || row.scrollWidth <= row.clientWidth) return;
        if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
        // Marked as done only once it starts, so a dialog that opens during the wait postpones it instead of cancelling it for good.
        // The way back is not cancellable: a started nudge always returns the row to the start.
        const toTimer = setTimeout(() => {
            chipNudgedRef.current = true;
            row.scrollTo({ left: 56, behavior: 'smooth' });
            setTimeout(() => { if (row.isConnected) row.scrollTo({ left: 0, behavior: 'smooth' }); }, 600);
        }, 700);
        return () => clearTimeout(toTimer);
    }, [loading, dialogOpen, visibleCategories.length]);

    // ── Category jump + scroll-spy ──
    // The sticky search/chip bar sits under the sticky header; sections land just below its stuck bottom edge.
    const menuNavRef = useRef(null);
    const jumpLockRef = useRef(null);
    const [pendingJump, setPendingJump] = useState(null);
    const [stuckNavBottom, setStuckNavBottom] = useState(0);

    const getStuckNavBottom = useCallback(() => {
        const nav = menuNavRef.current;
        if (!nav) return 0;
        return (parseFloat(window.getComputedStyle(nav).top) || 0) + nav.offsetHeight;
    }, []);

    useEffect(() => {
        const measure = () => setStuckNavBottom(getStuckNavBottom());
        measure();
        window.addEventListener('resize', measure);
        return () => window.removeEventListener('resize', measure);
    }, [getStuckNavBottom, loading, isKitchenClosed]);

    const updateActiveSection = useCallback(() => {
        if (jumpLockRef.current) return;
        const line = getStuckNavBottom() + 16;
        let current = null;
        for (const key of sectionKeys) {
            const el = document.getElementById(`menu-sec-${key}`);
            if (!el) continue;
            if (current === null || el.getBoundingClientRect().top <= line) current = key;
            else break;
        }
        setActiveSection(prev => (prev === current ? prev : current));
    }, [sectionKeys, getStuckNavBottom]);

    useEffect(() => {
        let frame = 0;
        const onScroll = () => {
            if (frame) return;
            frame = requestAnimationFrame(() => { frame = 0; updateActiveSection(); });
        };
        updateActiveSection();
        window.addEventListener('scroll', onScroll, { passive: true });
        return () => {
            window.removeEventListener('scroll', onScroll);
            if (frame) cancelAnimationFrame(frame);
        };
    }, [updateActiveSection, loading, isSearching]);

    const jumpToSection = useCallback((key) => {
        const el = document.getElementById(`menu-sec-${key}`);
        if (!el) return;
        // First section returns to the page top so the member strip and banners come back into view
        const top = key === sectionKeys[0]
            ? 0
            : Math.max(0, el.getBoundingClientRect().top + window.scrollY - getStuckNavBottom() - 12);
        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

        // Hold the tapped chip active while the page glides past other sections
        setActiveSection(key);
        clearTimeout(jumpLockRef.current);
        const release = () => {
            clearTimeout(jumpLockRef.current);
            jumpLockRef.current = null;
            updateActiveSection();
        };
        jumpLockRef.current = setTimeout(release, 1200);
        window.addEventListener('scrollend', release, { once: true });
        window.scrollTo({ top, behavior: reduceMotion ? 'auto' : 'smooth' });
    }, [sectionKeys, getStuckNavBottom, updateActiveSection]);

    useEffect(() => () => clearTimeout(jumpLockRef.current), []);

    const handleChipTap = (key) => {
        if (isSearching) {
            setSearch('');
            setPendingJump(key);
            return;
        }
        jumpToSection(key);
    };

    // A chip tapped during search clears the search first, then jumps once the sections are back
    useEffect(() => {
        if (!pendingJump || isSearching) return;
        const frame = requestAnimationFrame(() => { jumpToSection(pendingJump); setPendingJump(null); });
        return () => cancelAnimationFrame(frame);
    }, [pendingJump, isSearching, jumpToSection]);

    // Keep the active chip visible in the chip row (scrolls the row only, never the page)
    useEffect(() => {
        const row = chipRowRef.current;
        const chip = activeSection ? row?.querySelector(`[data-cat="${activeSection}"]`) : null;
        if (!row || !chip) return;
        const edge = 48; // width of the arrow cells
        const chipLeft = chip.offsetLeft;
        const chipRight = chipLeft + chip.offsetWidth;
        if (chipLeft < row.scrollLeft + edge || chipRight > row.scrollLeft + row.clientWidth - edge) {
            // Instant while a chip jump is gliding the page: Chrome cancels a smooth page scroll when another element starts one
            row.scrollTo({ left: Math.max(0, chipLeft - edge - 8), behavior: jumpLockRef.current ? 'auto' : 'smooth' });
        }
    }, [activeSection]);

    // Chip and language fills slide to the active option (hooks: must stay above the early returns; the chip faces are transparent; the pill is the fill)
    const activeChipKey = isSearching ? null : activeSection;
    useSlidingPill(chipRowRef, chipPillRef, !loading, [loading, activeChipKey, lang, groupedItems.length, recommendedRail.length]);
    useSlidingPill(langRowRef, langPillRef, !loading, [loading, lang]);

    if (loading) {
        const isNumeric = /^\d+$/.test((tableId || '').trim());
        const cachedName = localStorage.getItem('active_customer_table_name');
        const displayLoadingName = table?.table_name || (!isNumeric ? tableId : (cachedName && localStorage.getItem('active_customer_table_id') === tableId ? cachedName : null));

        return (
            // Skeleton in the shape of the page that follows (header, search, chips, menu rows), so the menu
            // resolves in place instead of replacing a spinner. Loading here takes seconds, so the pulse loops.
            <div className="min-h-screen bg-[var(--color-paper)] text-[var(--color-ink)] flex flex-col font-[var(--font-body)]" aria-busy="true">
                <header className="border-b border-[var(--color-rule)]">
                    <div className="max-w-2xl mx-auto flex items-stretch divide-x divide-[var(--color-rule)]">
                        <div className="shrink-0 px-3 py-1.5 flex items-center">
                            <img src="/logo-inbaan-wordmark-plum-96.png" alt="ในบ้าน In the haus" width="175" height="96" className="h-10 w-auto" decoding="async" />
                        </div>
                        <p role="status" className="flex-1 min-w-0 px-3 flex items-center text-base font-semibold text-[var(--color-ink)] leading-normal">
                            {displayLoadingName ? tt('connectingTable', { table: displayLoadingName }) : tt('connectingTableGeneric')}
                        </p>
                    </div>
                </header>
                <div className="order-skel max-w-2xl mx-auto w-full p-3" aria-hidden="true">
                    <div className="h-10 rounded-sm bg-[var(--color-paper-2)] border border-[var(--color-rule)]" />
                    <div className="mt-2.5 flex gap-1.5">
                        <span className="h-8 w-28 rounded-sm bg-[var(--color-paper-2)]" />
                        <span className="h-8 w-32 rounded-sm bg-[var(--color-paper-2)]" />
                        <span className="h-8 w-24 rounded-sm bg-[var(--color-paper-2)]" />
                    </div>
                    <div className="mt-6 h-5 w-36 rounded-sm bg-[var(--color-paper-2)]" />
                    {[0, 1, 2, 3, 4, 5].map(i => (
                        <div key={i} className="py-3 flex items-start gap-3 border-b border-[var(--color-rule)]">
                            <span className="w-16 h-16 shrink-0 rounded-sm bg-[var(--color-paper-2)]" />
                            <span className="flex-1 space-y-2 pt-1">
                                <span className="block h-4 w-2/5 rounded-sm bg-[var(--color-paper-2)]" />
                                <span className="block h-3 w-4/5 rounded-sm bg-[var(--color-paper-2)]" />
                                <span className="block h-4 w-12 rounded-sm bg-[var(--color-paper-2)]" />
                            </span>
                            <span className="self-center w-8 h-8 shrink-0 rounded-sm bg-[var(--color-paper-2)]" />
                        </div>
                    ))}
                </div>
            </div>
        );
    }

    // If QR ordering is globally disabled by restaurant
    if (settings.qr_ordering_enabled === 'false') {
        return (
            <div className="min-h-screen bg-[var(--color-paper)] text-[var(--color-ink)] flex flex-col items-center justify-center font-[var(--font-body)] p-6 text-center">
                <div className="w-16 h-16 bg-[var(--color-accent)]/10 border border-[var(--color-accent)]/20 rounded-full flex items-center justify-center text-[var(--color-accent)] mb-4">
                    <AlertTriangle size={30} />
                </div>
                <h3 className="font-display text-2xl leading-normal mb-2 text-[var(--color-accent)]">{tt('orderingClosedTitle')}</h3>
                <p className="text-[var(--color-muted)] text-base max-w-sm leading-relaxed mb-6">
                    {tt('orderingClosedBody')}
                </p>
                <button 
                    onClick={() => window.location.reload()} 
                    className="min-h-12 bg-[var(--color-paper)] border border-[var(--color-ink)] hover:bg-[var(--color-paper-2)] px-6 rounded-sm text-base font-semibold active:scale-95 transition-transform text-[var(--color-ink)] flex items-center gap-2 cursor-pointer"
                >
                    <RefreshCw size={12} />
                    <span>{tt('reloadPage')}</span>
                </button>
            </div>
        );
    }

    const optionLabels = {
        specialNote: tt('optSpecialNote'),
        optional: tt('optOptional'),
        notePlaceholder: tt('optNotePlaceholder'),
        quantity: tt('optQuantity'),
        addToOrder: tt('optAddToOrder'),
        required: tt('optRequired'),
        pickOne: tt('optPickOne'),
        pickMax: tt('optPickMax'),
        soldOut: tt('optSoldOut'),
        toastMax: tt('optToastMax'),
        toastRequired: tt('optToastRequired'),
        toastError: tt('optToastError'),
    };

    // Thai view shows the Thai description; translated views show only a translated one (no Thai fallback)
    const cardDescription = (item) => (lang === 'th' ? item.description : (item[`description_${lang}`] || item.description_en || ''));

    const renderMenuCard = (item, keyPrefix = '') => {
        const inCartCount = cart.filter(c => c.id === item.id).reduce((sum, c) => sum + c.qty, 0);
        const hasOptions = item.menu_item_options && item.menu_item_options.length > 0;

        return (
            <motion.div
                key={`${keyPrefix}${item.id}`}
                whileTap={{ scale: 0.98 }}
                onClick={() => handleAddToCart(item)}
                className="min-w-0 bg-[var(--color-paper)] rounded-sm border border-[var(--color-rule)] p-2.5 flex flex-col justify-between text-left group cursor-pointer hover:border-[var(--color-ink)] transition-all relative"
            >
                <div>
                    {/* Image Frame */}
                    <div className="aspect-[4/3] rounded-sm bg-[var(--color-paper-2)] overflow-hidden relative border border-[var(--color-rule)] mb-2">
                        {item.image_url ? (
                            <img src={item.image_url} alt={loc(item)} className="w-full h-full object-cover" loading="lazy" />
                        ) : (
                            <div className="w-full h-full flex items-center justify-center text-[var(--color-neutral)] font-bold text-lg uppercase font-mono">
                                {item.name.charAt(0)}
                            </div>
                        )}

                        {/* Badges */}
                        {item.is_recommended && (
                            <div className="absolute top-1.5 left-1.5 bg-[var(--color-accent)] text-[var(--color-paper)] text-xs font-mono font-medium leading-normal px-1.5 rounded-sm uppercase tracking-wider">
                                {tt('signatureBadge')}
                            </div>
                        )}

                        {/* Always mounted so the count can fade in and out */}
                        <div className="absolute top-1.5 right-1.5">
                            <span className="t-icon-swap" data-state={inCartCount > 0 ? 'b' : 'a'} aria-hidden={inCartCount > 0 ? undefined : true}>
                                <span className="t-icon bg-[var(--color-ink)] text-[var(--color-paper)] text-sm font-mono font-medium w-7 h-7 rounded-full flex items-center justify-center" data-icon="b">
                                    {inCartCount > 0 ? inCartCount : ''}
                                </span>
                            </span>
                        </div>
                    </div>

                    {/* Item Title & Desc: 2 lines each. Line-height 1.5+ keeps stacked Thai marks of the clamped (hidden) line from showing */}
                    <h4 className="font-semibold text-base text-[var(--color-ink)] line-clamp-2 leading-normal">
                        {loc(item)}
                    </h4>
                    {/* Translated view keeps the Thai name so guests can point it out to staff */}
                    {lang !== 'th' && loc(item) !== item.name && (
                        <p className="text-sm text-[var(--color-neutral)] truncate leading-normal mt-0.5">{item.name}</p>
                    )}
                    {cardDescription(item) && (
                        <p className="text-base text-[var(--color-muted)] line-clamp-2 mt-1 leading-relaxed">
                            {cardDescription(item)}
                        </p>
                    )}
                </div>

                {/* Bottom Price & Action */}
                <div className="pt-2 mt-2 border-t border-[var(--color-rule)]/60 flex items-center justify-between gap-1">
                    <span className="text-[var(--color-ink)] font-mono font-medium text-base">
                        ฿{Number(item.price).toLocaleString()}
                    </span>
                    <div className="flex items-center gap-1.5">
                        {hasOptions && (
                            <span className="text-sm leading-normal text-[var(--color-neutral)] whitespace-nowrap">
                                {tt('hasOptions')}
                            </span>
                        )}
                        <div className="w-9 h-9 rounded-sm bg-[var(--color-paper-2)] border border-[var(--color-rule)] text-[var(--color-ink)] group-hover:bg-[var(--color-ink)] group-hover:text-[var(--color-paper)] flex items-center justify-center transition-colors">
                            <Plus size={16} />
                        </div>
                    </div>
                </div>
            </motion.div>
        );
    };

    // Compact row for the main list: thumbnail, name, one line of description, price. ~6-7 rows per phone screen.
    const renderMenuRow = (item) => {
        const inCartCount = cart.filter(c => c.id === item.id).reduce((sum, c) => sum + c.qty, 0);
        const hasOptions = item.menu_item_options && item.menu_item_options.length > 0;

        return (
            <motion.button
                type="button"
                key={item.id}
                whileTap={{ scale: 0.99 }}
                onClick={() => handleAddToCart(item)}
                className="w-full py-3 flex items-start gap-3 text-left border-b border-[var(--color-rule)] cursor-pointer group"
            >
                <div className="w-20 h-20 shrink-0 rounded-sm bg-[var(--color-paper-2)] border border-[var(--color-rule)] overflow-hidden relative">
                    {item.image_url ? (
                        <img src={item.image_url} alt={loc(item)} className="w-full h-full object-cover" loading="lazy" />
                    ) : (
                        <div className="w-full h-full flex items-center justify-center text-[var(--color-neutral)] font-bold text-base uppercase font-mono">
                            {item.name.charAt(0)}
                        </div>
                    )}
                </div>

                {/* Line-height 1.5+ keeps stacked Thai marks of clamped lines from clipping or bleeding */}
                <div className="flex-1 min-w-0">
                    <h4 className="font-semibold text-base text-[var(--color-ink)] line-clamp-2 leading-normal">
                        {loc(item)}
                    </h4>
                    {lang !== 'th' && loc(item) !== item.name && (
                        <p className="text-sm text-[var(--color-neutral)] truncate leading-normal">{item.name}</p>
                    )}
                    {cardDescription(item) && (
                        <p className="text-base text-[var(--color-muted)] line-clamp-1 leading-relaxed mt-0.5">
                            {cardDescription(item)}
                        </p>
                    )}
                    <div className="mt-1 flex items-baseline gap-2">
                        <span className="text-[var(--color-ink)] font-mono font-medium text-base">
                            ฿{Number(item.price).toLocaleString()}
                        </span>
                        {hasOptions && (
                            <span className="text-sm leading-normal text-[var(--color-neutral)] whitespace-nowrap">{tt('hasOptions')}</span>
                        )}
                    </div>
                </div>

                <div className="self-center shrink-0">
                    {/* Icon swap: both faces stay mounted in one cell; + cross-fades into the count */}
                    <span className="t-icon-swap" data-state={inCartCount > 0 ? 'b' : 'a'}>
                        <span className="t-icon w-9 h-9 rounded-sm bg-[var(--color-paper-2)] border border-[var(--color-rule)] text-[var(--color-ink)] group-hover:bg-[var(--color-ink)] group-hover:text-[var(--color-paper)] flex items-center justify-center" data-icon="a" aria-hidden={inCartCount > 0 ? true : undefined}>
                            <Plus size={16} />
                        </span>
                        <span className="t-icon w-9 h-9 rounded-sm bg-[var(--color-ink)] text-[var(--color-paper)] font-mono font-medium text-base flex items-center justify-center" data-icon="b" aria-hidden={inCartCount > 0 ? undefined : true}>
                            {inCartCount > 0 ? inCartCount : ''}
                        </span>
                    </span>
                </div>
            </motion.button>
        );
    };

    const chipClass = (key, accent = false) => {
        const active = activeSection === key && !isSearching;
        if (accent) {
            return active
                ? 'border-[var(--color-accent)] text-[var(--color-paper)]'
                : 'border-[var(--color-accent)]/40 text-[var(--color-accent)] hover:border-[var(--color-accent)]';
        }
        return active
            ? 'border-[var(--color-ink)] text-[var(--color-paper)]'
            : 'border-[var(--color-rule)] text-[var(--color-muted)] hover:text-[var(--color-ink)]';
    };

    const tableStatusKey = (gpsStatus === 'verified' || settings.qr_gps_enabled === 'false' || (activeBooking && ['confirmed', 'seated', 'ready'].includes(activeBooking.status)))
        ? (activeBooking ? 'open' : 'ready')
        : (gpsChecking ? 'locating' : 'waiting');

    return (
        // reducedMotion="user": with the OS setting on, sheets and dialogs fade only; no slide or scale
        <MotionConfig reducedMotion="user">
        <div className="min-h-screen w-full bg-[var(--color-paper)] text-[var(--color-ink)] font-[var(--font-body)] flex flex-col pb-44 select-none">
            {/* Top Header cells: logo | table + party size (one tap target) and session status | member card */}
            <header className="sticky top-0 bg-[var(--color-paper)] border-b border-[var(--color-rule)] z-40">
                <div className="max-w-2xl mx-auto h-16 flex items-stretch divide-x divide-[var(--color-rule)]">
                    {/* ในบ้าน wordmark only (no tagline at this size); plum on cream, full mark, never cropped */}
                    <div className="shrink-0 px-3 flex items-center">
                        <img
                            src="/logo-inbaan-wordmark-plum-96.png"
                            alt="ในบ้าน In the haus"
                            width="175"
                            height="96"
                            className="h-10 w-auto"
                            decoding="async"
                        />
                    </div>
                    <div className="flex-1 min-w-0 pl-3 pr-2 py-1.5 flex items-center justify-between gap-2">
                        <button
                            type="button"
                            onClick={() => setShowPaxModal(true)}
                            className="min-w-0 min-h-12 text-left flex flex-col justify-center cursor-pointer group"
                            aria-label={tt('paxEditLabel', { n: paxCount })}
                        >
                            <h1 className="font-display text-xl text-[var(--color-ink)] leading-normal whitespace-nowrap">
                                {tt('tableName', { table: table?.table_name })}
                            </h1>
                            <span className="text-sm leading-normal text-[var(--color-muted)] group-hover:text-[var(--color-ink)] underline underline-offset-2 whitespace-nowrap">
                                {tt('paxCount', { n: paxCount })}
                            </span>
                        </button>
                        {/* Text states swap: the old status leaves upward, the new one rises in, 150ms each, opacity and transform only */}
                        <AnimatePresence mode="wait" initial={false}>
                        <motion.div
                            key={tableStatusKey}
                            initial={{ opacity: 0, y: 4 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -4 }}
                            transition={{ duration: 0.15, ease: 'easeInOut' }}
                            className="shrink-0"
                        >
                        {gpsStatus === 'verified' || settings.qr_gps_enabled === 'false' || (activeBooking && ['confirmed', 'seated', 'ready'].includes(activeBooking.status)) ? (
                            <div className="flex items-center gap-1 text-[var(--color-accent)] text-sm leading-normal font-semibold whitespace-nowrap">
                                <ShieldCheck size={14} />
                                <span>{activeBooking ? tt('statusTableOpen') : tt('statusReady')}</span>
                            </div>
                        ) : gpsChecking ? (
                            <div className="flex items-center gap-1 text-[var(--color-neutral)] text-sm leading-normal font-semibold whitespace-nowrap">
                                <MapPin size={14} />
                                <span>{tt('statusLocating')}</span>
                            </div>
                        ) : (
                            <button
                                type="button"
                                onClick={() => setShowStaffActivationModal(true)}
                                className="relative flex items-center gap-1 text-[var(--color-paper)] text-sm leading-normal font-semibold whitespace-nowrap px-2.5 py-1.5 rounded-sm bg-[var(--color-accent)] hover:bg-[var(--color-plum-2)] cursor-pointer before:absolute before:-inset-y-2 before:inset-x-0 before:content-['']"
                                title={tt('statusWaitingStaffHint')}
                            >
                                <AlertTriangle size={13} />
                                <span>{tt('statusWaitingStaff')}</span>
                            </button>
                        )}
                        </motion.div>
                        </AnimatePresence>
                    </div>

                    <div className="flex items-center">
                        <Link
                            to="/member-card"
                            className="w-12 self-stretch text-[var(--color-neutral)] hover:text-[var(--color-ink)] active:bg-[var(--color-paper-2)] flex items-center justify-center transition-colors"
                            title={tt('memberCard')}
                            aria-label={tt('memberCard')}
                        >
                            <Crown size={18} />
                        </Link>
                    </div>
                </div>
            </header>

            {/* Language cells: a row of their own under the header (it scrolls away with the page),
                so four languages never squeeze the table name on a narrow phone */}
            <div ref={langRowRef} className="relative max-w-2xl mx-auto w-full grid grid-cols-4 divide-x divide-[var(--color-rule)] border-b border-[var(--color-rule)]" role="group" aria-label={tt('languageSwitch')}>
                {TABLE_LANGUAGES.map(option => (
                    <button
                        key={option.code}
                        type="button"
                        lang={option.code}
                        onClick={() => setLanguage(option.code)}
                        aria-pressed={lang === option.code}
                        data-pill-active={lang === option.code ? 'true' : undefined}
                        className={`relative z-[1] min-h-12 text-base font-semibold leading-normal transition-colors cursor-pointer ${
                            lang === option.code
                                ? 'text-[var(--color-paper)]'
                                : 'text-[var(--color-neutral)] hover:text-[var(--color-ink)] hover:bg-[var(--color-paper-2)]'
                        }`}
                    >
                        {option.label}
                    </button>
                ))}
                {/* Last child, so divide-x puts no rule on the first cell; its own divide border is switched off inline */}
                <span ref={langPillRef} aria-hidden="true" className="order-pill bg-[var(--color-ink)]" style={{ borderWidth: 0 }} />
            </div>

            {/* GPS Unverified Notice */}
            {settings.qr_gps_enabled === 'true' && gpsStatus === 'failed' && !(activeBooking && ['confirmed', 'seated', 'ready'].includes(activeBooking.status)) && (
                <div className="max-w-2xl mx-auto w-full bg-[var(--color-paper-2)] border-b border-[var(--color-rule)] pl-4 pr-3 flex items-center justify-between gap-3">
                    <span className="text-base leading-normal text-[var(--color-muted)]">
                        {tt('gpsNotice')}
                    </span>
                    <button
                        type="button"
                        onClick={() => setShowStaffActivationModal(true)}
                        className="min-h-12 px-1 text-base font-semibold text-[var(--color-accent)] underline underline-offset-2 cursor-pointer shrink-0"
                    >
                        {tt('viewStatus')}
                    </button>
                </div>
            )}

            <div className="max-w-2xl mx-auto w-full flex flex-col">
                {/* Member Strip: one line, sign-in action on the right */}
                <div className="px-4 py-2 bg-[var(--color-paper-2)] border-b border-[var(--color-rule)] flex items-center justify-between gap-3">
                    {memberProfile ? (
                        <div className="min-w-0 text-base leading-normal">
                            <div className="font-bold text-[var(--color-ink)] truncate">
                                {tt('memberGreeting', { name: memberProfile.display_name || memberProfile.nickname || tt('memberFallbackName') })}
                                <span className="ml-1.5 font-normal text-[var(--color-neutral)]">
                                    {tierDetails.current_tier || 'Haus Common'} {tierDetails.multiplier || '1.0'}x
                                </span>
                            </div>
                            <div className="text-[var(--color-muted)] truncate">
                                <span className="font-mono">{parseFloat(memberProfile.xhaus_balance || 0).toFixed(0)}</span> xhaus · {tt('memberStamps')} <span className="font-mono">{memberProfile.drink_stamp_count || 0}/10</span>
                                {(memberProfile.free_drink_quota || 0) > 0 && (
                                    <span className="ml-1.5 font-semibold text-[var(--color-accent)]">{tt('memberFreeDrinks', { n: memberProfile.free_drink_quota })}</span>
                                )}
                            </div>
                        </div>
                    ) : (
                        <p className="min-w-0 text-base leading-normal text-[var(--color-muted)]">
                            <span className="font-bold text-[var(--color-ink)]">{tt('memberPitchLabel')}</span> {tt('memberPitch')}
                        </p>
                    )}

                    <div className="flex items-center gap-1.5 shrink-0">
                        {memberProfile && (
                            <Link
                                to="/member-card"
                                className="min-h-12 inline-flex items-center bg-[var(--color-paper)] hover:bg-[var(--color-paper-2)] border border-[var(--color-ink)] text-[var(--color-ink)] px-3 rounded-sm text-base font-semibold cursor-pointer active:scale-95"
                                title={tt('memberCardOpen')}
                            >
                                {tt('memberCardShort')}
                            </Link>
                        )}
                        <button
                            onClick={() => setShowMemberModal(true)}
                            className="min-h-12 bg-[var(--color-paper)] hover:bg-[var(--color-paper-2)] border border-[var(--color-ink)] text-[var(--color-ink)] px-3 rounded-sm text-base font-semibold cursor-pointer active:scale-95 whitespace-nowrap"
                        >
                            {memberProfile ? tt('memberSwitch') : tt('memberSignIn')}
                        </button>
                    </div>
                </div>

                {/* Kitchen Cutoff High-Contrast Rams Notice Banner */}
                {isKitchenClosed && (
                    <div className="p-3 bg-[var(--color-paper)] border-b border-[var(--color-rule)]">
                        <div className="p-3 bg-[var(--color-plum)] text-[var(--color-cream)] rounded-sm flex items-center justify-between gap-3">
                            <div className="flex items-center gap-3 min-w-0">
                                <div className="w-10 h-10 rounded-sm bg-[var(--color-plum-2)] text-[var(--color-cream)] flex items-center justify-center font-mono font-medium text-sm shrink-0">
                                    OFF
                                </div>
                                <div className="min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <span className="font-semibold text-base leading-normal text-[var(--color-cream)]">
                                            {tt('kitchenClosedTitle', { open: settings.qr_kitchen_open_time || '11:00', close: settings.qr_kitchen_close_time || '20:45' })}
                                        </span>
                                        <span className="bg-[var(--color-plum-2)] text-[var(--color-cream)] text-sm leading-normal font-semibold px-1.5 rounded-sm">
                                            {tt('kitchenClosedTag')}
                                        </span>
                                    </div>
                                    <span className="text-sm leading-normal text-[oklch(79.98%_0.0348_349.28)] mt-0.5 block">
                                        {tt('kitchenClosedBody')}
                                    </span>
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* Menu Search & Category Navigation */}
                <div ref={menuNavRef} className="px-3 pt-3 pb-2.5 sticky top-16 bg-[var(--color-paper)] z-30 space-y-2.5 border-b border-[var(--color-rule)]">
                    <div className="relative">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-neutral)]" size={16} />
                        <input 
                            type="search" 
                            placeholder={tt('searchPlaceholder')} 
                            className="w-full min-h-12 bg-[var(--color-paper-2)] border border-[var(--color-rule)] rounded-sm pl-9 pr-12 text-[var(--color-ink)] placeholder-[var(--color-neutral)] focus:outline-none focus:border-[var(--color-ink)] text-base transition-colors"
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                        />
                        {search && (
                            <button onClick={() => setSearch('')} className="absolute right-0 top-1/2 -translate-y-1/2 w-12 h-12 flex items-center justify-center text-[var(--color-neutral)]" aria-label={tt('clearSearch')}>
                                <X size={16} />
                            </button>
                        )}
                    </div>

                    <div className="relative">
                    <div
                        ref={chipRowRef}
                        onScroll={updateChipScroll}
                        className="relative flex gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                    >
                        <span
                            ref={chipPillRef}
                            aria-hidden="true"
                            className={`order-pill rounded-sm ${activeChipKey === 'recommended' ? 'bg-[var(--color-accent)]' : 'bg-[var(--color-ink)]'}`}
                        />
                        {/* Chips jump to their section; the active one follows the scroll position */}
                        {recommendedRail.length > 0 && (
                            <button
                                type="button"
                                data-cat="recommended"
                                onClick={() => handleChipTap('recommended')}
                                aria-current={activeSection === 'recommended' && !isSearching ? 'true' : undefined}
                                data-pill-active={activeChipKey === 'recommended' ? 'true' : undefined}
                                className={`relative z-[1] min-h-12 px-3.5 rounded-sm text-base leading-normal font-semibold transition-colors border whitespace-nowrap shrink-0 cursor-pointer ${chipClass('recommended', true)}`}
                            >
                                {tt('chipRecommended', { n: recommendedRail.length })}
                            </button>
                        )}

                        {groupedItems.map(group => (
                            <button
                                type="button"
                                key={group.key}
                                data-cat={group.key}
                                onClick={() => handleChipTap(group.key)}
                                aria-current={activeSection === group.key && !isSearching ? 'true' : undefined}
                                data-pill-active={activeChipKey === group.key ? 'true' : undefined}
                                className={`relative z-[1] min-h-12 px-3.5 rounded-sm text-base leading-normal font-semibold transition-colors border whitespace-nowrap shrink-0 cursor-pointer ${chipClass(group.key)}`}
                            >
                                {group.cat ? loc(group.cat) : group.title} ({group.items.length})
                            </button>
                        ))}
                        {/* End spacer so the last chip clears the arrow cell */}
                        <span className="shrink-0 w-11" aria-hidden="true" />
                    </div>

                    {/* Scroll cues: solid edge cells, shown only when more chips sit that way */}
                    {chipScroll.left && (
                        <button
                            type="button"
                            onClick={() => scrollChips(-1)}
                            className="absolute z-[2] left-0 inset-y-0 w-12 flex items-center justify-center bg-[var(--color-paper)] border-r border-[var(--color-rule)] text-[var(--color-ink)] cursor-pointer active:bg-[var(--color-paper-2)]"
                            aria-label={tt('chipsPrev')}
                        >
                            <span className="w-8 h-8 rounded-sm bg-[var(--color-ink)] text-[var(--color-paper)] flex items-center justify-center"><ChevronLeft size={16} /></span>
                        </button>
                    )}
                    {chipScroll.right && (
                        <button
                            type="button"
                            onClick={() => scrollChips(1)}
                            className="absolute z-[2] right-0 inset-y-0 w-12 flex items-center justify-center bg-[var(--color-paper)] border-l border-[var(--color-rule)] text-[var(--color-ink)] cursor-pointer active:bg-[var(--color-paper-2)]"
                            aria-label={tt('chipsNext')}
                        >
                            <span className="w-8 h-8 rounded-sm bg-[var(--color-ink)] text-[var(--color-paper)] flex items-center justify-center"><ChevronRight size={16} /></span>
                        </button>
                    )}
                    </div>
                </div>

                {/* Menu Grid Listing */}
                <main className="order-reveal flex-1 p-3">
                    {isSearching ? (
                        <section>
                            <h3 className="font-display text-xl text-[var(--color-ink)] leading-normal">
                                {tt('searchResults', { q: search.trim() })}
                                <span className="ml-1.5 font-mono text-sm text-[var(--color-neutral)]">{filteredItems.length}</span>
                            </h3>
                            <div>{filteredItems.map(item => renderMenuRow(item))}</div>
                        </section>
                    ) : (
                        <div className="space-y-8">
                            {/* Recommended rail: the only place with large photo cards; scrolls sideways to keep it one row tall */}
                            {recommendedRail.length > 0 && (
                                <section id="menu-sec-recommended" aria-labelledby="cat-recommended">
                                    <h3 id="cat-recommended" className="mb-3 font-display text-xl text-[var(--color-ink)] leading-normal">
                                        {tt('recommendedTitle')}
                                        <span className="ml-1.5 font-mono text-sm text-[var(--color-neutral)]">{recommendedRail.length}</span>
                                    </h3>
                                    <div className="-mx-3 px-3 flex gap-2 overflow-x-auto snap-x snap-mandatory scroll-px-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                                        {recommendedRail.map(item => (
                                            // grid-cols-1 = minmax(0,1fr): the card cannot grow past the slot when a
                                            // nowrap/truncated line (the Thai subtitle in EN view) is longer than the card
                                            <div key={`rec-${item.id}`} className="w-44 sm:w-52 shrink-0 snap-start grid grid-cols-1">
                                                {renderMenuCard(item, 'rec-')}
                                            </div>
                                        ))}
                                    </div>
                                </section>
                            )}

                            {groupedItems.map((group, index) => (
                                <section
                                    key={group.key}
                                    id={`menu-sec-${group.key}`}
                                    aria-labelledby={`cat-${group.key}`}
                                    // The last section is tall enough to reach the top, so its chip can always become active
                                    style={index === groupedItems.length - 1 && stuckNavBottom > 0
                                        ? { minHeight: `calc(100dvh - ${stuckNavBottom + 160}px)` }
                                        : undefined}
                                >
                                    <h3 id={`cat-${group.key}`} className="font-display text-xl text-[var(--color-ink)] leading-normal">
                                        {group.cat ? loc(group.cat) : group.title}
                                        <span className="ml-1.5 font-mono text-sm text-[var(--color-neutral)]">{group.items.length}</span>
                                    </h3>
                                    <div>{group.items.map(item => renderMenuRow(item))}</div>
                                </section>
                            ))}
                        </div>
                    )}

                    {filteredItems.length === 0 && isSearching && (
                        <div className="py-12 text-center space-y-2">
                            <p className="text-base font-bold text-[var(--color-ink)] leading-normal">{tt('searchEmpty', { q: search.trim() })}</p>
                            <p className="text-base text-[var(--color-muted)] leading-relaxed">{tt('searchEmptyHint')}</p>
                            {isKitchenClosed && (
                                <p className="text-base text-[var(--color-accent)] leading-relaxed">
                                    {tt('kitchenClosedEmpty', { open: settings.qr_kitchen_open_time || '11:00', close: settings.qr_kitchen_close_time || '20:45' })}
                                </p>
                            )}
                            <button
                                type="button"
                                onClick={() => setSearch('')}
                                className="mt-2 min-h-12 px-4 rounded-sm border border-[var(--color-ink)] text-base font-semibold text-[var(--color-ink)] hover:bg-[var(--color-paper-2)] cursor-pointer"
                            >
                                {tt('clearSearch')}
                            </button>
                        </div>
                    )}

                    {filteredItems.length === 0 && !isSearching && (
                        <div className="py-16 text-center text-[var(--color-muted)] text-base leading-relaxed space-y-2">
                            <p>{tt('emptyCategory')}</p>
                            {isKitchenClosed && (
                                <p className="text-base text-[var(--color-accent)]">
                                    {tt('kitchenClosedEmpty', { open: settings.qr_kitchen_open_time || '11:00', close: settings.qr_kitchen_close_time || '20:45' })}
                                </p>
                            )}
                        </div>
                    )}
                </main>
            </div>

            {/* Option Customizer Modal */}
            <AnimatePresence>
                {selectedItem && (
                    <OptionSelectionModal 
                        item={selectedItem} 
                        onClose={() => setSelectedItem(null)} 
                        onConfirm={handleConfirmOptions} 
                        labels={optionLabels}
                        localize={loc}
                        sheetMotion={{ open: SHEET_OPEN, close: SHEET_CLOSE }}
                    />
                )}
            </AnimatePresence>

            {/* Bottom Actions: staff + ordered items; cart row only when the cart has items */}
            <div translate="no" className="fixed bottom-0 left-0 right-0 p-3 bg-[var(--color-paper)] border-t border-[var(--color-rule)] z-40 safe-area-bottom">
                <div className="max-w-2xl mx-auto flex flex-col">
                    {/* Cart row fades and rises in (opacity and transform only; no height tween, AGENTS 5).
                        It is also the live region that replaces the old "added to cart" toast. */}
                    <AnimatePresence initial={false}>
                        {cart.length > 0 && (
                            <motion.div
                                key="cart-row"
                                initial={reduceMotion ? false : { y: 8, opacity: 0 }}
                                animate={{ y: 0, opacity: 1 }}
                                exit={{ opacity: 0 }}
                                transition={{ duration: reduceMotion ? 0 : 0.15, ease: MOTION_EASE }}
                                aria-live="polite"
                            >
                                <button
                                    onClick={() => setCartOpen(true)}
                                    className="w-full min-h-14 mb-2 bg-[var(--color-action)] hover:bg-[var(--color-action-hover)] text-[var(--color-cream)] px-4 rounded-sm text-base font-semibold flex items-center justify-between gap-3 active:scale-98 transition-transform cursor-pointer"
                                >
                                    <span className="flex items-center gap-2">
                                        <ShoppingBag size={16} />
                                        <span>{cartLabelParts.before}{cartLabelParts.hasNumber && <PopNumber value={cartCount} />}{cartLabelParts.after}</span>
                                    </span>
                                    <span className="font-mono font-medium text-lg">฿<PopNumber value={cartSubtotal.toLocaleString()} /></span>
                                </button>
                            </motion.div>
                        )}
                    </AnimatePresence>

                    <div className="flex gap-2 w-full">
                        <button
                            onClick={handleCallStaff}
                            disabled={callingStaff}
                            className="flex-1 min-h-12 bg-[var(--color-paper)] hover:bg-[var(--color-paper-2)] border border-[var(--color-ink)] text-[var(--color-ink)] px-3 rounded-sm font-semibold text-base flex items-center justify-center gap-1.5 active:scale-95 transition-transform cursor-pointer whitespace-nowrap"
                        >
                            <Bell size={16} className="text-[var(--color-accent)]" />
                            <span>{callingStaff ? tt('callingStaff') : tt('callStaff')}</span>
                        </button>

                        <button
                            onClick={() => {
                                if (activeBooking) {
                                    setTrackingOpen(true);
                                } else {
                                    toast.info(tt('orderFirstHint'));
                                }
                            }}
                            className={`flex-1 min-h-12 px-3 rounded-sm font-semibold text-base flex items-center justify-center gap-1.5 active:scale-95 transition-transform cursor-pointer whitespace-nowrap ${
                                activeBooking
                                    ? 'bg-[var(--color-paper)] border border-[var(--color-ink)] text-[var(--color-ink)]'
                                    : 'bg-[var(--color-paper-2)] border border-[var(--color-rule)]/60 text-[var(--color-muted)] cursor-not-allowed'
                            }`}
                        >
                            <Receipt size={16} className={activeBooking ? "text-[var(--color-accent)]" : "text-[var(--color-muted)]"} />
                            <span>{tt('orderedSoFar')}</span>
                            {activeBooking && (
                                <span className="font-mono font-medium">฿{Number(activeBooking.total_amount || 0).toLocaleString()}</span>
                            )}
                        </button>
                    </div>
                </div>
            </div>

            {/* Cart Drawer Slide-up */}
            <AnimatePresence>
                {cartOpen && (
                    <div className="fixed inset-0 z-50 flex items-end justify-center pointer-events-none">
                        <motion.div 
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="absolute inset-0 bg-charcoal/50 pointer-events-auto"
                            onClick={() => setCartOpen(false)}
                        />

                        <motion.div 
                            initial={{ y: '100%' }}
                            animate={{ y: 0, transition: SHEET_OPEN }}
                            exit={{ y: '100%', transition: SHEET_CLOSE }}
                            translate="no"
                            className="bg-[var(--color-paper)] w-full max-w-lg rounded-t-sm border-t border-[var(--color-rule)] p-4 shadow-2xl z-10 pointer-events-auto overflow-hidden flex flex-col max-h-[85vh] text-[var(--color-ink)] font-[var(--font-body)]"
                        >
                            {orderSent ? (
                                // Success check (transitions.dev 10): the one moment on this page that is an event
                                <div role="status" className="min-h-[240px] flex flex-col items-center justify-center gap-4 text-center px-4">
                                    <span className="w-14 h-14 border border-[var(--color-rule)] rounded-sm flex items-center justify-center text-[var(--color-accent)]">
                                        <span className="t-success-check" data-state="in" aria-hidden="true">
                                            <svg viewBox="0 0 48 48" fill="none" width="32" height="32">
                                                <path d="M14 25l7 7 13-15" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
                                            </svg>
                                        </span>
                                    </span>
                                    {/* A trailing "(…)" in the message becomes its own quieter line, so Thai never wraps mid-phrase around the bracket */}
                                    {(() => {
                                        const m = orderSent.match(/^(.*?)\s*[(（](.+)[)）]\s*$/);
                                        return (
                                            <div className="space-y-1">
                                                <p className="text-lg font-semibold leading-relaxed text-[var(--color-ink)] [text-wrap:balance]">{m ? m[1] : orderSent}</p>
                                                {m && <p className="text-base leading-relaxed text-[var(--color-muted)] [text-wrap:balance]">{m[2]}</p>}
                                            </div>
                                        );
                                    })()}
                                </div>
                            ) : (<>
                            {/* Drawer Header */}
                            <div className="flex justify-between items-center pb-3 border-b border-[var(--color-rule)] shrink-0">
                                <div>
                                    <h3 className="font-display text-2xl leading-normal text-[var(--color-ink)]">
                                        {tt('cartTitle')}
                                    </h3>
                                    <p className="text-sm leading-normal text-[var(--color-neutral)]">
                                        {tt('cartSubtitle', { table: table?.table_name, n: cartCount })}
                                    </p>
                                </div>
                                <button 
                                    onClick={() => setCartOpen(false)}
                                    className="w-12 h-12 shrink-0 rounded-sm bg-[var(--color-paper-2)] border border-[var(--color-rule)] hover:bg-[var(--color-paper-3)] text-[var(--color-muted)] hover:text-[var(--color-ink)] flex items-center justify-center transition-colors cursor-pointer"
                                    aria-label={tt('close')}
                                >
                                    <X size={18} />
                                </button>
                            </div>

                            {/* Cart Items List */}
                            <div className="flex-1 overflow-y-auto mt-3 mb-0.5 pr-1 custom-scrollbar">
                                {/* A removed line fades out (opacity only, AGENTS 5); the lines below then close the gap.
                                    Keyed by item + options: the same pair is always merged into one line when added. */}
                                <AnimatePresence initial={false}>
                                {cart.map((item, index) => (
                                    <motion.div
                                        key={`${item.id}:${JSON.stringify(item.selectedOptions ?? null)}`}
                                        exit={{ opacity: 0, transition: { duration: 0.12, ease: MOTION_EASE } }}
                                    >
                                    <div className="mb-2.5 bg-[var(--color-paper-2)] p-3 rounded-sm border border-[var(--color-rule)] flex items-start gap-3">
                                        <div className="flex-1 min-w-0">
                                            <h5 className="font-semibold text-base leading-normal line-clamp-2 text-[var(--color-ink)]">{loc(menuItems.find(m => m.id === item.id) || item)}</h5>
                                            {item.optionsSummary && item.optionsSummary.length > 0 && (
                                                <div className="text-sm leading-normal text-[var(--color-muted)] mt-0.5">
                                                    {item.optionsSummary.map((opt, i) => (
                                                        <div key={i}>+ {opt.name} {opt.price > 0 && `(+฿${opt.price})`}</div>
                                                    ))}
                                                </div>
                                            )}
                                            <p className="text-[var(--color-ink)] font-mono font-medium text-base mt-1">
                                                ฿<PopNumber value={(item.totalPricePerUnit * item.qty).toLocaleString()} />
                                            </p>
                                        </div>

                                        <div className="flex items-center bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-sm shrink-0">
                                            <button 
                                                onClick={() => handleUpdateQty(index, -1)}
                                                className="w-12 h-12 rounded-sm flex items-center justify-center hover:bg-[var(--color-paper-2)] text-[var(--color-ink)] cursor-pointer"
                                                aria-label="-1"
                                            >
                                                <Minus size={16} />
                                            </button>
                                            <span className="w-7 flex justify-center font-mono font-medium text-base text-[var(--color-ink)]"><PopNumber value={item.qty} /></span>
                                            <button 
                                                onClick={() => handleUpdateQty(index, 1)}
                                                className="w-12 h-12 rounded-sm flex items-center justify-center hover:bg-[var(--color-paper-2)] text-[var(--color-ink)] cursor-pointer"
                                                aria-label="+1"
                                            >
                                                <Plus size={16} />
                                            </button>
                                        </div>
                                    </div>
                                    </motion.div>
                                ))}
                                </AnimatePresence>
                            </div>

                            {/* Kitchen Remark Input */}
                            <div className="pt-2 border-t border-[var(--color-rule)] shrink-0">
                                <label className="block text-sm leading-normal font-semibold text-[var(--color-muted)] mb-1">
                                    {tt('kitchenNote')}
                                </label>
                                <input
                                    type="text"
                                    placeholder={tt('kitchenNotePlaceholder')}
                                    value={tableRemarkInput}
                                    onChange={(e) => setTableRemarkInput(e.target.value)}
                                    className="w-full min-h-12 bg-[var(--color-paper-2)] border border-[var(--color-rule)] rounded-sm px-3 text-base text-[var(--color-ink)] placeholder-[var(--color-neutral)] focus:outline-none focus:border-[var(--color-ink)] transition-colors"
                                />
                            </div>

                            {/* Drawer Footer */}
                            <div className="border-t border-[var(--color-rule)] pt-3 mt-3 space-y-2.5 shrink-0">
                                <div className="flex justify-between items-baseline">
                                    <span className="text-[var(--color-muted)] text-base font-semibold">{tt('subtotal')}</span>
                                    <span className="text-2xl font-medium text-[var(--color-ink)] font-mono">฿<PopNumber value={cartSubtotal.toLocaleString()} />.-</span>
                                </div>

                                <button 
                                    onClick={handleCheckout}
                                    disabled={submitting}
                                    className="w-full min-h-14 bg-[var(--color-action)] hover:bg-[var(--color-action-hover)] disabled:opacity-50 text-[var(--color-cream)] rounded-sm font-semibold text-base transition-transform flex items-center justify-center gap-1.5 cursor-pointer active:scale-98"
                                >
                                    {submitting ? (
                                        <span>{tt('sendingOrder')}</span>
                                    ) : (
                                        <>
                                            <Check size={18} />
                                            <span>{tt('placeOrder')}</span>
                                        </>
                                    )}
                                </button>
                            </div>
                            </>)}
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

            {/* Tracking Drawer Slide-up (Dieter Rams Minimalist Style) */}
            <AnimatePresence>
                {trackingOpen && activeBooking && (() => {
                    const steps = [
                        { key: 'pending', label: tt('stepSentLabel'), desc: tt('stepSentDesc'), time: activeBooking.booking_time },
                        { key: 'seated', label: tt('stepPreparingLabel'), desc: tt('stepPreparingDesc'), time: activeBooking.status !== 'pending' ? activeBooking.booking_time : null },
                    ];

                    const activeStep = activeBooking.status === 'pending' ? 0 : 1;
                    const orderItems = activeBooking.order_items || [];

                    return (
                        <div className="fixed inset-0 z-50 flex items-end justify-center pointer-events-none">
                            <motion.div 
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                                className="absolute inset-0 bg-charcoal/50 pointer-events-auto"
                                onClick={() => setTrackingOpen(false)}
                            />

                            <motion.div 
                                initial={{ y: '100%' }}
                                animate={{ y: 0, transition: SHEET_OPEN }}
                                exit={{ y: '100%', transition: SHEET_CLOSE }}
                                translate="no"
                            className="bg-[var(--color-paper)] w-full max-w-lg rounded-t-sm border-t border-[var(--color-rule)] p-4 shadow-2xl z-10 pointer-events-auto overflow-hidden flex flex-col max-h-[85vh] text-[var(--color-ink)] font-[var(--font-body)]"
                            >
                                {/* Header */}
                                <div className="flex justify-between items-center pb-3 border-b border-[var(--color-rule)] shrink-0">
                                    <div>
                                        <h3 className="font-display text-2xl leading-normal text-[var(--color-ink)]">
                                            {tt('trackingTitle')}
                                        </h3>
                                        <p className="text-sm leading-normal text-[var(--color-neutral)]">
                                            {tt('trackingSubtitle', { table: table?.table_name, queue: getShortBookingId(activeBooking) })}
                                        </p>
                                    </div>
                                    <button 
                                        onClick={() => setTrackingOpen(false)}
                                        className="w-12 h-12 shrink-0 rounded-sm bg-[var(--color-paper-2)] border border-[var(--color-rule)] hover:bg-[var(--color-paper-3)] text-[var(--color-muted)] hover:text-[var(--color-ink)] flex items-center justify-center transition-colors cursor-pointer"
                                        aria-label={tt('close')}
                                    >
                                        <X size={18} />
                                    </button>
                                </div>

                                {/* Content */}
                                <div className="flex-1 overflow-y-auto space-y-4 my-3 pr-1 custom-scrollbar">
                                    {/* Progress Steps */}
                                    <div className="bg-[var(--color-paper-2)] border border-[var(--color-rule)] rounded-sm p-4">
                                        <h4 className="text-sm leading-normal font-semibold text-[var(--color-muted)] mb-3">
                                            {tt('progress')}
                                        </h4>
                                        <div className="relative pl-6 space-y-4 before:absolute before:left-2 before:top-2 before:bottom-2 before:w-[1px] before:bg-[var(--color-rule)]">
                                            {steps.map((step, idx) => {
                                                const isDone = idx <= activeStep;
                                                const isCurrent = idx === activeStep;
                                                return (
                                                    <div key={step.key} className="relative">
                                                        <div className="absolute -left-6 top-0.5 w-4 h-4 rounded-full bg-[var(--color-paper)] border border-[var(--color-rule)] flex items-center justify-center">
                                                            {isCurrent ? (
                                                                <span className="w-2 h-2 rounded-full bg-[var(--color-accent)]" />
                                                            ) : isDone ? (
                                                                <span className="w-2 h-2 rounded-full bg-[var(--color-ink)]" />
                                                            ) : (
                                                                <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-rule)]" />
                                                            )}
                                                        </div>
                                                        <div className="pl-1">
                                                            <div className="flex items-center gap-2">
                                                                <span className={`text-base leading-normal font-semibold ${isDone ? 'text-[var(--color-ink)]' : 'text-[var(--color-neutral)]'}`}>
                                                                    {step.label}
                                                                </span>
                                                                {isCurrent && (
                                                                    <span className="bg-[var(--color-accent)] text-[var(--color-cream)] text-sm leading-normal font-semibold px-1.5 rounded-sm">
                                                                        {tt('cookingNow')}
                                                                    </span>
                                                                )}
                                                            </div>
                                                            <p className="text-sm leading-normal text-[var(--color-muted)]">{step.desc}</p>
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>

                                    {/* Order Items Ledger */}
                                    <div className="bg-[var(--color-paper-2)] border border-[var(--color-rule)] rounded-sm p-4">
                                        <h4 className="text-sm leading-normal font-semibold text-[var(--color-muted)] mb-3">
                                            {tt('orderItems')}
                                        </h4>
                                        <div className="space-y-2.5">
                                            {orderItems.map((item, idx) => (
                                                <div key={idx} className="flex justify-between items-start gap-3 text-base leading-normal pb-2 border-b border-[var(--color-rule)] last:border-b-0 last:pb-0">
                                                    <div className="flex gap-2">
                                                        <span className="font-medium font-mono text-[var(--color-accent)]">{item.quantity}x</span>
                                                        <div>
                                                            <span className="font-semibold text-[var(--color-ink)] block leading-normal">{loc(item.menu_items)}</span>
                                                            {item.selected_options && (
                                                                <div className="text-sm leading-normal text-[var(--color-muted)]">
                                                                    {Array.isArray(item.selected_options) ? (
                                                                        item.selected_options.map((opt, i) => (
                                                                            <div key={i}>- {typeof opt === 'object' ? opt.name : opt}</div>
                                                                        ))
                                                                    ) : null}
                                                                </div>
                                                            )}
                                                        </div>
                                                    </div>
                                                    <span className="font-mono font-medium text-[var(--color-ink)] whitespace-nowrap">
                                                        ฿{(item.price_at_time * item.quantity).toLocaleString()}
                                                    </span>
                                                </div>
                                            ))}
                                            <div className="border-t border-[var(--color-rule)] pt-2.5 mt-2 flex justify-between items-baseline">
                                                <span className="text-base font-semibold text-[var(--color-muted)]">{tt('orderTotal')}</span>
                                                <span className="text-2xl font-medium text-[var(--color-ink)] font-mono">฿{Number(activeBooking.total_amount || 0).toLocaleString()}.-</span>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Google Review Prompt */}
                                    <CustomerGoogleReviewCard
                                        variant="compact"
                                        googleReviewUrl={settings.google_review_url}
                                    />

                                    {/* Bill Request Section */}
                                    <div className="bg-[var(--color-paper-2)] border border-[var(--color-rule)] rounded-sm p-4 text-center">
                                        {!activeBooking.staff_remark?.includes('[CALL_BILL]') ? (
                                            <div className="space-y-2.5">
                                                <h5 className="font-semibold text-base leading-normal text-[var(--color-ink)]">{tt('billQuestion')}</h5>
                                                <p className="text-sm leading-normal text-[var(--color-muted)]">{tt('billHint')}</p>
                                                <button
                                                    onClick={handleRequestBill}
                                                    disabled={requestingBill}
                                                    className="w-full min-h-14 bg-[var(--color-action)] hover:bg-[var(--color-action-hover)] text-[var(--color-cream)] rounded-sm font-semibold text-base transition-transform active:scale-98 flex items-center justify-center gap-1.5 cursor-pointer"
                                                >
                                                    <Receipt size={18} />
                                                    <span>{requestingBill ? tt('processing') : tt('requestBill')}</span>
                                                </button>
                                            </div>
                                        ) : (
                                            <div className="bg-[var(--color-paper)] border border-[var(--color-accent)] text-[var(--color-accent)] p-3 rounded-sm text-base leading-normal font-semibold flex items-center justify-center gap-2">
                                                <CheckCircle size={18} />
                                                <span>{tt('billRequested')}</span>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </motion.div>
                        </div>
                    );
                })()}
            </AnimatePresence>

            {/* Guest Count Modal (Dieter Rams Stepper) */}
            <CenterModal open={showPaxModal}>
                        <div className="pl-4 pr-2 py-2 border-b border-[var(--color-rule)] flex items-center justify-between min-h-16">
                            <div>
                                <h3 className="font-display text-xl leading-normal">{tt('paxTitle')}</h3>
                                <p className="text-sm leading-normal text-[var(--color-neutral)]">{tt('tableName', { table: table?.table_name })}</p>
                            </div>
                            {activeBooking && (
                                <button onClick={() => setShowPaxModal(false)} className="w-12 h-12 flex items-center justify-center hover:bg-[var(--color-paper-2)] rounded-sm text-[var(--color-muted)]" aria-label={tt('close')}>
                                    <X size={18} />
                                </button>
                            )}
                        </div>
                        
                        <div className="p-5 flex flex-col items-center gap-3 text-center">
                            <div className="text-base leading-normal font-semibold text-[var(--color-ink)]">
                                {tt('paxQuestion')}
                            </div>
                            <p className="text-sm leading-normal text-[var(--color-muted)]">{tt('paxReason')}</p>

                            {/* Stepper */}
                            <div className="flex items-center gap-3 my-2">
                                <button 
                                    onClick={() => setPaxCount(prev => Math.max(1, prev - 1))}
                                    className="w-14 h-14 rounded-sm bg-[var(--color-paper-2)] border border-[var(--color-rule)] hover:border-[var(--color-ink)] text-2xl font-mono flex items-center justify-center active:scale-95 transition-transform cursor-pointer"
                                >
                                    -
                                </button>
                                <div className="w-20 h-14 bg-[var(--color-paper)] border-2 border-[var(--color-ink)] rounded-sm flex items-center justify-center text-2xl font-mono font-medium text-[var(--color-ink)]">
                                    {paxCount}
                                </div>
                                <button 
                                    onClick={() => setPaxCount(prev => prev + 1)}
                                    className="w-14 h-14 rounded-sm bg-[var(--color-paper-2)] border border-[var(--color-rule)] hover:border-[var(--color-ink)] text-2xl font-mono flex items-center justify-center active:scale-95 transition-transform cursor-pointer"
                                >
                                    +
                                </button>
                            </div>

                            {/* Quick Presets */}
                            <div className="grid grid-cols-5 gap-1.5 w-full mt-1">
                                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(num => (
                                    <button
                                        key={num}
                                        onClick={() => setPaxCount(num)}
                                        className={`min-h-12 rounded-sm font-mono font-medium text-base transition-colors cursor-pointer ${
                                            paxCount === num 
                                                ? 'bg-[var(--color-ink)] text-[var(--color-paper)] border border-[var(--color-ink)]' 
                                                : 'bg-[var(--color-paper-2)] border border-[var(--color-rule)] text-[var(--color-ink)] hover:border-[var(--color-ink)]'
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
                                    if (!paxCount || paxCount <= 0) {
                                        toast.error(tt('paxRequired'));
                                        return;
                                    }
                                    if (activeBooking?.id) {
                                        await supabase.from('bookings').update({ pax: paxCount }).eq('id', activeBooking.id);
                                        toast.success(tt('paxUpdated', { n: paxCount }));
                                    }
                                    setShowPaxModal(false);
                                }}
                                className="w-full min-h-14 bg-[var(--color-action)] hover:bg-[var(--color-action-hover)] text-[var(--color-cream)] rounded-sm text-base font-semibold transition-transform active:scale-98 cursor-pointer flex items-center justify-center gap-1.5"
                            >
                                <Check size={18} />
                                <span>{tt('paxConfirm')}</span>
                            </button>
                        </div>
            </CenterModal>

            {/* Member Identification Modal */}
            <CenterModal open={showMemberModal}>
                        <div className="pl-4 pr-2 py-2 border-b border-[var(--color-rule)] flex items-center justify-between bg-[var(--color-paper)] min-h-16">
                            <div className="flex items-center gap-2">
                                <h3 className="font-display text-xl leading-normal">{tt('memberModalTitle')}</h3>
                            </div>
                            <button onClick={() => setShowMemberModal(false)} className="w-12 h-12 flex items-center justify-center hover:bg-[var(--color-paper-2)] rounded-sm text-[var(--color-muted)]" aria-label={tt('close')}>
                                <X size={18} />
                            </button>
                        </div>

                        <div className="p-4 space-y-3.5">
                            {memberProfile && (
                                <div className="bg-[var(--color-paper-2)] border border-[var(--color-rule)] rounded-sm pl-3 py-2 flex items-center justify-between gap-2 text-base leading-normal">
                                    <div className="min-w-0">
                                        <span className="text-sm text-[var(--color-muted)] block">{tt('memberLinked')}</span>
                                        <span className="font-semibold text-[var(--color-ink)]">{memberProfile.display_name} ({memberProfile.phone_number || 'Member'})</span>
                                    </div>
                                    <button
                                        onClick={handleUnlinkMember}
                                        className="min-h-12 px-3 shrink-0 text-base text-[var(--color-error)] font-semibold underline underline-offset-2 cursor-pointer"
                                    >
                                        {tt('memberUnlink')}
                                    </button>
                                </div>
                            )}

                            {!isNewMemberForm ? (
                                <form onSubmit={handleMemberPhoneLookup} className="space-y-3">
                                    <label className="block text-base leading-normal font-semibold text-[var(--color-ink)]">
                                        {tt('memberPhonePrompt')}
                                    </label>
                                    <div className="relative">
                                        <input
                                            type="tel"
                                            placeholder="08X-XXX-XXXX"
                                            value={memberPhoneInput}
                                            onChange={(e) => setMemberPhoneInput(e.target.value)}
                                            className="w-full min-h-12 bg-[var(--color-paper-2)] border border-[var(--color-rule)] rounded-sm px-3 text-lg font-mono text-[var(--color-ink)] focus:outline-none focus:border-[var(--color-ink)]"
                                        />
                                    </div>
                                    <button
                                        type="submit"
                                        disabled={memberLookupLoading}
                                        className="w-full min-h-14 bg-[var(--color-action)] hover:bg-[var(--color-action-hover)] text-[var(--color-cream)] rounded-sm font-semibold text-base transition-transform active:scale-98 cursor-pointer"
                                    >
                                        {memberLookupLoading ? tt('memberSearching') : tt('memberSearch')}
                                    </button>
                                </form>
                            ) : (
                                <form onSubmit={handleRegisterMember} className="space-y-3">
                                    <div className="bg-[var(--color-paper-2)] border-l-2 border-[var(--color-accent)] rounded-sm p-3 text-base text-[var(--color-ink)] leading-relaxed">
                                        {tt('memberNotFoundPrefix')} <strong>{newMemberForm.phone_number}</strong> {tt('memberNotFoundSuffix')}
                                    </div>
                                    <div>
                                        <label className="block text-base leading-normal font-semibold text-[var(--color-ink)] mb-1">
                                            {tt('memberNameLabel')}
                                        </label>
                                        <input
                                            type="text"
                                            placeholder={tt('memberNamePlaceholder')}
                                            value={newMemberForm.display_name}
                                            onChange={(e) => setNewMemberForm(prev => ({ ...prev, display_name: e.target.value }))}
                                            className="w-full min-h-12 bg-[var(--color-paper-2)] border border-[var(--color-rule)] rounded-sm px-3 text-base text-[var(--color-ink)] focus:outline-none focus:border-[var(--color-ink)]"
                                        />
                                    </div>
                                    <button
                                        type="submit"
                                        disabled={memberLookupLoading}
                                        className="w-full min-h-14 bg-[var(--color-action)] hover:bg-[var(--color-action-hover)] text-[var(--color-cream)] rounded-sm font-semibold text-base transition-transform active:scale-98 cursor-pointer flex items-center justify-center gap-1.5"
                                    >
                                        <Check size={18} />
                                        <span>{memberLookupLoading ? tt('memberSaving') : tt('memberRegister')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setIsNewMemberForm(false)}
                                        className="w-full min-h-12 text-center text-base text-[var(--color-muted)] underline underline-offset-2 cursor-pointer"
                                    >
                                        {tt('memberBackToSearch')}
                                    </button>
                                </form>
                            )}
                        </div>
            </CenterModal>

            {/* Staff Table Activation Modal (Dieter Rams + Thai Modern OKLCH) */}
            <CenterModal open={showStaffActivationModal} dim="bg-charcoal/60">
                        <div className="pl-4 pr-2 py-2 border-b border-[var(--color-rule)] flex items-center justify-between bg-[var(--color-paper)] min-h-16">
                            <div className="flex items-center gap-2">
                                <span className="text-base leading-normal font-semibold text-[var(--color-ink)]">
                                    {tt('verifyTitle', { table: table?.table_name })}
                                </span>
                            </div>
                            <button 
                                onClick={() => setShowStaffActivationModal(false)} 
                                className="w-12 h-12 flex items-center justify-center hover:bg-[var(--color-paper-2)] rounded-sm text-[var(--color-muted)] cursor-pointer"
                                aria-label={tt('close')}
                            >
                                <X size={18} />
                            </button>
                        </div>

                        <div className="p-5 space-y-4">
                            <div className="flex flex-col items-center text-center space-y-2">
                                <div className={`w-12 h-12 rounded-full flex items-center justify-center border ${
                                    isCallingStaffOpen
                                        ? 'bg-[var(--color-accent)] border-[var(--color-accent)] text-[var(--color-cream)]'
                                        : 'bg-[var(--color-paper-2)] border-[var(--color-rule)] text-[var(--color-accent)]'
                                }`}>
                                    {isCallingStaffOpen ? (
                                        <Bell size={22} />
                                    ) : (
                                        <MapPin size={22} />
                                    )}
                                </div>
                                <h4 className="font-display text-2xl leading-normal text-[var(--color-ink)]">
                                    {isCallingStaffOpen ? tt('verifyStaffNotified') : tt('verifySeat')}
                                </h4>
                                <p className="text-base text-[var(--color-muted)] leading-relaxed">
                                    {isCallingStaffOpen
                                        ? tt('verifyStaffNotifiedBody')
                                        : gpsError 
                                            ? tt(gpsError.key, gpsError.vars)
                                            : tt('verifyDefaultBody')}
                                </p>
                            </div>

                            <div className="space-y-2 pt-2 border-t border-[var(--color-rule)]">
                                {cart.length > 0 && (
                                    <button
                                        type="button"
                                        disabled={submitting}
                                        onClick={() => {
                                            setShowStaffActivationModal(false);
                                            handleCheckout({ isAutoSubmit: true });
                                        }}
                                        className="w-full min-h-14 px-3 bg-[var(--color-action)] hover:bg-[var(--color-action-hover)] text-[var(--color-cream)] rounded-sm font-semibold text-base leading-normal transition-transform cursor-pointer flex items-center justify-center gap-2 active:scale-98"
                                    >
                                        <span>{submitting ? tt('sendingOrderShort') : tt('sendToPos')}</span>
                                    </button>
                                )}

                                <button
                                    type="button"
                                    onClick={handleCallStaffToOpenTable}
                                    disabled={callingStaff}
                                    className={`w-full min-h-12 px-3 rounded-sm font-semibold text-base leading-normal transition-colors cursor-pointer flex items-center justify-center gap-2 ${
                                        cart.length > 0
                                            ? 'bg-[var(--color-paper)] hover:bg-[var(--color-paper-2)] border border-[var(--color-ink)] text-[var(--color-ink)]'
                                            : 'bg-[var(--color-action)] hover:bg-[var(--color-action-hover)] text-[var(--color-cream)]'
                                    }`}
                                >
                                    <Bell size={18} />
                                    <span>
                                        {callingStaff 
                                            ? tt('signalSending') 
                                            : isCallingStaffOpen 
                                                ? tt('callStaffAgain') 
                                                : tt('callStaffToOpen')}
                                    </span>
                                </button>

                                <button
                                    type="button"
                                    onClick={() => performGeofenceCheck(settings, true)}
                                    disabled={gpsChecking}
                                    className="w-full min-h-12 px-3 bg-[var(--color-paper)] hover:bg-[var(--color-paper-2)] border border-[var(--color-rule)] text-[var(--color-muted)] hover:text-[var(--color-ink)] rounded-sm text-base leading-normal font-semibold transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                                >
                                    <RefreshCw size={16} />
                                    <span>{gpsChecking ? tt('gpsChecking') : tt('gpsRetry')}</span>
                                </button>
                            </div>
                        </div>
            </CenterModal>
        </div>
        </MotionConfig>
    );
}
