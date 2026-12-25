import { createClient } from '@supabase/supabase-js'
import fs from 'fs'
import path from 'path'
import { LINK_CARDS } from './_link-cards.js'
import { LINK_CSS } from './_link-styles.js'

const supabaseUrl = 'https://lxfavbzmebqqsffgyyph.supabase.co'
const supabaseKey = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imx4ZmF2YnptZWJxcXNmZmd5eXBoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjU0MjI5MTMsImV4cCI6MjA4MDk5ODkxM30.oMFT06OnUFzrmGjGpW12jizbxvwcwFeKV7r6HykrLfI'

const supabase = createClient(supabaseUrl, supabaseKey)

// Food card layers (720 px WebP). LINK_CARDS_BASE overrides it for local QA before upload.
const LINK_CARDS_BASE = process.env.LINK_CARDS_BASE || `${supabaseUrl}/storage/v1/object/public/public-assets/link/cards/`

// In-memory cache for all page data (Settings, Menu Items, Categories, Checkins)
let cachedPageData = null
let cacheExpiry = 0
const CACHE_TTL_MS = 30 * 1000 // 30 seconds in-memory for instant freshness

// New hours start 8 Nov 2026 (Bangkok); see src/utils/storeHours.js
const getStoreHoursLabel = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date()) >= '2026-11-08'
    ? 'เปิดทุกวัน 11:00 - 21:30 น. (ปิดรับออเดอร์ 20:45 น.)'
    : 'เปิดทุกวัน 11:30 - 23:30 น. (ครัวปิด 22:00 น.)'

const DEFAULT_SETTINGS = {
    link_shop_name: "In the haus | ร้านในบ้าน นครพนม",
    link_shop_name_th: "ในบ้าน",
    link_subtitle: "We Make It Bold . จริตจัด รสชัดเต็ม · Real Southern Taste",
    get link_hours() { return getStoreHoursLabel() },
    link_location_text: "ตัวร้านตั้งอยู่บนถนนสุนทรวิจิตร ใกล้ลานพญาศรีสัตตนาคราช 2 นาที ริมโขง นครพนม",
    link_logo_url: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_logo_url_1778317272888.png",
    link_hero_url: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_hero_url_1795064259000.webp",
    link_atm_1: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_atm_1_1779018095588.jpg",
    link_atm_2: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_atm_2_1779018097248.jpg",
    link_atm_3: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_atm_3_1779018098211.jpg",
    link_atm_4: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_atm_4_1779018126269.jpg",
    link_atm_5: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_atm_5_1779018173547.jpg",
    link_atm_6: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_atm_6_1779018174516.jpg",
    link_atm_7: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_atm_7_1779018175504.jpg",
    link_atm_8: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_atm_8_1779018177875.jpg",
    link_atm_9: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_atm_9_1779018237977.jpg",
    link_atm_10: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_atm_10_1779018239268.jpg",
    link_sig_name_1: "แกงไตปลา (รสชัดเจน)",
    link_sig_price_1: "159",
    link_sig_img_1: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_sig_img_1_1795064259000.webp",
    link_sig_name_2: "ผัดใบเหลียงในบ้าน",
    link_sig_price_2: "139",
    link_sig_img_2: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_sig_img_2_1783397084997.webp",
    link_sig_name_3: "สะตอผัดกุ้งจริตจัด",
    link_sig_price_3: "299",
    link_sig_img_3: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/link/link_sig_img_3_1783397146155.webp",
    link_url_1: "https://lin.ee/EuzwG7c",
    link_url_2: "https://www.instagram.com/inthehausth/",
    link_url_3: "https://www.facebook.com/inthehausth/",
    link_url_4: "https://maps.app.goo.gl/ZkjCsDkQdJi4g2EN7",
    link_tags: "อาหารใต้รสจัด, คาเฟ่ริมโขง, นครพนม, พริกแกงใต้แท้, ที่จอดรถสะดวก, อาหารจานเดียว, จริตจัด รสชัดเต็ม",
    link_sig_name_en_1: "Southern Fish Entrails Curry (Gaeng Tai Pla)",
    link_sig_name_en_2: "Stir-fried Liang Leaves (House Style)",
    link_sig_name_en_3: "Stir-fried Stink Beans with Shrimp",
    link_sig_name_zh_1: "泰南发酵鱼内脏咖喱（味道浓烈）",
    link_sig_name_zh_2: "家常炒良叶（泰南野菜）",
    link_sig_name_zh_3: "臭豆炒虾",
    link_sig_name_lo_1: "ແກງໄຕປາ (ລົດຊາດຈັດຈ້ານ)",
    link_sig_name_lo_2: "ໃບຫຼຽງຂົ້ວສູດເຮືອນ",
    link_sig_name_lo_3: "ສະຕໍຂົ້ວກຸ້ງລົດຈັດ",
    link_location_short_zh: "湄公河畔 · 距那伽广场车程 2 分钟 · 有停车位",
    link_location_short_lo: "ແຄມຂອງ · ຂັບລົດ 2 ນາທີ ຈາກລານພະຍານາກ · ມີບ່ອນຈອດລົດ",
    link_directions_sub_zh: "距那伽广场 车程 2 分钟",
    link_directions_sub_lo: "ຂັບລົດ 2 ນາທີ ຈາກລານພະຍານາກ",
    link_location_text_zh: "位于那空拍侬湄公河畔的顺通威集路（Sunthorn Wichit Road），距那伽神像广场（Phaya Si Satta Nakharat）车程约 2 分钟",
    link_location_text_lo: "ຮ້ານຕັ້ງຢູ່ຖະໜົນສຸນທອນວິຈິດ ແຄມແມ່ນ້ຳຂອງ ນະຄອນພະນົມ ຂັບລົດ 2 ນາທີຈາກລານພະຍາສີສັດຕະນາຄະລາດ",
    link_location_short_en: "By the Mekong · 2 min drive from Naga Square · Parking",
    link_directions_sub_en: "2 min drive from Naga Square",
    link_location_text_en: "On Sunthorn Wichit Road, a 2-minute drive from Phaya Si Satta Nakharat (Naga) Square, by the Mekong, Nakhon Phanom",
    link_location_short: "ริมโขง · ขับรถ 2 นาที จากลานพญานาค · มีที่จอดรถ",
    link_directions_sub: "ขับรถ 2 นาที จากลานพญานาค",
    // "First time here?" chooser lists every available item in these categories: comma list matched
    // against the category's Thai or English name, case-insensitive (see isSetCategory)
    link_set_category: "เซ็ต, Set",
    // Shop front at dusk, next to the opening hours and the way here. Cut to 4:5 from the top, so keep the sign in the top half.
    link_story_image: "https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/checkins/scraped_1786427658411.jpg",
    // Mood doors ("วันนี้อยากกินแบบไหน"): menu item ids per door, doors split by "|" in this order: spicy | not spicy |
    // eating alone | just hanging out. The first available item gives the door its photo (the last door: see MOODS).
    // Keep the second door to dishes that link_spice_map rates 0.
    link_mood_picks: "94, 10, 109 | 139, 27, 25 | 9, 85, 4 | 58, 57, 18",
    // The set listed first (tagged "เริ่มที่ชุดนี้") in each group: menu item id or part of its name
    link_starter_solo_item: "115",
    link_starter_item: "141",
    link_starter_xl_item: "143",
    // Solo set is pre-selected during this window (Asia/Bangkok)
    link_lunch_window: "11:30-15:00",
    // Weekly closed days: comma list of mon..sun, "none" = open every day. Closed every Monday (owner, 2026-12-12).
    // Booking and pickup read CLOSED_WEEKDAYS in src/utils/storeHours.js: change both together.
    link_closed_days: "mon",
    // "part of menu name=level" (0 = not spicy … 3 = very spicy); "#<menu id>=level" overrides a whole item
    // (used for sets whose dishes are cooked mild). Unmatched items get no meter.
    link_spice_map: "#141=0, #143=0, แกงไตปลา=3, คั่วกลิ้ง=3, (เผ็ด)=2, สะตอ=2, แกงส้ม=2, หมูตกเตา=2, (ไม่เผ็ด)=0, ใบเหลียง=0, ต้มจิ๋ว=0, คอหมูย่าง=0, หมูย่างในบ้าน=0, ซอสญี่ปุ่น=0",
    // Categories left out of SPECIALTIES (non-food); is_hausmade items are always left out
    link_hide_categories: "Hausmade.",
    // /cafe (Google Ads cafe ad groups): drinks listed first, matched by the start of the Thai menu name, in this order
    link_cafe_picks: "อเมริกาโน่ยูสุ, อเมริกาโน่ส้ม, โกโก้ - มินต์, มัทฉะยูสุเฮาส์, อเมริกาโน่มะพร้าว, ลาเต้ (เย็น)"
}

// The shop's own photos for /link (its own shoot, developed for exposure only). Served by us, cached for a year:
// a changed photo needs a new folder name.
const PHOTO_BASE = '/assets/link/2026-12/'
const photoSet = (name, widths) => widths.map(w => `${PHOTO_BASE}${name}-${w}.avif ${w}w`).join(', ')
// Hero: a portrait crop for phones, the whole table from tablet width up
const HERO_WIDE = '(min-width: 600px)'
const HERO_WIDE_SIZES = '(min-width: 900px) 58vw, 100vw'

// Opening line of /link, written as the shop talking: `say` is on screen from the first paint, `reply` answers it a
// beat later, one spoken chunk at a time (owner 2026-12-25). Each language has its own line, not a translation.
// `sub` says plainly what this is; "|" marks where it may wrap.
const STORY = {
    th: { say: 'คิดถึงใต้', reply: ['ไม่ต้อง', 'กลับ', 'ถึงใต้'], sub: 'กับข้าวรสนครศรีฯ|ริมแม่น้ำโขง|ที่นครพนม', gap: ' ' },
    en: { say: 'Craving the south?', reply: ['No', 'flight', 'needed.'], sub: 'Real southern Thai home cooking|by the Mekong, in Nakhon Phanom', gap: ' ' },
    zh: { say: '想吃泰南味？', reply: ['不用', '专程', '跑去南部'], sub: '泰南洛坤风味家常菜，|就在那空拍侬湄公河畔', gap: '' },
    lo: { say: 'ຄິດຮອດລົດປັກໃຕ້', reply: ['ບໍ່ຕ້ອງ', 'ໄປ', 'ຮອດປັກໃຕ້'], sub: 'ກັບເຂົ້າປັກໃຕ້ແທ້ໆ|ແຄມແມ່ນ້ຳຂອງ|ທີ່ນະຄອນພະນົມ', gap: ' ' }
}
// Shop front photo, cut to 4:5 from the top (the shop sign sits high in the frame)
function shopFrontPhoto(url) {
    const at = w => `${optImg(url, w, 74)}&h=${Math.round(w * 5 / 4)}&fit=cover&a=top`
    return { href: at(900), srcset: [600, 900, 1080].map(w => `${at(w)} ${w}w`).join(', '), sizes: '(min-width: 1200px) 524px, (min-width: 600px) 50vw, 100vw' }
}

// "มาทั้งที ลองจานนี้ก่อน": three dishes with a photo of their own. Name, price and spice level come from the menu;
// a dish that is off the menu is left out.
const SIGNATURES = [
    { itemId: 10, name: 'คั่วกลิ้งผักแนม', photo: 'kuakling', say: ['หอมเครื่องแกงใต้| เผ็ดจนต้องพัก| แล้วกลับมาตักอีกคำ', 'Fragrant southern curry paste. Hot enough to make you stop, then go back for one more bite.', '泰南咖喱香气扑鼻，辣到要停一停，又忍不住再来一口。', 'ຫອມເຄື່ອງແກງປັກໃຕ້| ເຜັດຈົນຕ້ອງພັກ| ແລ້ວກັບມາຕັກອີກຄຳ'] },
    { itemId: 94, name: 'แกงส้มปลาสำลี', photo: 'gaengsom', say: ['เปรี้ยว เผ็ด รสชัด| ข้าวจานเดียวอาจไม่พอ', 'Sour, hot, bright. One plate of rice may not be enough.', '又酸又辣，滋味鲜明，一盘饭可能不够。', 'ສົ້ມ ເຜັດ ລົດຈັດ| ເຂົ້າຈານດຽວອາດບໍ່ພໍ'] },
    { itemId: 139, name: 'ใบเหลียงผัดไข่ในบ้าน', photo: 'bailiang', say: ['พักความเผ็ดไว้สักจาน| กับความเรียบง่าย|ที่กินได้เรื่อย ๆ', 'A rest from the heat: simple, and easy to keep eating.', '给舌头歇一歇：简单的一盘，越吃越想吃。', 'ພັກຄວາມເຜັດໄວ້ຈັກຈານ| ກັບຄວາມລຽບງ່າຍ|ທີ່ກິນໄດ້ເລື້ອຍໆ'] }
]
const SIG_SIZES = [
    '(min-width: 1200px) 436px, (min-width: 900px) 37vw, (min-width: 600px) 44vw, 80vw',
    ...Array(2).fill('(min-width: 1200px) 312px, (min-width: 900px) 27vw, (min-width: 600px) 44vw, 80vw')
]

const fromPrice = p => [`เริ่ม ${p} บาท`, `From ฿${p}`, `฿${p} 起`, `ເລີ່ມ ${p} ບາດ`]
// crop: the dish photo has small print along its top edge, cut away here
// photoId: this door shows that menu item's photo (a real cup on a real table) instead of its first dish
const MOODS = [
    { key: 'spicy', title: ['อยากกินใต้|ให้ถึงเครื่อง', 'Proper southern heat', '想吃够味的泰南菜', 'ຢາກກິນປັກໃຕ້|ໃຫ້ເຖິງເຄື່ອງ'] },
    { key: 'mild', title: ['ไม่กินเผ็ด|ก็อร่อยได้', 'All flavour, no heat', '不吃辣也好吃', 'ບໍ່ກິນເຜັດ|ກໍແຊບໄດ້'], crop: '&h=480&fit=cover&a=bottom' },
    { key: 'solo', title: ['มาคนเดียว|ก็สบาย', 'Easy on your own', '一个人也自在', 'ມາຄົນດຽວ|ກໍສະບາຍ'] },
    { key: 'chill', title: ['กาแฟสักแก้ว| นั่งยาว ๆ', 'One coffee, a long sit', '一杯咖啡，慢慢坐', 'ກາເຟຈັກຈອກ| ນັ່ງຍາວໆ'], photoId: 168 }
]
// Doors with the dishes that are on the menu right now; a door with none is left out
export function buildMoods(menuItems, picks) {
    const lists = String(picks || '').split('|').map(l => l.split(',').map(t => t.trim()).filter(Boolean))
    return MOODS.map((m, i) => {
        const items = (lists[i] || []).map(id => menuItems.find(x => String(x.id) === id)).filter(Boolean)
        const photo = ((m.photoId && menuItems.find(x => x.id === m.photoId && x.image_url)) || items.find(x => x.image_url) || {}).image_url
        const from = items.length ? Math.min(...items.map(x => Number(x.price) || Infinity)) : 0
        return { key: m.key, title: m.title, sub: fromPrice(from), items, photo, crop: m.crop }
    }).filter(m => m.items.length > 0 && m.photo)
}
// The reply waits for a breath, then lands in spoken chunks. Latin words need their spaces kept between the chunks.
function storyLineHtml(lang) {
    const { say, reply } = STORY[lang]
    const gap = lang === 'en' ? ' ' : ''
    return `<span class="story-say">${say}</span><span class="story-reply">${reply.map((w, i) => `<span class="story-w" style="--w:${i}">${w}</span>`).join(gap)}</span>`
}
// Guest review from the shop's Google reviews (Thai is the guest's own wording) with the photo that guest took of the dish
const REVIEW = {
    photo: 'https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/checkins/scraped_1783659172589.jpeg',
    text: ['คั่วกลิ้งอร่อยมากกก | กาแฟก็ดี | ซ้ำๆๆ เท่านั้นค่ะ', 'The khua kling is sooo good. | The coffee is good too. | I keep coming back.', '干炒咖喱肉末太好吃了，|咖啡也不错，|一定会再来。', 'ຄົ່ວກິ້ງແຊບຫຼາຍໆ | ກາເຟກໍດີ | ມາຊ້ຳແນ່ນອນ'],
    by: ['รีวิว 5 ดาวจาก Google', '5-star Google review, translated from Thai', 'Google 五星评价（译自泰语）', 'ລີວິວ 5 ດາວຈາກ Google (ແປຈາກພາສາໄທ)']
}

// Share card (LINE / Facebook / X): a real 1200x630 file. public/og-link.jpg is a stand-in cropped from the
// hero photo until the designed artwork replaces it (same path, so no code change is needed).
const OG_IMAGE_URL = 'https://haustable.vercel.app/og-link.jpg'

const HEAT_LABELS = ['ไม่เผ็ด', 'เผ็ดน้อย', 'เผ็ดกลาง', 'เผ็ดมาก']

function parseSpiceMap(str) {
    return String(str || '').split(',').map(pair => {
        const i = pair.lastIndexOf('=')
        if (i < 1) return null
        const key = pair.slice(0, i).trim()
        const level = Number(pair.slice(i + 1).trim())
        return key && level >= 0 && level <= 3 ? { key, level } : null
    }).filter(Boolean)
}

// Spice range for an item: a "#id" entry wins outright; otherwise the lowest/highest
// level among name keys found in the item name (null when nothing matches)
function spiceRange(name, spiceMap, id) {
    if (id !== undefined && id !== null) {
        const byId = spiceMap.find(s => s.key === '#' + id)
        if (byId) return { min: byId.level, max: byId.level }
    }
    const levels = spiceMap
        .filter(s => !s.key.startsWith('#') && String(name || '').includes(s.key))
        .map(s => s.level)
    if (levels.length === 0) return null
    return { min: Math.min(...levels), max: Math.max(...levels) }
}

