import { useState, useEffect, lazy, Suspense } from 'react';
import { useNavigate } from 'react-router-dom';
import { MessageCircle, Navigation, Phone, ZoomIn, ZoomOut, ChevronLeft, ChevronRight, RefreshCw, Compass, Instagram, Facebook, Star } from 'lucide-react';
import { supabase } from './lib/supabaseClient';
import { getStoreHours } from './utils/storeHours';
import { detectForeignDeviceLanguage } from './utils/languageHelper';
import { localizeField } from './pos/customerOrderStrings';
import { useLandingStrings, localizeSignature, LANDING_LANGUAGES } from './adsLandingStrings';
import { Analytics } from '@vercel/analytics/react';
import {
    trackDirectionsClick,
    trackPhoneClick,
    trackLineClick,
    trackBookletClick,
    trackBookingClick,
    trackPickupClick,
    trackFullMenuClick,
    trackAtmosphereClick,
    logAdEvent
} from './utils/analyticsHelper';

// Lazy load heavy zoom/pan booklet modal to keep initial landing page bundle ultra-light
const AdsBookletModal = lazy(() => import('./components/ads/AdsBookletModal'));

const FALLBACK_HERO = "https://images.unsplash.com/photo-1559314809-0d155014e29e?q=80&w=800&auto=format&fit=crop";

const DEFAULT_ADS_SETTINGS = {
    link_shop_name: "In the haus | ร้านในบ้าน นครพนม",
    link_shop_name_th: "ในบ้าน",
    link_subtitle: "We Make It Bold . จริตจัด รสชัดเต็ม · Real Southern Taste",
    link_hours: getStoreHours().label,
    link_location_text: "ตัวร้านตั้งอยู่บนถนนสุนทรวิจิตร ใกล้ลานพญาศรีสัตตนาคราช 2 นาที ริมโขง นครพนม",
    link_logo_url: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_logo_url_1778317272888.png",
    link_hero_url: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_hero_url_1795064259000.webp",
    link_sig_name_1: "แกงไตปลา (รสชัดเจน)",
    link_sig_price_1: "159",
    link_sig_img_1: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_sig_img_1_1795064259000.webp",
    link_sig_name_2: "ผัดใบเหลียงในบ้าน",
    link_sig_price_2: "139",
    link_sig_img_2: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_sig_img_2_1783397084997.webp",
    link_sig_name_3: "สะตอผัดกุ้งจริตจัด",
    link_sig_price_3: "299",
    link_sig_img_3: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_sig_img_3_1783397146155.webp",
    link_menu_1: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_menu_1_1778316424194.png",
    link_menu_2: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_menu_2_1778316425996.png",
    link_menu_3: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_menu_3_1778316427461.png",
    link_menu_4: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_menu_4_1778318025648.png",
    link_menu_5: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_menu_5_1778318730153.png",
    link_menu_6: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_menu_6_1779017067242.jpg",
    link_menu_7: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_menu_7_1781592343754.webp",
    link_menu_promo_slots: "5,7"
};

const DEFAULT_SIGNATURES = [
    {
        name: "แกงไตปลา (รสชัดเจน)",
        price: "159",
        img: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_sig_img_1_1795064259000.webp"
    },
    {
        name: "ผัดใบเหลียงในบ้าน",
        price: "139",
        img: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_sig_img_2_1783397084997.webp"
    },
    {
        name: "สะตอผัดกุ้งจริตจัด",
        price: "299",
        img: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_sig_img_3_1783397146155.webp"
    }
];

// IMPORTANT: Preserved wsrv.nl external proxy for public AdsLandingPage (/link)
// Public viral/ad traffic can be unpredictable in volume. Keeping external proxy prevents consuming Supabase Pro transformation/egress quotas.
const optimizeImageUrl = (url, width = 850, quality = 75) => {
    if (!url) return '';
    // Skip data URLs or local paths (relative paths)
    if (url.startsWith('data:') || url.startsWith('/') || !url.startsWith('http')) {
        return url;
    }
    try {
        // Use wsrv.nl image CDN proxy to resize and compress on the fly
        // Clean URL to prevent duplicate query params
        const cleanUrl = url.split('?')[0];
        return `https://wsrv.nl/?url=${encodeURIComponent(cleanUrl)}&w=${width}&q=${quality}&output=webp`;
    } catch (e) {
        console.warn('Image optimization failed:', e);
        return url;
    }
};

const preloadImageWithTimeout = (url, timeoutMs = 2500) => {
    return new Promise((resolve) => {
        if (!url) return resolve();
        const img = new Image();
        const timer = setTimeout(() => {
            resolve();
        }, timeoutMs);
        img.onload = () => {
            clearTimeout(timer);
            resolve();
        };
        img.onerror = () => {
            clearTimeout(timer);
            resolve();
        };
        img.src = url;
    });
};

