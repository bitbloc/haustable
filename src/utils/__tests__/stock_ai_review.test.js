import { describe, it, expect } from 'vitest';
import {
    STOCK_AI_MODEL, DAILY_EFFORT, WEEKLY_EFFORT, DAILY_SYSTEM, WEEKLY_SYSTEM, DAILY_SCHEMA, WEEKLY_SCHEMA,
    WEEKLY_CHUNK, DAILY_TELEGRAM_CAP, WEEKLY_TELEGRAM_CAP,
    buildDailyRequest, buildWeeklyRequests, chunkRecipes, compactVarianceContext,
    parseBatchResult, validateDailyFindings, validateWeeklyFindings, sumUsage,
    buildDailyMessage, buildWeeklyMessage, buildSkippedMessage, buildFailureMessage, buildBusyMessage,
    CALIBRATION_SYSTEM, CALIBRATION_SCHEMA, CALIBRATION_TELEGRAM_CAP, buildCalibrationRequest, buildAuditRequests,
    calibrationCustomId, validateCalibrations,
} from '../../../supabase/functions/stock-ai-review/stockAiPrompts.ts';
import {
    shopDayOf, minutesIntoShopDay, addDays, isoWeekKey, dueJobs, manualPeriod, decideClaim, decidePoll,
    outcomeOf, shouldNotify, weeklySince, weeklyHasWork,
} from '../../../supabase/functions/stock-ai-review/scheduler.ts';
import { estimateCostUsd } from '../../../supabase/functions/_shared/aiUsage.ts';

// ---------------------------------------------------------------------------
// Made-up fixtures (no shop data)
// ---------------------------------------------------------------------------

const item = (i, extra = {}) => ({
    i, id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, n: `วัตถุดิบ ${i}`, cat: 'Bar', t: 'raw',
    u: 'kg', pu: 'kg', uu: 'g', per: 1000, cf: 1000, yld: 100, uc: 400, live: false,
    op: 5, os: 'count', rc: 0, pr: 0, up: 0, ws: 0, oo: 0, su: 0.4, ex: 4.6, ct: 4.1, v: -0.5, vb: -200,
    h: [['11-18', -0.3, -120, 0.3, 0, 0]], m: [['กาแฟลาเต้', 20, 'g', 20, 0.4]], b: [],
    ...extra,
});
const vctx = (items, extra = {}) => ({ day: '2026-11-20', th: { pct: 5, baht: 100 }, counted: 30, abnormal: items.length, sent: items.length, items, exp: [], ...extra });

const finding = (i, extra = {}) => ({
    i, cause: 'recipe_under', confidence: 'medium', why_th: 'ขาดทุกวันที่นับ ตามยอดขาย',
    action: { type: 'fix_recipe', text_th: 'เพิ่มเมล็ดกาแฟในสูตร', menu: 'กาแฟลาเต้', ingredient: 'เมล็ดกาแฟ', from: 20, to: 23, unit: 'g' },
    ...extra,
});

const recipe = (i, k = 'm', lines = [[1, 18, 'g']], extra = {}) => ({ i, k, n: `สูตร ${i}`, c: 'Coffee', p: k === 'm' ? 90 : undefined, tc: 15, l: lines, ...extra });
const ingRow = (g, name = `วัตถุดิบ ${g}`) => [g, name, 'raw', 'kg', 'g', 1000, 100, 0.4, null];
const rctx = (recipes, ing, since = null) => ({ since, menus: recipes.filter((r) => r.k === 'm').length, bases: recipes.filter((r) => r.k === 'b').length, lines: recipes.reduce((n, r) => n + r.l.length, 0), recipes, ing });

const succeeded = (custom_id, body, extra = {}) => ({
    custom_id,
    result: { type: 'succeeded', message: { model: STOCK_AI_MODEL, stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: typeof body === 'string' ? body : JSON.stringify(body) }], usage: { input_tokens: 3000, output_tokens: 1200 }, ...extra } },
});

// Every object closed and every property required, all the way down (structured outputs rule).
function checkStrict(schema, path = '$') {
    const problems = [];
    const walk = (s, p) => {
        if (!s || typeof s !== 'object') return;
        if (s.type === 'object') {
            if (s.additionalProperties !== false) problems.push(`${p}: additionalProperties`);
            const keys = Object.keys(s.properties || {});
            const req = new Set(s.required || []);
            for (const k of keys) if (!req.has(k)) problems.push(`${p}.${k}: not required`);
            for (const k of keys) walk(s.properties[k], `${p}.${k}`);
        }
        if (s.items) walk(s.items, `${p}[]`);
        for (const alt of s.anyOf || []) walk(alt, p);
        for (const bad of ['minimum', 'maximum', 'minLength', 'maxLength', 'pattern']) if (bad in s) problems.push(`${p}: ${bad}`);
    };
    walk(schema, path);
    return problems;
}

// ---------------------------------------------------------------------------