// Chinese and Lao for fixed UI text, keyed by the English string passed to tt(). Text that
// carries a number or comes from the database passes zh / lo to tt() directly instead.
const ZH = {
    "Open daily": "每日营业",
    "By the Mekong · Walk-ins welcome · Parking": "湄公河畔 · 无需预订 · 有停车位",
    "Get directions": "导航到店",
    "<span class=\"nb\">First time here?</span><br>Pick by group size": "<span class=\"nb\">第一次来？</span> <span class=\"nb\">按人数选套餐</span>",
    "No booking needed · walk in anytime · parking": "无需预订 · 随时到店 · 有停车位",
    "Start here": "推荐从这份开始",
    "Call us": "电话咨询",
    "Want a table for sure?": "想确保有位？",
    "Book ahead": "提前订位",
    "Order for pickup": "点餐到店自取",
    "Book a table": "订位",
    "Opening hours · daily": "营业时间 · 每天",
    "Opening hours": "营业时间",
    "Opens": "开门",
    "Closes": "关门",
    "Location": "地址",
    "Map": "地图",
    "How to get here": "怎么到店",
    "Real guest photos": "顾客实拍",
    "Check-in wall from our guests": "到店顾客的打卡墙",
    "Menu": "菜单",
    "Atmosphere": "环境",
    "Contact": "联系",
    "Signature dishes": "招牌菜",
    "Tap to enlarge": "点击图片放大",
    "Browse the printed menu": "翻看纸质菜单",
    "Recommended": "推荐菜品",
    "Every category, with prices and spice levels": "全部分类，含价格和辣度",
    "By the Mekong": "湄公河畔的环境",
    "Real meals from guests": "顾客拍的餐点",
    "Contact us": "联系本店",
    "Chat on LINE": "LINE 聊天",
    "Ask us or order": "咨询或点餐",
    "Call the shop": "致电本店",
    "Book &amp; order": "订位与点餐",
    "Walk-ins welcome": "不订位也可以来",
    "When you want a table for sure": "想确保有位的时候",
    "Order online, pick up at the shop": "线上点餐，到店自取",
    "Delivery via LINE MAN": "LINE MAN 外卖",
    "Order in the LINE MAN app": "在 LINE MAN 应用里下单",
    "Follow &amp; info": "关注我们与店铺信息",
    "FAQ": "常见问题",
    "Questions guests often ask": "顾客常问的问题",
    "Guest check-in wall": "顾客打卡墙",
    "Photos from our guests": "到店顾客的照片",
    "Directions": "导航",
    "LINE chat": "LINE 聊天",
    "Call": "电话",
    "Book": "订位",
    "Close": "关闭",
    "Prev": "上一页",
    "Next": "下一页",
    "Not spicy": "不辣",
    "Contains minced pork.": "含猪肉末。",
    "Mild": "微辣",
    "Medium": "中辣",
    "Very spicy": "很辣",
    "Some spicy dishes": "含辣菜",
    "Open now": "营业中",
    "Closed": "已打烊",
    "Close the full menu": "收起完整菜单",
    "Last order in": "距最后点餐还有",
    "Closes in": "距打烊还有",
    "Opens in": "距开门还有",
}
const LO = {
    "Open daily": "ເປີດທຸກມື້",
    "By the Mekong · Walk-ins welcome · Parking": "ແຄມຂອງ · ບໍ່ຈອງກໍມາໄດ້ · ມີບ່ອນຈອດລົດ",
    "Get directions": "ນຳທາງມາຮ້ານ",
    "<span class=\"nb\">First time here?</span><br>Pick by group size": "<span class=\"nb\">ມາຄັ້ງທຳອິດບໍ?</span> <span class=\"nb\">ເລືອກຊຸດຕາມຈຳນວນຄົນ</span>",
    "No booking needed · walk in anytime · parking": "ບໍ່ຈອງກໍມາໄດ້ · ເຂົ້າມາໄດ້ເລີຍ · ມີບ່ອນຈອດລົດ",
    "Start here": "ເລີ່ມທີ່ຊຸດນີ້",
    "Call us": "ໂທສອບຖາມ",
    "Want a table for sure?": "ຢາກໄດ້ໂຕະແນ່ນອນບໍ?",
    "Book ahead": "ຈອງລ່ວງໜ້າ",
    "Order for pickup": "ສັ່ງແລ້ວມາຮັບທີ່ຮ້ານ",
    "Book a table": "ຈອງໂຕະ",
    "Opening hours · daily": "ເວລາເປີດ-ປິດ · ທຸກມື້",
    "Opening hours": "ເວລາເປີດ-ປິດ",
    "Opens": "ເປີດ",
    "Closes": "ປິດ",
    "Location": "ທີ່ຕັ້ງ",
    "Map": "ແຜນທີ່",
    "How to get here": "ວິທີມາຮ້ານ",
    "Real guest photos": "ຮູບຈາກລູກຄ້າຈິງ",
    "Check-in wall from our guests": "ກະດານເຊັກອິນຂອງລູກຄ້າທີ່ມາຮ້ານ",
    "Menu": "ເມນູ",
    "Atmosphere": "ບັນຍາກາດ",
    "Contact": "ຕິດຕໍ່",
    "Signature dishes": "ເມນູເດັ່ນຂອງຮ້ານ",
    "Tap to enlarge": "ແຕະຮູບເພື່ອຂະຫຍາຍ",
    "Browse the printed menu": "ເປີດເບິ່ງເມນູແບບເຫຼັ້ມ",
    "Recommended": "ເມນູແນະນຳ",
    "Every category, with prices and spice levels": "ທຸກໝວດ ພ້ອມລາຄາ ແລະ ລະດັບຄວາມເຜັດ",
    "By the Mekong": "ບັນຍາກາດຮ້ານແຄມຂອງ",
    "Real meals from guests": "ຮູບອາຫານຈາກລູກຄ້າ",
    "Contact us": "ຕິດຕໍ່ຮ້ານ",
    "Chat on LINE": "ແຊັດ LINE",
    "Ask us or order": "ສອບຖາມ ຫຼື ສັ່ງອາຫານ",
    "Call the shop": "ໂທຫາຮ້ານ",
    "Book &amp; order": "ຈອງໂຕະ ແລະ ສັ່ງອາຫານ",
    "Walk-ins welcome": "ບໍ່ຈອງກໍມາໄດ້",
    "When you want a table for sure": "ສຳລັບມື້ທີ່ຢາກໄດ້ໂຕະແນ່ນອນ",
    "Order online, pick up at the shop": "ສັ່ງອອນລາຍ ແລ້ວແວ່ມາຮັບ",
    "Delivery via LINE MAN": "ສົ່ງອາຫານຜ່ານ LINE MAN",
    "Order in the LINE MAN app": "ສັ່ງຜ່ານແອັບ LINE MAN",
    "Follow &amp; info": "ຕິດຕາມ ແລະ ຂໍ້ມູນຮ້ານ",
    "FAQ": "ຄຳຖາມທີ່ພົບເລື້ອຍ",
    "Questions guests often ask": "ຄຳຖາມທີ່ລູກຄ້າຖາມເລື້ອຍໆ",
    "Guest check-in wall": "ກະດານເຊັກອິນລູກຄ້າ",
    "Photos from our guests": "ຮູບຈາກລູກຄ້າທີ່ມາຮ້ານ",
    "Directions": "ນຳທາງ",
    "LINE chat": "ແຊັດ LINE",
    "Call": "ໂທ",
    "Book": "ຈອງໂຕະ",
    "Close": "ປິດ",
    "Prev": "ກ່ອນໜ້າ",
    "Next": "ຖັດໄປ",
    "Not spicy": "ບໍ່ເຜັດ",
    "Contains minced pork.": "ມີໝູສັບເປັນສ່ວນປະກອບ.",
    "Mild": "ເຜັດໜ້ອຍ",
    "Medium": "ເຜັດກາງ",
    "Very spicy": "ເຜັດຫຼາຍ",
    "Some spicy dishes": "ມີຈານເຜັດ",
    "Open now": "ເປີດຢູ່",
    "Closed": "ປິດຢູ່",
    "Close the full menu": "ປິດເມນູທັງໝົດ",
    "Last order in": "ປິດຮັບອໍເດີໃນອີກ",
    "Closes in": "ຮ້ານປິດໃນອີກ",
    "Opens in": "ເປີດໃນອີກ",
}

// TH/EN/ZH/LO: every language is rendered, CSS shows the one set on <html lang> (no re-render, no flash).
// A string with no Chinese or Lao reuses the English span (it carries l-zh / l-lo as well).
function tt(th, en, zh, lo) {
    const z = zh || ZH[en]
    const l = lo || LO[en]
    return `<span class="l-th">${th}</span><span class="l-en${z ? '' : ' l-zh'}${l ? '' : ' l-lo'}">${en}</span>${z ? `<span class="l-zh">${z}</span>` : ''}${l ? `<span class="l-lo">${l}</span>` : ''}`
}
// Class list for a wrapper that should show only in the languages that have content
function langOnly(th, en, zh, lo) {
    const has = { th: !!th, en: !!en, zh: !!(zh || en), lo: !!(lo || en) }
    return Object.values(has).every(Boolean) ? '' : Object.keys(has).filter(k => has[k]).map(k => ` l-${k}`).join('')
}
const HEAT_LABELS_EN = ['Not spicy', 'Mild', 'Medium', 'Very spicy']

// Three-cell heat meter + Thai label. A set mixing mild and hot dishes reads "มีจานเผ็ด".
function heatHtml(range) {
    if (!range) return ''
    const level = range.max
    const label = level > 0 && range.min === 0 ? 'มีจานเผ็ด' : HEAT_LABELS[level]
    const labelEn = level > 0 && range.min === 0 ? 'Some spicy dishes' : HEAT_LABELS_EN[level]
    const cells = [1, 2, 3].map(n => `<i${n <= level ? ' class="on"' : ''}></i>`).join('')
    return `<span class="heat h${level}" role="img" aria-label="ความเผ็ด: ${label}"><span class="heat-cells" aria-hidden="true">${cells}</span><span class="heat-label">${tt(label, labelEn)}</span></span>`
}

const DEFAULT_MENU_ITEMS = [
    { id: 'def_1', name: 'สะตอผัดกุ้งจริตจัด', price: '299', image_url: 'https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/menu_1783397268210_opt_1784209041202.webp', is_recommended: true, is_available: true },
    { id: 'def_2', name: 'ใบเหลียงผัดไข่ในบ้าน', price: '139', image_url: 'https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/menu_1783397300271_opt_1784209039524.webp', is_recommended: true, is_available: true },
    { id: 'def_3', name: 'แกงไตปลา (รสชัดเจน!)', price: '159', image_url: 'https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/menu_1781879253173_opt_1784209089011.webp', is_recommended: true, is_available: true },
    { id: 'def_4', name: 'คั่วกลิ้งผักแนม', price: '169', image_url: 'https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/menu_1781868858939_opt_1784209108153.webp', is_recommended: true, is_available: true },
    { id: 'def_5', name: 'ลวกจิ้มโพนยางคำ', price: '199', image_url: 'https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/menu_1765794569520_opt_1784209118111.webp', is_recommended: true, is_available: true },
    { id: 'def_6', name: 'ทาทากิ(ยำเนื้อญี่ปุ่น)', price: '199', image_url: 'https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/menu_1766308737558_opt_1784209116352.webp', is_recommended: true, is_available: true },
    { id: 'def_7', name: 'สปาเก็ตตี้เขียวหวานเนื้อโคขุน (เผ็ด)', price: '269', image_url: 'https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/menu_1765791989879_opt_1784209094379.webp', is_recommended: true, is_available: true },
    { id: 'def_8', name: 'มัทฉะยูสุเฮาส์', price: '150', image_url: 'https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/menu_1781879738500_opt_1784209051313.webp', is_recommended: true, is_available: true }
]

function optImg(url, w = 400, q = 75) {
    if (!url) return ''
    const clean = url.split('?')[0]
    return `https://wsrv.nl/?url=${encodeURIComponent(clean)}&w=${w}&q=${q}&output=webp`
}

function escapeHtml(str) {
    if (!str) return ''
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;')
}

// Menu descriptions are typed by hand: "***" marks, and an English copy under the Thai text. Tidy them once
// here (both the server-rendered lists and the client-rendered full menu read the result):
// - Thai view: no "***", and no English lines when the item has its own English description and Thai text is left
// - "( Contains minced pork. )" in the Thai text is carried over to the languages that do not mention it
export function tidyDescriptions(item) {
    const raw = String(item.description || '')
    if (!raw.trim()) return item
    const isThai = l => /[\u0E01-\u0E5B]/.test(l)
    const lines = raw.replace(/\*{2,}/g, '').replace(/^\s*มีเมนูนี้มี/, 'เมนูนี้มี').split('\n').map(l => l.trim()).filter(Boolean)
    const isEnglishCopy = l => !isThai(l) && ((l.match(/[A-Za-z]{2,}/g) || []).length >= 3 || !/[A-Za-z0-9]/.test(l))
    const kept = item.description_en && lines.some(isThai) ? lines.filter(l => !isEnglishCopy(l)) : lines
    const out = { ...item, description: kept.join('\n') }

    const contains = raw.match(/\(\s*(contains [^).]+)\.?\s*\)/i)
    if (contains && item.description_en && !item.description_en.toLowerCase().includes(contains[1].trim().toLowerCase())) {
        const note = contains[1].trim() + '.'
        out.description_en = `${item.description_en.trim()}\n${note}`
        if (item.description_zh) out.description_zh = `${item.description_zh.trim()}\n${ZH[note] || note}`
        if (item.description_lo) out.description_lo = `${item.description_lo.trim()}\n${LO[note] || note}`
    }
    return out
}

function formatDescriptionHtml(desc) {
    if (!desc) return ''
    const lines = String(desc).trim().split('\n')
    return lines.map(line => {
        const trimmed = line.trim()
        if (!trimmed) return ''
        if (/^(cocktail|coctail|mocktail)\s*\+\s*\d+/i.test(trimmed) || /^\+\s*\d+/.test(trimmed)) {
            return `<span class="modifier-tag">${escapeHtml(trimmed)}</span>`
        }
        return `<span>${escapeHtml(trimmed)}</span>`
    }).filter(Boolean).join('<br>')
}

// Menu item name: EN view shows name_en with the Thai name underneath (guests can point it out to staff), like the QR order page
function itemNameHtml(item) {
    const th = escapeHtml(item.name)
    const alt = v => { const t = String(v || '').trim(); return t && t !== item.name ? `${escapeHtml(t)}<span class="item-name-th">${th}</span>` : '' }
    return tt(th, alt(item.name_en) || th, alt(item.name_zh), alt(item.name_lo))
}
// Description: EN view shows only the English description (no Thai fallback), like the QR order page
function itemDescHtml(item) {
    const th = item.description ? formatDescriptionHtml(item.description) : ''
    const en = item.description_en ? formatDescriptionHtml(item.description_en) : ''
    const zh = item.description_zh ? formatDescriptionHtml(item.description_zh) : ''
    const lo = item.description_lo ? formatDescriptionHtml(item.description_lo) : ''
    if (!th && !en && !zh && !lo) return ''
    return `<div class="item-desc${langOnly(th, en, zh, lo)}">${tt(th, en, zh, lo)}</div>`
}

// One dish in a list: name, price, spice level, photo. The photo is a real button (keyboard); its click bubbles to the row.
function itemRowHtml(item, withDesc) {
    const zoom = item.image_url ? ` onclick="openLightbox('${optImg(item.image_url, 800)}')"` : ''
    return `<div class="item-row${zoom ? ' zoomable' : ''}"${zoom}>
        <div class="item-info">
            <div class="item-name">${itemNameHtml(item)}</div>
            ${withDesc ? itemDescHtml(item) : ''}
            <div class="item-facts"><span class="item-price num">฿${escapeHtml(item.price)}</span>${heatHtml(item.spice)}</div>
        </div>
        ${zoom ? `<button type="button" class="item-zoom" aria-label="ขยายรูป ${escapeHtml(item.name)}"><img src="${optImg(item.image_url, 264)}" alt="" class="item-thumb" loading="lazy" decoding="async" width="88" height="88"></button>` : ''}
    </div>`
}

// Guest caption: no emoji, at most ~50 characters
function captionText(text) {
    const t = String(text || '').replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').replace(/\s+/g, ' ').trim()
    return t.length > 50 ? t.slice(0, 48) + '…' : t
}

// Emoji and bullet marks typed into menu names and descriptions stay out of this page (the menu itself is not changed)
const MARKS = /(?![©®™])[\p{Extended_Pictographic}\u{263C}]|\u{FE0F}|\u{200D}/gu
function withoutMarks(item) {
    const out = { ...item }
    for (const key of Object.keys(out)) {
        if (!/^(name|description)/.test(key) || typeof out[key] !== 'string') continue
        out[key] = out[key].split('\n').map(l => l.replace(MARKS, '').replace(/^\s*\*+|\*+\s*$/g, '').replace(/ {2,}/g, ' ').trim())
            .filter(l => l && !/^[•·.\-\s]+$/.test(l)).join('\n')
    }
    return out
}

// Text in four languages with "|" marking where Thai and Lao may wrap (no spaces between words there).
// English and Chinese wrap by themselves, so the marks are dropped.
function ttPhrases(list) {
    return tt(...list.map((t, i) => i === 1 || i === 2 ? escapeHtml(t.replace(/\|/g, ''))
        : t.split('|').map(x => `${/^\s/.test(x) ? ' ' : ''}<span class="nb">${escapeHtml(x.trim())}</span>${/\s$/.test(x) ? ' ' : ''}`).join('')))
}

// Join phrases with a separator, each phrase kept on one line (Thai has no spaces to break on)
// "ขับรถ 2 นาที จากลานพญานาค" → two no-wrap phrases split at the last space, so a narrow cell wraps between
// phrases ("ขับรถ 2 นาที" / "จากลานพญานาค") and never inside a Thai word
function lastPhraseHtml(text) {
    const t = String(text || '').trim()
    const i = t.lastIndexOf(' ')
    if (i < 1) return `<span class="nb">${escapeHtml(t)}</span>`
    return `<span class="nb">${escapeHtml(t.slice(0, i))}</span> <span class="nb">${escapeHtml(t.slice(i + 1))}</span>`
}

function phrasesHtml(text, splitter, joiner) {
    return String(text || '').split(splitter).map(t => t.trim()).filter(Boolean)
        .map(t => `<span class="nb">${escapeHtml(t)}</span>`).join(joiner)
}

// Set name with each phrase kept whole: lines break only at " + " or " · " or before
// the size. Thai and Lao only: Latin has spaces and Chinese breaks between characters, so they wrap by themselves.
function setTitleHtml(title) {
    return String(title || '').split(/(\s[+·]\s|\s(?=\([A-Z]+\)$))/)
        .map((part, i) => i % 2 || !/[\u0E00-\u0EFF]/.test(part) ? escapeHtml(part) : `<span class="nb">${escapeHtml(part)}</span>`).join('')
}

// One row of the "First time here?" set chooser
export function buildSetRow(item, spiceMap) {
    const name = String(item.name || '')
    const price = Number(item.price) || 0
    const pax = name.match(/(\d+)\s*-\s*(\d+)\s*ท่าน/)
    const range = spiceRange(name, spiceMap, item.id)
    // Lead with what makes the set different, size last: two "Set L" rows side by side told guests nothing.
    // "Set Size XL สำหรับ 4-6 ท่าน เซตสำรับในบ้าน : …" → "ชุดสำรับในบ้าน (XL)"
    // No name of its own and nothing spicy in it → "ชุดไม่เผ็ด (L)"
    // "SET : ข้าวหมูย่างในบ้าน + เครื่องดื่ม" → "ข้าวหมูย่างในบ้าน + เครื่องดื่ม"
    const size = name.match(/set\s*size\s*(\w+)/i)
    const setName = name.match(/เซต[^\s:•]+/)
    const mild = !!range && range.max === 0
    const sizeLast = t => `${t} (${size[1].toUpperCase()})`
    const title = size
        ? sizeLast(setName ? setName[0].replace(/^เซต/, 'ชุด') : mild ? 'ชุดไม่เผ็ด' : 'ชุดกับข้าว')
        : (name.replace(/^set\s*:\s*/i, '').trim() || name)
    // Dish list only (first description line): drop a leading "set name :" label and "> " price arrows
    const firstLine = String(item.description || '').trim().split('\n')[0].trim()
    const dishes = (firstLine || name.replace(/^.*ท่าน/, '').trim())
        .replace(/^[^:•]*:\s*/, '')
        .replace(/\s*>\s*/g, ' ')
    let perPerson = ''
    let perPersonEn = ''
    let perPersonZh = ''
    let perPersonLo = ''
    if (pax && price) {
        const low = Math.round(price / Number(pax[2]))
        const high = Math.round(price / Number(pax[1]))
        const each = low === high ? `฿${low}` : `฿${low}–${high}`
        perPerson = `คนละ ${each}`
        perPersonEn = `${each} per person`
        perPersonZh = `每人 ${each}`
        perPersonLo = `${each} ຕໍ່ຄົນ`
    }
    // "Set L for 2-4: House Set" → "House Set (L)"
    const nameEn = String(item.name_en || '').trim()
    const titleEn = nameEn
        ? nameEn.replace(/^set\s+(\w+)\s+for\s+[\d\s-]+:\s*(.+)$/i, '$2 ($1)').replace(/^set\s*:\s*/i, '').trim()
        : title
    const dishesEn = String(item.description_en || '').trim().split('\n')[0].trim() || dishes
    // "L 套餐（2-4 人）泰南风味套餐：臭豆炒虾 • …" → "泰南风味套餐 (L)"; "套餐：招牌烤猪颈肉饭 + 饮品" → "招牌烤猪颈肉饭 + 饮品"
    const shortSetTitle = (full, lone, pax, mildTitle) => {
        const text = String(full || '').trim()
        if (!text) return ''
        const cut = text.search(/[:：]/)
        const head = (cut < 0 ? text : text.slice(0, cut)).trim()
        if (lone.test(head)) return cut < 0 ? '' : text.slice(cut + 1).trim()
        const [sizePart, own] = head.replace(pax, ' · ').split(' · ').map(t => t.trim())
        if (!size) return own ? `${sizePart} · ${own}` : sizePart
        const lead = own || (mild ? mildTitle : '')
        return lead ? sizeLast(lead) : sizePart
    }
    const titleZh = shortSetTitle(item.name_zh, /^套餐$/, /\s*（[^）]*）\s*/, '不辣套餐')
    const titleLo = shortSetTitle(item.name_lo, /^ຊຸດ$/, /\s*ສຳລັບ\s*[\d\s-]+ຄົນ\s*/, 'ຊຸດບໍ່ເຜັດ')
    const dishesZh = String(item.description_zh || '').trim().split('\n')[0].trim()
    const dishesLo = String(item.description_lo || '').trim().split('\n')[0].trim()
    return {
        id: item.id,
        group: pax ? `${pax[1]}–${pax[2]}` : '1',
        groupMin: pax ? Number(pax[1]) : 1,
        title,
        titleEn,
        titleZh,
        titleLo,
        dishes,
        dishesEn,
        dishesZh,
        dishesLo,
        price,
        perPerson,
        perPersonEn,
        perPersonZh,
        perPersonLo,
        heat: heatHtml(range),
        photo: item.image_url ? optImg(item.image_url, 640, 80) : '',
        bigImg: item.image_url ? optImg(item.image_url, 800) : ''
    }
}

