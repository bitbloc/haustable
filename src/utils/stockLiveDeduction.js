/**
 * Live stock deduction (back office "ตัดจริง" view and the staff stock page).
 * Pure helpers over the rows of stock_live_deduction_status() and the results of
 * set_stock_live_deduction / set_stock_live_posting
 * (supabase/migrations/20261128150000_stock_live_deduction.sql).
 */

/** An item counted longer ago than this must be counted again before it goes live. */
export const READY_COUNT_DAYS = 3;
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
    no_cost: { label: 'ยังไม่มีต้นทุน', tone: 'muted' }
});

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
    ready: (r) => r.readiness?.state === 'ready',
    live: (r) => r.readiness?.state === 'live'
});

/** Rows for the current filter and category ('all' = every category). */
export const filterLiveRows = (rows = [], { filter = 'all', category = 'all' } = {}) =>
    rows.filter(r => (LIVE_FILTERS[filter] || LIVE_FILTERS.all)(r)
        && (category === 'all' || (r.category || '') === category));

/** Counts per state, for the summary strip and the filter labels. */
export const summarizeLiveRows = (rows = []) => {
    const out = { total: rows.length, live: 0, ready: 0, negative: 0, notReady: 0 };
    for (const r of rows) {
        const s = r.readiness?.state;
        if (s === 'live') out.live += 1;
        else if (s === 'ready') out.ready += 1;
        else out.notReady += 1;
        if (r.readiness?.willGoNegative) out.negative += 1;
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

/** What the confirm step says before items go live. */
export const summarizeGoLive = (rows = []) => ({
    count: rows.length,
    notReady: rows.filter(r => r.readiness?.state !== 'ready').length,
    negative: rows.filter(r => r.readiness?.willGoNegative).length,
    withPending: rows.filter(r => Math.abs(num(r.pending_qty) || 0) > EPS).length
});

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
 * Is this item's balance moving with sales right now? Needs both the item flag and the
 * global switch: with the switch off nothing is posted, whatever the items say.
 */
export const isLiveDeducted = (item, livePosting) => !!(livePosting && item?.deduct_live_since);
