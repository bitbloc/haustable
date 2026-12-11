/**
 * Live stock deduction (back office "ตัดจริง" view and the staff stock page).
 * Pure helpers over the rows of stock_live_deduction_status() and the results of
 * set_stock_live_deduction / set_stock_live_posting
 * (supabase/migrations/20261128150000_stock_live_deduction.sql).
 */

/** An item counted longer ago than this must be counted again before it goes live. */
export const READY_COUNT_DAYS = 3;
/** An item in a menu recipe with no sale for this many days has nothing to compare yet. */
export const NO_SALE_DAYS = 30;
/** Recipe usage / real usage between the latest two counts must sit inside this band. */
export const READY_RATIO_MIN = 0.75;
export const READY_RATIO_MAX = 1.33;

const DAY_MS = 86400000;
const EPS = 0.00005;

const num = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

export const READINESS = Object.freeze({
    live: { label: 'ตัดจริงอยู่', tone: 'ink' },
    ready: { label: 'พร้อม', tone: 'plum' },
    count_first: { label: 'นับก่อน', tone: 'muted' },
    recipe_off: { label: 'สูตรไม่ตรง', tone: 'muted' },
    no_comparison: { label: 'ยังไม่มีข้อมูลเทียบ', tone: 'muted' },
    no_cost: { label: 'ยังไม่มีต้นทุน', tone: 'muted' },
    // Sales cannot move these (stock_live_deduction_status sold_by_menu / in_base_recipe /
    // last_sold_at, supabase/migrations/20261129230000_stock_live_status_all_items.sql).
    base_only: { label: 'ตัดตอนผลิต', tone: 'muted' },
    no_recipe: { label: 'ไม่อยู่ในสูตร', tone: 'muted' },
    no_sales: { label: `ไม่มีขาย ${NO_SALE_DAYS} วัน`, tone: 'muted' }
});

/**
 * How sales reach an item, from the usage columns. null when the database does not send them
 * yet (before 20261129230000): the panel then behaves as before.
 * 'menu' = a menu recipe or option uses it; 'base' = only inside a stocked base (deducted when
 * the base is produced); 'none' = nothing uses it.
 */
export const salesReach = (row) => {
    if (!row || typeof row.sold_by_menu !== 'boolean') return null;
    if (row.sold_by_menu) return 'menu';
    return row.in_base_recipe ? 'base' : 'none';
};

/** Sales can never move this item's balance, so going live changes nothing for it. */
export const salesCannotDeduct = (row) => {
    const reach = salesReach(row);
    return reach === 'base' || reach === 'none';
};

export const NEGATIVE_LABEL = 'ยอดจะติดลบ';

/**
 * Recipe usage against real usage between the latest two counts.
 * Returns null when the item has no pair of counts (at least a day apart).
 * ratio = recipe / real; null when real usage is 0 or less.
 */
export const accuracyOf = (row) => {
    if (!row || !row.prev_count_at || !row.latest_count_at) return null;
    const recipe = num(row.shadow_between_counts);
    const actual = num(row.actual_between_counts);
    if (recipe === null || actual === null) return null;
    const ratio = actual > EPS ? recipe / actual : null;
    return { recipe, actual, ratio };
};

/** Whole days since an ISO time (0 = less than 24 hours ago); null when never. */
export const daysSince = (iso, now = new Date()) => {
    if (!iso) return null;
    const t = new Date(iso).getTime();
    if (!Number.isFinite(t)) return null;
    return Math.max(0, Math.floor((now.getTime() - t) / DAY_MS));
};

/**
 * Why an item is or is not ready to go live.
 * state: live | ready | count_first | recipe_off | no_comparison | no_cost
 * willGoNegative: projected balance after posting the pending usage is below 0.
 * reason: one short Thai line for the row.
 */