// link_set_category → normalized keys. "Set :" (the old default) becomes "set"; the defaults are always
// accepted too, so a stale stored value can't hide the chooser again.
function setCategoryKeyList(setting) {
    const norm = s => String(s || '').trim().toLowerCase().replace(/\s*[:：]\s*$/, '')
    const keys = String(setting || '').split(',').concat(DEFAULT_SETTINGS.link_set_category.split(','))
    return [...new Set(keys.map(norm).filter(Boolean))]
}
// A category is a set category when its Thai or English name equals a key or starts with it
// ("Set Menus", "เซ็ต (2-4 คน)"). A Latin key must end on a word edge, so "set" never matches "Settings".
function isSetCategory(category, keys) {
    const names = [category.name, category.name_en].map(n => String(n || '').trim().toLowerCase()).filter(Boolean)
    return names.some(n => keys.some(k => n === k || (n.startsWith(k) && !/[a-z0-9]/.test(n.charAt(k.length)))))
}

// Weekday names by Date#getDay index (0 = Sunday); the page script reads the same table
const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const WEEKDAY_NAMES = {
    th: ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'],
    en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
    zh: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
    lo: ['ວັນອາທິດ', 'ວັນຈັນ', 'ວັນອັງຄານ', 'ວັນພຸດ', 'ວັນພະຫັດ', 'ວັນສຸກ', 'ວັນເສົາ']
}
// "mon" / "Mon, Tue" → [1] / [1, 2], Monday first. Unknown words are dropped; all seven days is not a schedule.
export function parseClosedDays(str) {
    const days = [...new Set(String(str || '').toLowerCase().split(',').map(d => WEEKDAY_KEYS.indexOf(d.trim().slice(0, 3))).filter(d => d >= 0))]
        .sort((a, b) => (a + 6) % 7 - (b + 6) % 7)
    return days.length < 7 ? days : []
}

// "11:30-15:00" → is the current Asia/Bangkok time inside it?
function inTimeWindow(range, date = new Date()) {
    const w = String(range || '').match(/(\d{1,2})[:.](\d{2})\s*-\s*(\d{1,2})[:.](\d{2})/)
    if (!w) return false
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date)
    const now = Number(parts.find(p => p.type === 'hour').value) * 60 + Number(parts.find(p => p.type === 'minute').value)
    return now >= Number(w[1]) * 60 + Number(w[2]) && now < Number(w[3]) * 60 + Number(w[4])
}

// Resolve a "menu item id or part of its name" setting to an item id
function resolveItemId(menuItems, ref) {
    if (!ref) return null
    const key = String(ref).trim()
    const item = /^\d+$/.test(key)
        ? menuItems.find(i => String(i.id) === key)
        : menuItems.find(i => (i.name || '').toLowerCase().includes(key.toLowerCase()))
    return item ? item.id : null
}

// Full menu for the client-rendered "ดูเมนูทั้งหมด" list: only the fields that list reads, with spice levels.
// Served from /link?part=menu so the first HTML stays small.
// Categories sold only through staff (menu_categories.staff_only) and their items never reach this page.
function withoutStaffOnly(menuItems, categories) {
    const hiddenIds = new Set(categories.filter(c => c.staff_only === true).map(c => c.id))
    if (hiddenIds.size === 0) return { menuItems, categories }
    return {
        menuItems: menuItems.filter(item => !hiddenIds.has(item.category_id)),
        categories: categories.filter(c => c.staff_only !== true)
    }
}

export function fullMenuPayload(data) {
    const settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) }
    const spiceMap = parseSpiceMap(settings.link_spice_map || DEFAULT_SETTINGS.link_spice_map)
    const pick = (o, keys) => keys.reduce((acc, k) => { if (o[k] !== null && o[k] !== undefined && o[k] !== '') acc[k] = o[k]; return acc }, {})
    return {
        categories: (data.categories || []).map(c => pick(c, ['id', 'name', 'name_en', 'name_zh', 'name_lo'])),
        menuItems: (data.menuItems || []).map(tidyDescriptions).map(withoutMarks).map(i => ({
            ...pick(i, ['id', 'name', 'name_en', 'name_zh', 'name_lo', 'price', 'description', 'description_en', 'description_zh', 'description_lo', 'image_url', 'category_id']),
            spice: spiceRange(i.name, spiceMap, i.id)
        }))
    }
}

// utm_content that says the ad sold the location → location-first banner.
// Whole tokens only (split on _ / - / space), from this list: a substring match also caught
// "local_pickup" ("loc") and similar. "naga_location" matches through "location" (and "naga").
const LOCATION_AD_TOKENS = new Set([
    'location', 'loc', 'map', 'maps', 'direction', 'directions', 'nav', 'navigate', 'navigation',
    'near', 'nearby', 'naga', 'phaya', 'พญานาค', 'นำทาง'
])
export function isLocationAd(utmContent) {
    return String(utmContent || '').trim().toLowerCase().split(/[_\-\s]+/).some(t => LOCATION_AD_TOKENS.has(t))
}