describe('stock AI review: requests', () => {
    it('builds one daily request: Opus 5.5, explicit effort, JSON schema, no thinking / fallbacks', () => {
        const req = buildDailyRequest(vctx([item(1), item(2)]), '2026-11-20');
        expect(req.custom_id).toBe('daily-2026-11-20');
        expect(req.custom_id).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
        const p = req.params;
        expect(p.model).toBe('claude-opus-5-5');
        expect(p.output_config).toEqual({ effort: DAILY_EFFORT, format: { type: 'json_schema', schema: DAILY_SCHEMA } });
        expect(['low', 'medium', 'high']).toContain(DAILY_EFFORT);
        expect(p).not.toHaveProperty('thinking');
        expect(p).not.toHaveProperty('fallbacks');
        expect(p).not.toHaveProperty('betas');
        expect(p.system).toEqual([{ type: 'text', text: DAILY_SYSTEM }]);
        expect(p.messages).toHaveLength(1);
        const userText = p.messages[0].content;
        expect(userText).toContain('Shop day 2026-11-20');
        // compact: no ids, no whitespace-indented JSON, empty lists dropped
        expect(userText).not.toContain('00000000-0000');
        expect(userText).not.toContain('"b":[]');
        expect(userText).not.toContain('"exp"');
        const data = JSON.parse(userText.split('<data>\n')[1].split('\n</data>')[0]);
        expect(data.items.map((x) => x.i)).toEqual([1, 2]);
        expect(data.items[0].m).toEqual([['กาแฟลาเต้', 20, 'g', 20, 0.4]]);
    });

    it('keeps the stable instructions in the system prompt, the day in the user message', () => {
        const a = buildDailyRequest(vctx([item(1)]), '2026-11-20');
        const b = buildDailyRequest(vctx([item(1, { n: 'อื่น' })], { day: '2026-11-21' }), '2026-11-21');
        expect(a.params.system).toEqual(b.params.system);
        expect(a.params.messages[0].content).not.toEqual(b.params.messages[0].content);
        for (const s of [DAILY_SYSTEM, WEEKLY_SYSTEM]) {
            expect(s).not.toMatch(/฿\s?\d/); // no shop figures in the prompts
            expect(s).toContain('Thai');
        }
        expect(DAILY_SYSTEM).toContain('ข้อมูลไม่พอ');
        for (const cause of ['recipe_under', 'recipe_over', 'unit_or_typo', 'missed_receipt', 'missed_waste', 'count_timing']) {
            expect(DAILY_SYSTEM).toContain(cause);
        }
    });

    it('schemas satisfy the structured-outputs subset', () => {
        expect(checkStrict(DAILY_SCHEMA)).toEqual([]);
        expect(checkStrict(WEEKLY_SCHEMA)).toEqual([]);
    });

    it('chunks weekly recipes and sends only the ingredients each chunk uses', () => {
        const recipes = Array.from({ length: 95 }, (_, k) => recipe(k + 1, k % 5 === 0 ? 'b' : 'm', [[(k % 7) + 1, 10, 'g']]));
        const ing = Array.from({ length: 20 }, (_, k) => ingRow(k + 1));
        const ctx = rctx(recipes, ing);
        const chunks = chunkRecipes(ctx);
        expect(chunks.map((c) => c.recipes.length)).toEqual([WEEKLY_CHUNK, WEEKLY_CHUNK, 95 - 2 * WEEKLY_CHUNK]);
        expect(chunks[0].ing.map((g) => g[0])).toEqual([1, 2, 3, 4, 5, 6, 7]);
        const reqs = buildWeeklyRequests(ctx, '2026-W48');
        expect(reqs.map((r) => r.custom_id)).toEqual(['weekly-2026-W48-1', 'weekly-2026-W48-2', 'weekly-2026-W48-3']);
        expect(reqs[0].params.output_config).toEqual({ effort: WEEKLY_EFFORT, format: { type: 'json_schema', schema: WEEKLY_SCHEMA } });
        expect(reqs[2].params.messages[0].content).toContain('part 3 of 3');
        expect(reqs[0].params).not.toHaveProperty('thinking');
        const one = chunkRecipes(rctx([recipe(1, 'm', [[2, 5, 'g'], [9, 1, 'pcs', 't']])], [ingRow(2), ingRow(9), ingRow(4)]));
        expect(one[0].ing.map((g) => g[0])).toEqual([2, 9]);
    });

    it('compact context drops ids and empty values only', () => {
        const c = compactVarianceContext(vctx([item(1, { b: [], cat: null })], { exp: [['11-20', 'ผัก', 'วัตถุดิบ', 300]] }));
        expect(c.items[0]).not.toHaveProperty('id');
        expect(c.items[0]).not.toHaveProperty('b');
        expect(c.items[0]).not.toHaveProperty('cat');
        expect(c.items[0].v).toBe(-0.5);
        expect(c.exp).toHaveLength(1);
    });
});