export const liveReadiness = (row, now = new Date()) => {
    const projected = num(row?.projected_qty);
    const willGoNegative = projected !== null && projected < -EPS;
    const acc = accuracyOf(row);
    const base = { willGoNegative, accuracy: acc };

    if (row?.deduct_live_since) {
        return { ...base, state: 'live', reason: 'ยอดขยับตามการขาย' };
    }

    const reach = salesReach(row);
    if (reach === 'base') {
        return { ...base, state: 'base_only', reason: 'ใช้ในสูตรเบส ระบบตัดตอนกดผลิต ยอดขายไม่ตัด' };
    }
    if (reach === 'none') {
        return { ...base, state: 'no_recipe', reason: 'ไม่มีเมนูหรือตัวเลือกใช้ ยอดขายตัดไม่ได้' };
    }
    if (reach === 'menu') {
        const soldDays = daysSince(row.last_sold_at, now);
        if (soldDays === null || soldDays >= NO_SALE_DAYS) {
            return {
                ...base,
                state: 'no_sales',
                reason: soldDays === null ? 'อยู่ในสูตร แต่ยังไม่เคยขาย' : `อยู่ในสูตร ขายล่าสุด ${soldDays} วันก่อน`
            };
        }
    }

    const lastMs = row?.last_count_at ? new Date(row.last_count_at).getTime() : NaN;
    if (!Number.isFinite(lastMs)) {
        return { ...base, state: 'count_first', reason: 'ยังไม่เคยนับ' };
    }
    if (now.getTime() - lastMs > READY_COUNT_DAYS * DAY_MS) {
        return { ...base, state: 'count_first', reason: `นับล่าสุดเกิน ${READY_COUNT_DAYS} วัน` };
    }

    if (!acc) {
        return { ...base, state: 'no_comparison', reason: 'ต้องนับ 2 ครั้งห่างกันอย่างน้อย 1 วัน' };
    }
    if (acc.actual <= EPS) {
        if (Math.abs(acc.recipe) <= EPS) {
            return { ...base, state: 'no_comparison', reason: 'ไม่มีการใช้ระหว่างสองรอบนับ' };
        }
        return { ...base, state: 'recipe_off', reason: 'สูตรตัด แต่ของจริงไม่ลด' };
    }
    if (acc.ratio < READY_RATIO_MIN || acc.ratio > READY_RATIO_MAX) {
        return {
            ...base,
            state: 'recipe_off',
            reason: acc.ratio < READY_RATIO_MIN ? 'สูตรตัดน้อยกว่าของจริง' : 'สูตรตัดมากกว่าของจริง'
        };
    }

    if (!(num(row?.unit_cost) > 0)) {
        return { ...base, state: 'no_cost', reason: 'ตั้งราคาต้นทุนก่อน' };
    }
    return { ...base, state: 'ready', reason: 'นับใหม่ สูตรใกล้ของจริง' };
};

/** Ratio as a percentage for display ("92%"); '—' when there is none. */
export const formatRatio = (ratio) => {
    const n = num(ratio);
    if (n === null) return '—';
    return `${Math.round(n * 100).toLocaleString('th-TH')}%`;
};

const bkkParts = (date) => {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(date);
    const get = (t) => parts.find(p => p.type === t)?.value;
    return `${get('year')}-${get('month')}-${get('day')}`;
};

/**
 * Relative calendar day in Bangkok and the time: "วันนี้ 14:05", "เมื่อวาน 22:10",
 * "3 วันก่อน 09:00". Returns { day, time } so the two can be styled apart.
 */
export const relativeCountTime = (iso, now = new Date()) => {
    if (!iso) return null;
    const at = new Date(iso);
    if (!Number.isFinite(at.getTime())) return null;
    const a = new Date(`${bkkParts(at)}T12:00:00Z`).getTime();
    const b = new Date(`${bkkParts(now)}T12:00:00Z`).getTime();
    const diff = Math.round((b - a) / DAY_MS);
    const day = diff <= 0 ? 'วันนี้' : diff === 1 ? 'เมื่อวาน' : `${diff} วันก่อน`;
    const time = at.toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hour12: false });
    return { day, time };
};

/** Adds readiness to each status row. */
export const withReadiness = (rows = [], now = new Date()) =>
    rows.map(r => ({ ...r, readiness: liveReadiness(r, now) }));

export const LIVE_FILTERS = Object.freeze({
    all: () => true,
    live: (r) => r.readiness?.state === 'live',
    not_live: (r) => r.readiness?.state !== 'live',
    ready: (r) => r.readiness?.state === 'ready',
    no_sales_path: (r) => r.readiness?.state === 'base_only' || r.readiness?.state === 'no_recipe'
});