export function generateStandaloneLandingHtml(data, opts = {}) {
    const settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) }
    const menuItems = (data.menuItems || []).map(tidyDescriptions).map(withoutMarks)
    const categories = data.categories || []
    const checkins = data.checkins || []

    const shopName = escapeHtml(settings.link_shop_name || "In the haus | ร้านในบ้าน นครพนม")
    // Masthead: "In the haus | ร้านในบ้าน นครพนม" → "In the haus" over "ร้านในบ้าน นครพนม", leaving room for the status cell
    const [mastTitle, ...mastRest] = String(settings.link_shop_name || "In the haus | ร้านในบ้าน นครพนม").split('|').map(t => t.trim())
    const mastSub = mastRest.join(' ') || settings.link_shop_name_th || "ในบ้าน"
    const hours = escapeHtml(settings.link_hours || getStoreHoursLabel())
    const locationText = escapeHtml(settings.link_location_text || "ตัวร้านตั้งอยู่บนถนนสุนทรวิจิตร ใกล้ลานพญาศรีสัตตนาคราช 2 นาที ริมโขง นครพนม")
    const logoUrl = settings.link_logo_url || DEFAULT_SETTINGS.link_logo_url

    // Signatures (Optimized strictly for mobile viewport: 160px CSS width * 1.5x DPR = 240px to eliminate oversized image warning)
    // Food cards (owner 2026-11-24): 9 type-in-scene cards replace the 3 signature dishes (link_sig_* stays in settings, unused).
    // Dish name in en/zh/lo from the menu: exact Thai name, else the single dish (never a set) whose Thai name starts the same.
    const dishAlt = (field, name) => {
        const dishes = menuItems.filter(m => m[field] && !/^set\b|เซต/i.test(String(m.name || '')))
        const hit = dishes.find(m => String(m.name).trim() === name) || dishes.find(m => String(m.name).startsWith(name))
        return hit ? escapeHtml(hit[field]) : ''
    }
    const FC_TEMPO = { 'รสจัด': 'sharp', 'จี๊ด': 'sharp', 'กรุบ': 'sharp', 'ซี้ด': 'sharp', 'ละมุน': 'soft', 'หวานนัว': 'soft', 'หอมมัน': 'soft' }
    const fcPct = v => `${v}%`
    const fcLogo = LINK_CARDS.logo
    const foodCardsHtml = LINK_CARDS.cards.map(c => {
        const src = name => `${LINK_CARDS_BASE}${c.id}-${name}.webp`
        const load = 'loading="lazy"'
        const th = escapeHtml(c.caption)
        // Thai name wraps only at its phrase break: each phrase stays whole, <wbr> allows the break between them
        const thHtml = c.captionBreak ? c.captionBreak.split('|').map(p => `<span class="fc-nb">${escapeHtml(p)}</span>`).join('<wbr>') : th
        const en = dishAlt('name_en', c.caption) || th
        // Lao has no spaces inside a name either: break before the bracket, never inside a word
        const loHtml = dishAlt('name_lo', c.caption).split(/\s(?=\()/).filter(Boolean).map(p => `<span class="fc-nb">${p}</span>`).join(' ')
        const letters = c.slices.map((s, i) => {
            // inside the word box (height = the word's base line), so the box clips letters rising through that line
            const top = (s[1] / c.base) * 100, h = (s[3] / c.base) * 100
            const rise = ((c.base - s[1]) / s[3]) * 100 + 4
            return `<img src="${src('w' + i)}" alt="" ${load} decoding="async" width="${Math.round(s[2] * 7.2)}" height="${Math.round(s[3] * 10.8 * 0.6667)}" data-rise="${rise.toFixed(1)}" style="left:${fcPct(s[0])};top:${fcPct(top.toFixed(3))};width:${fcPct(s[2])};height:${fcPct(h.toFixed(3))}">`
        }).join('')
        return `<figure class="fc-card" data-tempo="${FC_TEMPO[c.word] || 'even'}">
                    <div class="fc-scene" style="transform-origin:50% ${c.dishCy}%">
                        <img class="fc-photo" src="${src('photo')}" alt="" ${load} decoding="async" width="720" height="1080" style="top:${fcPct(c.photoTop)}">
                        <div class="fc-word" aria-hidden="true" style="height:${fcPct(c.base)}">${letters}</div>
                        <img class="fc-dish" src="${src('dish')}" alt="" ${load} decoding="async" width="720" height="1080" style="top:${fcPct(c.photoTop)}">
                    </div>
                    <figcaption class="fc-cap" style="left:${fcPct(LINK_CARDS.capX)};bottom:${fcPct(LINK_CARDS.capBottom)}"><span class="fc-vh" lang="th">${escapeHtml(c.word)} · </span>${tt(thHtml, en, dishAlt('name_zh', c.caption), loHtml)}</figcaption>
                    <img class="fc-logo" src="${LINK_CARDS_BASE}logo-naibaan-cream.webp" alt="" loading="lazy" decoding="async" width="240" height="130" style="right:${fcPct(fcLogo.right)};top:${fcPct(fcLogo.top)};width:${fcPct(fcLogo.w)};height:auto">
                </figure>`
    }).join('')

    // Contact Links
    const lineUrl = escapeHtml(settings.link_url_1 || DEFAULT_SETTINGS.link_url_1)
    const igUrl = escapeHtml(settings.link_url_2 || DEFAULT_SETTINGS.link_url_2)
    const fbUrl = escapeHtml(settings.link_url_3 || DEFAULT_SETTINGS.link_url_3)
    const rawMapUrl = settings.link_url_4 || settings.link_map_url || settings.contact_map_url || DEFAULT_SETTINGS.link_url_4
    const mapUrl = escapeHtml(
        (rawMapUrl && !rawMapUrl.includes('3qjFz8N7cK6R4g969') && rawMapUrl !== 'https://maps.google.com') 
            ? rawMapUrl 
            : DEFAULT_SETTINGS.link_url_4
    )

    // Booklet Pages
    const bookletImages = []
    for (let i = 1; i <= 10; i++) {
        const k = `link_menu_${i}`
        if (settings[k]) bookletImages.push(settings[k])
    }

    // Atmosphere photos from the settings page (slots 1-10). The four-photo block uses slots 8 (a table of friends), 4 (evening)
    // and 2 (daylight) plus the shop's own coffee photo; an empty slot is filled by the next photo. The rest go to the photo strip.
    const atmImages = [...new Set(Array.from({ length: 10 }, (_, i) => settings[`link_atm_${i + 1}`]).filter(Boolean))]
    const airUrls = [...new Set([8, 4, 2].map(n => settings[`link_atm_${n}`]).filter(Boolean).concat(atmImages))].slice(0, 3)
    const AIR_SIZES = ['(min-width: 1200px) 650px, (min-width: 900px) 56vw, 100vw', '(min-width: 1200px) 456px, (min-width: 900px) 40vw, 100vw', '(min-width: 900px) 220px, 50vw']
    const air = airUrls.length < 3 ? [] : [
        ...airUrls.map((url, i) => ({
            big: optImg(url, 1200),
            img: `<img src="${optImg(url, 900)}" srcset="${[480, 900, 1200].map(w => `${optImg(url, w)} ${w}w`).join(', ')}" sizes="${AIR_SIZES[i]}" alt="บรรยากาศร้านในบ้าน นครพนม" width="900" height="900" loading="lazy" decoding="async">`
        })),
        { big: `${PHOTO_BASE}coffee-900.webp`, img: `<picture><source type="image/avif" srcset="${photoSet('coffee', [480, 900])}" sizes="${AIR_SIZES[2]}"><img src="${PHOTO_BASE}coffee-900.webp" alt="กาแฟร้อนริมหน้าต่างร้านในบ้าน" width="900" height="1200" loading="lazy" decoding="async"></picture>` }
    ]

    // Customer Dining Moments (Prioritizing Food & Dining Experience)
    const foodKeywords = ['อาหาร', 'ข้าว', 'dinner', 'กิน', 'อร่อย', 'จาน', 'มื้อ', 'แกง', '🥩', '🍽️', '🍛', '🍲', '☕', '🍺', '🥘', 'คั่วกลิ้ง', 'เซต']
    let diningCheckins = checkins.filter(c => foodKeywords.some(kw => (c.text || '').toLowerCase().includes(kw))).slice(0, 8)
    if (diningCheckins.length === 0) diningCheckins = checkins.slice(0, 6)
    const visitPhotoUrl = settings.link_story_image || DEFAULT_SETTINGS.link_story_image
    const visitImg = shopFrontPhoto(visitPhotoUrl)
    const shownElsewhere = [visitPhotoUrl, REVIEW.photo, ...(air.length ? airUrls : [])]
    const stripPhotos = [
        ...atmImages.map(url => ({ url, alt: 'บรรยากาศร้านในบ้าน นครพนม' })),
        ...diningCheckins.map(c => ({ url: c.image_url, alt: captionText(c.text) || 'รูปจากลูกค้า', cap: captionText(c.text) }))
    ].filter(p => p.url && !shownElsewhere.includes(p.url))

    // Spice badges: attach a level range to every item (also used by the client-rendered full menu)
    const spiceMap = parseSpiceMap(settings.link_spice_map || DEFAULT_SETTINGS.link_spice_map)
    menuItems.forEach(item => { item.spice = spiceRange(item.name, spiceMap, item.id) })

    // "First time here?" chooser: every set, grouped by party size, configured starters first
    const setCategoryKeys = setCategoryKeyList(settings.link_set_category)
    const setCategoryIds = new Set(categories.filter(c => isSetCategory(c, setCategoryKeys)).map(c => c.id))
    const starterIds = [settings.link_starter_solo_item, settings.link_starter_item, settings.link_starter_xl_item]
        .map(ref => resolveItemId(menuItems, ref))
        .filter(id => id !== null)
    const setRows = menuItems
        .filter(i => setCategoryIds.has(i.category_id) && !i.is_hausmade)
        .map(i => ({ ...buildSetRow(i, spiceMap), starter: starterIds.includes(i.id) }))
    const setGroups = []
    setRows.forEach(row => {
        let g = setGroups.find(x => x.key === row.group)
        if (!g) { g = { key: row.group, min: row.groupMin, rows: [] }; setGroups.push(g) }
        g.rows.push(row)
    })
    setGroups.sort((a, b) => a.min - b.min)
    setGroups.forEach(g => g.rows.sort((a, b) => (b.starter - a.starter) || (a.price - b.price)))
    // Default group: the one holding the 2+ people starter, else the first group with 2+ people
    const defaultGroup = (setGroups.find(g => g.rows.some(r => r.starter && r.groupMin > 1))
        || setGroups.find(g => g.min > 1) || setGroups[0] || {}).key
    const lunchWindow = escapeHtml(settings.link_lunch_window || DEFAULT_SETTINGS.link_lunch_window)
    // Group shown on first paint: the solo sets during the lunch window (Asia/Bangkok), else the default.
    const initialGroup = (setGroups.some(g => g.key === '1') && inTimeWindow(settings.link_lunch_window || DEFAULT_SETTINGS.link_lunch_window)) ? '1' : defaultGroup
    // Opening for plain /link visits. Location ads and /cafe keep the opening their ad promised.
    const showStory = !isLocationAd(opts.utmContent) && opts.variant !== 'cafe'
    const moods = opts.variant === 'cafe' ? [] : buildMoods(menuItems, settings.link_mood_picks || DEFAULT_SETTINGS.link_mood_picks)
    const signatures = SIGNATURES
        .map(s => ({ ...s, item: menuItems.find(i => i.id === s.itemId) || menuItems.find(i => i.name === s.name) }))
        .filter(s => s.item)

    // The largest image of the first screen, with the same srcset/sizes as its <picture>, so it is never fetched twice.
    // Browsers without AVIF skip the preload and take the WebP.
    const preload = (name, widths, sizes, media) => `<link rel="preload" as="image" type="image/avif"${media ? ` media="${media}"` : ''} imagesrcset="${photoSet(name, widths)}" imagesizes="${sizes}" fetchpriority="high">`
    const lcpPreload = showStory
        ? preload('hero-phone', [640, 960], '100vw', '(max-width: 599.98px)') + preload('hero-table', [1024, 1600], HERO_WIDE_SIZES, HERO_WIDE)
        : opts.variant === 'cafe' ? preload('coffee', [480, 900], '(min-width: 900px) 50vw, 100vw')
            : signatures.length ? preload(signatures[0].photo, [480, 800, 1080], SIG_SIZES[0]) : ''

    // Recommended Specialties: food only (merch stays in the full menu) and no sets (they live in the chooser)
    const hiddenCategoryNames = String(settings.link_hide_categories || DEFAULT_SETTINGS.link_hide_categories)
        .split(',').map(s => s.trim()).filter(Boolean)
    const hiddenCategoryIds = new Set(categories.filter(c => hiddenCategoryNames.includes(String(c.name).trim())).map(c => c.id))
    const recommendedItems = menuItems
        .filter(i => i.is_recommended && !i.is_hausmade && !hiddenCategoryIds.has(i.category_id) && !setCategoryIds.has(i.category_id))
        .slice(0, 15)

    // "เปิดทุกวัน 11:30 - 23:30 น. (ครัวปิด 22:00 น.)" → "11:30 - 23:30 น." + "ครัวปิด 22:00 น."
    const hoursPlain = String(settings.link_hours || DEFAULT_SETTINGS.link_hours).replace('เปิดทุกวัน ', '')
    const hoursMain = escapeHtml(hoursPlain.replace(/\s*\(.*\)\s*/, '').trim())
    const hoursNote = escapeHtml((hoursPlain.match(/\(([^)]*)\)/) || [])[1] || '')
    // "ริมโขง · ขับรถ 2 นาที จากลานพญานาค · มีที่จอดรถ": one phrase per line in the visit section
    const locationShortHtml = tt(...['', '_en', '_zh', '_lo'].map(l => phrasesHtml(settings[`link_location_short${l}`] || DEFAULT_SETTINGS[`link_location_short${l}`], '·', ' ')))
    // "ขับรถ 2 นาที จากลานพญานาค": two phrases, each kept whole
    const directionsSubHtml = tt(
        lastPhraseHtml(settings.link_directions_sub || DEFAULT_SETTINGS.link_directions_sub),
        phrasesHtml(settings.link_directions_sub_en || DEFAULT_SETTINGS.link_directions_sub_en, / (?=from )/, ' '),
        lastPhraseHtml(settings.link_directions_sub_zh || DEFAULT_SETTINGS.link_directions_sub_zh),
        lastPhraseHtml(settings.link_directions_sub_lo || DEFAULT_SETTINGS.link_directions_sub_lo))
    const locationTextEn = escapeHtml(settings.link_location_text_en || DEFAULT_SETTINGS.link_location_text_en)
    const hoursMainEn = hoursMain.replace(/\s*น\.?\s*$/, '').replace(' - ', ' – ')
    const lastOrder = (hoursNote.match(/\d{1,2}[:.]\d{2}/) || [])[0] || ''
    const peopleEn = key => key === '1' ? '1 person' : `${key} people`
    const locationTextZh = escapeHtml(settings.link_location_text_zh || DEFAULT_SETTINGS.link_location_text_zh)
    const locationTextLo = escapeHtml(settings.link_location_text_lo || DEFAULT_SETTINGS.link_location_text_lo)
    // Weekly closed days: one line in the hours card, and the live status reads the same list
    const closedDays = parseClosedDays(settings.link_closed_days || DEFAULT_SETTINGS.link_closed_days)
    const closedTh = closedDays.length ? 'หยุดทุกวัน' + closedDays.map(d => WEEKDAY_NAMES.th[d]).join('และ') : ''
    const closedEn = closedDays.length ? 'Closed on ' + closedDays.map(d => WEEKDAY_NAMES.en[d] + 's').join(' & ') : ''
    const closedZh = closedDays.length ? '每' + closedDays.map(d => WEEKDAY_NAMES.zh[d]).join('、') + '休息' : ''
    const closedLo = closedDays.length ? 'ປິດທຸກ' + closedDays.map(d => WEEKDAY_NAMES.lo[d]).join(', ') : ''
    // "11:00 - 21:30 น." → open and close times for the two-column hours grid
    const hoursSplit = hoursMain.match(/(\d{1,2}[:.]\d{2})\s*[-–]\s*(\d{1,2}[:.]\d{2})/)

    // Location-first banner is decided here from the ad URL, so it is in the first paint and never pushes the page down.
    // The CDN caches per full URL, so each utm_content gets its own copy.
    const locationFirst = isLocationAd(opts.utmContent)

    // /cafe: same page for people searching for a café (Google Ads cafe ad groups), with café title, intro and drinks first
    const isCafe = opts.variant === 'cafe'
    const pageUrl = isCafe ? 'https://haustable.vercel.app/cafe' : 'https://haustable.vercel.app/link'
    const cafeCategoryIds = new Set(categories.filter(c => /กาแฟ|มัทฉะ|coffee|matcha/i.test(`${c.name} ${c.name_en || ''}`)).map(c => c.id))
    const cafeDrinks = menuItems.filter(i => cafeCategoryIds.has(i.category_id) && i.image_url)
    const cafePicks = String(settings.link_cafe_picks || DEFAULT_SETTINGS.link_cafe_picks).split(',').map(t => t.trim()).filter(Boolean)
    const cafeItems = isCafe ? [
        ...cafePicks.map(n => cafeDrinks.find(i => String(i.name).trim().startsWith(n))).filter(Boolean),
        ...cafeDrinks
    ].filter((i, idx, arr) => arr.indexOf(i) === idx).slice(0, 8) : []

    // Tags
    const tags = (settings.link_tags || DEFAULT_SETTINGS.link_tags).split(',').map(t => t.trim()).filter(Boolean)

    // Restaurant structured data (JSON-LD) for Google Search; hours follow the store-hours setting
    const restaurantLd = {
        '@context': 'https://schema.org',
        '@type': isCafe ? ['Restaurant', 'CafeOrCoffeeShop'] : 'Restaurant',
        name: 'In the haus (ร้านในบ้าน)',
        alternateName: ['ร้านในบ้าน', 'ในบ้าน นครพนม', 'In the haus'],
        url: 'https://haustable.vercel.app/link',
        image: OG_IMAGE_URL,
        telephone: '+66985284217',
        priceRange: '฿150–350',
        servesCuisine: ['Southern Thai', 'Thai', 'Coffee'],
        acceptsReservations: 'https://haustable.vercel.app/booking',
        address: { '@type': 'PostalAddress', streetAddress: '788/1 ถนนสุนทรวิจิตร ตำบลในเมือง', addressLocality: 'อำเภอเมืองนครพนม', addressRegion: 'นครพนม', postalCode: '48000', addressCountry: 'TH' },
        geo: { '@type': 'GeoCoordinates', latitude: 17.390079, longitude: 104.792933 }
    }
    if (hoursSplit) {
        restaurantLd.openingHoursSpecification = [{
            '@type': 'OpeningHoursSpecification',
            dayOfWeek: [1, 2, 3, 4, 5, 6, 0].filter(d => !closedDays.includes(d)).map(d => WEEKDAY_NAMES.en[d]),
            opens: hoursSplit[1].replace('.', ':'),
            closes: hoursSplit[2].replace('.', ':')
        }]
    }
    const restaurantLdJson = JSON.stringify(restaurantLd).replace(/</g, '\\u003c')

    return `<!doctype html>
<html lang="th">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0, viewport-fit=cover">
    ${isCafe ? `<title>คาเฟ่ริมโขง นครพนม | ในบ้าน (In the haus) ร้านกาแฟใกล้ลานพญานาค</title>
    <meta name="description" content="คาเฟ่ริมโขงในเมืองนครพนม ร้านกาแฟนั่งสบาย วิวแม่น้ำโขง นั่งทำงานได้ ขับรถ 2 นาทีจากลานพญานาค อเมริกาโน่ยูสุ อเมริกาโน่ส้ม มัทฉะ โกโก้มินต์ มีอาหารใต้ให้สั่งคู่กาแฟ ${closedDays.length ? `เปิด ${hoursMain} ${closedTh}` : `เปิดทุกวัน ${hoursMain}`} มีที่จอดรถ">` : `<title>ร้านอาหารนครพนม ริมโขง | ในบ้าน (In the haus) อาหารใต้และคาเฟ่</title>
    <meta name="description" content="ร้านอาหารและคาเฟ่ริมโขงในเมืองนครพนม ขับรถ 2 นาทีจากลานพญานาค อาหารใต้รสชัด มีเมนูไม่เผ็ด กาแฟและเครื่องดื่ม ${closedDays.length ? `เปิด ${hoursMain} ${closedTh}` : `เปิดทุกวัน ${hoursMain}`} มีที่จอดรถ ไม่จองก็มาได้">`}
    <link rel="canonical" href="${pageUrl}">
    <script type="application/ld+json">${restaurantLdJson}</script>
    <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">
    <link rel="apple-touch-icon" href="/apple-touch-icon-inbaan.png">
    <meta name="theme-color" content="#F6F2E9">

    <!-- Open Graph / Facebook -->
    <meta property="og:type" content="website">
    <meta property="og:url" content="${pageUrl}">
    <meta property="og:title" content="${shopName} | ${isCafe ? 'คาเฟ่ริมโขง นครพนม' : 'อาหารใต้รสชัด ริมโขง'}">
    <meta property="og:description" content="อาหารใต้รสชัด บรรยากาศนั่งสบายริมโขง ครบทั้งเซ็ต กับข้าว และกาแฟ ร้านอาหารและคาเฟ่นครพนม จองโต๊ะ & สอบถาม : 098-528-4217">
    <meta property="og:image" content="${OG_IMAGE_URL}">
    <meta property="og:image:width" content="1200">
    <meta property="og:image:height" content="630">
    <meta property="og:image:alt" content="อาหารใต้ของร้านในบ้าน นครพนม">

    <!-- Twitter -->
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="${shopName} | ${isCafe ? 'คาเฟ่ริมโขง นครพนม' : 'อาหารใต้รสชัด ริมโขง'}">
    <meta name="twitter:description" content="อาหารใต้รสชัด บรรยากาศนั่งสบายริมโขง ครบทั้งเซ็ต กับข้าว และกาแฟ ร้านอาหารและคาเฟ่นครพนม">
    <meta name="twitter:image" content="${OG_IMAGE_URL}">

    <!-- LCP image first; wsrv.nl serves the photos further down -->
    ${lcpPreload}
    <link rel="preconnect" href="https://wsrv.nl">
    <meta name="rendered-at" content="${Date.now()}">

    <!-- Agentic Resource Discovery (ARD / WebMCP) for AI Agents -->
    <link rel="ai-catalog" href="/.well-known/ai-catalog.json" type="application/json">
    <link rel="ard" href="/.well-known/ard.json" type="application/json">

    <!-- Fonts: self-hosted woff2 (public/fonts/link-fonts.css), font-display: swap. The stylesheet is non-blocking,
         so the first paint uses fallback fonts and the font files never compete with the LCP photo. -->
    <link rel="stylesheet" href="/fonts/link-fonts.css" media="print" onload="this.media='all'">
    <noscript><link rel="stylesheet" href="/fonts/link-fonts.css"></noscript>

    <script>
        // Language: ?lang=th|en|zh|lo, else the visitor's saved choice, else a phone whose first
        // language is Chinese or Lao, else Thai. Set before paint so nothing flashes.
        document.documentElement.classList.add('js');
        var HAUS_LANGS = { th: 'th', en: 'en', zh: 'zh-Hans', lo: 'lo' };
        function loadLaoFont() {
            if (document.getElementById('font-lao')) return;
            var f = document.createElement('link');
            f.id = 'font-lao'; f.rel = 'stylesheet';
            f.href = 'https://fonts.googleapis.com/css2?family=Noto+Sans+Lao:wght@400;500;600;700&display=swap';
            document.head.appendChild(f);
        }
        (function() {
            try {
                var q = new URLSearchParams(location.search).get('lang');
                var l = HAUS_LANGS[q] ? q : localStorage.getItem('haus_lang');
                if (HAUS_LANGS[q]) localStorage.setItem('haus_lang', q);
                if (!HAUS_LANGS[l]) {
                    var first = String((navigator.languages && navigator.languages[0]) || navigator.language || '').toLowerCase();
                    l = first.indexOf('zh') === 0 ? 'zh' : first.indexOf('lo') === 0 ? 'lo' : 'th';
                }
                document.documentElement.lang = HAUS_LANGS[l];
                if (l === 'lo') loadLaoFont();
            } catch (e) {}
        })();
    </script>
    <style>${LINK_CSS}    </style>

    <!-- Google Tag Manager (GTM-NPVTXNM9) with Zero-Loss Queue & High Performance -->
    <script>
        window.dataLayer = window.dataLayer || [];
        window.dataLayer.push({'gtm.start': new Date().getTime(), event: 'gtm.js'});
        function gtag(){window.dataLayer.push(arguments);}
        window.gtag = gtag;

        // Non-blocking deferred loading of GTM container script
        (function() {
            let loaded = false;
            // Staff devices (marked by the React app on /admin, /staff, /pos) never load GTM,
            // so their visits to /link are not counted in GA4 / Google Ads. ?internal=off clears it.
            let isInternal = false;
            try {
                if (new URLSearchParams(window.location.search).get('internal') === 'off') {
                    localStorage.removeItem('haus_internal');
                } else {
                    isInternal = localStorage.getItem('haus_internal') === '1';
                }
            } catch (e) {}
            window.loadGtm = function() {
                if (loaded || isInternal) return;
                loaded = true;
                const s = document.createElement('script');
                s.async = true;
                s.src = 'https://www.googletagmanager.com/gtm.js?id=GTM-NPVTXNM9';
                document.head.appendChild(s);
            };

            const isBot = Boolean(
                navigator.webdriver ||
                /Lighthouse|Headless|PageSpeed|PTST|Chrome-Lighthouse|Google-InspectionTool|Bytespider/i.test(navigator.userAgent)
            );

            if (!isBot) {
                // Immediate GTM load upon any real user engagement or touch
                const userEvents = ['pointerdown', 'touchstart', 'scroll', 'keydown', 'click', 'mousemove'];
                const triggerGtm = function() {
                    window.loadGtm();
                    userEvents.forEach(evt => window.removeEventListener(evt, triggerGtm, { passive: true }));
                };
                userEvents.forEach(evt => window.addEventListener(evt, triggerGtm, { passive: true, once: true }));

                // Otherwise load GTM in the first idle moment after the page has loaded (at most 1.5s
                // later), so it never competes with the first view. Kept short on purpose: an earlier
                // 3.5s idle wait lost conversions on mobile, because a quick tap on "นำทาง" / LINE / โทร
                // hands off to the Maps/LINE app before GTM arrives. Any touch or scroll loads it at once.
                // Bots are excluded above, so lab (Lighthouse) scores never include GTM either way.
                const scheduleGtm = function() {
                    if ('requestIdleCallback' in window) requestIdleCallback(window.loadGtm, { timeout: 1500 });
                    else setTimeout(window.loadGtm, 1000);
                };
                if (document.readyState === 'complete') {
                    scheduleGtm();
                } else {
                    window.addEventListener('load', scheduleGtm, { once: true });
                }
            }
        })();
    </script>
</head>
<body>
    <!-- Google Tag Manager (noscript) -->
    <noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-NPVTXNM9"
    height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>
    <div class="page">
        <header class="top">
            <div class="wrap top-in">
                <div class="brand">
                    <img src="${optImg(logoUrl, 120, 80)}" alt="" class="logo-box" width="40" height="40">
                    <h1 class="shop-name"><span class="shop-title">${escapeHtml(mastTitle)}</span><span class="shop-sub">${escapeHtml(mastSub)}</span></h1>
                </div>
                <nav class="top-nav" aria-label="ส่วนต่าง ๆ ของหน้า">
                    <a href="#sec-menu" onclick="handleMenuClick(event)">${tt('เมนู', 'Menu')}</a>
                    ${atmImages.length > 0 ? `<a href="#sec-vibe" class="wide-only">${tt('บรรยากาศ', 'Atmosphere')}</a>` : ''}
                    ${setGroups.length > 0 ? `<a href="#starter-card" class="wide-only">${tt('ชุดอาหาร', 'Sets', '套餐', 'ຊຸດອາຫານ')}</a>` : ''}
                    <a href="#sec-visit">${tt('การเดินทาง', 'Visit', '怎么来', 'ການເດີນທາງ')}</a>
                    <a href="/booking" onclick="handleBookingClick(event)">${tt('จองโต๊ะ', 'Book a table')}</a>
                </nav>
                <!-- Live status: can I go now? -->
                <div class="status-cell" aria-live="polite">
                    <span class="status-now" id="open-status" data-hours="${hours}" data-closed="${closedDays.join(',')}">${closedDays.length ? tt(closedTh, closedEn, closedZh, closedLo) : `<span class="dot"></span> ${tt('เปิดทุกวัน', 'Open daily')}`}</span>
                    <span class="status-sub" id="status-hours">${tt(hoursMain, hoursMainEn, hoursMainEn, hoursMainEn)}</span>
                    <span class="status-sub" id="kitchen-note" hidden></span>
                </div>
                <a href="${mapUrl}" target="_blank" rel="noopener noreferrer" class="btn second top-map" onclick="handleDirectionsClick(event)">${tt('นำทาง', 'Directions')}</a>
                <div class="lang">
                    <button type="button" class="lang-btn" data-pop aria-controls="lang-pop" aria-expanded="false" aria-label="Language / ภาษา / 语言 / ພາສາ" onclick="togglePop('lang-pop')"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.2 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.2-3.8-8.5s1.2-6.1 3.8-8.5z"/></svg>${tt('TH', 'EN', '中文', 'ລາວ')}</button>
                    <!-- Each language in its own script, so a visitor who can't read Thai still finds theirs -->
                    <div class="pop down" id="lang-pop" role="group" aria-label="Language / ภาษา / 语言 / ພາສາ"><button type="button" class="lang-cell" data-lang="th" lang="th" onclick="setLang('th')">ไทย</button><button type="button" class="lang-cell" data-lang="en" lang="en" onclick="setLang('en')">English</button><button type="button" class="lang-cell" data-lang="zh" lang="zh-Hans" onclick="setLang('zh')">中文</button><button type="button" class="lang-cell" data-lang="lo" lang="lo" onclick="setLang('lo')">ລາວ</button></div>
                </div>
            </div>
        </header>

        <main id="main">

        ${showStory ? `<!-- Hero: the shop's own food, the shop's own line, and the way here -->
        <section class="hero" aria-labelledby="hero-line">
            <picture class="hero-photo">
                <source media="${HERO_WIDE}" type="image/avif" srcset="${photoSet('hero-table', [1024, 1600])}" sizes="${HERO_WIDE_SIZES}">
                <source media="${HERO_WIDE}" type="image/webp" srcset="${PHOTO_BASE}hero-table-1024.webp">
                <source type="image/avif" srcset="${photoSet('hero-phone', [640, 960])}" sizes="100vw">
                <img src="${PHOTO_BASE}hero-phone-960.webp" alt="คั่วกลิ้งผักแนม แกงส้มปลาสำลี และแกงไตปลาของร้านในบ้าน" width="960" height="1200" loading="eager" fetchpriority="high">
            </picture>
            <div class="hero-text">
                <h2 class="hero-line" id="hero-line">${tt(...['th', 'en', 'zh', 'lo'].map(storyLineHtml))}</h2>
                <p class="hero-sub">${tt(...['th', 'en', 'zh', 'lo'].map(l => phrasesHtml(STORY[l].sub, '|', STORY[l].gap)))}</p>
            </div>
            <div class="hero-acts">
                <div class="hero-btns">
                    <a href="${mapUrl}" id="cta-hero-map" target="_blank" rel="noopener noreferrer" class="btn primary" onclick="handleDirectionsClick(event)">${tt('นำทางมาที่ร้าน', 'Get directions')} <span class="arrow" aria-hidden="true">↗</span></a>
                    <a href="#sec-menu" id="cta-hero-menu" class="btn second" onclick="handleMenuClick(event)">${tt('ดูเมนู', 'See the menu', '看菜单', 'ເບິ່ງເມນູ')}</a>
                </div>
                <p class="hero-info"><span class="line">${directionsSubHtml}</span><span class="line">${tt('มีที่จอดรถ · ไม่ต้องจองก็มาได้', 'Parking · Walk-ins welcome', '有停车位 · 无需订位', 'ມີບ່ອນຈອດລົດ · ບໍ່ຈອງກໍມາໄດ້')}</span></p>
            </div>
        </section>` : ''}

        <!-- Location-first banner: rendered only when utm_content says the ad sold the location -->
        ${locationFirst ? `<section class="loc-hero" id="loc-hero" aria-labelledby="loc-title">
            <div class="wrap loc-hero-in">
                <h2 class="loc-hero-title" id="loc-title">${directionsSubHtml}</h2>
                <p class="loc-hero-sub">${tt('ริมโขง · ไม่ต้องจองก็มาได้ · มีที่จอดรถ', 'By the Mekong · Walk-ins welcome · Parking')}</p>
                <a href="${mapUrl}" target="_blank" rel="noopener noreferrer" class="btn" onclick="handleDirectionsClick(event)">${tt('นำทางมาที่ร้าน', 'Get directions')} <span class="arrow" aria-hidden="true">↗</span></a>
            </div>
        </section>` : ''}

        ${isCafe ? `<!-- /cafe: café intro and drinks first -->
        <section class="loc-hero with-photo" id="cafe-hero" aria-labelledby="cafe-title">
            <picture><source type="image/avif" srcset="${photoSet('coffee', [480, 900])}" sizes="(min-width: 900px) 50vw, 100vw"><img class="loc-hero-photo" src="${PHOTO_BASE}coffee-900.webp" alt="กาแฟร้อนริมหน้าต่างร้านในบ้าน" width="900" height="1200" loading="eager" fetchpriority="high"></picture>
            <div class="wrap loc-hero-in">
                <h2 class="loc-hero-title" id="cafe-title">${tt('<span class="nb">คาเฟ่ริมโขง</span> <span class="nb">นครพนม</span>', 'Mekong riverside café, Nakhon Phanom', '那空拍侬湄公河畔咖啡馆', 'ຄາເຟ່ແຄມຂອງ ນະຄອນພະນົມ')}</h2>
                <p class="loc-hero-sub">${tt('<span class="nb">ร้านกาแฟนั่งสบาย</span> <span class="nb">วิวแม่น้ำโขง</span> <span class="nb">นั่งชิลหรือนั่งทำงานได้</span><br><span class="nb">ขับรถ 2 นาทีจากลานพญานาค · มีที่จอดรถ</span>', '<span class="nb">Coffee and matcha by the river,</span> <span class="nb">fine for working</span><br><span class="nb">2 min drive from Naga Square · Parking</span>')}</p>
                <a href="${mapUrl}" target="_blank" rel="noopener noreferrer" class="btn" onclick="handleDirectionsClick(event)">${tt('นำทางมาที่ร้าน', 'Get directions')} <span class="arrow" aria-hidden="true">↗</span></a>
            </div>
        </section>
        ${cafeItems.length > 0 ? `<section class="sec wrap" aria-labelledby="drinks-title">
            <h2 class="title head" id="drinks-title">${tt('เครื่องดื่มแนะนำ', 'Drinks to try', '推荐饮品', 'ເຄື່ອງດື່ມແນະນຳ')}</h2>
            <div class="items two">${cafeItems.map(item => itemRowHtml(item, true)).join('')}</div>
        </section>` : ''}` : ''}

        ${signatures.length > 0 ? `<!-- Three dishes to start with: names, prices and spice levels come from the live menu -->
        <section class="sec" aria-labelledby="sig-title">
            <div class="wrap head"><h2 class="title" id="sig-title">${tt('<span class="nb">มาทั้งที</span> <span class="nb">ลองจานนี้ก่อน</span>', 'First visit? Start with these', '第一次来，先点这几道', 'ມາທັງທີ ລອງຈານນີ້ກ່ອນ')}</h2></div>
            <div class="wrap sig-strip">
                ${signatures.map((s, i) => `<article class="sig">
                    <button type="button" class="shot sig-photo" aria-label="ขยายรูป ${escapeHtml(s.item.name)}" onclick="openLightbox('${PHOTO_BASE}${s.photo}-800.webp')"><picture><source type="image/avif" srcset="${photoSet(s.photo, [480, 800, 1080])}" sizes="${SIG_SIZES[i]}"><img src="${PHOTO_BASE}${s.photo}-800.webp" alt="${escapeHtml(s.item.name)}" width="800" height="1000" decoding="async" ${i === 0 && !showStory && !isCafe ? 'loading="eager" fetchpriority="high"' : 'loading="lazy"'}></picture></button>
                    <div class="sig-body">
                        <h3 class="sig-name">${itemNameHtml(s.item)}</h3>
                        <p class="sig-facts"><span class="sig-price num">฿${escapeHtml(s.item.price)}</span>${heatHtml(s.item.spice)}</p>
                        <p class="sig-say">${ttPhrases(s.say)}</p>
                    </div>
                </article>`).join('')}
            </div>
            <div class="wrap sig-more"><a href="#sec-menu" class="link" onclick="handleMenuClick(event)">${tt(`ดูเมนูทั้งหมด ${menuItems.length} รายการ`, `See the full menu · ${menuItems.length} items`, `查看完整菜单 · ${menuItems.length} 项`, `ເບິ່ງເມນູທັງໝົດ ${menuItems.length} ລາຍການ`)}</a></div>
        </section>` : ''}

        ${!isCafe ? `<!-- A guest's own words with the photo that guest took -->
        <section class="said" aria-labelledby="said-title">
            <h2 class="vh" id="said-title">${tt('รีวิวจากลูกค้า', 'What a guest said', '顾客评价', 'ລີວິວຈາກລູກຄ້າ')}</h2>
            <div class="said-in">
                <div class="wrap said-words">
                    <blockquote class="said-text">${ttPhrases(REVIEW.text.map(t => `“${t}”`))}</blockquote>
                    <p class="said-by">${tt(...REVIEW.by)}</p>
                    <a class="link" href="${mapUrl}" target="_blank" rel="noopener noreferrer" onclick="logAdEvent('view_reviews')">${tt('อ่านรีวิวทั้งหมด', 'Read all reviews', '查看全部评价', 'ອ່ານລີວິວທັງໝົດ')} <span class="arrow" aria-hidden="true">↗</span></a>
                </div>
                <figure class="said-photo">
                    <img src="${optImg(REVIEW.photo, 675, 80)}" alt="คั่วกลิ้งผักแนม ภาพที่ลูกค้าถ่ายเอง" width="675" height="900" loading="lazy" decoding="async" onerror="this.closest('.said-photo').remove()">
                    <figcaption>${tt('ภาพจากลูกค้าเจ้าของรีวิว', 'Photo by the same guest', '照片由该顾客拍摄', 'ຮູບຈາກລູກຄ້າທີ່ຂຽນລີວິວ')}</figcaption>
                </figure>
            </div>
        </section>` : ''}

        ${moods.length > 1 ? `<!-- What do you feel like eating: mood first, party size further down -->
        <section class="sec moods" aria-labelledby="moods-title">
            <div class="wrap moods-in">
                <h2 class="title head" id="moods-title">${tt('<span class="nb">วันนี้</span><span class="nb">อยากกิน</span><span class="nb">แบบไหน</span>', 'What’s your mood?', '今天想怎么吃？', 'ມື້ນີ້ຢາກກິນແບບໃດ')}</h2>
                <div class="mood-grid" role="tablist" aria-labelledby="moods-title">
                    ${moods.map((m, i) => `<button type="button" class="mood" role="tab" id="mood-${m.key}" aria-controls="mood-list-${m.key}" aria-selected="${i === 0}" onclick="selectMood('${m.key}')">
                        <img src="${optImg(m.photo, 600)}${m.crop || ''}" alt="" width="300" height="300" loading="lazy" decoding="async">
                        <span class="mood-text"><span class="mood-name">${ttPhrases(m.title)}</span><span class="mood-sub">${tt(...m.sub)}</span></span>
                    </button>`).join('')}
                </div>
                <div class="mood-lists">
                    ${moods.map((m, i) => `<div class="mood-list items" role="tabpanel" id="mood-list-${m.key}" aria-labelledby="mood-${m.key}"${i === 0 ? ' data-on' : ' inert'}>${m.items.map(item => itemRowHtml(item)).join('')}</div>`).join('')}
                </div>
            </div>
        </section>` : ''}

        ${air.length > 0 ? `<!-- Atmosphere: one large photo and three smaller ones, before anyone has to choose from a menu -->
        <section class="sec" id="sec-vibe" aria-labelledby="air-title">
            <div class="wrap">
                <div class="head">
                    <h2 class="title" id="air-title">${tt('<span class="nb">มานั่งในบ้าน</span><span class="nb">กันครับ</span>', 'Come sit with us', '来“家里”坐坐吧', 'ມານັ່ງໃນບ້ານກັນ')}</h2>
                    <p class="lede">${tt('<span class="nb">จะมื้อเที่ยง มื้อเย็น</span> <span class="nb">หรือแค่กาแฟสักแก้ว</span> <span class="nb">ก็แวะมาได้เสมอ</span>', 'Lunch, dinner, or just one coffee. You are always welcome.', '午餐、晚餐，或者只喝一杯咖啡，随时欢迎。', 'ຈະມື້ທ່ຽງ ມື້ແລງ ຫຼື ແຄ່ກາເຟຈັກຈອກ ກໍແວ່ມາໄດ້ສະເໝີ')}</p>
                </div>
                <div class="air">
                    ${air.map((p, i) => `<button type="button" class="shot air-${i}" aria-label="ขยายรูป" onclick="openLightbox('${p.big}', 'view_atmosphere')">${p.img}</button>`).join('')}
                </div>
                <div class="air-foot"><a href="/booking" class="link" onclick="handleBookingClick(event)">${tt('จองโต๊ะล่วงหน้า', 'Book a table')}</a></div>
            </div>
        </section>` : ''}

        ${setGroups.length > 0 ? `
        <!-- Sets by party size: every set, side by side, so price per person and dishes compare at a glance -->
        <section class="tone sets" id="starter-card" data-lunch="${lunchWindow}" data-default="${escapeHtml(defaultGroup)}" aria-labelledby="sets-title">
            <div class="wrap sets-in">
                <div class="head">
                    <h2 class="title" id="sets-title">${tt('มากันกี่คนดี?', 'How many of you?', '几位一起来？', 'ມາກັນຈັກຄົນດີ?')}</h2>
                    <p class="lede">${tt('<span class="nb">ไม่แน่ใจ</span> <span class="nb">เริ่มจากชุดแรกได้เลย</span>', 'Not sure? Start with the first set.', '拿不定主意？先从第一款开始。', 'ບໍ່ແນ່ໃຈ ເລີ່ມຈາກຊຸດທຳອິດໄດ້ເລີຍ')}</p>
                </div>
                ${setGroups.length > 1 ? `<div class="set-tabs" role="tablist" aria-label="มากี่คน" style="--n:${setGroups.length};--i:${setGroups.findIndex(g => g.key === initialGroup)}">
                    ${setGroups.map(g => `<button type="button" class="set-tab" role="tab" id="set-tab-${g.min}" aria-controls="set-panel-${g.min}" aria-selected="${g.key === initialGroup}" data-group="${g.key}" onclick="selectSetGroup('${g.key}')">${tt(`${g.key} คน`, peopleEn(g.key), `${g.key} 人`, `${g.key} ຄົນ`)}</button>`).join('')}
                </div>` : ''}
                <div class="set-panels">
                    ${setGroups.map(g => `<div class="set-panel${g.rows.length > 2 ? ' many' : ''}" role="tabpanel" id="set-panel-${g.min}" aria-labelledby="set-tab-${g.min}" data-group="${g.key}"${g.key === initialGroup ? '' : ' hidden'}>
                        ${g.rows.map(r => `<article class="set">
                            ${r.photo ? `<button type="button" class="shot set-photo" aria-label="ขยายรูป ${escapeHtml(r.title)}" onclick="openLightbox('${r.bigImg}', 'select_set_item')"><img src="${r.photo}" alt="${escapeHtml(r.title)}" width="480" height="480" loading="lazy" decoding="async"></button>` : ''}
                            <div class="set-body">
                                <h3 class="set-name">${tt(setTitleHtml(r.title), setTitleHtml(r.titleEn), r.titleZh && setTitleHtml(r.titleZh), r.titleLo && setTitleHtml(r.titleLo))}</h3>
                                <p class="set-price"><span class="num">฿${r.price}</span>${r.perPerson ? `<span class="set-pp">${tt(escapeHtml(r.perPerson), escapeHtml(r.perPersonEn), escapeHtml(r.perPersonZh), escapeHtml(r.perPersonLo))}</span>` : ''}</p>
                                ${r.heat}
                                <p class="set-dishes">${tt(phrasesHtml(r.dishes, '•', ' '), phrasesHtml(r.dishesEn, '•', ' '), r.dishesZh && phrasesHtml(r.dishesZh, '•', ' '), r.dishesLo && phrasesHtml(r.dishesLo, '•', ' '))}</p>
                            </div>
                        </article>`).join('')}
                    </div>`).join('')}
                </div>
                <div class="set-foot">
                    <p>${tt('อยากได้โต๊ะแน่นอน?', 'Want a table for sure?')}</p>
                    <a href="/booking" class="btn second" onclick="handleStarterClick(event, 'booking')">${tt('จองล่วงหน้า', 'Book ahead')}</a>
                    <a href="/pickup" class="link" onclick="handleStarterClick(event, 'pickup')">${tt('สั่งรับหน้าร้าน', 'Order for pickup')}</a>
                    <a href="tel:+66985284217" class="link" onclick="handleStarterClick(event, 'call')">${tt('โทรสอบถาม', 'Call us')}</a>
                </div>
            </div>
        </section>` : ''}

        <!-- ─── MENU ─── -->
        <section class="sec" id="sec-menu" aria-labelledby="menu-title">
            <div class="wrap head head-row">
                <h2 class="title" id="menu-title">${tt('<span class="nb">เลือกจากรส</span><span class="nb">ที่อยากกิน</span>', 'Pick by taste', '按口味挑一道', 'ເລືອກຈາກລົດ ທີ່ຢາກກິນ')}</h2>
                <div class="fc-nav">
                    <span class="meta">${tt(`ปัดดูได้ ${LINK_CARDS.cards.length} จาน`, `Swipe · ${LINK_CARDS.cards.length} dishes`, `滑动查看 ${LINK_CARDS.cards.length} 道`, `ປັດເບິ່ງ ${LINK_CARDS.cards.length} ຈານ`)}</span>
                    <div class="fc-nav-btns"><button type="button" class="fc-prev" aria-label="จานก่อนหน้า / Previous dish">←</button><button type="button" class="fc-next" aria-label="จานถัดไป / Next dish">→</button></div>
                </div>
            </div>
            <div class="wrap fc-strip" tabindex="0" role="group" aria-labelledby="menu-title">${foodCardsHtml}</div>

            <div class="wrap">
                ${recommendedItems.length > 0 ? `<div class="menu-block">
                    <h3 class="subtitle">${tt('เมนูแนะนำ', 'Recommended')}</h3>
                    <div class="items two">${recommendedItems.map(item => itemRowHtml(item, true)).join('')}</div>
                </div>` : ''}
                <div class="menu-doors">
                    <button type="button" class="full-menu-btn" id="btn-full-menu" onclick="toggleFullMenu(true)"><span><span id="full-menu-label">${tt(`ดูเมนูทั้งหมด ${menuItems.length} รายการ`, `See the full menu · ${menuItems.length} items`, `查看完整菜单 · ${menuItems.length} 项`, `ເບິ່ງເມນູທັງໝົດ ${menuItems.length} ລາຍການ`)}</span><span class="door-sub">${tt('ทุกหมวด พร้อมราคาและระดับความเผ็ด', 'Every category, with prices and spice levels')}</span></span><span class="arrow" id="full-menu-arrow" aria-hidden="true">↓</span></button>
                    ${bookletImages.length > 0 ? `<button type="button" class="booklet-btn" onclick="openBooklet()"><span>${tt('เปิดดูเมนูแบบเล่ม', 'Browse the printed menu')}<span class="door-sub">${tt(`เมนูเล่มจริงของร้าน ${bookletImages.length} หน้า`, `Our menu book · ${bookletImages.length} pages`, `本店的纸质菜单 · ${bookletImages.length} 页`, `ເມນູເຫຼັ້ມແທ້ຂອງຮ້ານ ${bookletImages.length} ໜ້າ`)}</span></span><span class="arrow" aria-hidden="true">→</span></button>` : ''}
                </div>
                <div id="full-menu-content" style="display:none;"></div>
            </div>
        </section>

        ${stripPhotos.length > 0 ? `<!-- The rest of the shop's photos, and photos guests took themselves -->
        <section class="sec" aria-labelledby="strip-title">
            <div class="wrap head head-row"><h2 class="title" id="strip-title">${tt('<span class="nb">ภาพจากร้าน</span> <span class="nb">และคนที่แวะมา</span>', 'From the shop and our guests', '店里和顾客的照片', 'ຮູບຈາກຮ້ານ ແລະ ຄົນທີ່ແວ່ມາ')}</h2><a href="/link/hauscheckin" class="link" onclick="trackClick('click_checkin_board', '/link/hauscheckin')">${tt('ดูบอร์ดเช็กอินของลูกค้า', 'See the guest check-in wall', '查看顾客打卡墙', 'ເບິ່ງກະດານເຊັກອິນຂອງລູກຄ້າ')}</a></div>
            <div class="wrap strip" tabindex="0" role="group" aria-labelledby="strip-title">
                ${stripPhotos.map(p => `<figure class="strip-item">
                    <button type="button" class="shot" aria-label="ขยายรูป" onclick="openLightbox('${optImg(p.url, 900)}', 'view_atmosphere')"><img src="${optImg(p.url, 500, 75)}" alt="${escapeHtml(p.alt)}" width="248" height="330" loading="lazy" decoding="async"></button>
                    ${p.cap ? `<figcaption>${escapeHtml(p.cap)}</figcaption>` : ''}
                </figure>`).join('')}
            </div>
        </section>` : ''}

        <!-- ─── LOCATION AND VISIT ─── -->
        <section class="sec" id="sec-visit" aria-labelledby="visit-title">
            <div class="visit-in">
                <img class="visit-photo" src="${visitImg.href}" srcset="${visitImg.srcset}" sizes="${visitImg.sizes}" alt="หน้าร้านในบ้าน นครพนม ตอนค่ำ" width="900" height="1125" loading="lazy" decoding="async">
                <div class="visit-body wrap">
                    <h2 class="title" id="visit-title">${tt('<span class="nb">อีกนิดเดียว</span> <span class="nb">ก็ถึงในบ้านแล้ว</span>', 'Nearly here. Nearly home.', '再走一点点，就到“家”了', 'ອີກໜ້ອຍດຽວ ກໍຮອດໃນບ້ານແລ້ວ')}</h2>
                    <div class="hours-head">
                        <span class="hours-label">${tt('เวลาเปิด-ปิด', 'Opening hours')}</span>
                        <span class="hours-state" id="hours-state" hidden></span>
                    </div>
                    ${hoursSplit ? `<div class="hours-grid">
                        <span class="hg-time">${hoursSplit[1]}</span>
                        <span class="hours-line" id="hours-line" aria-hidden="true"><span class="hl-fill"></span><span class="hl-last"></span><span class="hl-now"><span></span></span></span>
                        <span class="hg-time">${hoursSplit[2]}</span>
                    </div>` : `<p class="hours-main">${tt(hoursMain, hoursMainEn, hoursMainEn, hoursMainEn)}</p>`}
                    <p class="hours-count" id="hours-count" hidden>
                        <span class="hc-label"></span>
                        <span class="hc-time" aria-hidden="true"></span>
                        <span class="hc-unit" aria-hidden="true" hidden></span>
                        <span class="hc-sr" role="status"></span>
                    </p>
                    <dl class="visit-facts">
                        ${lastOrder ? `<dt>${tt('ปิดรับออเดอร์', 'Last order', '最后点餐', 'ປິດຮັບອໍເດີ')}</dt><dd>${tt(`${lastOrder} น.`, lastOrder, lastOrder, lastOrder)}</dd>` : ''}
                        ${closedDays.length ? `<dt>${tt('วันหยุด', 'Closed', '休息日', 'ມື້ພັກ')}</dt><dd>${tt(closedTh.replace('หยุด', ''), closedEn.replace('Closed on ', ''), closedZh.replace('休息', ''), closedLo.replace('ປິດ', ''))}</dd>` : ''}
                        <dt>${tt('ที่ตั้ง', 'Location')}</dt><dd class="visit-where">${locationShortHtml}</dd>
                        <dt>${tt('โทร', 'Call')}</dt><dd><a href="tel:+66985284217" onclick="handleCallClick(event)">098-528-4217</a></dd>
                    </dl>
                    <p class="visit-addr">${tt(locationText, locationTextEn, locationTextZh, locationTextLo)}</p>
                    <div class="visit-btns">
                        <a href="${mapUrl}" id="cta-connect-map" target="_blank" rel="noopener noreferrer" class="btn primary" onclick="handleDirectionsClick(event)">${tt('นำทางมาที่ร้าน', 'Get directions')}</a>
                        <a href="/booking" class="btn second" onclick="handleBookingClick(event)">${tt('จองโต๊ะล่วงหน้า', 'Book a table')}</a>
                    </div>
                </div>
            </div>
        </section>

        <!-- ─── CONTACT ─── -->
        <section class="sec wrap" id="sec-connect" aria-labelledby="connect-title">
            <h2 class="title head" id="connect-title">${tt('ติดต่อและสั่งกลับบ้าน', 'Contact and takeaway', '联系与外带', 'ຕິດຕໍ່ ແລະ ສັ່ງກັບບ້ານ')}</h2>
            <div class="rows">
                <a href="${lineUrl}" id="cta-connect-line" target="_blank" rel="noopener noreferrer" class="row-link" onclick="handleLineClick(event)"><span>${tt('แชท LINE', 'Chat on LINE')}<span class="row-sub">${tt('สอบถามหรือสั่งอาหาร', 'Ask us or order')}</span></span><span class="arrow" aria-hidden="true">→</span></a>
                <a href="tel:+66985284217" id="cta-connect-call" class="row-link" onclick="handleCallClick(event)"><span>${tt('โทรหาร้าน', 'Call the shop')}<span class="row-sub">098-528-4217</span></span><span class="arrow" aria-hidden="true">→</span></a>
                <a href="/pickup" class="row-link" onclick="handlePickupClick(event)"><span>${tt('สั่งรับหน้าร้าน', 'Order for pickup')}<span class="row-sub">${tt('สั่งออนไลน์ แล้วแวะรับ', 'Order online, pick up at the shop')}</span></span><span class="arrow" aria-hidden="true">→</span></a>
                <a href="https://lin.ee/8uqmIzZ" target="_blank" rel="noopener noreferrer" class="row-link" onclick="trackClick('click_lineman', 'LINE MAN'); logAdEvent('click_lineman')"><span>${tt('เดลิเวอรีผ่าน LINE MAN', 'Delivery via LINE MAN')}<span class="row-sub">${tt('สั่งผ่านแอป LINE MAN', 'Order in the LINE MAN app')}</span></span><span class="arrow" aria-hidden="true">→</span></a>
                <a href="${igUrl}" target="_blank" rel="noopener noreferrer" class="row-link" onclick="trackClick('click_instagram', 'Instagram')"><span>Instagram<span class="row-sub">@inthehausth</span></span><span class="arrow" aria-hidden="true">→</span></a>
                <a href="${fbUrl}" target="_blank" rel="noopener noreferrer" class="row-link" onclick="trackClick('click_facebook', 'Facebook')"><span>Facebook<span class="row-sub">In the haus</span></span><span class="arrow" aria-hidden="true">→</span></a>
                <a href="/qa" class="row-link" onclick="trackClick('click_faq', '/qa')"><span>${tt('คำถามที่พบบ่อย', 'FAQ')}<span class="row-sub">${tt('รวมคำถามที่ลูกค้าถามบ่อย', 'Questions guests often ask')}</span></span><span class="arrow" aria-hidden="true">→</span></a>
                ${stripPhotos.length > 0 ? '' : `<a href="/link/hauscheckin" class="row-link" onclick="trackClick('click_checkin_board', '/link/hauscheckin')"><span>${tt('บอร์ดเช็กอินลูกค้า', 'Guest check-in wall')}<span class="row-sub">${tt('รูปจากลูกค้าที่มาร้าน', 'Photos from our guests')}</span></span><span class="arrow" aria-hidden="true">→</span></a>`}
            </div>
        </section>
        </main>

        <footer>
            <div class="wrap">
                <p class="footer-brand">${escapeHtml(mastTitle)}</p>
                <p class="footer-sub">จริตจัด รสชัดเจน · Real Southern Taste</p>
                <p class="footer-seo">ในบ้าน นครพนม · ร้านอาหารและคาเฟ่ริมโขงสำหรับคนที่มองหาร้านน่านั่งในนครพนม · อาหารรสชัด กาแฟ และเครื่องดื่ม มื้อกลางวันถึงมื้อค่ำ · ร้านเด็ดนครพนม · ร้านอาหารริมโขงใกล้ฉัน · คาเฟ่ นครพนม · ร้านกาแฟ นครพนม · จริตจัด รสชัดเจน ที่นี่นครพนม${tags.map(t => ` · ${escapeHtml(t)}`).join('')}</p>
                <p class="footer-copy">© ${new Date().getFullYear()} In the haus · Nakhon Phanom</p>
            </div>
        </footer>

        <!-- Bottom bar (phones and tablets): directions first, contact gathers LINE and the phone -->
        <nav class="sticky-bar at-hero" aria-label="ติดต่อด่วน">
            <div class="sticky-inner">
                <a href="${mapUrl}" id="cta-sticky-map" target="_blank" rel="noopener noreferrer" class="sticky-btn sticky-map" onclick="handleDirectionsClick(event)"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21c-4.3-4.2-6.5-7.7-6.5-10.8a6.5 6.5 0 0 1 13 0c0 3.1-2.2 6.6-6.5 10.800z"/><circle cx="12" cy="10.2" r="2.3"/></svg><span>${tt('นำทาง', 'Directions')}</span></a>
                <a href="#sec-menu" id="cta-sticky-menu" class="sticky-btn" onclick="handleMenuClick(event)"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 4h13v16h-13zM9 9h6M9 13h6"/></svg><span>${tt('ดูเมนู', 'Menu')}</span></a>
                <a href="/booking" id="cta-sticky-booking" class="sticky-btn" onclick="handleBookingClick(event)"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 6h15v14h-15zM4.5 10.500h15M8.5 3.500V8M15.5 3.500V8"/></svg><span>${tt('จองโต๊ะ', 'Book')}</span></a>
                <button type="button" id="cta-sticky-contact" class="sticky-btn" data-pop aria-controls="contact-pop" aria-expanded="false" onclick="toggleContact()"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 5h15v11h-8l-4 3.800V16h-3z"/></svg><span>${tt('ติดต่อ', 'Contact')}</span></button>
            </div>
            <div class="pop up" id="contact-pop" role="group" aria-label="ติดต่อร้าน">
                <a href="${lineUrl}" id="cta-sticky-line" target="_blank" rel="noopener noreferrer" onclick="handleLineClick(event)">${tt('แชท LINE', 'LINE chat')}</a>
                <a href="tel:+66985284217" id="cta-sticky-call" onclick="handleCallClick(event)"><span>${tt('โทร', 'Call')}</span><span class="num">098-528-4217</span></a>
            </div>
        </nav>
    </div>

    <!-- Image Lightbox Modal -->
    <div id="lightbox-modal" class="modal" onclick="closeLightbox()">
        <button class="modal-close" onclick="closeLightbox()">${tt('ปิด', 'Close')}</button>
        <img id="lightbox-img" class="modal-content" src="" alt="รูปขยาย">
    </div>

    <!-- Booklet Viewer Modal -->
    <div id="booklet-modal" class="modal" onclick="closeBooklet(event)">
        <button class="modal-close" onclick="closeBooklet()">${tt('ปิด', 'Close')}</button>
        <div class="modal-stack" onclick="event.stopPropagation()">
            <img id="booklet-img" class="modal-content" alt="หน้าเมนูแบบเล่ม" decoding="async">
            <div class="booklet-nav">
                <button onclick="prevBookletPage()">← ${tt('ก่อนหน้า', 'Prev')}</button>
                <span id="booklet-counter" class="num">1 / ${bookletImages.length}</span>
                <button onclick="nextBookletPage()">${tt('ถัดไป', 'Next')} →</button>
            </div>
        </div>
    </div>

    <!-- Micro Client Interactivity & 100% Google Ads Conversion Engine -->
    <script>
        // /link and /cafe share this script: clicks carry the page they happened on
        const PAGE_PATH = window.location.pathname || '/link';
        // ─── BOOKLET DATA ───
        const bookletPages = ${JSON.stringify(bookletImages.map(img => optImg(img, 900)))};
        let currentBookletIdx = 0;

        // ─── FIRST-TIME SET CHOOSER (tabs by party size) ───
        const starterCard = document.getElementById('starter-card');
        // ─── MOTION (motion.dev, mini WAAPI build) ───
        // One cached import for the food cards. Nothing on /link waits for it: until it arrives (or if it fails, or the
        // guest prefers reduced motion) the cards are the finished ones in the HTML.
        const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        let motionLoading = null;
        function loadMotion() {
            if (!motionLoading) {
                motionLoading = import('https://cdn.jsdelivr.net/npm/motion@12.23.26/mini/+esm').then(function(m) { return m.animate; });
            }
            return motionLoading;
        }

        function selectSetGroup(key, silent) {
            if (!starterCard) return;
            const panel = starterCard.querySelector('.set-panel[data-group="' + key + '"]');
            if (!panel || !panel.hidden) return;
            if (!silent) panel.parentNode.classList.add('switched');
            starterCard.querySelectorAll('.set-panel').forEach(function(p) { p.hidden = p !== panel; });
            starterCard.querySelectorAll('.set-tab').forEach(function(t, i) {
                const on = t.dataset.group === key;
                t.setAttribute('aria-selected', String(on));
                if (on) t.parentNode.style.setProperty('--i', i);
            });
            if (!silent) logAdEvent('select_starter_set');
        }
        function handleStarterClick(e, target) {
            logAdEvent('click_starter_set');
            if (target === 'call') handleCallClick(e);
            else if (target === 'booking') handleBookingClick(e);
            else handlePickupClick(e);
        }

        // Lunch hours (Asia/Bangkok): pre-select the solo set for people eating alone / working lunch
        (function() {
            if (!starterCard || !starterCard.querySelector('.set-panel[data-group="1"]')) return;
            const w = (starterCard.dataset.lunch || '').match(/(\\d{1,2})[:.](\\d{2})\\s*-\\s*(\\d{1,2})[:.](\\d{2})/);
            if (!w) return;
            try {
                const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
                const now = Number(parts.find(p => p.type === 'hour').value) * 60 + Number(parts.find(p => p.type === 'minute').value);
                // The server already picked the group; this only corrects a page served from the CDN cache across the window edge
                const inLunch = now >= Number(w[1]) * 60 + Number(w[2]) && now < Number(w[3]) * 60 + Number(w[4]);
                const shown = (starterCard.querySelector('.set-panel:not([hidden])') || {}).dataset;
                const target = inLunch ? '1' : starterCard.dataset.default;
                if (target && shown && shown.group !== target) selectSetGroup(target, true);
            } catch(e) {}
        })();

        // ─── MOOD DOORS ───
        function selectMood(key) {
            const door = document.getElementById('mood-' + key);
            if (!door || door.getAttribute('aria-selected') === 'true') return;
            document.querySelectorAll('.mood').forEach(function(b) { b.setAttribute('aria-selected', String(b === door)); });
            document.querySelectorAll('.mood-list').forEach(function(l) {
                const on = l.id === 'mood-list-' + key;
                l.toggleAttribute('data-on', on);
                l.inert = !on;
            });
            logAdEvent('select_mood_' + key);
        }

        // ─── SMALL MENUS (language, contact) ───
        function popButton(p) { return document.querySelector('[data-pop][aria-controls="' + p.id + '"]'); }
        function closePops() {
            document.querySelectorAll('.pop[data-open]').forEach(function(p) {
                p.removeAttribute('data-open');
                popButton(p).setAttribute('aria-expanded', 'false');
            });
        }
        // Returns true when the menu is now open
        function togglePop(id) {
            const p = document.getElementById(id);
            const open = !p.hasAttribute('data-open');
            closePops();
            if (open) { p.setAttribute('data-open', ''); popButton(p).setAttribute('aria-expanded', 'true'); }
            return open;
        }
        document.addEventListener('click', function(e) {
            if (!e.target.closest('[data-pop]') && (!e.target.closest('.pop') || e.target.closest('.pop a'))) closePops();
        });
        document.addEventListener('keydown', function(e) {
            const p = e.key === 'Escape' && document.querySelector('.pop[data-open]');
            if (p) { closePops(); popButton(p).focus(); }
        });

        // ─── BOTTOM BAR ───
        // Waits below the edge while the opening's own buttons are on screen, so the same action never shows twice.
        // The header's map button (desktop) is an outline for that time and the filled one afterwards.
        (function() {
            const bar = document.querySelector('.sticky-bar.at-hero');
            const acts = document.querySelector('.hero-btns, .loc-hero .btn');
            const mapBtn = document.querySelector('.top-map');
            if (!bar) return;
            if (!acts || !('IntersectionObserver' in window)) { bar.classList.remove('at-hero'); return; }
            new IntersectionObserver(function(entries) {
                const atHero = entries[entries.length - 1].isIntersecting;
                bar.classList.toggle('at-hero', atHero);
                mapBtn.classList.toggle('second', atHero);
                mapBtn.classList.toggle('primary', !atHero);
            }).observe(acts);
        })();

        // ─── REVEAL ON SCROLL ───
        (function() {
            if (!('IntersectionObserver' in window) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
            const io = new IntersectionObserver(function(entries) {
                entries.forEach(function(en) {
                    if (!en.isIntersecting) return;
                    const el = en.target;
                    io.unobserve(el);
                    el.classList.add('in');
                    // Done: hand the element back to its own transitions (press, hover)
                    setTimeout(function() { el.classList.remove('rise', 'in'); }, 900);
                });
            }, { rootMargin: '0px 100% -6% 100%' });
            const fold = window.innerHeight;
            document.querySelectorAll('.title, .lede, .sig, .said-text, .said-by, .said-photo, .mood, .mood-lists, .air .shot, .set-tabs, .set-panels, .fc-strip, .strip-item, .visit-photo, .visit-body, .row-link, .footer-brand').forEach(function(el) {
                if (el.getBoundingClientRect().top < fold) return;
                const i = Array.prototype.indexOf.call(el.parentNode.children, el);
                el.style.setProperty('--d', (i % 4) * 60 + 'ms');
                el.classList.add('rise');
                io.observe(el);
            });
        })();

        // ─── LAZY PHOTOS FADE IN ───
        // Only photos still loading are touched, so nothing is hidden without JS or when already cached
        (function() {
            document.querySelectorAll('.shot img[loading="lazy"]').forEach(function(img) {
                if (img.complete) return;
                img.classList.add('img-wait');
                const done = function() { img.classList.remove('img-wait'); };
                img.addEventListener('load', done, { once: true });
                img.addEventListener('error', done, { once: true });
            });
        })();

        // ─── LANGUAGE ───
        const ZH =${JSON.stringify(ZH)};
        const LO = ${JSON.stringify(LO)};
        function TT(th, en, zh, lo) {
            const z = zh || ZH[en], l = lo || LO[en];
            return '<span class="l-th">' + th + '</span><span class="l-en' + (z ? '' : ' l-zh') + (l ? '' : ' l-lo') + '">' + en + '</span>'
                + (z ? '<span class="l-zh">' + z + '</span>' : '') + (l ? '<span class="l-lo">' + l + '</span>' : '');
        }
        function langOnly(th, en, zh, lo) {
            const has = { th: !!th, en: !!en, zh: !!(zh || en), lo: !!(lo || en) };
            const keys = Object.keys(has).filter(function(k) { return has[k]; });
            return keys.length === 4 ? '' : keys.map(function(k) { return ' l-' + k; }).join('');
        }
        function setLang(code) {
            if (!HAUS_LANGS[code]) return;
            document.documentElement.lang = HAUS_LANGS[code];
            if (code === 'lo') loadLaoFont();
            try { localStorage.setItem('haus_lang', code); } catch (e) {}
            document.querySelectorAll('.lang-cell').forEach(function(b) { b.setAttribute('aria-pressed', String(b.dataset.lang === code)); });
            closePops();
            logAdEvent('switch_lang_' + code);
        }
        setLang.sync = function() {
            const cur = Object.keys(HAUS_LANGS).find(function(k) { return HAUS_LANGS[k] === document.documentElement.lang; }) || 'th';
            document.querySelectorAll('.lang-cell').forEach(function(b) { b.setAttribute('aria-pressed', String(b.dataset.lang === cur)); });
        };
        setLang.sync();

        // ─── FOOD CARDS: ARROWS FOR MOUSE USERS ───
        // A mouse cannot swipe the strip, so mouse screens get ← → in the header (and the arrow keys on the strip).
        // One press moves one card; native smooth scroll keeps the snap points exact.
        (function() {
            const strip = document.querySelector('.fc-strip');
            const prev = document.querySelector('.fc-prev'), next = document.querySelector('.fc-next');
            if (!strip || !prev || !next) return;
            const step = function() {
                const c = strip.querySelector('.fc-card');
                return c ? c.getBoundingClientRect().width + (parseFloat(getComputedStyle(strip).columnGap) || 0) : strip.clientWidth;
            };
            const go = function(d) { strip.scrollBy({ left: d * step(), behavior: REDUCED_MOTION ? 'auto' : 'smooth' }); };
            const sync = function() {
                prev.disabled = strip.scrollLeft <= 1;
                next.disabled = strip.scrollLeft >= strip.scrollWidth - strip.clientWidth - 1;
            };
            prev.addEventListener('click', function() { go(-1); });
            next.addEventListener('click', function() { go(1); });
            strip.addEventListener('keydown', function(e) {
                if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
                else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
            });
            strip.addEventListener('scroll', sync, { passive: true });
            sync();
        })();

        // ─── FOOD CARDS: THE WORD RISES FROM BEHIND THE DISH ───
        // Cards are settled in the HTML, so no JS, reduced motion and a failed import all show the finished card.
        // Motion (shared loadMotion, ~23 KB over the wire) loads when the strip is about a screen away;
        // cards already on screen then stay as they are (the first paint is never animated).
        // The word rises each time a card comes into view and folds back when it leaves (owner 2026-11-24).
        (function() {
            const strip = document.querySelector('.fc-strip');
            if (!strip || !('IntersectionObserver' in window) || REDUCED_MOTION) return;
            const EASE = [0.16, 1, 0.3, 1];
            // The push-in is slow drift, not an entrance: a softer ease-out so the scale does not jump in the first second
            const DRIFT = [0.33, 1, 0.68, 1];
            // The breath moves on screen and back, so it eases in and out
            const BREATHE = [0.45, 0, 0.55, 1];
            // The fold moves on screen, so it eases in and out; short enough to stay quicker than the rise
            const FOLD = [0.45, 0, 0.2, 1];
            // Tempo follows the word: sharp words snap up, soft words rise slowly and breathe once
            const TEMPO = { sharp: { dur: 0.4, stagger: 0.07, breathe: 0 }, even: { dur: 0.6, stagger: 0.1, breathe: 0 }, soft: { dur: 0.87, stagger: 0.17, breathe: 4 } };
            const near = new IntersectionObserver(function(entries) {
                if (!entries.some(function(en) { return en.isIntersecting; })) return;
                near.disconnect();
                loadMotion().then(start).catch(function() {});
            }, { rootMargin: '100% 0px' });
            near.observe(strip);

            function start(animate) {
                const vh = window.innerHeight, vw = window.innerWidth;
                const state = new Map();
                strip.querySelectorAll('.fc-card').forEach(function(card) {
                    const r = card.getBoundingClientRect();
                    const onScreen = r.top < vh && r.bottom > 0 && r.left < vw && r.right > 0;
                    state.set(card, { shown: onScreen, runs: [], gen: 0 });
                    if (!onScreen) letters(card).forEach(function(l) { l.style.transform = sunk(l); });
                });
                // Enter at three quarters in view (a swipe has mostly settled); leave below half, while the card is still
                // visible, so the word is seen folding back instead of vanishing
                const seen = new IntersectionObserver(function(entries) {
                    entries.forEach(function(en) {
                        const s = state.get(en.target);
                        if (en.intersectionRatio >= 0.75 && !s.shown) { s.shown = true; play(animate, en.target, s); }
                        else if (en.intersectionRatio < 0.5 && s.shown) { s.shown = false; leave(animate, en.target, s); }
                    });
                }, { threshold: [0, 0.5, 0.75] });
                state.forEach(function(s, card) { seen.observe(card); });
            }

            function letters(card) { return Array.prototype.slice.call(card.querySelectorAll('.fc-word img')); }
            function sunk(l) { return 'translateY(' + l.dataset.rise + '%)'; }
            // Stop what is running and hold each element where it is, so a quick swipe back turns around without a jump
            function halt(s) {
                s.gen++;
                s.runs.forEach(function(r) {
                    const at = getComputedStyle(r.el).transform;
                    r.anim.stop();
                    r.el.style.transform = at === 'none' ? '' : at;
                });
                s.runs = [];
            }
            function run(animate, s, el, to, opts) {
                const from = getComputedStyle(el).transform;
                const anim = animate(el, { transform: [from === 'none' ? 'translateY(0)' : from, to] }, opts);
                s.runs.push({ el: el, anim: anim });
                return anim;
            }

            function play(animate, card, s) {
                halt(s);
                const t = TEMPO[card.dataset.tempo] || TEMPO.even;
                const gen = s.gen;
                run(animate, s, card.querySelector('.fc-scene'), 'scale(1.035)', { duration: 6, ease: DRIFT });
                letters(card).forEach(function(l, i) {
                    const rise = run(animate, s, l, 'translateY(0)', { duration: t.dur, delay: 0.08 + i * t.stagger, ease: EASE });
                    if (!t.breathe) return;
                    // one slow breath after landing, then still: nothing on /link loops
                    rise.finished.then(function() {
                        if (s.gen !== gen) return;
                        run(animate, s, l, 'translateY(-' + t.breathe + 'px)', { duration: 1.2, ease: BREATHE }).finished.then(function() {
                            if (s.gen === gen) run(animate, s, l, 'translateY(0)', { duration: 1.2, ease: BREATHE });
                        });
                    });
                });
            }

            // Exit is quicker than the entrance: the word folds back behind the dish from its last letter, ready to rise again
            function leave(animate, card, s) {
                halt(s);
                run(animate, s, card.querySelector('.fc-scene'), 'scale(1)', { duration: 0.32, ease: FOLD });
                const ls = letters(card);
                ls.forEach(function(l, i) { run(animate, s, l, sunk(l), { duration: 0.32, delay: (ls.length - 1 - i) * 0.03, ease: FOLD }); });
            }
        })();

        // ─── WEEKLY CLOSED DAYS (0 = Sunday, from data-closed). The Bangkok weekday decides, not the phone's ───
        const HAUS_DAY_NAMES = ${JSON.stringify(WEEKDAY_NAMES)};
        function hausClosedDays() {
            const el = document.getElementById('open-status');
            return String((el && el.dataset.closed) || '').split(',').filter(Boolean).map(Number);
        }
        let hausWeekdayFmt = null;
        function bangkokWeekday() {
            try {
                hausWeekdayFmt = hausWeekdayFmt || new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Bangkok', weekday: 'short' });
                return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(hausWeekdayFmt.format(new Date()));
            } catch (e) { return -1; }
        }

        // ─── OPEN / CLOSED STATUS (Asia/Bangkok, from the hours text) ───
        // Named so the live countdown can refresh it the moment the shop opens or closes.
        function updateOpenStatus() {
            const el = document.getElementById('open-status');
            if (!el) return;
            const m = (el.dataset.hours || '').match(/(\\d{1,2})[:.](\\d{2})\\s*-\\s*(\\d{1,2})[:.](\\d{2})/);
            if (!m) return;
            try {
                const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
                const h = Number(parts.find(p => p.type === 'hour').value);
                const mi = Number(parts.find(p => p.type === 'minute').value);
                const now = h * 60 + mi;
                const open = Number(m[1]) * 60 + Number(m[2]);
                let close = Number(m[3]) * 60 + Number(m[4]);
                if (close <= open) close += 24 * 60;
                // A sitting belongs to the day it opened on: after midnight inside an overnight window it is still yesterday's
                const closedDays = hausClosedDays();
                const wd = bangkokWeekday();
                const isOpen = (now >= open && now < close && closedDays.indexOf(wd) < 0)
                    || (now + 24 * 60 >= open && now + 24 * 60 < close && closedDays.indexOf((wd + 6) % 7) < 0);
                const closedToday = !isOpen && closedDays.indexOf(wd) >= 0;
                // Next opening: today if it has not opened yet, otherwise the next day that is not a closed day
                let gap = now < open ? 0 : 1;
                while (gap < 8 && closedDays.indexOf((wd + gap) % 7) >= 0) gap++;
                const nextDay = (wd + gap) % 7;
                const at = m[1] + ':' + m[2];
                const shut = closedToday ? ['วันนี้ร้านหยุด', 'Closed today', '今日休息', 'ມື້ນີ້ຮ້ານປິດ'] : ['ปิดอยู่', 'Closed', '已打烊', 'ປິດຢູ່'];
                const opens = gap >= 2
                    ? ['เปิดวัน' + HAUS_DAY_NAMES.th[nextDay] + ' ' + at + ' น.', 'opens ' + HAUS_DAY_NAMES.en[nextDay].slice(0, 3) + ' ' + at, HAUS_DAY_NAMES.zh[nextDay] + ' ' + at + ' 开门', 'ເປີດ' + HAUS_DAY_NAMES.lo[nextDay] + ' ' + at]
                    : closedToday
                        ? ['เปิดพรุ่งนี้ ' + at + ' น.', 'opens tomorrow ' + at, '明天 ' + at + ' 开门', 'ເປີດມື້ອື່ນ ' + at]
                        : ['เปิด ' + at + ' น.', 'opens ' + at, at + ' 开门', 'ເປີດ ' + at];
                el.innerHTML = isOpen
                    ? '<span class="dot"></span> ' + TT('เปิดอยู่', 'Open now')
                    : '<span class="dot closed"></span> ' + TT(shut[0], shut[1], shut[2], shut[3]);
                const hoursState = document.getElementById('hours-state');
                if (hoursState) {
                    hoursState.innerHTML = isOpen ? TT('เปิดอยู่ตอนนี้', 'Open now', '营业中', 'ເປີດຢູ່ຕອນນີ້') : TT(shut[0] + ' · ' + opens[0], shut[1] + ' · ' + opens[1], shut[2] + ' · ' + opens[2], shut[3] + ' · ' + opens[3]);
                    hoursState.className = 'hours-state' + (isOpen ? '' : ' closed');
                    hoursState.hidden = false;
                }
                const hoursLine = document.getElementById('status-hours');
                if (!isOpen && hoursLine) hoursLine.innerHTML = TT(opens[0], opens[1].charAt(0).toUpperCase() + opens[1].slice(1), opens[2], opens[3]);

                // Last-order note: last hour before "ปิดรับออเดอร์ HH:MM" (older "ครัวปิด" text still parsed), then "kitchen closed"
                const k = (el.dataset.hours || '').match(/(?:ปิดรับออเดอร์|ครัวปิด)\\s*(\\d{1,2})[:.](\\d{2})/);
                const note = document.getElementById('kitchen-note');
                // A page left open past closing drops the last-order note and shows the next opening again
                if (!isOpen && note && !note.hidden) { note.hidden = true; if (hoursLine) hoursLine.hidden = false; }
                if (isOpen && k && note) {
                    let kitchen = Number(k[1]) * 60 + Number(k[2]);
                    if (kitchen < open) kitchen += 24 * 60;
                    const nowAdj = now < open ? now + 24 * 60 : now;
                    const left = kitchen - nowAdj;
                    if (left > 0 && left <= 60) {
                        note.innerHTML = TT('สั่งได้อีก ' + left + ' นาที', left + ' min to last order', '还可点餐 ' + left + ' 分钟', 'ສັ່ງໄດ້ອີກ ' + left + ' ນາທີ');
                        note.hidden = false;
                    } else if (left <= 0) {
                        note.innerHTML = TT('ปิดรับออเดอร์แล้ว', 'Kitchen closed', '已停止点餐', 'ປິດຮັບອໍເດີແລ້ວ');
                        note.hidden = false;
                    }
                    if (!note.hidden && hoursLine) hoursLine.hidden = true;
                }
            } catch(e) {}
        }
        updateOpenStatus();

        // ─── LIVE COUNTDOWN in the hours card: last order / closing / opening ───
        // Shown only when the next change is an hour away or less: minutes only ("38 นาที"), seconds
        // join in the last 10 minutes. A ticker hours out reads as urgency that isn't there.
        // Plain DOM + CSS transforms (no library), ticks on the second boundary, sleeps while the tab is hidden.
        // Each digit is a 0-9 strip that slides into place.
        (function() {
            const box = document.getElementById('hours-count');
            const src = document.getElementById('open-status');
            if (!box || !src) return;
            const text = src.dataset.hours || '';
            const hm = text.match(/(\\d{1,2})[:.](\\d{2})\\s*-\\s*(\\d{1,2})[:.](\\d{2})/);
            if (!hm) return;
            const km = text.match(/(?:ปิดรับออเดอร์|ครัวปิด)\\s*(\\d{1,2})[:.](\\d{2})/);
            const labelEl = box.querySelector('.hc-label');
            const timeEl = box.querySelector('.hc-time');
            const srEl = box.querySelector('.hc-sr');
            const unitEl = box.querySelector('.hc-unit');
            if (unitEl) unitEl.innerHTML = TT('นาที', 'min', '分钟', 'ນາທີ');
            const SHOW_WITHIN = 3600;
            const SECONDS_WITHIN = 600;
            const DAY = 86400;
            const open = (Number(hm[1]) * 60 + Number(hm[2])) * 60;
            let close = (Number(hm[3]) * 60 + Number(hm[4])) * 60;
            if (close <= open) close += DAY;
            let last = km ? (Number(km[1]) * 60 + Number(km[2])) * 60 : null;
            if (last !== null && last < open) last += DAY;
            const LABELS = {
                last: ['ปิดรับออเดอร์ในอีก', 'Last order in'],
                close: ['ร้านปิดในอีก', 'Closes in'],
                open: ['เปิดในอีก', 'Opens in']
            };
            let fmt;
            try { fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }); } catch (e) { return; }

            function nowSec() {
                const p = fmt.formatToParts(new Date());
                const g = function(t) { return Number(p.find(function(x) { return x.type === t; }).value); };
                return g('hour') * 3600 + g('minute') * 60 + g('second');
            }
            const closedDays = hausClosedDays();
            function state() {
                const raw = nowSec();
                const wd = bangkokWeekday();
                const tail = raw < open && raw + DAY < close; // after midnight inside an overnight window: yesterday's sitting
                const n = tail ? raw + DAY : raw;
                if (n >= open && n < close && closedDays.indexOf(tail ? (wd + 6) % 7 : wd) < 0) {
                    const p = (n - open) / (close - open);
                    if (last !== null && n < last) return { kind: 'last', left: last - n, p: p, wd: wd };
                    return { kind: 'close', left: close - n, p: p, wd: wd };
                }
                // The next opening skips the weekly closed days, so a closed day never counts down to its own opening time
                let gap = raw < open ? 0 : 1;
                while (gap < 8 && closedDays.indexOf((wd + gap) % 7) >= 0) gap++;
                return { kind: 'open', left: open - raw + gap * DAY, wd: wd };
            }
            function pad(n) { return n < 10 ? '0' + n : String(n); }

            let cells = [];
            let shape = '';
            let kind = '';
            let weekday = -2;
            function build(str) {
                timeEl.textContent = '';
                cells = [];
                for (const ch of str) {
                    if (ch === ':') {
                        const sep = document.createElement('span');
                        sep.className = 'hc-sep';
                        sep.textContent = ':';
                        timeEl.appendChild(sep);
                        continue;
                    }
                    const d = document.createElement('span');
                    d.className = 'hc-d';
                    const strip = document.createElement('span');
                    strip.className = 'hc-strip';
                    for (let i = 0; i <= 10; i++) {
                        const c = document.createElement('span');
                        c.textContent = String(i % 10);
                        strip.appendChild(c);
                    }
                    d.appendChild(strip);
                    timeEl.appendChild(d);
                    strip.style.transition = 'none';
                    strip.style.transform = 'translateY(' + (-Number(ch)) + 'em)';
                    cells.push({ strip: strip, v: Number(ch) });
                }
                void timeEl.offsetHeight;
                cells.forEach(function(c) { c.strip.style.transition = ''; });
                shape = str.replace(/\\d/g, '0');
            }
            function setDigit(cell, v) {
                if (cell.v === v) return;
                const from = cell.v;
                cell.v = v;
                if (v > from && from === 0) {
                    // Counting down past 0 (0 -> 9, or 0 -> 5 on the seconds' tens): start from the
                    // second "0" at the strip's end so the new digit drops in from above, like the rest.
                    cell.strip.style.transition = 'none';
                    cell.strip.style.transform = 'translateY(-10em)';
                    void cell.strip.offsetHeight;
                    cell.strip.style.transition = '';
                }
                cell.strip.style.transform = 'translateY(' + (-v) + 'em)';
            }
            function spoken(left) {
                const h = Math.floor(left / 3600), m = Math.floor((left % 3600) / 60);
                return LABELS[kind][0] + ' ' + (h ? h + ' ชั่วโมง ' : '') + m + ' นาที';
            }

            let timer = null;
            function tick() {
                const s = state();
                // Midnight changes the wording too ("เปิดพรุ่งนี้" becomes "เปิด"), not only opening and closing
                if (s.kind !== kind || s.wd !== weekday) {
                    const changed = kind !== '';
                    kind = s.kind;
                    weekday = s.wd;
                    labelEl.innerHTML = TT(LABELS[kind][0], LABELS[kind][1]);
                    if (changed) updateOpenStatus();
                }
                drawLine(s);
                if (s.left > SHOW_WITHIN) { box.hidden = true; return s; }
                const m = Math.floor(s.left / 60);
                const sec = s.left % 60;
                // Whole minutes, floored, so it reads 11 นาที → 10 นาที → 10:00 (at 600s) without a jump
                const minutesOnly = s.left > SECONDS_WITHIN;
                const str = minutesOnly ? String(m) : m + ':' + pad(sec);
                if (unitEl) unitEl.hidden = !minutesOnly;
                if (str.replace(/\\d/g, '0') !== shape) build(str);
                else {
                    let i = 0;
                    for (const ch of str) { if (ch !== ':') setDigit(cells[i++], Number(ch)); }
                }
                // Screen readers hear the minute, not every second
                if (minutesOnly || sec === 0 || !srEl.textContent) srEl.textContent = spoken(s.left);
                box.hidden = false;
                return s;
            }

            // Timeline on the card's bottom divider
            const line = document.getElementById('hours-line');
            let lineShown = false;
            if (line && last !== null && last > open && last < close) line.style.setProperty('--l', String((last - open) / (close - open)));
            else if (line) line.querySelector('.hl-last').hidden = true;
            function drawLine(s) {
                if (!line) return;
                line.classList.toggle('closed', s.kind === 'open');
                const p = s.kind === 'open' ? 0 : s.p;
                if (!lineShown) {
                    // First paint stays still: place the marker without a transition
                    lineShown = true;
                    line.querySelectorAll('.hl-fill, .hl-now').forEach(function(el) { el.style.transition = 'none'; });
                    line.style.setProperty('--p', String(p));
                    line.classList.add('live');
                    void line.offsetWidth;
                    line.querySelectorAll('.hl-fill, .hl-now').forEach(function(el) { el.style.transition = ''; });
                    return;
                }
                line.style.setProperty('--p', String(p));
            }
            // How many second boundaries until the display next needs to change:
            // - more than 10 minutes left: once a minute, when the floored minute drops (left % 60 + 1),
            //   also stopping exactly at the 1-hour mark (box appears) and at 600s (switch to 10:00).
            //   Past the hour the box is hidden and only the timeline moves, once a minute.
            // - last 10 minutes: every second.
            function secondsUntilNextChange(left) {
                if (left <= SECONDS_WITHIN) return 1;
                let k = (left % 60) + 1;
                if (left > SHOW_WITHIN) k = Math.min(k, left - SHOW_WITHIN);
                k = Math.min(k, left - SECONDS_WITHIN);
                return Math.max(1, k);
            }
            function schedule() {
                clearTimeout(timer);
                if (document.hidden) return; // visibilitychange re-runs this when the tab is shown again
                const s = tick();
                const k = secondsUntilNextChange(s.left);
                timer = setTimeout(schedule, k * 1000 - (Date.now() % 1000) + 15);
            }
            document.addEventListener('visibilitychange', schedule);
            schedule();
        })();

        // ─── MODAL HISTORY: phone back button / Esc closes the modal instead of leaving the page ───
        function pushModalState() {
            if (!(history.state && history.state.hausModal)) history.pushState({ hausModal: true }, '');
        }
        function popModalState() {
            if (history.state && history.state.hausModal) history.back();
        }
        // Close with a short fade; the modal stays laid out for 150ms while .closing plays
        function hideModal(m) {
            if (!m.classList.contains('open')) return;
            m.classList.remove('open');
            m.classList.add('closing');
            clearTimeout(m._closeTimer);
            m._closeTimer = setTimeout(function() { m.classList.remove('closing'); }, 120);
        }
        function showModal(m) {
            clearTimeout(m._closeTimer);
            m.classList.remove('closing');
            m.classList.add('open');
        }
        function closeAllModals() {
            hideModal(document.getElementById('lightbox-modal'));
            hideModal(document.getElementById('booklet-modal'));
        }
        window.addEventListener('popstate', closeAllModals);
        document.addEventListener('keydown', function(e) {
            if (e.key === 'Escape' && document.querySelector('.modal.open')) {
                closeAllModals();
                popModalState();
            }
        });

        // ─── FULL MENU ACCORDION (ON-DEMAND INSTANT EXPANSION) ───
        function escapeClientHtml(str) {
            if (!str) return '';
            return String(str)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#039;');
        }

        function formatClientDescription(desc) {
            if (!desc) return '';
            var lines = String(desc).trim().split('\\n');
            var html = '';
            var modRegex = /^(cocktail|coctail|mocktail)\\s*\\+\\s*\\d+/i;
            var plusRegex = /^\\+\\s*\\d+/;
            lines.forEach(function(l) {
                var t = l.trim();
                if (!t) return;
                if (modRegex.test(t) || plusRegex.test(t)) {
                    html += '<span class="modifier-tag">' + escapeClientHtml(t) + '</span><br>';
                } else {
                    html += '<span>' + escapeClientHtml(t) + '</span><br>';
                }
            });
            return html.replace(/(<br>)+$/, '');
        }

        function clientItemName(item) {
            const th = escapeClientHtml(item.name);
            const alt = function(v) { const t = String(v || '').trim(); return t && t !== item.name ? escapeClientHtml(t) + '<span class="item-name-th">' + th + '</span>' : ''; };
            return TT(th, alt(item.name_en) || th, alt(item.name_zh), alt(item.name_lo));
        }
        function clientItemDesc(item) {
            const th = item.description ? formatClientDescription(item.description) : '';
            const en = item.description_en ? formatClientDescription(item.description_en) : '';
            const zh = item.description_zh ? formatClientDescription(item.description_zh) : '';
            const lo = item.description_lo ? formatClientDescription(item.description_lo) : '';
            if (!th && !en && !zh && !lo) return '';
            return '<div class="item-desc' + langOnly(th, en, zh, lo) + '">' + TT(th, en, zh, lo) + '</div>';
        }
        const HEAT_LABELS = ${JSON.stringify(HEAT_LABELS)};
        const HEAT_LABELS_EN = ${JSON.stringify(HEAT_LABELS_EN)};
        function clientHeat(range) {
            if (!range) return '';
            const level = range.max;
            const label = level > 0 && range.min === 0 ? 'มีจานเผ็ด' : HEAT_LABELS[level];
            const labelEn = level > 0 && range.min === 0 ? 'Some spicy dishes' : HEAT_LABELS_EN[level];
            let cells = '';
            for (let n = 1; n <= 3; n++) cells += '<i' + (n <= level ? ' class="on"' : '') + '></i>';
            return '<span class="heat h' + level + '" role="img" aria-label="ความเผ็ด: ' + label + '"><span class="heat-cells" aria-hidden="true">' + cells + '</span><span class="heat-label">' + TT(label, labelEn) + '</span></span>';
        }

        // Height of the header while it is stuck to the top (desktop only)
        function stuckHeight() {
            const top = document.querySelector('.top');
            return getComputedStyle(top).position === 'sticky' ? top.offsetHeight : 0;
        }
        // "ดูเมนู" anywhere on the page: open the full menu and bring it to the top of the screen
        function jumpToFullMenu(e) {
            if (e) e.preventDefault();
            if (document.getElementById('full-menu-content').style.display === 'none') toggleFullMenu();
            const y = document.getElementById('btn-full-menu').getBoundingClientRect().top + window.scrollY - stuckHeight() - 8;
            window.scrollTo({ top: y, behavior: REDUCED_MOTION ? 'auto' : 'smooth' });
        }

        function jumpToCategory(btn) {
            const target = document.getElementById(btn.dataset.cat);
            if (!target) return;
            const offset = stuckHeight() + document.querySelector('.cat-index').offsetHeight;
            window.scrollTo({ top: target.getBoundingClientRect().top + window.scrollY - offset + 1, behavior: REDUCED_MOTION ? 'auto' : 'smooth' });
        }

        // ─── FULL MENU (fetched on demand from /link?part=menu, not inlined in the page) ───
        let fullMenuData = null;
        let fullMenuReq = null;
        function loadFullMenuData(fresh) {
            if (fullMenuData && !fresh) return Promise.resolve(fullMenuData);
            if (fullMenuReq && !fresh) return fullMenuReq;
            fullMenuReq = fetch('/link?part=menu' + (fresh ? '&purge=1&t=' + Date.now() : ''), { cache: fresh ? 'no-store' : 'default' })
                .then(function(r) { if (!r.ok) throw new Error('menu ' + r.status); return r.json(); })
                .then(function(d) { fullMenuData = d; return d; })
                .catch(function(err) { fullMenuReq = null; throw err; });
            return fullMenuReq;
        }
        // Start the download once the reader scrolls near the button, so the tap itself feels instant
        (function() {
            const btn = document.getElementById('btn-full-menu');
            if (!btn || !('IntersectionObserver' in window)) return;
            const io = new IntersectionObserver(function(entries) {
                if (!entries.some(function(en) { return en.isIntersecting; })) return;
                io.disconnect();
                loadFullMenuData().catch(function() {});
            }, { rootMargin: '600px 0px' });
            io.observe(btn);
        })();
        function retryFullMenu() {
            const content = document.getElementById('full-menu-content');
            content.innerHTML = '';
            content.style.display = 'none';
            toggleFullMenu();
        }
        function renderFullMenu(content, raw) {
            let html = '';
            let index = '';
            raw.categories.forEach((cat, ci) => {
                const cItems = raw.menuItems.filter(i => i.category_id === cat.id);
                if (cItems.length === 0) return;
                const shortTh = String(cat.name || '').replace(/\\s*\\(.*\\)\\s*/, '').trim() || cat.name;
                index += '<button type="button" class="cat-chip" data-cat="cat-' + ci + '" onclick="jumpToCategory(this)">' + TT(escapeClientHtml(shortTh), escapeClientHtml(cat.name_en || shortTh), cat.name_zh && escapeClientHtml(cat.name_zh), cat.name_lo && escapeClientHtml(cat.name_lo)) + '</button>';
                html += '<div class="section-header sub" id="cat-' + ci + '"><h3 class="section-title">' + TT(escapeClientHtml(cat.name), escapeClientHtml(cat.name_en || cat.name), cat.name_zh && escapeClientHtml(cat.name_zh), cat.name_lo && escapeClientHtml(cat.name_lo)) + '</h3><span class="section-meta">' + TT(cItems.length + ' รายการ', cItems.length + ' items', cItems.length + ' 项', cItems.length + ' ລາຍການ') + '</span></div><div class="items two">';
                cItems.forEach(item => {
                    const thumb = item.image_url ? '<button type="button" class="item-zoom" aria-label="ขยายรูป ' + escapeClientHtml(item.name) + '"><img src="https://wsrv.nl/?url=' + encodeURIComponent(item.image_url.split('?')[0]) + '&w=264&q=75&output=webp" alt="" class="item-thumb" loading="lazy" width="88" height="88"></button>' : '';
                    const bigImg = item.image_url ? 'https://wsrv.nl/?url=' + encodeURIComponent(item.image_url.split('?')[0]) + '&w=800&q=75&output=webp' : '';
                    const clickAttr = bigImg ? ' data-img="' + bigImg + '" onclick="openLightbox(this.dataset.img)"' : '';
                    const descHtml = clientItemDesc(item);
                    html += '<div class="item-row' + (bigImg ? ' zoomable' : '') + '"' + clickAttr + '><div class="item-info"><div class="item-name">' + clientItemName(item) + '</div>' + descHtml + '<div class="item-facts"><span class="item-price num">฿' + escapeClientHtml(item.price) + '</span>' + clientHeat(item.spice) + '</div></div>' + thumb + '</div>';
                });
                html += '</div>';
            });
            content.innerHTML = (index ? '<nav class="cat-index" aria-label="หมวดเมนู">' + index + '</nav>' : '') + html;
            // Highlight the category being read and keep its chip in view
            if ('IntersectionObserver' in window) {
                const nav = content.querySelector('.cat-index');
                const catIo = new IntersectionObserver(function(entries) {
                    entries.forEach(function(en) {
                        if (!en.isIntersecting || !nav) return;
                        nav.querySelectorAll('.cat-chip').forEach(function(c) {
                            const on = c.dataset.cat === en.target.id;
                            c.setAttribute('aria-current', on ? 'true' : 'false');
                            if (on) nav.scrollTo({ left: c.offsetLeft - 16, behavior: 'smooth' });
                        });
                    });
                }, { rootMargin: '-' + (stuckHeight() + 80) + 'px 0px -70% 0px' });
                content.querySelectorAll('.section-header.sub[id]').forEach(function(h) { catIo.observe(h); });
            }
        }

        function finishFullMenuClose(content) {
            clearTimeout(content._closeTimer);
            content._closing = false;
            content.classList.remove('closing');
            content.style.height = '';
            content.style.display = 'none';
        }
        // animate: only the button passes true. Other callers toggle twice in a row and need the state to flip at once.
        function toggleFullMenu(animate) {
            const content = document.getElementById('full-menu-content');
            const btn = document.getElementById('btn-full-menu');
            if (content._closing) finishFullMenuClose(content);
            if (content.style.display === 'none') {
                if (!content.hasChildNodes()) {
                    if (fullMenuData) {
                        renderFullMenu(content, fullMenuData);
                    } else {
                        content.innerHTML = '<p class="full-menu-status" role="status">' + TT('กำลังโหลดเมนู…', 'Loading the menu…', '正在加载菜单…', 'ກຳລັງໂຫຼດເມນູ…') + '</p>';
                        loadFullMenuData().then(function(d) {
                            renderFullMenu(content, d);
                        }).catch(function() {
                            content.innerHTML = '<p class="full-menu-status" role="status">' + TT('โหลดเมนูไม่สำเร็จ', 'Could not load the menu', '菜单加载失败', 'ໂຫຼດເມນູບໍ່ສຳເລັດ') + ' <button type="button" class="full-menu-retry" onclick="retryFullMenu()">' + TT('ลองอีกครั้ง', 'Try again', '重试', 'ລອງໃໝ່') + '</button></p>';
                        });
                    }
                }
                content.style.display = 'block';
                content.classList.remove('opening'); void content.offsetWidth; content.classList.add('opening');
                document.getElementById('full-menu-label').innerHTML = TT('ปิดเมนูทั้งหมด', 'Close the full menu');
                document.getElementById('full-menu-arrow').textContent = '↑';
                document.getElementById('btn-full-menu').classList.add('open');
                if (window.gtag) gtag('event', 'view_full_menu', { event_category: 'engagement', page_path: PAGE_PATH });
                logAdEvent('view_full_menu');
            } else {
                if (animate === true && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
                    content._closing = true;
                    content.style.height = content.offsetHeight + 'px';
                    void content.offsetHeight;
                    content.classList.add('closing');
                    content.style.height = '0px';
                    content._closeTimer = setTimeout(function() { finishFullMenuClose(content); }, 260);
                } else {
                    content.style.display = 'none';
                }
                document.getElementById('full-menu-label').innerHTML = TT('ดูเมนูทั้งหมด ${menuItems.length} รายการ', 'See the full menu · ${menuItems.length} items', '查看完整菜单 · ${menuItems.length} 项', 'ເບິ່ງເມນູທັງໝົດ ${menuItems.length} ລາຍການ');
                document.getElementById('full-menu-arrow').textContent = '↓';
                document.getElementById('btn-full-menu').classList.remove('open');
            }
        }

        // ─── LIGHTBOX ───
        // Dish photos and place photos are counted apart: only the gallery passes 'view_atmosphere'
        function openLightbox(url, eventName) {
            if (!url) return;
            const m = document.getElementById('lightbox-modal');
            const img = document.getElementById('lightbox-img');
            img.src = url;
            showModal(m);
            pushModalState();
            logAdEvent(eventName || 'view_food_photo');
        }
        function closeLightbox() {
            // The close button's click also bubbles to the backdrop; only the first call may go back
            const m = document.getElementById('lightbox-modal');
            if (!m.classList.contains('open')) return;
            hideModal(m);
            popModalState();
        }

        // ─── BOOKLET MODAL ───
        function openBooklet() {
            if (bookletPages.length === 0) return;
            // Pages are fetched only from here: the hidden modal has no src on first load
            updateBooklet();
            showModal(document.getElementById('booklet-modal'));
            pushModalState();
            if (window.gtag) gtag('event', 'click_booklet', { event_category: 'engagement', page_path: PAGE_PATH });
            logAdEvent('view_booklet_menu');
        }
        function closeBooklet(e) {
            if (e && e.target !== e.currentTarget && !e.target.classList.contains('modal-close')) return;
            const m = document.getElementById('booklet-modal');
            if (!m.classList.contains('open')) return;
            hideModal(m);
            popModalState();
        }
        function updateBooklet() {
            const img = document.getElementById('booklet-img');
            if (img.getAttribute('src') !== bookletPages[currentBookletIdx]) img.src = bookletPages[currentBookletIdx];
            document.getElementById('booklet-counter').innerText = (currentBookletIdx + 1) + ' / ' + bookletPages.length;
            // Warm the next page so "next" turns instantly
            if (bookletPages[currentBookletIdx + 1]) (new Image()).src = bookletPages[currentBookletIdx + 1];
        }
        function prevBookletPage() {
            if (currentBookletIdx > 0) { currentBookletIdx--; updateBooklet(); }
        }
        function nextBookletPage() {
            if (currentBookletIdx < bookletPages.length - 1) { currentBookletIdx++; updateBooklet(); }
        }

        // ─── GOOGLE ADS CONVERSION & TRACKING ENGINE ───
        const lastClicks = {};
        function isDebounced(action) {
            const now = Date.now();
            if (now - (lastClicks[action] || 0) < 2000) return true;
            lastClicks[action] = now;
            return false;
        }

        // Keep in sync with getStoredUtmParams() in src/utils/analyticsHelper.js
        // A new ad touch replaces the whole set; a stored touch expires after 30 days
        const ATTR_KEY = 'onhaus_attribution';
        const ATTR_TTL_MS = 30 * 24 * 3600 * 1000;
        const ATTR_FIELDS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'gclid', 'gbraid', 'wbraid'];
        function getUtmParams() {
            try {
                const p = new URLSearchParams(window.location.search);
                const fromUrl = {};
                ATTR_FIELDS.forEach(k => { if (p.get(k)) fromUrl[k] = p.get(k); });
                if (Object.keys(fromUrl).length > 0) {
                    localStorage.setItem(ATTR_KEY, JSON.stringify({ ...fromUrl, ts: Date.now() }));
                    return fromUrl;
                }
                const saved = JSON.parse(localStorage.getItem(ATTR_KEY) || 'null');
                if (saved && Date.now() - (saved.ts || 0) < ATTR_TTL_MS) return saved;
                return {};
            } catch(e) { return {}; }
        }

        function logAdEvent(eventName) {
            try {
                const isBot = Boolean(
                    navigator.webdriver ||
                    /Lighthouse|Headless|PageSpeed|PTST|Chrome-Lighthouse|Google-InspectionTool|Bytespider/i.test(navigator.userAgent)
                );
                if (isBot) return;

                const utms = getUtmParams();
                // Same key as the React app so a /link visit and its booking_complete share one session
                let sessionId = sessionStorage.getItem('onhaus_ad_sid');
                if (!sessionId) {
                    sessionId = 'sid_' + Math.random().toString(36).substring(2, 9) + '_' + Date.now().toString(36);
                    sessionStorage.setItem('onhaus_ad_sid', sessionId);
                }
                const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
                const payload = {
                    event_name: eventName,
                    session_id: sessionId,
                    page_path: PAGE_PATH,
                    device_type: isMobile ? 'mobile' : 'desktop',
                    utm_source: utms.utm_source || null,
                    utm_medium: utms.utm_medium || null,
                    utm_campaign: utms.utm_campaign || null,
                    utm_content: utms.utm_content || null,
                    metadata: {
                        user_agent: navigator.userAgent,
                        referrer: document.referrer || null,
                        gclid: utms.gclid || null,
                        gbraid: utms.gbraid || null,
                        wbraid: utms.wbraid || null
                    }
                };
                const url = '${supabaseUrl}/rest/v1/ad_events';
                fetch(url, {
                    method: 'POST',
                    mode: 'cors',
                    credentials: 'omit',
                    keepalive: true,
                    headers: {
                        'apikey': '${supabaseKey}',
                        'Authorization': 'Bearer ${supabaseKey}',
                        'Content-Type': 'application/json',
                        'Prefer': 'return=minimal'
                    },
                    body: JSON.stringify(payload)
                }).catch(function() {});
            } catch(e) {}
        }

        function runAnalytics(fn) {
            if ('requestIdleCallback' in window) {
                requestIdleCallback(fn, { timeout: 300 });
            } else {
                setTimeout(fn, 0);
            }
        }

        // Clicks without an ad conversion of their own (menu, contact menu, Instagram, Facebook, FAQ, check-in board,
        // LINE MAN): same dataLayer shape as click_line / click_call, so GTM can pick them up by event name
        function trackClick(eventName, destination) {
            if (isDebounced(eventName)) return;
            if (window.loadGtm) window.loadGtm();
            window.dataLayer.push({
                event: eventName,
                target_destination: destination,
                page_path: PAGE_PATH
            });
        }

        // "ดูเมนู" buttons (hero, header, bottom bar): counted apart from view_full_menu (the full menu opened, by any button)
        function handleMenuClick(e) {
            trackClick('click_menu', 'full menu');
            logAdEvent('click_menu');
            jumpToFullMenu(e);
        }

        // Contact button in the bottom bar. LINE and the phone inside it keep their own events (click_line, click_call).
        function toggleContact() {
            if (!togglePop('contact-pop')) return;
            trackClick('open_contact', 'contact menu');
            logAdEvent('open_contact');
        }

        function handleCallClick(e) {
            if (isDebounced('call')) return;
            if (window.loadGtm) window.loadGtm();
            window.dataLayer.push({
                event: 'click_call',
                phone_number: '098-528-4217',
                page_path: PAGE_PATH
            });
            logAdEvent('contact');
        }

        function handleDirectionsClick(e) {
            if (isDebounced('directions')) return;
            if (window.loadGtm) window.loadGtm();
            window.dataLayer.push({
                event: 'click_directions',
                target_destination: 'Google Maps',
                page_path: PAGE_PATH
            });
            logAdEvent('find_location');
        }

        function handleLineClick(e) {
            if (isDebounced('line')) return;
            if (window.loadGtm) window.loadGtm();
            window.dataLayer.push({
                event: 'click_line',
                target_destination: 'LINE OA',
                page_path: PAGE_PATH
            });
            logAdEvent('generate_lead');
        }

        function handleBookingClick(e) {
            if (isDebounced('booking')) return;
            if (window.loadGtm) window.loadGtm();
            window.dataLayer.push({
                event: 'click_booking',
                target_destination: '/booking',
                page_path: PAGE_PATH
            });
            logAdEvent('click_booking_link');
        }

        function handlePickupClick(e) {
            if (isDebounced('pickup')) return;
            if (window.loadGtm) window.loadGtm();
            window.dataLayer.push({
                event: 'click_pickup',
                target_destination: '/pickup',
                page_path: PAGE_PATH
            });
            logAdEvent('click_pickup_link');
        }

        // Preserve UTM Search Parameters on internal navigation & Defer PageView out of Critical Chain
        (function() {
            if (window.location.search) {
                document.querySelectorAll('a').forEach(a => {
                    const h = a.getAttribute('href');
                    if (h && (h.startsWith('/booking') || h.startsWith('/pickup') || h.startsWith('/qa') || h.startsWith('/link/hauscheckin'))) {
                        a.setAttribute('href', h + (h.includes('?') ? '&' : '?') + window.location.search.slice(1));
                    }
                });
            }
            function triggerPageView() {
                const isBot = Boolean(
                    navigator.webdriver ||
                    /Lighthouse|Headless|PageSpeed|PTST|Chrome-Lighthouse|Google-InspectionTool|Bytespider/i.test(navigator.userAgent)
                );
                if (!isBot) {
                    logAdEvent('page_view');
                }
            }
            if (document.readyState === 'complete') {
                if ('requestIdleCallback' in window) {
                    requestIdleCallback(triggerPageView, { timeout: 3500 });
                } else {
                    setTimeout(triggerPageView, 3000);
                }
            } else {
                window.addEventListener('load', function() {
                    if ('requestIdleCallback' in window) {
                        requestIdleCallback(triggerPageView, { timeout: 3500 });
                    } else {
                        setTimeout(triggerPageView, 3000);
                    }
                }, { once: true });
            }
        })();

        // Non-blocking sync check for admins who recently edited menu items
        (function() {
            try {
                const lastMod = parseInt(localStorage.getItem('menu_last_modified') || '0', 10);
                const renderedMeta = document.querySelector('meta[name="rendered-at"]');
                const renderedAt = renderedMeta ? parseInt(renderedMeta.getAttribute('content') || '0', 10) : 0;
                if (lastMod && renderedAt && lastMod > renderedAt) {
                    loadFullMenuData(true).then(function() {
                        const content = document.getElementById('full-menu-content');
                        if (content && content.style.display !== 'none') {
                            content.innerHTML = '';
                            toggleFullMenu();
                            toggleFullMenu();
                        }
                    }).catch(function() {});
                }
            } catch(e) {}
        })();
    </script>
</body>
</html>`
}