export default function AdsLandingPage() {
    // Instant Hydration from window.__PRELOADED_ADS_SETTINGS__ or localStorage or DEFAULT_ADS_SETTINGS
    const getInitialSettings = () => {
        if (typeof window !== 'undefined' && window.__PRELOADED_ADS_SETTINGS__ && Object.keys(window.__PRELOADED_ADS_SETTINGS__).length > 0) {
            return window.__PRELOADED_ADS_SETTINGS__;
        }
        try {
            const cached = JSON.parse(localStorage.getItem('cache_ads_settings') || 'null');
            if (cached && Array.isArray(cached)) {
                return cached.reduce((acc, item) => ({ ...acc, [item.key]: item.value }), {});
            }
        } catch (e) {}
        return DEFAULT_ADS_SETTINGS;
    };

    const [settings, setSettings] = useState(getInitialSettings);
    const [menuImages, setMenuImages] = useState([]);
    const [promoMenuImages, setPromoMenuImages] = useState([]);
    const [regularMenuImages, setRegularMenuImages] = useState([]);
    const [activeTab, setActiveTab] = useState('regular'); // 'regular' or 'promo'
    const [menuItems, setMenuItems] = useState([]);
    const [menuCategories, setMenuCategories] = useState([]);
    const [atmImages, setAtmImages] = useState([]);
    const [signatures, setSignatures] = useState(DEFAULT_SIGNATURES);
    const [customerCheckins, setCustomerCheckins] = useState([]);
    const [loading, setLoading] = useState(false); // Instant paint in 0ms! Zero blocking spinner
    const [selectedLightbox, setSelectedLightbox] = useState(null);
    const [activeMenuIndex, setActiveMenuIndex] = useState(0);
    const [menuImageLoading, setMenuImageLoading] = useState(true);
    const [showAllMenu, setShowAllMenu] = useState(false);
    const [activeSection, setActiveSection] = useState('menu'); // 'menu' | 'atmosphere' | 'connect'
    const { lang, setLanguage, hasChosenLanguage, lt } = useLandingStrings();
    // Chinese and Lao labels are full words in a non-Latin script: the 9px wide-tracked
    // caps used for English labels are too small for them
    const nativeLabels = lang === 'zh' || lang === 'lo';

    // First visit with no saved choice: a phone set to Chinese or Lao opens in that language
    useEffect(() => {
        if (hasChosenLanguage) return;
        const detected = detectForeignDeviceLanguage();
        if (detected) setLanguage(detected, { remember: false });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const processSettings = (settingsData) => {
        if (!settingsData) return;
        const map = Array.isArray(settingsData)
            ? settingsData.reduce((acc, item) => ({ ...acc, [item.key]: item.value }), {})
            : settingsData;
        setSettings(map);

        // Load Menu Images (Booklet)
        const menus = [];
        for (let i = 1; i <= 10; i++) {
            if (map[`link_menu_${i}`]) {
                menus.push({
                    key: `link_menu_${i}`,
                    url: map[`link_menu_${i}`]
                });
            }
        }
        setMenuImages(menus.map(m => m.url));

        // Group menus into Promo vs Regular based on link_menu_promo_slots setting
        const promoSlotString = map.link_menu_promo_slots || '5';
        const promoSlotNumbers = promoSlotString.split(',').map(s => s.trim()).filter(Boolean);
        const promoKeys = promoSlotNumbers.map(num => `link_menu_${num}`);
        const promoUrls = menus.filter(m => promoKeys.includes(m.key)).map(m => m.url);
        const regularUrls = menus.filter(m => !promoKeys.includes(m.key)).map(m => m.url);
        
        setPromoMenuImages(promoUrls);
        setRegularMenuImages(regularUrls);

        if (promoUrls.length > 0) {
            setActiveTab(prev => (prev === 'promo' ? 'promo' : prev));
        }

        // Extract signatures
        const sigs = [];
        for (let i = 1; i <= 3; i++) {
            if (map[`link_sig_img_${i}`]) {
                sigs.push({
                    index: i,
                    img: map[`link_sig_img_${i}`],
                    name: map[`link_sig_name_${i}`] || '',
                    price: map[`link_sig_price_${i}`] || '',
                });
            }
        }
        setSignatures(sigs);

        // Rearrange atmosphere images: put link_hero_url first
        const atms = [];
        if (map.link_hero_url) {
            atms.push(map.link_hero_url);
        }
        for (let i = 1; i <= 10; i++) {
            if (map[`link_atm_${i}`]) {
                if (map[`link_atm_${i}`] !== map.link_hero_url) {
                    atms.push(map[`link_atm_${i}`]);
                }
            }
        }
        setAtmImages(atms);
    };

    const processMenuItems = (itemsData) => {
        if (!itemsData) return;
        const sortedItems = (itemsData || []).sort((a, b) => {
            const recA = a.is_recommended === true;
            const recB = b.is_recommended === true;
            if (recA !== recB) return recA ? -1 : 1;

            const orderA = a.sort_order ?? a.display_order ?? 999999;
            const orderB = b.sort_order ?? b.display_order ?? 999999;
            if (orderA !== orderB) return orderA - orderB;

            return (a.name || '').localeCompare(b.name || '');
        });
        setMenuItems(sortedItems);
    };

    const fetchSettingsOnly = async () => {
        try {
            const { data } = await supabase.from('app_settings').select('key, value').like('key', 'link_%');
            if (data) processSettings(data);
        } catch (err) {
            console.warn('[AdsLandingPage] Failed to fetch updated settings:', err);
        }
    };

    const fetchMenuItemsOnly = async () => {
        try {
            const { data } = await supabase
                .from('menu_items')
                .select('*')
                .eq('is_available', true);
            if (data) processMenuItems(data);
        } catch (err) {
            console.warn('[AdsLandingPage] Failed to fetch updated menu items:', err);
        }
    };

    const fetchCategoriesOnly = async () => {
        try {
            const { data } = await supabase
                .from('menu_categories')
                .select('*')
                .order('display_order');
            if (data) setMenuCategories(data);
        } catch (err) {
            console.warn('[AdsLandingPage] Failed to fetch updated categories:', err);
        }
    };

    const fetchCheckinsOnly = async () => {
        try {
            const { data } = await supabase
                .from('haus_checkins')
                .select('id, image_url, source, user_name, user_handle, text, likes, is_visible, created_at')
                .eq('is_visible', true)
                .order('created_at', { ascending: false })
                .limit(8);
            if (data) setCustomerCheckins(data);
        } catch (err) {
            console.warn('[AdsLandingPage] Failed to fetch updated check-ins:', err);
        }
    };

    const fetchData = async () => {
        // Hydrate from localStorage if available to enrich items immediately
        try {
            const cachedSettings = JSON.parse(localStorage.getItem('cache_ads_settings') || 'null');
            const cachedItems = JSON.parse(localStorage.getItem('cache_ads_items') || 'null');
            const cachedCats = JSON.parse(localStorage.getItem('cache_ads_cats') || 'null');
            if (cachedSettings) processSettings(cachedSettings);
            if (cachedItems) processMenuItems(cachedItems);
            if (cachedCats) setMenuCategories(cachedCats);
        } catch (e) {}

        // Non-blocking background fetch from Supabase
        try {
            const [settingsRes, itemsRes, catsRes, checkinsRes] = await Promise.all([
                supabase.from('app_settings').select('key, value').like('key', 'link_%'),
                supabase.from('menu_items').select('*').eq('is_available', true),
                supabase.from('menu_categories').select('*').order('display_order'),
                supabase.from('haus_checkins').select('id, image_url, source, user_name, user_handle, text, likes, is_visible, created_at').eq('is_visible', true).order('created_at', { ascending: false }).limit(8)
            ]);

            if (settingsRes.data) {
                processSettings(settingsRes.data);
                try { localStorage.setItem('cache_ads_settings', JSON.stringify(settingsRes.data)); } catch (e) {}
            }
            if (itemsRes.data) {
                processMenuItems(itemsRes.data);
                try { localStorage.setItem('cache_ads_items', JSON.stringify(itemsRes.data)); } catch (e) {}
            }
            if (catsRes.data) {
                setMenuCategories(catsRes.data);
                try { localStorage.setItem('cache_ads_cats', JSON.stringify(catsRes.data)); } catch (e) {}
            }
            if (checkinsRes.data) setCustomerCheckins(checkinsRes.data);
        } catch (err) {
            console.warn('[AdsLandingPage] Background sync note:', err);
        }
    };

    useEffect(() => {
        // Schedule background data refresh during idle time to avoid blocking initial paint
        if ('requestIdleCallback' in window) {
            requestIdleCallback(() => fetchData(), { timeout: 1500 });
        } else {
            setTimeout(fetchData, 300);
        }
        logAdEvent('page_view');

        // Foreground wake-up & online reconnect listeners (critical for Mobile Ad Click traffic)
        const handleWakeup = () => {
            if (document.visibilityState === 'visible') {
                fetchData();
            }
        };
        const handleOnline = () => {
            fetchData();
        };

        document.addEventListener('visibilitychange', handleWakeup);
        window.addEventListener('online', handleOnline);

        return () => {
            document.removeEventListener('visibilitychange', handleWakeup);
            window.removeEventListener('online', handleOnline);
        };
    }, []);

    const logoUrl = settings.link_logo_url || '';
    const shopName = settings.link_shop_name || 'IN THE HAUS';
    const shopNameTh = settings.link_shop_name_th || 'ในบ้าน';
    const subtitle = settings.link_subtitle || 'จริตจัด รสชัดเจน · Bold Attitude, Clear Taste';
    const thaiHours = settings.link_hours || getStoreHours().label;
    // Translated views build the hours line from the numbers; the admin text is Thai prose
    const hours = lt('hoursValue', getStoreHours()) || thaiHours;
    const hoursShort = lang === 'th' ? thaiHours.replace('เปิดทุกวัน ', '') : hours;
    const locationText = (lang !== 'th' && (settings[`link_location_text_${lang}`] || lt('location')))
        || settings.link_location_text || 'ริมแม่น้ำโขง · นครพนม';
    const marquee = (lang !== 'th' && (settings[`link_subtitle_${lang}`] || lt('tagline'))) || subtitle;
    const shopKind = lt('shopKind') || shopNameTh;
    // Guests on a foreign SIM need the country code to call
    const phoneDisplay = lang === 'zh' || lang === 'lo' ? '+66 98-528-4217' : '098-528-4217';
    const lineTitle = (lang === 'th' && settings?.link_title_1) || lt('linkLine');
    const labelSize = nativeLabels ? 'text-[11px] tracking-wide' : 'text-[9px] tracking-widest';
    const loc = (row, field = 'name') => localizeField(row, field, lang);
    const tags = (settings.link_tags || '#inthehausth, #homefood, #southernthaifood, #nakhonphanom').split(',').map(t => t.trim()).filter(Boolean);

    const defaultLineUrl = "https://lin.ee/EuzwG7c";
    const defaultIgUrl = "https://www.instagram.com/inthehausth/";
    const defaultFbUrl = "https://www.facebook.com/inthehausth/";
    const defaultMapUrl = "https://maps.app.goo.gl/ZkjCsDkQdJi4g2EN7";

    const lineUrl = (settings.link_url_1 && settings.link_url_1 !== 'https://lin.ee/xyz') ? settings.link_url_1 : defaultLineUrl;
    const igUrl = (settings.link_url_2 && settings.link_url_2 !== 'https://instagram.com' && settings.link_url_2 !== 'https://www.instagram.com' && settings.link_url_2 !== 'https://www.instagram.com/inthehaus.th/') ? settings.link_url_2 : defaultIgUrl;
    const fbUrl = (settings.link_url_3 && settings.link_url_3 !== 'https://facebook.com' && settings.link_url_3 !== 'https://www.facebook.com') ? settings.link_url_3 : defaultFbUrl;
    const rawMapUrl = settings.link_url_4 || settings.contact_map_url || defaultMapUrl;
    const mapUrl = (rawMapUrl && !rawMapUrl.includes('3qjFz8N7cK6R4g969') && rawMapUrl !== 'https://maps.google.com') ? rawMapUrl : defaultMapUrl;

    const navigate = useNavigate();

    const getPreservedQueryUrl = (path) => {
        if (typeof window !== 'undefined' && window.location.search) {
            return `${path}${window.location.search}`;
        }
        return path;
    };

    const handleBookingClick = (e) => {
        if (e) e.preventDefault();
        trackBookingClick('/link');
        navigate(getPreservedQueryUrl('/booking'));
    };

    const handlePickupClick = (e) => {
        if (e) e.preventDefault();
        trackPickupClick('/link');
        navigate(getPreservedQueryUrl('/pickup'));
    };

    const handleDirectionsClick = () => {
        trackDirectionsClick('/link');
    };

    const handleCallClick = () => {
        trackPhoneClick('098-528-4217', '/link');
    };

    const handleLineClick = () => {
        trackLineClick('/link');
    };

    const handleBookletClick = () => {
        trackBookletClick('/link');
    };


    // ─── DYNAMIC SEO (Title & Meta) ───
    useEffect(() => {
        if (!loading) {
            // Using the optimized Google Ads copy for maximum SEO impact
            document.title = `ร้านในบ้าน นครพนม | อาหารใต้รสจัด ริมโขง | จริตจัด รสชัดเจน`;
            let metaDescription = document.querySelector('meta[name="description"]');
            const descText = `อาหารใต้รสจัด บรรยากาศนั่งสบายริมโขง ครบทั้งเซ็ต กับข้าว และกาแฟ ร้านอาหารและคาเฟ่ นครพนม เหมาะกับมื้อเที่ยง คุยงาน รับแขก หรือมื้อเย็น เปิดทุกวัน ${thaiHours}`;
            if (metaDescription) {
                metaDescription.setAttribute("content", descText);
            } else {
                metaDescription = document.createElement('meta');
                metaDescription.name = "description";
                metaDescription.content = descText;
                document.head.appendChild(metaDescription);
            }

            // Self-referencing Canonical for /link to resolve duplicate GSC warnings across UTM/query params
            let canonicalLink = document.querySelector('link[rel="canonical"]');
            if (canonicalLink) {
                canonicalLink.setAttribute('href', 'https://haustable.vercel.app/link');
            } else {
                canonicalLink = document.createElement('link');
                canonicalLink.rel = 'canonical';
                canonicalLink.href = 'https://haustable.vercel.app/link';
                document.head.appendChild(canonicalLink);
            }
        }
    }, [thaiHours, loading]);
 
    // ─── PRELOAD ADJACENT BOOKLET PAGES FOR SMOOTH PAGE FLIPPING ───
    useEffect(() => {
        if (loading) return;
        const currentImages = activeTab === 'promo' ? promoMenuImages : regularMenuImages;
        if (currentImages && currentImages.length > 0) {
            // Preload next page (optimized size)
            if (activeMenuIndex + 1 < currentImages.length) {
                preloadImageWithTimeout(optimizeImageUrl(currentImages[activeMenuIndex + 1], 900), 3000);
            }
            // Preload previous page (optimized size)
            if (activeMenuIndex - 1 >= 0) {
                preloadImageWithTimeout(optimizeImageUrl(currentImages[activeMenuIndex - 1], 900), 3000);
            }
        }
    }, [activeMenuIndex, activeTab, promoMenuImages, regularMenuImages, loading]);

    // Filter only recommended items for the initial presentation (10-15 items)
    const featuredMenuItems = menuItems.filter(item => item.is_recommended).slice(0, 15);

    /* Hallmark · component: AdsLandingPage · genre: modern-minimal · theme: custom · vibe: "Dieter Rams industrial modern slab"
     * states: default · hover · focus · active
     * contrast: pass (APCA / WCAG compliant)
     */
    return (
        <div className="ads-landing-page w-full min-h-screen flex flex-col bg-[var(--color-hallmark-paper)] text-[var(--color-hallmark-ink)] overflow-x-hidden font-[var(--font-body)] relative pb-safe touch-manipulation">
            
            <div className="w-full max-w-xl mx-auto relative z-10 flex-grow flex flex-col border-x border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper)]">
                
                {/* ─── HEADER: IDENTITY & METADATA (TABULAR) ─── */}
                <header className="flex flex-col border-b border-[var(--color-hallmark-rule)] animate-fade-in select-none">
                    {/* Top Marquee Bar (High Contrast) */}
                    <div className="w-full bg-[var(--brand-plum)] text-[var(--cream)] border-b border-[var(--color-hallmark-rule)] py-1.5 px-3 flex items-center justify-center overflow-hidden">
                        <span className="font-mono text-[9px] font-black uppercase tracking-widest truncate">
                            // {marquee} //
                        </span>
                    </div>

                    {/* Language cells */}
                    <div className="grid grid-cols-4 divide-x divide-[var(--color-hallmark-rule)] border-b border-[var(--color-hallmark-rule)]" role="group" aria-label={lt('languageSwitch')}>
                        {LANDING_LANGUAGES.map(option => (
                            <button
                                key={option.code}
                                type="button"
                                lang={option.code}
                                onClick={() => setLanguage(option.code)}
                                aria-pressed={lang === option.code}
                                className={`min-h-[40px] py-2 text-xs font-bold leading-normal cursor-pointer transition-colors ${lang === option.code ? 'bg-[var(--color-hallmark-ink)] text-[var(--color-hallmark-paper)]' : 'bg-transparent text-[var(--color-hallmark-ink-muted)] hover:bg-[var(--color-hallmark-paper-dark)] hover:text-[var(--color-hallmark-ink)]'}`}
                            >
                                {option.label}
                            </button>
                        ))}
                    </div>

                    {/* Logo & Identity Cell */}
                    <div className="flex items-center gap-4 p-4 border-b border-[var(--color-hallmark-rule)]">
                        {logoUrl ? (
                            <img
                                src={optimizeImageUrl(logoUrl, 120)}
                                alt="IN THE HAUS Logo"
                                className="w-14 h-14 object-cover border border-[var(--color-hallmark-ink)] flex-shrink-0"
                            />
                        ) : (
                            <div className="w-14 h-14 bg-[var(--color-hallmark-ink)] flex items-center justify-center flex-shrink-0 p-1.5">
                                <img src="/logo.png" alt="IN THE HAUS" className="w-full h-full object-contain invert" />
                            </div>
                        )}
                        <div className="flex flex-col justify-center">
                            <h1 className="text-2xl font-[var(--font-display)] font-bold text-[var(--color-hallmark-ink)] tracking-widest uppercase leading-none">
                                {shopName}
                            </h1>
                            <p className="text-[var(--color-hallmark-ink-muted)] font-mono font-bold text-[10px] tracking-widest uppercase mt-2 leading-normal">{shopKind}</p>
                        </div>
                    </div>

                    {/* Tabular Metadata Grid */}
                    <div className="grid grid-cols-2 divide-x divide-y divide-[var(--color-hallmark-rule)] font-[var(--font-body)] text-[10px] text-[var(--color-hallmark-ink)] uppercase font-semibold tracking-wider">
                        <div className="p-3 flex flex-col gap-1">
                            <span className={`text-[var(--color-hallmark-ink-muted)] font-mono ${nativeLabels ? 'text-[11px]' : 'text-[9px]'}`}>{lt('statusLabel')}</span>
                            <span className="flex items-center gap-1.5 text-xs font-bold">
                                <span className="w-2 h-2 bg-emerald-500 border border-[var(--color-hallmark-rule)]" />
                                {lt('openDaily')}
                            </span>
                        </div>
                        <div className="p-3 flex flex-col gap-1">
                            <span className={`text-[var(--color-hallmark-ink-muted)] font-mono ${nativeLabels ? 'text-[11px]' : 'text-[9px]'}`}>{lt('hoursLabel')}</span>
                            <span className="text-xs font-bold">{hoursShort.split(/\s?(?=[(（])/).flatMap((part, i) => [i ? ' ' : null, <span key={i} className="whitespace-nowrap">{part}</span>])}</span>
                        </div>
                        <div className="p-3 flex flex-col gap-1 col-span-2 border-t border-[var(--color-hallmark-rule)]">
                            <span className={`text-[var(--color-hallmark-ink-muted)] font-mono ${nativeLabels ? 'text-[11px]' : 'text-[9px]'}`}>{lt('locLabel')}</span>
                            <span className="text-xs font-bold normal-case leading-relaxed">{locationText}</span>
                        </div>
                    </div>

                    {/* Live Check-in Ticker CTA */}
                    <a
                        href="/link/hauscheckin"
                        className="w-full bg-[var(--color-hallmark-ink)] text-[var(--color-hallmark-paper)] p-4 flex items-center justify-between hover:bg-neutral-800 transition-colors cursor-pointer group border-t border-[var(--color-hallmark-rule)]"
                    >
                        <span className="flex items-center gap-2">
                            <span className="relative flex h-2 w-2">
                                <span className="animate-ping absolute inline-flex h-full w-full bg-emerald-400 opacity-75"></span>
                                <span className="relative inline-flex h-2 w-2 bg-emerald-500 border border-[var(--color-hallmark-paper)]"></span>
                            </span>
                            <span className="font-mono text-[10px] font-extrabold uppercase tracking-widest text-[var(--color-hallmark-paper)]">
                                LIVE STREAM
                            </span>
                        </span>
                        <span className="font-[var(--font-body)] font-bold text-xs flex items-center gap-1">
                            <span>{lt('seeGuestPhotos')}</span> <span className="font-mono font-bold">➔</span>
                        </span>
                    </a>

                    {/* ─── QUICK ACTIONS: DIRECT ONLINE SERVICES (TABULAR GRID) ─── */}
                    <div className="grid grid-cols-2 divide-x divide-[var(--color-hallmark-rule)] border-t border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper)] select-none">
                        <a
                            href={getPreservedQueryUrl('/booking')}
                            onClick={handleBookingClick}
                            className="p-3.5 sm:p-4 flex flex-col justify-between gap-1 bg-[var(--color-hallmark-paper)] hover:bg-[var(--color-hallmark-paper-dark)] transition-colors group cursor-pointer"
                            id="cta-quick-booking"
                        >
                            <div className="flex items-center justify-between">
                                <span className="text-[9px] font-mono font-bold tracking-widest text-[var(--color-hallmark-ink-muted)] group-hover:text-[var(--color-hallmark-ink)] uppercase">
                                    // RESERVATION
                                </span>
                                <span className="font-mono text-xs font-bold text-[var(--color-hallmark-ink)] group-hover:translate-x-0.5 transition-transform">➔</span>
                            </div>
                            <div>
                                <span className="font-[var(--font-body)] font-bold text-xs sm:text-[13px] text-[var(--color-hallmark-ink)] block leading-tight">
                                    {lt('bookAhead')}
                                </span>
                                <span className="font-mono text-[9px] font-bold text-[var(--color-hallmark-ink-muted)] tracking-wider block mt-0.5">
                                    BOOK A TABLE
                                </span>
                            </div>
                        </a>

                        <a
                            href={getPreservedQueryUrl('/pickup')}
                            onClick={handlePickupClick}
                            className="p-3.5 sm:p-4 flex flex-col justify-between gap-1 bg-[var(--color-hallmark-paper)] hover:bg-[var(--color-hallmark-paper-dark)] transition-colors group cursor-pointer"
                            id="cta-quick-pickup"
                        >
                            <div className="flex items-center justify-between">
                                <span className="text-[9px] font-mono font-bold tracking-widest text-[var(--color-hallmark-ink-muted)] group-hover:text-[var(--color-hallmark-ink)] uppercase">
                                    // SELF-PICKUP
                                </span>
                                <span className="font-mono text-xs font-bold text-[var(--color-hallmark-ink)] group-hover:translate-x-0.5 transition-transform">➔</span>
                            </div>
                            <div>
                                <span className="font-[var(--font-body)] font-bold text-xs sm:text-[13px] text-[var(--color-hallmark-ink)] block leading-tight">
                                    {lt('pickupAhead')}
                                </span>
                                <span className="font-mono text-[9px] font-bold text-[var(--color-hallmark-ink-muted)] tracking-wider block mt-0.5">
                                    PICK UP ONLINE
                                </span>
                            </div>
                        </a>
                    </div>
                </header>

                {/* ─── SECTION CONTROLS (Tabular Structure) ─── */}
                <div className="grid grid-cols-3 border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper)] sticky top-0 z-30 select-none divide-x divide-[var(--color-hallmark-rule)]">
                    <button
                        onClick={() => setActiveSection('menu')}
                        className={`py-4 flex items-center justify-center gap-2 font-mono text-xs font-bold tracking-widest cursor-pointer transition-colors ${activeSection === 'menu' ? 'bg-[var(--color-hallmark-ink)] text-[var(--color-hallmark-paper)]' : 'bg-transparent text-[var(--color-hallmark-ink-muted)] hover:bg-[var(--color-hallmark-paper-dark)] hover:text-[var(--color-hallmark-ink)]'}`}
                    >
                        {activeSection === 'menu' && <span className="text-[var(--color-brand)] font-black">*</span>}
                        {lt('tabMenu')}
                    </button>
                    <button
                        onClick={() => {
                            setActiveSection('atmosphere');
                            trackAtmosphereClick('/link');
                        }}
                        className={`py-4 flex items-center justify-center gap-2 font-mono text-xs font-bold tracking-widest cursor-pointer transition-colors ${activeSection === 'atmosphere' ? 'bg-[var(--color-hallmark-ink)] text-[var(--color-hallmark-paper)]' : 'bg-transparent text-[var(--color-hallmark-ink-muted)] hover:bg-[var(--color-hallmark-paper-dark)] hover:text-[var(--color-hallmark-ink)]'}`}
                    >
                        {activeSection === 'atmosphere' && <span className="text-[var(--color-brand)] font-black">*</span>}
                        {lt('tabVibe')}
                    </button>
                    <button
                        onClick={() => setActiveSection('connect')}
                        className={`py-4 flex items-center justify-center gap-2 font-mono text-xs font-bold tracking-widest cursor-pointer transition-colors ${activeSection === 'connect' ? 'bg-[var(--color-hallmark-ink)] text-[var(--color-hallmark-paper)]' : 'bg-transparent text-[var(--color-hallmark-ink-muted)] hover:bg-[var(--color-hallmark-paper-dark)] hover:text-[var(--color-hallmark-ink)]'}`}
                    >
                        {activeSection === 'connect' && <span className="text-[var(--color-brand)] font-black">*</span>}
                        {lt('tabConnect')}
                    </button>
                </div>

                {/* ─── SECTION 1: MENU & SIGNATURES ─── */}
                {activeSection === 'menu' && (
                    <div className="space-y-6 flex-grow animate-fade-in">
                        
                        {/* Signatures */}
                        {signatures.length > 0 && (
                            <section className="border-b border-[var(--color-hallmark-rule)]">
                                <div className="flex items-center justify-between p-3 border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper-dark)]">
                                    <h3 className="font-mono text-xs font-bold uppercase tracking-widest text-[var(--color-hallmark-ink)]">
                                        {lt('signatureDishes')}
                                    </h3>
                                    <span className="text-[10px] font-mono bg-[var(--color-hallmark-ink)] text-[var(--color-hallmark-paper)] px-2 py-0.5 font-bold uppercase tracking-wider border border-[var(--color-hallmark-ink)]">
                                        {lt('recommended')}
                                    </span>
                                </div>
                                <div className={`grid ${signatures.length === 1 ? 'grid-cols-1' : signatures.length === 2 ? 'grid-cols-2 divide-x divide-[var(--color-hallmark-rule)]' : 'grid-cols-3 divide-x divide-[var(--color-hallmark-rule)]'}`}>
                                    {signatures.map((dish, i) => (
                                        <div 
                                            key={i} 
                                            className="flex flex-col group cursor-pointer bg-[var(--color-hallmark-paper)]"
                                            onClick={() => setSelectedLightbox({ type: 'menu', url: dish.img })}
                                        >
                                            <div className="aspect-square relative overflow-hidden bg-neutral-100 border-b border-[var(--color-hallmark-rule)]">
                                                <img 
                                                    src={optimizeImageUrl(dish.img, 400)} 
                                                    alt={localizeSignature(settings, dish.index, dish.name, lang)} 
                                                    className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300" 
                                                    fetchPriority="high"
                                                    loading="eager"
                                                    decoding="async"
                                                    width="160"
                                                    height="160"
                                                />
                                            </div>
                                            <div className="p-3 flex-grow flex flex-col justify-between gap-2">
                                                <p className="font-[var(--font-body)] font-bold text-xs leading-normal text-[var(--color-hallmark-ink)]">{localizeSignature(settings, dish.index, dish.name, lang)}</p>
                                                <p className="font-mono text-[11px] font-bold text-[var(--color-hallmark-ink-muted)]">฿{dish.price}</p>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </section>
                        )}

                        {/* Specialties List */}
                        {featuredMenuItems.length > 0 && (
                            <section className="border-b border-[var(--color-hallmark-rule)]">
                                <div className="flex items-center justify-between p-3 border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper-dark)]">
                                    <h3 className="font-mono text-xs font-bold uppercase tracking-widest text-[var(--color-hallmark-ink)]">
                                        {lt('specialties')}
                                    </h3>
                                    <span className="font-mono text-[10px] text-[var(--color-hallmark-ink-muted)]">
                                        {lt('itemCount', { n: featuredMenuItems.length })}
                                    </span>
                                </div>
                                
                                <div className="divide-y divide-[var(--color-hallmark-rule)]">
                                    {featuredMenuItems.map((item, idx) => (
                                        <MenuListItem key={item.id} item={item} index={idx} lang={lang} onImageClick={(url) => setSelectedLightbox({ type: 'menu', url })} />
                                    ))}
                                </div>
                                
                                {/* Accordion Toggle Button */}
                                <div>
                                    <button
                                        onClick={() => {
                                            const next = !showAllMenu;
                                            setShowAllMenu(next);
                                            if (next) trackFullMenuClick('/link');
                                        }}
                                        className="w-full p-4 bg-[var(--color-hallmark-ink)] text-[var(--color-hallmark-paper)] hover:bg-neutral-800 transition-colors font-mono text-[11px] font-bold uppercase tracking-widest cursor-pointer"
                                    >
                                        {showAllMenu ? lt('closeFullMenu') : lt('viewFullMenu')}
                                    </button>
                                </div>
                            </section>
                        )}

                        {/* Full Menu Accordion Content */}
                        {showAllMenu && (
                            <div className="w-full overflow-hidden border-b border-[var(--color-hallmark-rule)] animate-fade-in transition-all duration-300">
                                {menuCategories.filter(category => category.staff_only !== true).map((category) => {
                                    const categoryItems = menuItems.filter(item => item.category_id === category.id);
                                    if (categoryItems.length === 0) return null;

                                    return (
                                        <div key={category.id} className="border-t border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper)] animate-fade-in first:border-t-0">
                                            <div className="p-3 border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper-dark)] flex justify-between items-center">
                                                <span className="font-mono text-xs font-bold tracking-widest text-[var(--color-hallmark-ink)] uppercase">
                                                    {loc(category)}
                                                </span>
                                                <span className="font-mono text-[10px] text-[var(--color-hallmark-ink-muted)]">
                                                    {lt('itemCount', { n: categoryItems.length })}
                                                </span>
                                            </div>
                                            <div className="divide-y divide-[var(--color-hallmark-rule)]">
                                                {categoryItems.map((item, idx) => (
                                                    <MenuListItem key={item.id} item={item} index={idx} lang={lang} onImageClick={(url) => setSelectedLightbox({ type: 'menu', url })} />
                                                ))}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}

                        {/* Original Booklet Menu trigger */}
                        {(promoMenuImages.length > 0 || regularMenuImages.length > 0) && (
                            <section className="border-b border-[var(--color-hallmark-rule)]">
                                <button
                                    onClick={() => {
                                        handleBookletClick();
                                        setSelectedLightbox({
                                            type: 'booklet_slider',
                                            urls: activeTab === 'promo' ? promoMenuImages : regularMenuImages
                                        });
                                    }}
                                    className="w-full bg-[var(--color-hallmark-paper-dark)] p-4 flex flex-col items-center justify-center gap-1 hover:bg-[var(--color-hallmark-ink)] hover:text-[var(--color-hallmark-paper)] group transition-colors cursor-pointer"
                                >
                                    <span className={`${labelSize} font-mono text-[var(--color-hallmark-ink-muted)] font-bold uppercase group-hover:text-[var(--color-hallmark-paper)] transition-colors`}>
                                        {lt('bookletLabel')}
                                    </span>
                                    <span className="font-[var(--font-body)] font-bold text-xs flex items-center gap-1.5 mt-1">
                                        {lt('openBooklet')} <span className="font-mono">➔</span>
                                    </span>
                                </button>
                            </section>
                        )}

                        {/* Ready to Dine / Online Service Prompt */}
                        <section className="border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper)] select-none">
                            <div className="p-3 border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper-dark)] flex items-center justify-between">
                                <h3 className="font-mono text-xs font-bold uppercase tracking-widest text-[var(--color-hallmark-ink)]">
                                    {lt('readyPrompt')}
                                </h3>
                                <span className="font-mono text-[9px] text-[var(--color-hallmark-ink-muted)] uppercase">
                                    // DIRECT SERVICES
                                </span>
                            </div>
                            <div className="grid grid-cols-2 divide-x divide-[var(--color-hallmark-rule)]">
                                <a
                                    href={getPreservedQueryUrl('/booking')}
                                    onClick={handleBookingClick}
                                    className="p-3.5 bg-[var(--color-hallmark-paper)] hover:bg-[var(--color-hallmark-paper-dark)] text-center transition-colors cursor-pointer group"
                                >
                                    <span className="font-[var(--font-body)] font-bold text-xs text-[var(--color-hallmark-ink)] block">
                                        {lt('bookAhead')}
                                    </span>
                                    <span className="font-mono text-[9px] text-[var(--color-hallmark-ink-muted)] group-hover:text-[var(--color-hallmark-ink)] font-bold uppercase tracking-wider block mt-0.5">
                                        BOOK TABLE ➔
                                    </span>
                                </a>
                                <a
                                    href={getPreservedQueryUrl('/pickup')}
                                    onClick={handlePickupClick}
                                    className="p-3.5 bg-[var(--color-hallmark-paper)] hover:bg-[var(--color-hallmark-paper-dark)] text-center transition-colors cursor-pointer group"
                                >
                                    <span className="font-[var(--font-body)] font-bold text-xs text-[var(--color-hallmark-ink)] block">
                                        {lt('pickupAhead')}
                                    </span>
                                    <span className="font-mono text-[9px] text-[var(--color-hallmark-ink-muted)] group-hover:text-[var(--color-hallmark-ink)] font-bold uppercase tracking-wider block mt-0.5">
                                        PICK UP ➔
                                    </span>
                                </a>
                            </div>
                        </section>
                        
                    </div>
                )}

                {/* ─── SECTION 2: VIBE / ATMOSPHERE ─── */}
                {activeSection === 'atmosphere' && (
                    <div className="space-y-6 flex-grow animate-fade-in">
                        {/* Official Atmosphere Photos */}
                        {atmImages.length > 0 && (
                            <div className="border-b border-[var(--color-hallmark-rule)]">
                                <div className="flex items-center justify-between p-3 border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper-dark)]">
                                    <h3 className="font-mono text-xs font-bold uppercase tracking-widest text-[var(--color-hallmark-ink)]">
                                        {lt('atmosphere')}
                                    </h3>
                                    <span className="font-mono text-[10px] text-[var(--color-hallmark-ink-muted)]">
                                        {lt('viewCount', { n: atmImages.length })}
                                    </span>
                                </div>
                                
                                <div className="grid grid-cols-2 divide-x divide-y divide-[var(--color-hallmark-rule)]">
                                    {atmImages.map((url, i) => (
                                        <div
                                            key={i}
                                            onClick={() => {
                                                trackAtmosphereClick('/link');
                                                setSelectedLightbox({ type: 'atm', url });
                                            }}
                                            className="bg-[var(--color-hallmark-paper)] cursor-pointer aspect-square overflow-hidden group flex"
                                        >
                                            <img 
                                                src={optimizeImageUrl(url, 500)} 
                                                alt={`Atmosphere ${i + 1}`} 
                                                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" 
                                                loading="lazy"
                                                decoding="async"
                                            />
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}


                        {/* Customer Live Dining Moments */}
                        {(() => {
                            const foodKw = ['อาหาร', 'ข้าว', 'dinner', 'กิน', 'อร่อย', 'จาน', 'มื้อ', 'แกง', '🥩', '🍽️', '🍛', '🍲', '☕', '🍺', '🥘', 'คั่วกลิ้ง', 'เซต'];
                            const diningOnly = customerCheckins.filter(c => foodKw.some(kw => (c.text || '').toLowerCase().includes(kw)));
                            const list = diningOnly.length > 0 ? diningOnly.slice(0, 8) : customerCheckins.slice(0, 6);
                            if (list.length === 0) return null;
                            return (
                                <div className="border-b border-[var(--color-hallmark-rule)]">
                                    <div className="flex items-center justify-between p-3 border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper-dark)]">
                                        <h3 className="font-mono text-xs font-bold uppercase tracking-widest text-[var(--color-hallmark-ink)]">
                                            {lt('diningMoments')}
                                        </h3>
                                        <span className="font-mono text-[10px] text-white bg-[#10B981] px-2 py-0.5 font-bold uppercase tracking-wider">
                                            {lt('realExperiences')}
                                        </span>
                                    </div>
                                    <div className="grid grid-cols-2 divide-x divide-y divide-[var(--color-hallmark-rule)]">
                                        {list.map((checkin, i) => (
                                            <div
                                                key={i}
                                                onClick={() => {
                                                    trackAtmosphereClick('/link');
                                                    setSelectedLightbox({ type: 'checkin', item: checkin });
                                                }}
                                                className="bg-[var(--color-hallmark-paper)] cursor-pointer relative group aspect-square overflow-hidden flex"
                                            >
                                                <img 
                                                    src={optimizeImageUrl(checkin.image_url, 400)} 
                                                    alt={`Dining Moment ${i + 1}`} 
                                                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" 
                                                    loading="lazy"
                                                    decoding="async"
                                                />
                                                {checkin.text && (
                                                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/40 to-transparent p-2 pt-5 pointer-events-none">
                                                        <p className="text-white text-[10px] line-clamp-2 leading-tight drop-shadow">{checkin.text}</p>
                                                    </div>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            );
                        })()}
                    </div>
                )}

                {/* ─── SECTION 3: CONNECT / LINKS ─── */}
                {activeSection === 'connect' && (
                    <div className="space-y-4 flex-grow animate-fade-in">
                        {/* Direct Online Services */}
                        <div className="divide-y divide-[var(--color-hallmark-rule)] border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper-dark)]">
                            <div className="p-3 border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper)] flex items-center justify-between">
                                <h3 className="font-mono text-xs font-bold uppercase tracking-widest text-[var(--color-hallmark-ink)]">
                                    {lt('onlineServices')}
                                </h3>
                                <span className="text-[9px] font-mono text-[var(--color-brand)] bg-[var(--color-hallmark-ink)] px-2 py-0.5 font-bold uppercase">
                                    DIRECT WEB APP
                                </span>
                            </div>
                            
                            <LinkCard 
                                href={getPreservedQueryUrl('/booking')}
                                onClick={handleBookingClick}
                                title={lt('linkBooking')} 
                                bg="bg-[var(--color-hallmark-ink)] text-[var(--color-hallmark-paper)] hover:bg-neutral-800" 
                                wide 
                                internal
                                id="cta-connect-booking"
                            />

                            <LinkCard 
                                href={getPreservedQueryUrl('/pickup')}
                                onClick={handlePickupClick}
                                title={lt('linkPickup')} 
                                bg="bg-[var(--brand-plum)] text-[var(--cream)] hover:bg-[var(--brand-plum-2)] font-black" 
                                wide 
                                internal
                                id="cta-connect-pickup"
                            />
                        </div>

                        {/* LINE & Phone Contact */}
                        <div className="divide-y divide-[var(--color-hallmark-rule)] border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper-dark)]">
                            <div className="p-3 border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper)]">
                                <h3 className="font-mono text-xs font-bold uppercase tracking-widest text-[var(--color-hallmark-ink)]">
                                    {lt('lineAndPhone')}
                                </h3>
                            </div>
                            
                            <LinkCard 
                                href={lineUrl} 
                                title={lineTitle} 
                                bg="bg-[#06C755] text-white hover:bg-[#05b34c]" 
                                wide 
                                onClick={handleLineClick}
                            />
                            
                            <LinkCard 
                                href="tel:+66985284217" 
                                title={lt('linkPhone', { phone: phoneDisplay })} 
                                bg="bg-[var(--color-hallmark-paper)] text-[var(--color-hallmark-ink)] hover:bg-[var(--color-hallmark-paper-dark)]" 
                                wide 
                                onClick={handleCallClick}
                            />
                        </div>

                        {/* Social Media */}
                        <div className="divide-y divide-[var(--color-hallmark-rule)] border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper-dark)]">
                            <div className="p-3 border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper)]">
                                <h3 className="font-mono text-xs font-bold uppercase tracking-widest text-[var(--color-hallmark-ink)]">
                                    {lt('socialMedia')}
                                </h3>
                            </div>
                            
                            <LinkCard 
                                href={igUrl} 
                                title={settings?.link_title_2 || "INSTAGRAM // @inthehausth"} 
                                bg="bg-[var(--color-hallmark-paper)] text-[var(--color-hallmark-ink)] hover:bg-[var(--color-hallmark-paper-dark)]" 
                                wide 
                            />
                            
                            <LinkCard 
                                href={fbUrl} 
                                title={settings?.link_title_3 || "FACEBOOK // IN THE HAUS"} 
                                bg="bg-[var(--color-hallmark-paper)] text-[var(--color-hallmark-ink)] hover:bg-[var(--color-hallmark-paper-dark)]" 
                                wide 
                            />
                        </div>

                        {/* Delivery Service */}
                        <div className="divide-y divide-[var(--color-hallmark-rule)] border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper-dark)]">
                            <div className="p-3 border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper)]">
                                <h3 className="font-mono text-xs font-bold uppercase tracking-widest text-[var(--color-hallmark-ink)]">
                                    {lt('delivery')}
                                </h3>
                            </div>
                            <LinkCard 
                                href="https://lin.ee/8uqmIzZ" 
                                title={lt('linkLineman')} 
                                bg="bg-[var(--color-hallmark-ink)] text-[var(--color-hallmark-paper)] hover:bg-neutral-800" 
                                wide 
                                id="cta-lineman" 
                            />
                        </div>

                        {/* Information Hub */}
                        <div className="divide-y divide-[var(--color-hallmark-rule)] border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper-dark)]">
                            <div className="p-3 border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper)]">
                                <h3 className="font-mono text-xs font-bold uppercase tracking-widest text-[var(--color-hallmark-ink)]">
                                    {lt('infoHub')}
                                </h3>
                            </div>
                            <LinkCard 
                                href="/qa" 
                                title={lt('linkQa')} 
                                bg="bg-[var(--color-hallmark-paper)] text-[var(--color-hallmark-ink)] hover:bg-[var(--color-hallmark-paper-dark)]" 
                                wide 
                                internal 
                                id="cta-qa" 
                            />
                            <LinkCard 
                                href="/link/hauscheckin" 
                                title={lt('linkCheckin')} 
                                bg="bg-[var(--color-brand)] text-white hover:opacity-90 font-bold" 
                                wide 
                                internal 
                                id="cta-checkin" 
                            />
                        </div>

                        {/* Address & Navigation Map (Unified Launch Map) */}
                        <div className="border-b border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper)] divide-y divide-[var(--color-hallmark-rule)]">
                            <div className="p-3 bg-[var(--color-hallmark-paper-dark)] flex items-center justify-between">
                                <h3 className="font-mono text-xs font-bold uppercase tracking-widest text-[var(--color-hallmark-ink)]">
                                    {lt('locationMap')}
                                </h3>
                                <span className="font-mono text-[10px] text-[var(--color-hallmark-ink-muted)]">
                                    {lt('city')}
                                </span>
                            </div>
                            <div className="p-4 bg-[var(--color-hallmark-paper)] font-mono text-xs text-[var(--color-hallmark-ink)] space-y-2">
                                <p className="font-[var(--font-body)] font-bold text-sm leading-relaxed">{locationText}</p>
                                <div className="pt-2 flex flex-col gap-1 text-[11px] text-[var(--color-hallmark-ink-muted)] font-bold">
                                    <p>{lt('telLabel')}: <a href="tel:+66985284217" onClick={handleCallClick} className="underline hover:opacity-80">{phoneDisplay}</a></p>
                                    <p>{lt('openLabel')}: {lang === 'th' ? thaiHours : hours}</p>
                                </div>
                            </div>
                            
                            <a
                                href={mapUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={handleDirectionsClick}
                                className="w-full py-4 bg-[var(--color-hallmark-ink)] text-[var(--color-hallmark-paper)] font-mono text-xs font-bold uppercase tracking-widest hover:bg-neutral-800 transition-colors flex items-center justify-center gap-2 cursor-pointer text-center"
                            >
                                <Navigation size={14} /> {lt('launchMap')}
                            </a>
                        </div>
                        
                    </div>
                )}

                {/* ─── TAGS ─── */}
                <div className="py-4 border-t border-[var(--color-hallmark-rule)] mt-8">
                    <div className="flex flex-wrap justify-center gap-1.5">
                        {tags.map(tag => (
                            <span key={tag} className="px-2.5 py-1 border border-[var(--color-hallmark-rule)] bg-[var(--color-hallmark-paper-dark)] text-[var(--color-hallmark-ink-muted)] rounded-sm text-[9px] font-mono tracking-wider">
                                {tag}
                            </span>
                        ))}
                    </div>
                </div>

            </div>

            {/* ─── FOOTER ─── */}
            <footer className="bg-[var(--color-hallmark-paper)] text-[var(--color-hallmark-ink-muted)] py-8 w-full mt-auto pb-28 border-t border-[var(--color-hallmark-rule)]">
                <div className="max-w-[420px] mx-auto px-4 flex flex-col items-center text-center gap-2.5">
                    <p className="font-mono text-[9px] font-bold tracking-[0.22em] text-[var(--color-hallmark-ink)] uppercase">
                        // {shopName}
                    </p>
                    <p className="font-[var(--font-body)] text-[9.5px] text-[var(--color-hallmark-ink-muted)] tracking-wider">
                        {lt('footerTagline')}
                    </p>
                    
                    <div className="h-px w-8 bg-[var(--color-hallmark-rule)] my-1" />
                    
                    {/* SEO Information (Subtle / Centered / Minimalist Dieter Rams) */}
                    <div className="w-full text-center font-[var(--font-body)] text-[8.5px] leading-relaxed text-[var(--color-hallmark-ink-muted)]">
                        <p>{lt('footerAbout')}</p>
                    </div>

                    <div className="h-px w-8 bg-[var(--color-hallmark-rule)] my-1" />

                    <p className="font-mono text-[8px] text-[var(--color-hallmark-ink-muted)] uppercase tracking-widest">
                        © {new Date().getFullYear()} IN THE HAUS · NAKHON PHANOM
                    </p>
                </div>
            </footer>

            {/* ─── STICKY CONTACT BAR ─── */}
            <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 w-[92%] max-w-[440px] p-2 bg-[var(--color-hallmark-paper)] border border-[var(--color-hallmark-ink)] rounded-sm shadow-md flex gap-2 pb-safe">
                <a 
                    href={lineUrl} 
                    target="_blank" 
                    rel="noopener noreferrer"
                    onClick={handleLineClick}
                    className={`flex-1 bg-[#00873e] text-white hover:opacity-90 rounded-sm py-2.5 px-2 flex items-center justify-center gap-1.5 ${nativeLabels ? 'text-[11px]' : 'text-[9px]'} font-mono font-bold tracking-wider uppercase leading-normal transition-colors cursor-pointer`}
                >
                    <MessageCircle size={12} /> {lt('barLine')}
                </a>
                <a 
                    href={mapUrl}
                    target="_blank" 
                    rel="noopener noreferrer"
                    onClick={handleDirectionsClick}
                    className={`flex-1 bg-[var(--color-hallmark-paper-dark)] text-[var(--color-hallmark-ink)] hover:bg-neutral-200 border border-[var(--color-hallmark-rule)] rounded-sm py-2.5 px-2 flex items-center justify-center gap-1.5 ${nativeLabels ? 'text-[11px]' : 'text-[9px]'} font-mono font-bold tracking-wider uppercase leading-normal transition-colors cursor-pointer`}
                >
                    <Navigation size={12} /> {lt('barDirections')}
                </a>
                <a 
                    href="tel:+66985284217" 
                    onClick={handleCallClick}
                    className={`flex-1 bg-[var(--color-hallmark-ink)] text-[var(--color-hallmark-paper)] hover:bg-neutral-800 rounded-sm py-2.5 px-2 flex items-center justify-center gap-1.5 ${nativeLabels ? 'text-[11px]' : 'text-[9px]'} font-mono font-bold tracking-wider uppercase leading-normal transition-colors cursor-pointer`}
                >
                    <Phone size={12} /> {lt('barCall')}
                </a>
            </div>

            {/* ─── LIGHTBOX MODAL ─── */}
            {selectedLightbox && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center bg-black/95 p-4 cursor-pointer select-none overflow-y-auto animate-fade-in"
                    onClick={() => setSelectedLightbox(null)}
                >
                    <button
                        onClick={() => setSelectedLightbox(null)}
                        className="absolute top-4 right-4 w-9 h-9 bg-white/10 hover:bg-white/20 transition-colors rounded-sm flex items-center justify-center text-white backdrop-blur-md cursor-pointer text-sm font-mono font-bold z-50"
                    >
                        [X]
                    </button>

                    {selectedLightbox.type === 'booklet_slider' ? (
                        <Suspense fallback={
                            <div className="w-full max-w-lg bg-[var(--color-hallmark-paper)] rounded-sm p-8 flex items-center justify-center">
                                <div className="w-6 h-6 border-2 border-neutral-800 border-t-transparent rounded-full animate-spin" />
                            </div>
                        }>
                            <AdsBookletModal
                                activeTab={activeTab}
                                setActiveTab={setActiveTab}
                                activeMenuIndex={activeMenuIndex}
                                setActiveMenuIndex={setActiveMenuIndex}
                                regularMenuImages={regularMenuImages}
                                promoMenuImages={promoMenuImages}
                                menuImageLoading={menuImageLoading}
                                setMenuImageLoading={setMenuImageLoading}
                                optimizeImageUrl={optimizeImageUrl}
                                onClose={() => setSelectedLightbox(null)}
                            />
                        </Suspense>
                    ) : selectedLightbox.type === 'checkin' ? (
                        <div 
                            className="w-full max-w-sm bg-[var(--color-hallmark-paper)] rounded-sm p-4 border border-[var(--color-hallmark-ink)] flex flex-col z-40 relative my-8 text-[var(--color-hallmark-ink)] cursor-default select-text" 
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="flex justify-between items-center w-full mb-3 pb-2 border-b border-[var(--color-hallmark-rule)]">
                                <span className="font-mono text-[9px] font-bold text-[var(--color-brand)] uppercase tracking-wider">
                                    // CUSTOMER CHECK-IN
                                </span>
                                <button 
                                    onClick={() => setSelectedLightbox(null)}
                                    className="text-[9px] font-mono font-bold hover:text-[var(--color-brand)] cursor-pointer text-[var(--color-hallmark-ink)] bg-transparent border-0 outline-none"
                                >
                                    [ CLOSE ]
                                </button>
                            </div>

                            {/* Header with customer name and platform */}
                            <div className="flex items-center justify-between gap-3 mb-3">
                                <div className="flex items-center gap-2">
                                    <div className="w-6 h-6 rounded-full bg-neutral-800 flex items-center justify-center text-[10px] text-white font-mono font-bold">
                                        {selectedLightbox.item.user_name?.slice(0, 1).toUpperCase() || 'C'}
                                    </div>
                                    <div className="flex flex-col">
                                        <span className="text-xs font-bold font-mono tracking-tight leading-none">
                                            {selectedLightbox.item.user_name || 'Customer'}
                                        </span>
                                        {(selectedLightbox.item.user_handle || selectedLightbox.item.user_username) && (
                                            <span className="text-[9px] text-[var(--color-hallmark-ink-muted)] leading-none mt-0.5">
                                                {(selectedLightbox.item.user_handle || selectedLightbox.item.user_username).startsWith('@') ? (selectedLightbox.item.user_handle || selectedLightbox.item.user_username) : `@${selectedLightbox.item.user_handle || selectedLightbox.item.user_username}`}
                                            </span>
                                        )}
                                    </div>
                                </div>
                                <div className="flex items-center gap-1 bg-neutral-100 px-2 py-0.5 rounded-sm border border-[var(--color-hallmark-rule)]">
                                    {selectedLightbox.item.source === 'instagram' && <Instagram size={10} className="text-[#E1306C]" />}
                                    {selectedLightbox.item.source === 'facebook' && <Facebook size={10} className="text-[#1877F2]" />}
                                    {selectedLightbox.item.source === 'google' && <Star size={10} className="text-[#F4B400] fill-[#F4B400]" />}
                                    <span className="text-[8px] font-mono font-bold uppercase tracking-wider text-neutral-600">
                                        {selectedLightbox.item.source}
                                    </span>
                                </div>
                            </div>

                            {/* Main image */}
                            <div className="relative w-full aspect-[4/5] rounded-sm overflow-hidden border border-[var(--color-hallmark-rule)] bg-black mb-3">
                                <img 
                                    src={optimizeImageUrl(selectedLightbox.item.image_url, 600)} 
                                    alt="Customer Check-in" 
                                    className="w-full h-full object-cover"
                                />
                            </div>

                            {/* Review content */}
                            {selectedLightbox.item.text && (
                                <p className="text-[11px] text-[var(--color-hallmark-ink)] leading-relaxed italic border-l-2 border-[var(--color-brand)] pl-2 mb-4 font-medium font-[var(--font-body)]">
                                    "{selectedLightbox.item.text}"
                                </p>
                            )}

                            {/* Check-in Wall CTA */}
                            <a 
                                href="/link/hauscheckin"
                                className="w-full bg-[var(--color-brand)] text-white border border-[var(--color-hallmark-rule)] rounded-sm py-2.5 flex items-center justify-center gap-1.5 font-mono text-[11px] font-extrabold tracking-wider uppercase hover:opacity-90 transition-all cursor-pointer mt-2 text-center"
                            >
                                <Compass size={13} />
                                <span>{lt('openCheckinWall')}</span>
                            </a>
                        </div>
                    ) : (
                        <img
                            src={optimizeImageUrl(selectedLightbox.url, 1200)}
                            alt="Zoomed View"
                            className="max-w-full max-h-[85vh] object-contain rounded-sm border border-[var(--color-hallmark-rule)] bg-black animate-fade-in"
                            onClick={(e) => e.stopPropagation()}
                        />
                    )}
                </div>
            )}

            {/* ─── VERCEL ANALYTICS ─── */}
            <Analytics />

        </div>
    );
}

// ─── HELPER SUB-COMPONENTS ───

// Menu List Item Component (Tabular Version with Strict 1:1 Aspect-Square Images)
function MenuListItem({ item, index, lang = 'th', onImageClick }) {
    const isRecommended = item.is_recommended === true;
    const name = localizeField(item, 'name', lang);
    // Thai view shows the Thai description; translated views show only a translated one
    const description = lang === 'th' ? item.description : (item[`description_${lang}`] || item.description_en || '');

    const renderDescription = (desc) => {
        if (!desc) return null;
        const lines = String(desc).trim().split('\n');
        return lines.map((line, idx) => {
            const trimmed = line.trim();
            if (!trimmed) return null;
            if (/^(cocktail|coctail|mocktail)\s*\+\s*\d+/i.test(trimmed) || /^\+\s*\d+/.test(trimmed)) {
                return (
                    <span 
                        key={idx} 
                        className="inline-block font-mono text-[9px] font-bold text-[var(--color-hallmark-ink)] bg-[var(--color-hallmark-paper-dark)] border border-[var(--color-hallmark-rule)] px-1.5 py-0.5 rounded-2xs mb-1 tracking-wider mr-1.5 align-middle"
                    >
                        {trimmed}
                    </span>
                );
            }
            return (
                <span key={idx} className="block">
                    {trimmed}
                </span>
            );
        });
    };

    return (
        <div className="flex items-stretch min-h-[64px] border-b border-[var(--color-hallmark-rule)] last:border-0 group bg-[var(--color-hallmark-paper)] hover:bg-[var(--color-hallmark-paper-dark)] transition-colors">
            {/* Title & Description Cell */}
            <div className="flex-1 flex flex-col justify-center p-3 sm:p-3.5 border-r border-[var(--color-hallmark-rule)] min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="font-[var(--font-body)] font-bold text-xs sm:text-[13px] text-[var(--color-hallmark-ink)] leading-snug">
                        {name}
                    </h4>
                    {isRecommended && (
                        <span className="text-[8px] font-mono bg-[var(--color-hallmark-ink)] text-[var(--color-hallmark-paper)] font-bold px-1.5 py-0.5 uppercase tracking-wider">
                            REC
                        </span>
                    )}
                </div>
                {/* Translated view keeps the Thai name so guests can point it out to staff */}
                {name !== item.name && (
                    <p lang="th" className="text-[var(--color-hallmark-ink-muted)] text-[10px] leading-normal mt-0.5">{item.name}</p>
                )}
                {description && (
                    <div className="text-[var(--color-hallmark-ink-muted)] text-[10px] mt-1 line-clamp-4 leading-relaxed">
                        {renderDescription(description)}
                    </div>
                )}
            </div>
            
            {/* Price Cell */}
            <div className="flex items-center justify-center px-3 w-[64px] sm:w-[72px] flex-shrink-0 border-r border-[var(--color-hallmark-rule)]">
                <span className="font-mono font-bold text-xs text-[var(--color-hallmark-ink)]">฿{item.price}</span>
            </div>
            
            {/* Image Cell (Strict 1:1 Aspect-Ratio Square) */}
            <div className="w-[68px] sm:w-[76px] flex-shrink-0 flex items-center justify-center p-1.5 bg-[var(--color-hallmark-paper)]">
                {item.image_url ? (
                    <div 
                        onClick={() => onImageClick(item.image_url)}
                        className="w-full aspect-square bg-neutral-100 overflow-hidden cursor-pointer relative group-hover:brightness-95 transition-all border border-[var(--color-hallmark-rule)]"
                    >
                        <img 
                            src={optimizeImageUrl(item.image_url, 180)} 
                            alt={name} 
                            className="w-full h-full object-cover aspect-square"
                            loading={index !== undefined && index < 4 ? undefined : "lazy"}
                            fetchPriority={index !== undefined && index < 4 ? "high" : undefined}
                            decoding="async"
                        />
                        <div className="absolute inset-0 border border-transparent hover:border-[var(--color-hallmark-ink)] transition-colors pointer-events-none" />
                    </div>
                ) : (
                    <div className="w-full aspect-square bg-[var(--color-hallmark-paper-dark)] flex items-center justify-center border border-[var(--color-hallmark-rule)]">
                        <span className="font-mono text-[9px] text-[var(--color-hallmark-ink-muted)]">HAUS</span>
                    </div>
                )}
            </div>
        </div>
    );
}

// Link Card Component (Structural Grid Style)
function LinkCard({ href, title, bg, wide = false, internal = false, id, onClick }) {
    return (
        <a
            href={href}
            id={id}
            onClick={onClick}
            target={internal ? "_self" : "_blank"}
            rel={internal ? undefined : "noopener noreferrer"}
            className={`${bg} py-4 px-4 flex items-center justify-center transition-colors cursor-pointer ${wide ? 'w-full block text-center' : 'flex-1'} font-mono text-xs font-bold tracking-widest`}
        >
            <span className="whitespace-nowrap uppercase">{title}</span>
        </a>
    );
}