/** Filter buttons, in order. Labels say what the owner picked, not system states. */
export const FILTER_OPTIONS = Object.freeze([
    { key: 'all', label: 'ทั้งหมด' },
    { key: 'live', label: 'ตัดจริงอยู่' },
    { key: 'not_live', label: 'ยังไม่ได้เลือก' },
    { key: 'ready', label: 'พร้อมเปิด' },
    { key: 'no_sales_path', label: 'ยอดขายไม่ตัด' }
]);

/** Rows for the current filter and category ('all' = every category). */
export const filterLiveRows = (rows = [], { filter = 'all', category = 'all' } = {}) =>
    rows.filter(r => (LIVE_FILTERS[filter] || LIVE_FILTERS.all)(r)
        && (category === 'all' || (r.category || '') === category));

/**
 * Counts per state, for the summary strip and the filter labels.
 * negative counts live items only: for an item that is not live, projected_qty is the balance
 * after a back-post the owner may never choose (going live starts from now by default).
 */
export const summarizeLiveRows = (rows = []) => {
    const out = { total: rows.length, live: 0, notLive: 0, ready: 0, negative: 0, notReady: 0, noSalesPath: 0 };
    for (const r of rows) {
        const s = r.readiness?.state;
        if (s === 'live') out.live += 1;
        else {
            out.notLive += 1;
            if (s === 'ready') out.ready += 1;
            else out.notReady += 1;
            if (s === 'base_only' || s === 'no_recipe') out.noSalesPath += 1;
        }
        if (s === 'live' && r.readiness?.willGoNegative) out.negative += 1;
    }
    return out;
};

/**
 * Split a selection into what each action would change.
 * toLive: selected rows not live yet; toShadow: selected rows that are live.
 */
export const splitSelection = (rows = [], selectedIds = new Set()) => {
    const picked = rows.filter(r => selectedIds.has(r.stock_item_id));
    return {
        toLive: picked.filter(r => !r.deduct_live_since),
        toShadow: picked.filter(r => r.deduct_live_since)
    };
};

/**
 * Where an item starts when it goes live (set_stock_live_deduction p_from_last_count,
 * supabase/migrations/20261129090000_stock_live_start_from_now.sql). 'now' is the default.
 */
export const START_OPTIONS = Object.freeze({
    now: {
        fromLastCount: false,
        label: 'เริ่มตัดจากตอนนี้',
        note: 'ยอดคงเหลือไม่เปลี่ยน ตัดเฉพาะยอดขายหลังจากนี้'
    },
    last_count: {
        fromLastCount: true,
        label: 'หักย้อนถึงการนับครั้งล่าสุด',
        note: 'หักยอดขายตั้งแต่นับครั้งล่าสุดออกจากยอดคงเหลือ แล้วตัดตามยอดขายต่อ'
    }
});
export const DEFAULT_START = 'now';

/** Copy for the dialog and the rows when items are not live yet. */
export const SINCE_COUNT_LABEL = 'ขายหลังนับ';
export const IF_BACKPOST_LABEL = 'ถ้าหักย้อน';
export const NEGATIVE_IF_BACKPOST_LABEL = 'หักย้อนแล้วติดลบ';

/**
 * What the confirm step says before items go live, for the chosen start.
 * From now nothing earlier is posted, so nothing can go negative because of going live:
 * negative and withPending are 0.
 */
export const summarizeGoLive = (rows = [], { fromLastCount = false } = {}) => ({
    count: rows.length,
    notReady: rows.filter(r => r.readiness?.state !== 'ready').length,
    noSalesPath: rows.filter(salesCannotDeduct).length,
    negative: fromLastCount ? rows.filter(r => r.readiness?.willGoNegative).length : 0,
    withPending: fromLastCount ? rows.filter(r => Math.abs(num(r.pending_qty) || 0) > EPS).length : 0
});

/**
 * The line shown after items were switched live. True in every combination: with the global
 * switch off nothing is deducted, whatever the start.
 */
export const afterGoLiveLine = ({ posting, fromLastCount }) => {
    if (!posting) {
        return fromLastCount
            ? 'เลือกไว้แล้ว แต่ระบบตัดจริงยังปิดอยู่ ยังไม่มีการตัดสต๊อกจนกว่าจะเปิดระบบ เมื่อเปิดแล้วจะหักยอดขายตั้งแต่นับครั้งล่าสุด'
            : 'เลือกไว้แล้ว ตั้งจุดเริ่มเป็นตอนนี้แล้ว แต่ระบบตัดจริงยังปิดอยู่ ยังไม่มีการตัดสต๊อกจนกว่าจะเปิดระบบ เมื่อเปิดแล้วจะตัดยอดขายตั้งแต่ตอนนี้';
    }
    return fromLastCount
        ? 'ยอดคงเหลือจะลดตามยอดขายตั้งแต่นับครั้งล่าสุด ภายใน 5 นาที จากนั้นขยับตามยอดขาย'
        : 'ยอดคงเหลือไม่เปลี่ยน ตัดเฉพาะยอดขายหลังจากนี้ ยอดขายใหม่จะถูกตัดจากสต๊อกภายใน 5 นาที';
};