export default async function handler(req, res) {
    try {
        const parsedUrl = new URL(req.url || '/', 'https://haustable.vercel.app')
        let pathname = parsedUrl.pathname
        if (pathname === '/api/link') pathname = '/link'

        // Check for cache purge / refresh request
        const isPurgeRequest = parsedUrl.searchParams.has('purge') || 
                               parsedUrl.searchParams.has('refresh') || 
                               req.headers['x-purge'] === 'true'

        if (isPurgeRequest) {
            cachedPageData = null
            cacheExpiry = 0
        }

        // 1. If requesting AI catalog directly, serve JSON
        if (pathname.includes('ai-catalog') || pathname.includes('ard.json')) {
            const catalogPath = path.join(process.cwd(), 'public', '.well-known', 'ai-catalog.json')
            if (fs.existsSync(catalogPath)) {
                const catalogJson = fs.readFileSync(catalogPath, 'utf8')
                res.setHeader('Content-Type', 'application/json; charset=utf-8')
                res.setHeader('Access-Control-Allow-Origin', '*')
                res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800')
                return res.status(200).send(catalogJson)
            }
        }

        // 2. If requesting Customer Home ('/') or other SPA routes, serve standard dist/index.html
        if (pathname === '/') {
            const indexPath = path.join(process.cwd(), 'dist', 'index.html')
            const html = fs.readFileSync(indexPath, 'utf8')
            res.setHeader('Content-Type', 'text/html; charset=utf-8')
            res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate')
            return res.status(200).send(html)
        }

        // 3. Fetch or retrieve in-memory cached data for /link
        let data = { settings: DEFAULT_SETTINGS, menuItems: DEFAULT_MENU_ITEMS, categories: [], checkins: [] }
        const now = Date.now()

        if (!isPurgeRequest && cachedPageData && now < cacheExpiry) {
            data = cachedPageData
        } else {
            try {
                const fetchPromise = Promise.all([
                    supabase.from('app_settings').select('key, value').or('key.like.link_%,key.eq.contact_map_url'),
                    supabase.from('menu_items').select('id, name, name_en, name_zh, name_lo, price, description, description_en, description_zh, description_lo, image_url, is_available, is_recommended, is_hausmade, category_id, sort_order').eq('is_available', true).order('sort_order'),
                    supabase.from('menu_categories').select('id, name, name_en, name_zh, name_lo, display_order, staff_only').order('display_order'),
                    supabase.from('haus_checkins').select('id, image_url, text, is_visible').eq('is_visible', true).order('created_at', { ascending: false }).limit(24)
                ])

                const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Supabase fetch timeout')), 3500))
                const [settingsRes, itemsRes, catsRes, checkinsRes] = await Promise.race([fetchPromise, timeoutPromise])

                const settings = (settingsRes.data || []).reduce((acc, it) => ({ ...acc, [it.key]: it.value }), {})
                data = {
                    settings: { ...DEFAULT_SETTINGS, ...settings },
                    ...withoutStaffOnly(itemsRes.data || [], catsRes.data || []),
                    checkins: checkinsRes.data || []
                }
                cachedPageData = data
                cacheExpiry = now + CACHE_TTL_MS
            } catch (err) {
                console.warn('[api/link] Data fetch fallback to cached/defaults:', err.message)
                if (cachedPageData) data = cachedPageData
            }
        }

        // 4a. Full menu JSON, fetched by the page when the guest opens "ดูเมนูทั้งหมด"
        if (parsedUrl.searchParams.get('part') === 'menu') {
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.setHeader('Cache-Control', isPurgeRequest ? 'no-cache, no-store, must-revalidate' : 'public, max-age=0, s-maxage=60, stale-while-revalidate=86400')
            return res.status(200).send(JSON.stringify(fullMenuPayload(data)))
        }

        // 4b. Generate Autonomous High-Performance Standalone HTML
        const html = generateStandaloneLandingHtml(data, { utmContent: parsedUrl.searchParams.get('utm_content') || '', variant: pathname.replace(/\/$/, '') === '/cafe' ? 'cafe' : '' })

        // 5. Edge CDN Caching Strategy:
        // - Sub-30ms instant TTFB via Vercel Edge Cache with SWR (stale-while-revalidate=86400)
        // - 60 seconds edge TTL (s-maxage=60) so menu updates automatically reflect quickly worldwide
        // - max-age=0 for client browsers so mobile users never get trapped in local disk cache
        // - Bypass completely on ?purge=1 or ?refresh=1
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        if (isPurgeRequest) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
        } else {
            res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=86400')
        }
        return res.status(200).send(html)

    } catch (err) {
        console.error('Landing page generation error:', err)
        try {
            const indexPath = path.join(process.cwd(), 'dist', 'index.html')
            const html = fs.readFileSync(indexPath, 'utf8')
            res.setHeader('Content-Type', 'text/html; charset=utf-8')
            res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300')
            return res.status(200).send(html)
        } catch (e) {
            return res.status(500).send('Internal Server Error')
        }
    }
}