describe('stock AI review: results', () => {
    const ctx = vctx([item(1), item(2), item(3)]);
    const vd = (raw) => validateDailyFindings(raw, ctx);

    it('parses a good daily answer and keeps only valid, known, unique items', () => {
        const body = { items: [finding(1), finding(2, { cause: 'bogus' }), finding(1), finding(9), finding(3, { why_th: '   ' }),
            finding(2, { cause: 'insufficient_data', confidence: 'low', why_th: 'ข้อมูลไม่พอ', action: { type: 'recount', text_th: 'นับใหม่พรุ่งนี้', menu: null, ingredient: null, from: null, to: null, unit: null } })] };
        const r = parseBatchResult(succeeded('daily-2026-11-20', body), vd);
        expect(r.status).toBe('ok');
        expect(r.findings.map((f) => [f.i, f.cause])).toEqual([[1, 'recipe_under'], [2, 'insufficient_data']]);
        expect(r.usage).toEqual({ input_tokens: 3000, output_tokens: 1200 });
        expect(r.model).toBe(STOCK_AI_MODEL);
    });

    it('drops recipe fields that name a menu the item is not in', () => {
        const [f] = vd({ items: [finding(1, { action: { type: 'fix_recipe', text_th: 'แก้สูตร', menu: 'เมนูที่ไม่มี', ingredient: 'x', from: 1, to: 2, unit: 'g' } })] });
        expect(f.action).toEqual({ type: 'fix_recipe', text_th: 'แก้สูตร', menu: null, ingredient: null, from: null, to: null, unit: null });
    });

    it('handles refusal, errors, expiry, truncation and malformed JSON without throwing', () => {
        const refusal = parseBatchResult(succeeded('d', '', { stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber' } }), vd);
        expect([refusal.status, refusal.error, refusal.findings, refusal.usage.input_tokens]).toEqual(['refusal', 'refusal: cyber', [], 3000]);
        const errored = parseBatchResult({ custom_id: 'd', result: { type: 'errored', error: { type: 'error', error: { type: 'invalid_request_error', message: 'bad schema' } } } }, vd);
        expect([errored.status, errored.error, errored.usage]).toEqual(['errored', 'invalid_request_error: bad schema', null]);
        expect(parseBatchResult({ custom_id: 'd', result: { type: 'expired' } }, vd).status).toBe('expired');
        expect(parseBatchResult({ custom_id: 'd', result: { type: 'canceled' } }, vd).status).toBe('canceled');
        expect(parseBatchResult(succeeded('d', '{"items": [', { stop_reason: 'max_tokens' }), vd).status).toBe('max_tokens');
        const bad = parseBatchResult(succeeded('d', 'not json'), vd);
        expect([bad.status, bad.error]).toEqual(['invalid', 'unparseable JSON']);
        expect(parseBatchResult(succeeded('d', { wrong: true }), vd).findings).toEqual([]);
        expect(parseBatchResult(null, vd).status).toBe('invalid');
    });

    it('validates weekly findings against the chunk', () => {
        const chunk = { recipes: [recipe(1, 'm', [[1, 18, 'g'], [2, 150, 'ml']]), recipe(2, 'b', [[3, 1000, 'g']])], ing: [ingRow(1), ingRow(2), ingRow(3)] };
        const f = (r, g, extra = {}) => ({ r, g, issue: 'qty_too_high', severity: 'high', what_th: 'มากเกินไป', fix_th: 'ลดลง', to: 1, unit: 'g', ...extra });
        const out = validateWeeklyFindings({ findings: [f(1, 1), f(1, 3), f(9, 1), f(1, null, { issue: 'missing_core' }), f(1, 1), f(2, 3, { severity: 'urgent' }), f(2, 3, { to: 'x' })] }, chunk);
        expect(out.map((x) => [x.r, x.g, x.issue, x.to])).toEqual([[1, 1, 'qty_too_high', 1], [1, null, 'missing_core', 1], [2, 3, 'qty_too_high', null]]);
    });

    it('sums usage across requests', () => {
        expect(sumUsage([{ input_tokens: 10, output_tokens: 5 }, null, { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3 }]))
            .toEqual({ input_tokens: 11, output_tokens: 7, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 });
    });
});

describe('stock AI review: Telegram text', () => {
    it('daily: title, one block per item, recipe action line, escaped', () => {
        const ctx = vctx([item(1, { n: 'เมล็ดกาแฟ <A&B>', v: -0.54, vb: -216 })]);
        const text = buildDailyMessage({ ctx, findings: [finding(1)] });
        const lines = text.split('\n');
        expect(lines[0]).toBe('<b>ตรวจผลต่างสต๊อก · ศ. 20 พ.ย.</b>');
        expect(lines[1]).toBe('ผิดปกติ 1 รายการ · ข้อเสนอจาก AI ยังไม่ได้แก้อะไรในระบบ');
        expect(text).toContain('<b>เมล็ดกาแฟ &lt;A&amp;B&gt;</b>  −0.54 กก.  <code>−฿216</code>');
        expect(text).toContain('สูตรตั้งไว้น้อยกว่าที่ใช้จริง · มั่นใจปานกลาง');
        expect(text).toContain('เสนอแก้สูตร กาแฟลาเต้: เมล็ดกาแฟ 20 ก. → 23 ก.');
        expect(text).toMatch(/<blockquote expandable>[\s\S]*<\/blockquote>$/);
        expect(text).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    });

    it('daily: free-text action when no recipe fix, unpriced items without baht, pieces for bottles', () => {
        const ctx = vctx([item(1, { u: 'crate', pu: 'crate', uu: 'bottle', cf: 24, v: -0.5, vb: 0, uc: 0 })]);
        const f = finding(1, { cause: 'insufficient_data', confidence: 'low', why_th: 'ข้อมูลไม่พอ', action: { type: 'recount', text_th: 'นับใหม่ <ก่อนเปิดร้าน>', menu: null, ingredient: null, from: null, to: null, unit: null } });
        const text = buildDailyMessage({ ctx, findings: [f] });
        expect(text).toContain('<b>วัตถุดิบ 1</b>  −12 ขวด\n');
        expect(text).not.toContain('<code>');
        expect(text).toContain('ข้อมูลไม่พอ · มั่นใจต่ำ');
        expect(text).toContain('เสนอ: นับใหม่ &lt;ก่อนเปิดร้าน&gt;');
    });

    it(`daily: top ${DAILY_TELEGRAM_CAP} by baht, then +N`, () => {
        const items = Array.from({ length: 11 }, (_, k) => item(k + 1, { vb: -(k + 1) * 100, v: -(k + 1) }));
        const text = buildDailyMessage({ ctx: vctx(items), findings: items.map((it) => finding(it.i)) });
        const names = [...text.matchAll(/<b>(วัตถุดิบ \d+)<\/b>/g)].map((m) => m[1]);
        expect(names).toEqual(['วัตถุดิบ 11', 'วัตถุดิบ 10', 'วัตถุดิบ 9', 'วัตถุดิบ 8', 'วัตถุดิบ 7', 'วัตถุดิบ 6', 'วัตถุดิบ 5', 'วัตถุดิบ 4']);
        expect(text).toContain('+3 รายการ</blockquote>');
    });

    it('zero findings: nothing for a scheduled run, one calm line when someone asked', () => {
        const ctx = vctx([item(1)]);
        expect(buildDailyMessage({ ctx, findings: [] })).toBeNull();
        expect(buildDailyMessage({ ctx, findings: [], manual: true })).toBe('<b>ตรวจผลต่างสต๊อก · ศ. 20 พ.ย.</b>\nAI ตรวจแล้ว ไม่พบสาเหตุที่ต้องแก้');
        const r = rctx([recipe(1)], [ingRow(1)], '2026-11-23T05:30:00+07:00');
        expect(buildWeeklyMessage({ ctx: r, findings: [] })).toBeNull();
        expect(buildWeeklyMessage({ ctx: r, findings: [], manual: true })).toBe('<b>ตรวจสูตรประจำสัปดาห์</b>\nตรวจ 1 สูตรที่บันทึกตั้งแต่ จ. 23 พ.ย. · ไม่พบจุดที่ผิดปกติ');
    });

    it('weekly: grouped by severity, recipe + ingredient + what + fix, capped, escaped', () => {
        const recipes = [recipe(1, 'm', [[1, 5, 'bunch']], { n: 'สลัด <ใหญ่>' }), recipe(2, 'm', [[2, 3, 'portion']]), recipe(3, 'b', [[1, 2, 'g']])];
        const ing = [ingRow(1, 'ผักชี'), ingRow(2, 'น้ำมะนาวคั้น')];
        const f = (r, g, severity, what) => ({ r, g, issue: 'qty_too_high', severity, what_th: what, fix_th: 'ลดเหลือ 0.05 กำ', to: 0.05, unit: 'bunch' });
        const text = buildWeeklyMessage({ ctx: rctx(recipes, ing), findings: [f(2, 2, 'medium', 'ใช้ 3 ชุดต่อแก้ว'), f(1, 1, 'high', 'ผักชี 5 กำต่อจาน'), f(1, null, 'low', 'ไม่มีน้ำสลัด')] });
        expect(text.split('\n').slice(0, 2)).toEqual(['<b>ตรวจสูตรประจำสัปดาห์</b>', 'ตรวจทุกสูตร 3 สูตร · พบ 3 จุด · ข้อเสนอจาก AI ยังไม่ได้แก้สูตร']);
        const order = ['<blockquote expandable><b>ควรแก้ก่อน</b>\nสลัด &lt;ใหญ่&gt; · ผักชี\nผักชี 5 กำต่อจาน\nเสนอ: ลดเหลือ 0.05 กำ\n\n', '<b>ควรตรวจ</b>\nสูตร 2 · น้ำมะนาวคั้น', '<b>ดูเพิ่มเติม</b>\nสลัด &lt;ใหญ่&gt; · วัตถุดิบหลักหายไป'];
        let at = -1;
        for (const piece of order) {
            const next = text.indexOf(piece, at + 1);
            expect(next, piece).toBeGreaterThan(at);
            at = next;
        }
        const many = Array.from({ length: 15 }, (_, k) => ({ ...f(1, 1, 'medium', `จุด ${k}`), issue: k % 2 ? 'scale_error' : 'qty_too_high' }));
        expect(buildWeeklyMessage({ ctx: rctx(recipes, ing), findings: many })).toContain(`+${15 - WEEKLY_TELEGRAM_CAP} จุด</blockquote>`);
    });

    it('failure, skipped, busy and partial lines are short and plain', () => {
        expect(buildFailureMessage('daily_variance', '2026-11-20', 'refusal: cyber')).toBe('<b>ตรวจผลต่างสต๊อก · ศ. 20 พ.ย.</b>\nตรวจไม่สำเร็จ: AI ปฏิเสธคำขอ · จะตรวจใหม่รอบถัดไป');
        expect(buildFailureMessage('weekly_recipe', '2026-W48', 'timeout: batch did not end')).toContain('AI ตรวจไม่ทันเวลา');
        expect(buildFailureMessage('weekly_recipe', '2026-W48', 'start: boom')).toContain('ระบบผิดพลาด');
        expect(buildSkippedMessage('daily_variance', '2026-11-20', 'nothing_abnormal')).toBe('<b>ตรวจผลต่างสต๊อก · ศ. 20 พ.ย.</b>\nไม่มีรายการผิดปกติ ไม่ได้ส่งให้ AI ตรวจ');
        expect(buildSkippedMessage('weekly_recipe', '2026-W48', 'no_changes')).toContain('ไม่มีสูตรที่บันทึกใหม่');
        expect(buildSkippedMessage('daily_variance', '2026-11-20', 'claude_disabled')).toContain('AI ปิดอยู่');
        expect(buildBusyMessage('weekly_recipe', '2026-W48')).toBe('<b>ตรวจสูตรประจำสัปดาห์</b>\nAI กำลังตรวจอยู่ ผลจะส่งมาที่นี่เมื่อเสร็จ');
        const partial = buildDailyMessage({ ctx: vctx([item(1)]), findings: [finding(1)], manual: true, partial: 'ตรวจไม่ครบ ได้ผล 1 จาก 2 ส่วน' });
        expect(partial.split('\n')[2]).toBe('ตรวจไม่ครบ ได้ผล 1 จาก 2 ส่วน');
    });
});

describe('stock AI review: scheduler', () => {
    // 2026-11-23 is a Monday. Bangkok = UTC+7, shop day starts 05:00 Bangkok = 22:00 UTC the day before.
    const bkk = (s) => new Date(`${s}+07:00`);

    it('shop day and minutes into it', () => {
        expect(shopDayOf(bkk('2026-11-23T04:59:00'))).toBe('2026-11-22');
        expect(shopDayOf(bkk('2026-11-23T05:00:00'))).toBe('2026-11-23');
        expect(minutesIntoShopDay(bkk('2026-11-23T05:30:00'))).toBe(30);
        expect(minutesIntoShopDay(bkk('2026-11-24T04:59:00'))).toBe(1439);
        expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    });

    it('ISO weeks, including the 53rd week of 2026', () => {
        expect(isoWeekKey('2026-11-23')).toBe('2026-W48');
        expect(isoWeekKey('2026-11-29')).toBe('2026-W48');
        expect(isoWeekKey('2026-12-28')).toBe('2026-W53');
        expect(isoWeekKey('2027-01-01')).toBe('2026-W53');
        expect(isoWeekKey('2027-01-04')).toBe('2027-W01');
    });

    it('daily due from 05:30 for the day that just ended; weekly on Monday only', () => {
        const on = { daily: true, weekly: true };
        expect(dueJobs(bkk('2026-11-23T05:29:00'), on)).toEqual([]);
        expect(dueJobs(bkk('2026-11-23T05:30:00'), on)).toEqual([
            { kind: 'daily_variance', period: '2026-11-22' }, { kind: 'weekly_recipe', period: '2026-W48' }]);
        // same period all day (idempotent claims), weekly still Monday's shop day at 03:00 Tuesday
        expect(dueJobs(bkk('2026-11-24T03:00:00'), on)).toEqual([
            { kind: 'daily_variance', period: '2026-11-22' }, { kind: 'weekly_recipe', period: '2026-W48' }]);
        expect(dueJobs(bkk('2026-11-24T05:40:00'), on)).toEqual([{ kind: 'daily_variance', period: '2026-11-23' }]);
        expect(dueJobs(bkk('2026-11-23T06:00:00'), { daily: false, weekly: true })).toEqual([{ kind: 'weekly_recipe', period: '2026-W48' }]);
        expect(dueJobs(bkk('2026-11-23T06:00:00'), { daily: false, weekly: false })).toEqual([]);
    });

    it('manual "send now" period', () => {
        expect(manualPeriod('daily_variance', bkk('2026-11-24T01:00:00'), true)).toBe('2026-11-23');
        expect(manualPeriod('daily_variance', bkk('2026-11-24T01:00:00'), false)).toBe('2026-11-22');
        expect(manualPeriod('weekly_recipe', bkk('2026-11-26T12:00:00'), false)).toBe('2026-W48');
    });

    it('claims: scheduled once per period and never retried; manual resends, waits or restarts', () => {
        const row = (status) => ({ kind: 'daily_variance', period_key: '2026-11-22', status });
        expect(decideClaim(null, false)).toBe('claim');
        for (const st of ['pending', 'submitted', 'done', 'failed', 'skipped']) expect(decideClaim(row(st), false)).toBe('none');
        expect(decideClaim(null, true)).toBe('claim');
        expect(decideClaim(row('done'), true)).toBe('resend');
        expect(decideClaim(row('submitted'), true)).toBe('busy');
        expect(decideClaim(row('pending'), true)).toBe('busy');
        expect(decideClaim(row('failed'), true)).toBe('reclaim');
        expect(decideClaim(row('skipped'), true)).toBe('reclaim');
        // a failed day never blocks the next one: the next period has no row yet
        expect(dueJobs(bkk('2026-11-24T05:30:00'), { daily: true, weekly: false })[0].period).not.toBe('2026-11-22');
    });

    it('polls: wait, finish, give up after 25 h, stale claims fail', () => {
        const now = bkk('2026-11-24T10:00:00');
        const sub = (hoursAgo) => ({ kind: 'daily_variance', period_key: 'x', status: 'submitted', submitted_at: new Date(now.getTime() - hoursAgo * 3600e3).toISOString() });
        expect(decidePoll(sub(1), 'in_progress', now)).toBe('wait');
        expect(decidePoll(sub(1), 'ended', now)).toBe('finish');
        expect(decidePoll(sub(30), 'ended', now)).toBe('finish');
        expect(decidePoll(sub(26), 'in_progress', now)).toBe('give_up');
        expect(decidePoll(sub(26), 'canceling', now)).toBe('give_up');
        const pend = (minAgo) => ({ kind: 'weekly_recipe', period_key: 'x', status: 'pending', created_at: new Date(now.getTime() - minAgo * 60e3).toISOString() });
        expect(decidePoll(pend(5), null, now)).toBe('wait');
        expect(decidePoll(pend(31), null, now)).toBe('stale');
        expect(decidePoll({ status: 'done' }, 'ended', now)).toBe('wait');
    });

    it('outcome: any refusal / error / missing result fails the run, partial results kept', () => {
        expect(outcomeOf([{ status: 'ok' }], 1)).toEqual({ status: 'done', error: null, partial: null });
        expect(outcomeOf([{ status: 'refusal', error: 'refusal: cyber' }], 1)).toEqual({ status: 'failed', error: '1 of 1 request(s) failed: refusal: cyber', partial: null });
        expect(outcomeOf([{ status: 'ok' }, { status: 'expired', error: 'expired' }, { status: 'ok' }], 3).partial).toBe('ตรวจไม่ครบ ได้ผล 2 จาก 3 ส่วน');
        expect(outcomeOf([{ status: 'ok' }], 2).status).toBe('failed');
    });

    it('notifies: failures always, zero findings and skips only on request', () => {
        expect(shouldNotify('done', 3, false)).toBe(true);
        expect(shouldNotify('done', 0, false)).toBe(false);
        expect(shouldNotify('done', 0, true)).toBe(true);
        expect(shouldNotify('failed', 0, false)).toBe(true);
        expect(shouldNotify('skipped', 0, false)).toBe(false);
        expect(shouldNotify('skipped', 0, true)).toBe(true);
    });

    it('weekly window starts at the last successful audit', () => {
        expect(weeklySince([])).toBeNull();
        expect(weeklySince([
            { kind: 'weekly_recipe', status: 'done', created_at: '2026-11-16T22:30:00Z' },
            { kind: 'weekly_recipe', status: 'failed', created_at: '2026-11-23T22:30:00Z' },
            { kind: 'weekly_recipe', status: 'skipped', created_at: '2026-11-30T22:30:00Z' },
            { kind: 'daily_variance', status: 'done', created_at: '2026-12-01T22:30:00Z' },
        ])).toBe('2026-11-16T22:30:00Z');
    });
});

describe('AI cost estimate', () => {
    const usage = { input_tokens: 20_000, output_tokens: 5_000, cache_read_input_tokens: 1_000, cache_creation_input_tokens: 2_000 };

    it('existing callers: unchanged list prices', () => {
        // Opus 5.5: 20k x $4 + 5k x $20 + 1k x $0.20 + 2k x $5 per million
        expect(estimateCostUsd('claude-opus-5-5', usage)).toBe(0.1902);
        expect(estimateCostUsd('claude-haiku-5-5', { input_tokens: 1000, output_tokens: 1000 })).toBe(0.0006);
        expect(estimateCostUsd('claude-haiku-5-5', { input_tokens: 150_000, output_tokens: 0 })).toBe(0.075);
        expect(estimateCostUsd('some-unpriced-model', { input_tokens: 1_000_000 })).toBe(4);
        expect(estimateCostUsd('claude-opus-5-5', usage, {})).toBe(0.1902);
    });

    it('Message Batches: half of every token type', () => {
        expect(estimateCostUsd('claude-opus-5-5', usage, { batch: true })).toBe(0.0951);
        expect(estimateCostUsd('claude-haiku-5-5', { input_tokens: 150_000 }, { batch: true })).toBe(0.0375);
        expect(estimateCostUsd('claude-opus-5-5', usage, { batch: false })).toBe(0.1902);
    });
});

// ---------------------------------------------------------------------------
// Recipe calibration from real stock usage (weekly run)
// ---------------------------------------------------------------------------

const calItem = (k, extra = {}) => ({
    k, id: `00000000-0000-4000-8000-${String(100 + k).padStart(12, '0')}`, n: `วัตถุดิบ ${k}`, t: 'raw', u: 'kg', uu: 'g', per: 1000, yld: 100, uc: 400, live: false,
    d: 8, c: 3, q1: 5, q2: 3.3, act: 2.6, ws: 0.1, sm: 0, po: 0, sw: 0.1, kn: 0.2, rec: 2, ratio: 1.2, gap: 0.4, gb: 160, x: false,
    m: [['กาแฟลาเต้', 80, 1.6, 1, 'd'], ['ม็อคค่า', 30, 0.3, 2, 'b'], ['โซดา', 100, 0.1, null, 'o']],
    ...extra,
});
// r1 = latte (menu), r2 = syrup base; g1 latte line 20 g (item 1), g2 base line 10 g (item 1), g3 latte line 150 ml (item 2)
const calCtx = (items = [calItem(1)], extra = {}) => ({
    until: '2026-11-30T05:30:00+07:00', days: 14, floor: 100, candidates: items.length, items,
    rl: [[1, 'm', 'กาแฟลาเต้', 90, null], [2, 'b', 'ไซรัปกาแฟ', null, [500, 'ml']]],
    ln: [[1, 1, 1, 20, 'g'], [2, 2, 1, 10, 'g'], [3, 1, 2, 150, 'ml']],
    ...extra,
});
const cal = (k, changes, extra = {}) => ({ k, verdict: 'adjust_recipe', confidence: 'medium', why_th: 'ใช้จริงมากกว่าสูตร 20% ตลอด 8 วัน', changes, note_th: '', ...extra });
const ch = (r, g, from, to, unit = 'g') => ({ r, g, from, to, unit });

describe('stock AI review: recipe calibration', () => {
    it('builds one calibration request in the weekly batch, compact, no ids', () => {
        const ctx = { ...rctx([recipe(1)], [ingRow(1)]), cal: calCtx() };
        const reqs = buildWeeklyRequests(ctx, '2026-W49');
        expect(reqs.map((r) => r.custom_id)).toEqual(['weekly-2026-W49-1', 'weekly-2026-W49-cal']);
        expect(calibrationCustomId('2026-W49')).toBe('weekly-2026-W49-cal');
        expect(buildAuditRequests(ctx, '2026-W49').map((r) => r.custom_id)).toEqual(['weekly-2026-W49-1']);
        const p = reqs[1].params;
        expect(p.model).toBe('claude-opus-5-5');
        expect(p.output_config).toEqual({ effort: WEEKLY_EFFORT, format: { type: 'json_schema', schema: CALIBRATION_SCHEMA } });
        expect(p).not.toHaveProperty('thinking');
        expect(p.system).toEqual([{ type: 'text', text: CALIBRATION_SYSTEM }]);
        expect(p.messages[0].content).toContain('last 14 days');
        expect(p.messages[0].content).not.toContain('00000000-0000');
        // only calibration, nothing saved: still one request
        expect(buildWeeklyRequests({ ...rctx([], []), cal: calCtx() }, 'w').map((r) => r.custom_id)).toEqual(['weekly-w-cal']);
        // neither: no request
        expect(buildWeeklyRequests({ ...rctx([], []), cal: calCtx([]) }, 'w')).toEqual([]);
        expect(buildCalibrationRequest(calCtx(), 'w').params.max_tokens).toBeGreaterThan(1000);
    });

    it('schema satisfies structured outputs; prompt asks for ข้อมูลไม่พอ and no overshoot', () => {
        expect(checkStrict(CALIBRATION_SCHEMA)).toEqual([]);
        expect(CALIBRATION_SYSTEM).toContain('ข้อมูลไม่พอ');
        expect(CALIBRATION_SYSTEM).toMatch(/Never change a line by more than the ratio implies/);
        expect(CALIBRATION_SYSTEM).not.toMatch(/฿\s?\d/);
    });

    it('keeps good changes, takes from/unit from the real line', () => {
        const [c] = validateCalibrations({ calibrations: [cal(1, [ch(1, 1, 99, 24), ch(2, 2, 10, 12)])] }, calCtx());
        expect(c.changes).toEqual([{ r: 1, g: 1, from: 20, to: 24, unit: 'g' }, { r: 2, g: 2, from: 10, to: 12, unit: 'g' }]);
        // rounding to the next whole gram is allowed (18 x 1.2 = 21.6 -> 22)
        const ctx18 = calCtx([calItem(1)], { ln: [[1, 1, 1, 18, 'g']] });
        expect(validateCalibrations({ calibrations: [cal(1, [ch(1, 1, 18, 22)])] }, ctx18)[0].changes).toHaveLength(1);
    });

    it('drops wrong-direction, over-scaled and foreign-line changes', () => {
        const out = validateCalibrations({ calibrations: [cal(1, [
            ch(1, 1, 20, 18),          // wrong direction: usage is higher than the recipe
            ch(2, 2, 10, 15),          // over-scaled: x1.5 where the ratio is 1.2
            ch(1, 3, 150, 160, 'ml'),  // line 3 belongs to another item
            ch(2, 1, 20, 24),          // line 1 is not in recipe 2
            ch(1, 9, 20, 24),          // no such line
            ch(1, 1, 20, 20),          // no change
        ])] }, calCtx());
        expect(out[0].changes).toEqual([]);
        // ratio below 1: only decreases, not below the ratio
        const low = calCtx([calItem(1, { ratio: 0.8, gap: -0.4, gb: -160 })]);
        expect(validateCalibrations({ calibrations: [cal(1, [ch(1, 1, 20, 16), ch(2, 2, 10, 7)])] }, low)[0].changes.map((x) => x.to)).toEqual([16]);
        expect(validateCalibrations({ calibrations: [cal(1, [ch(1, 1, 20, 22)])] }, low)[0].changes).toEqual([]);
        // ml lines may round to 5s: 150 x 1.2 = 180 -> 180 ok, 185 over
        const ml = calCtx([calItem(2, { ratio: 1.2 })]);
        expect(validateCalibrations({ calibrations: [cal(2, [ch(1, 3, 150, 180, 'ml')])] }, ml)[0].changes).toHaveLength(1);
        expect(validateCalibrations({ calibrations: [cal(2, [ch(1, 3, 150, 185, 'ml')])] }, ml)[0].changes).toHaveLength(0);
    });

    it('no changes for extreme items or verdicts other than adjust_recipe; unknown items and bad entries dropped', () => {
        const extreme = calCtx([calItem(1, { ratio: 4, x: true })]);
        expect(validateCalibrations({ calibrations: [cal(1, [ch(1, 1, 20, 80)])] }, extreme)[0].changes).toEqual([]);
        const out = validateCalibrations({ calibrations: [
            cal(1, [ch(1, 1, 20, 24)], { verdict: 'insufficient_data', why_th: 'ข้อมูลไม่พอ' }),
            cal(1, [ch(1, 1, 20, 24)]),               // duplicate item
            cal(7, [ch(1, 1, 20, 24)]),               // unknown item
            cal(1, [], { verdict: 'rewrite_menu' }),  // bad verdict
        ] }, calCtx());
        expect(out).toEqual([{ k: 1, verdict: 'insufficient_data', confidence: 'medium', why_th: 'ข้อมูลไม่พอ', changes: [], note_th: '' }]);
        expect(validateCalibrations({ nope: 1 }, calCtx())).toEqual([]);
    });

    it('Telegram: calibration section first, then the implausible lines', () => {
        const ctx = { ...rctx([recipe(1, 'm', [[1, 5, 'bunch']], { n: 'สลัด' })], [ingRow(1, 'ผักชี')], '2026-11-23T05:30:00+07:00'),
            cal: calCtx([calItem(1, { n: 'เมล็ดกาแฟ <คั่ว>' }), calItem(2, { n: 'นมสด', u: 'l', uu: 'ml', per: 1000, act: 9.6, kn: 0, rec: 8, ratio: 1.2, gb: 96, uc: 60 })]) };
        const text = buildWeeklyMessage({
            ctx,
            findings: [{ r: 1, g: 1, issue: 'qty_too_high', severity: 'high', what_th: 'ผักชี 5 กำต่อจาน', fix_th: 'ลดเหลือ 0.5 กำ', to: 0.5, unit: 'bunch' }],
            calibrations: [
                cal(2, [], { verdict: 'record_waste_or_production', confidence: 'low', why_th: 'นมเสียง่าย', note_th: 'ถามบาร์เรื่องนมหมดอายุ' }),
                { ...cal(1, [{ r: 1, g: 1, from: 20, to: 24, unit: 'g' }, { r: 2, g: 2, from: 10, to: 12, unit: 'g' }]) },
            ],
        });
        const lines = text.split('\n');
        expect(lines[0]).toBe('<b>ตรวจสูตรประจำสัปดาห์</b>');
        expect(lines[1]).toBe('ตรวจ 1 สูตรที่บันทึกตั้งแต่ จ. 23 พ.ย. · เทียบการตัดสต๊อก 2 รายการ · พบ 1 จุด · ข้อเสนอจาก AI ยังไม่ได้แก้สูตร');
        expect(lines[2]).toBe('<b>ปรับสูตรจากการตัดสต๊อกจริง (14 วัน)</b>');
        expect(text).toContain('<blockquote expandable><b>เมล็ดกาแฟ &lt;คั่ว&gt;</b>  สูตรตัด 2 กก. · ใช้จริง 2.4 กก. (+20%)  <code>ส่วนต่าง ฿160</code>\nไม่นับของเสียและที่ใช้ผลิต 0.2 กก.\nควรปรับสูตร · มั่นใจปานกลาง');
        expect(text).toContain('กาแฟลาเต้: เมล็ดกาแฟ &lt;คั่ว&gt; 20 ก. → 24 ก.\nไซรัปกาแฟ: เมล็ดกาแฟ &lt;คั่ว&gt; 10 ก. → 12 ก.');
        expect(text).toContain('<b>นมสด</b>  สูตรตัด 8 ล. · ใช้จริง 9.6 ล. (+20%)  <code>ส่วนต่าง ฿96</code>\nบันทึกของเสียหรือการผลิตให้ครบ · มั่นใจต่ำ\nนมเสียง่าย\nถามบาร์เรื่องนมหมดอายุ');
        // recipe changes first, then the rest; audit section after
        expect(text.indexOf('เมล็ดกาแฟ')).toBeLessThan(text.indexOf('<b>นมสด</b>'));
        expect(text.indexOf('<b>สูตรที่ดูผิดปกติ</b>')).toBeGreaterThan(text.indexOf('<b>นมสด</b>'));
        expect(text).toContain('<b>ควรแก้ก่อน</b>\nสลัด · ผักชี');
    });

    it('Telegram: calibration only (nothing saved), cap, and nothing at all', () => {
        const items = Array.from({ length: 11 }, (_, k) => calItem(k + 1, { gb: (k + 1) * 100 }));
        const ctx = { ...rctx([], []), cal: calCtx(items) };
        const text = buildWeeklyMessage({ ctx, findings: [], calibrations: items.map((it) => cal(it.k, [])) });
        expect(text.split('\n')[1]).toBe('ไม่มีสูตรที่บันทึกใหม่ · เทียบการตัดสต๊อก 11 รายการ · ข้อเสนอจาก AI ยังไม่ได้แก้สูตร');
        expect(text).toContain(`+${11 - CALIBRATION_TELEGRAM_CAP} รายการ</blockquote>`);
        expect(text).not.toContain('สูตรที่ดูผิดปกติ');
        expect(text.indexOf('วัตถุดิบ 11')).toBeLessThan(text.indexOf('วัตถุดิบ 10')); // biggest baht first
        expect(buildWeeklyMessage({ ctx: { ...rctx([], []), cal: calCtx([]) }, findings: [], calibrations: [] })).toBeNull();
        expect(buildSkippedMessage('weekly_recipe', 'w', 'no_changes')).toContain('การตัดสต๊อกไม่มีรายการที่ต้องปรับ');
    });

    it('scheduler: the weekly run has work when only calibration items exist; no call when both empty', () => {
        expect(weeklyHasWork(0, 3)).toBe(true);
        expect(weeklyHasWork(5, 0)).toBe(true);
        expect(weeklyHasWork(0, 0)).toBe(false);
    });
});