/**
 * The line in the global switch confirm. liveCount = items already switched live.
 * Live items start at their own point (now or the last count), so it speaks of what is
 * waiting to be deducted, which the table shows per item.
 */
export const postingConfirmLine = (turnOn, liveCount) => {
    if (!turnOn) return 'ปิดแล้วหยุดตัดทุกรายการ ยอดที่ตัดไปแล้วไม่คืน ยอดขายระหว่างปิดจะถูกตัดเมื่อเปิดอีกครั้ง ถ้ายังไม่ได้นับใหม่';
    if (!(liveCount > 0)) return 'ยังไม่มีรายการที่เลือกไว้ เปิดแล้วจะยังไม่มีอะไรถูกตัด';
    return `เมื่อเปิดระบบ ยอดคงเหลือของ ${liveCount} รายการที่เลือกไว้จะลดตามยอดรอตัดในตาราง ภายใน 5 นาที จากนั้นขยับตามยอดขาย`;
};

export const SWITCH_STATUS = Object.freeze({
    live: { label: 'เปิดตัดจริงแล้ว', ok: true },
    already_live: { label: 'ตัดจริงอยู่แล้ว', ok: true },
    shadow: { label: 'กลับเป็นโหมดเงาแล้ว', ok: true },
    already_shadow: { label: 'อยู่ในโหมดเงาอยู่แล้ว', ok: true },
    not_stocked: { label: 'ข้าม: ไม่ใช่ของที่นับในคลัง', ok: false },
    not_found: { label: 'ข้าม: ไม่พบรายการ', ok: false }
});

/**
 * Per-item outcome of set_stock_live_deduction, grouped by status in a stable order.
 * Returns { changed, groups: [{ status, label, ok, items: [{ id, name }] }] }.
 */
export const describeSwitchResult = (result, namesById = {}) => {
    const items = Array.isArray(result?.items) ? result.items : [];
    const order = Object.keys(SWITCH_STATUS);
    const groups = new Map();
    for (const it of items) {
        const status = SWITCH_STATUS[it.status] ? it.status : 'not_found';
        if (!groups.has(status)) groups.set(status, []);
        groups.get(status).push({
            id: it.stock_item_id,
            name: it.name || namesById[it.stock_item_id] || 'ไม่ทราบชื่อ'
        });
    }
    return {
        changed: Number(result?.changed) || 0,
        groups: [...groups.entries()]
            .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
            .map(([status, list]) => ({ status, ...SWITCH_STATUS[status], items: list }))
    };
};

/**
 * Classify an RPC error: 'missing' (migration not applied), 'not_admin' (refused for this
 * login), or 'other'.
 */
export const classifyLiveRpcError = (error) => {
    if (!error) return null;
    const msg = String(error.message || '');
    if (error.code === 'PGRST202' || error.code === '42883' || /could not find the function|does not exist/i.test(msg)) {
        return 'missing';
    }
    if (error.code === '42501' || /owner\/admin|not authorized|back-office staff only/i.test(msg)) {
        return 'not_admin';
    }
    return 'other';
};

/**
 * Going live with a start option on a database without the three-argument
 * set_stock_live_deduction. The panel never retries with two arguments: on an old database
 * that call back-posts from the last count, which the owner may not have chosen.
 */
export const START_OPTION_NEEDS_UPDATE = 'ฐานข้อมูลต้องอัปเดตก่อน จึงจะเลือกจุดเริ่มตัดได้ ยังไม่มีรายการใดถูกเปลี่ยน';

/**
 * Is this item's balance moving with sales right now? Needs both the item flag and the
 * global switch: with the switch off nothing is posted, whatever the items say.
 */
export const isLiveDeducted = (item, livePosting) => !!(livePosting && item?.deduct_live_since);

// ── Usage waiting for its booking time (stock_waiting_usage) ─────────────────────────────


export const WAITING_TITLE = 'รอตัดตามวันนัด';
export const WAITING_SHORT_LABEL = 'ไม่พอ';
export const WAITING_SHADOW_LABEL = 'โหมดเงา ไม่ตัดจริง';
/** A line of a waiting bill with no recipe usage: the order shows it, stock does not move. */
export const WAITING_NO_RECIPE_LABEL = 'ไม่มีสูตร ไม่ตัดสต๊อก';

const BOOKING_TYPE_LABELS = Object.freeze({ pickup: 'รับเอง', dine_in: 'จองโต๊ะ', walk_in: 'หน้าร้าน', delivery: 'จัดส่ง' });
const SOURCE_LABELS = Object.freeze({ facebook: 'Facebook', lineman: 'LINE MAN', online: 'ออนไลน์', qr: 'QR', pos: 'POS', staff: 'พนักงาน', line: 'LINE' });

/** "รับเอง · Facebook": how the order comes and where it was taken. Unknown codes are left out. */
export const waitingBookingLabel = (booking) => {
    const type = BOOKING_TYPE_LABELS[String(booking?.booking_type || '').toLowerCase()];
    const source = SOURCE_LABELS[String(booking?.source || '').toLowerCase().split(':')[0]];
    return [type, source].filter(Boolean).join(' · ') || 'ออเดอร์ล่วงหน้า';
};

/**
 * Day and time of a coming booking in Bangkok, styled apart like relativeCountTime:
 * { day: 'วันนี้' | 'พรุ่งนี้' | 'จ. 14 ธ.ค.', time: '10:30', inDays, away: 'อีก 3 วัน' | '' }.
 */
export const dueDayTime = (iso, now = new Date()) => {
    if (!iso) return null;
    const at = new Date(iso);
    if (!Number.isFinite(at.getTime())) return null;
    const a = new Date(`${bkkParts(at)}T12:00:00Z`).getTime();
    const b = new Date(`${bkkParts(now)}T12:00:00Z`).getTime();
    const inDays = Math.round((a - b) / DAY_MS);
    const date = at.toLocaleDateString('th-TH', { timeZone: 'Asia/Bangkok', weekday: 'short', day: 'numeric', month: 'short' });
    const day = inDays <= 0 ? 'วันนี้' : inDays === 1 ? 'พรุ่งนี้' : date;
    const time = at.toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hour12: false });
    return { day, time, inDays, away: inDays > 1 ? `อีก ${inDays} วัน` : '' };
};

/**
 * Shape stock_waiting_usage() for the panel. statusRows are the stock_live_deduction_status
 * rows already on screen: a live item starts from its balance after what is due now
 * (projected_qty); an item in shadow mode from its balance as it is.
 *   items: { ...item, balance, waiting, after, short }  short first, then by name
 *   counts: { bookings, items, short }
 * Returns null when the function is missing or sent nothing usable.
 */
export const summarizeWaitingUsage = (payload, statusRows = []) => {
    if (!payload || typeof payload !== 'object') return null;
    const byId = new Map(statusRows.map(r => [r.stock_item_id, r]));
    const items = (Array.isArray(payload.items) ? payload.items : []).map(i => {
        const st = byId.get(i.stock_item_id);
        const live = !!i.live;
        const balance = (live ? num(st?.projected_qty) : null) ?? num(st?.current_quantity) ?? num(i.current_quantity) ?? 0;
        const waiting = num(i.qty) ?? 0;
        const after = Math.round((balance - waiting) * 10000) / 10000;
        return { ...i, name: st?.name ?? i.name, unit: st?.unit ?? i.unit, live, balance, waiting, after, short: after < -EPS };
    }).filter(i => Math.abs(i.waiting) >= EPS)
        .sort((x, y) => (Number(y.short) - Number(x.short)) || String(x.name || '').localeCompare(String(y.name || ''), 'th'));
    const bookings = (Array.isArray(payload.bookings) ? payload.bookings : [])
        .map(b => ({ ...b, lines: Array.isArray(b.lines) ? b.lines : [] }))
        .sort((x, y) => new Date(x.due_at).getTime() - new Date(y.due_at).getTime());
    return {
        bookings,
        items,
        counts: { bookings: bookings.length, items: items.length, short: items.filter(i => i.short).length }
    };
};
