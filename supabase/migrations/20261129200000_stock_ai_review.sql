-- Stock AI review: data and schedule for two Claude jobs that only SUGGEST (owner approved
-- 2026-11-29, "เริ่มสร้างเลย").
--
--   1. Daily variance detective: for the shop day that just ended, the items whose
--      reconciliation variance is abnormal (same rule as Stock Recon and the closing-count
--      Telegram message) go to Claude with 14 days of context; Claude names the likely cause
--      and one action per item.
--   2. Weekly recipe audit (Monday): menu and base recipes saved since the last successful
--      audit (first run: all of them) go to Claude, which flags implausible lines;
--      and recipe calibration: items whose real usage between two counts (last 14 days)
--      differs from what the recipes deducted go to Claude, which proposes scaled lines.
--
-- The edge function stock-ai-review does the work (Message Batches API, Telegram, history).
-- Nothing here or there writes stock, recipes or the ledger: the two context functions only
-- read, and the only table written is stock_ai_runs (new, written by the service role only).
--
-- Contents
--   stock_ai_runs                       one row per job run (kind + period key unique), history
--                                       of what was sent, what came back and what it cost.
--                                       Back office reads; only the service role writes.
--   stock_ai_variance_context(p_day)    compact input of the daily job; items = [] when nothing
--                                       was counted or nothing is abnormal (the function then
--                                       makes no API call)
--   stock_ai_recipe_context(p_since)    compact input of the weekly job: recipes with a
--                                       recipe_versions row after p_since (NULL = all recipes)
--   stock_ai_calibration_context(p_until, p_days)  weekly calibration input: actual usage
--                                       between two counts vs recipe (shadow) usage per item
--   fn_stock_ai_review_dispatch()       fire-and-forget HTTP call to the edge function, same
--                                       secret as telegram-report; never raises
--   pg_cron job 'stock-ai-review'       every 20 minutes. The function decides what is due
--                                       (daily after 05:30, weekly on Monday after 05:30), polls
--                                       submitted batches and finishes them.
--
-- The context functions are SECURITY DEFINER, STABLE and executable by service_role only.
--
-- Locks: creates a new table, new functions and one cron.job row. Nothing the POS writes is
-- altered or locked (stock_daily_reconciliation is only called, never replaced).
--
-- Apply this file alone (after deploying the edge function stock-ai-review):
--   npx supabase db query --remote -f supabase/migrations/20261129200000_stock_ai_review.sql
-- Safe to re-run (the cron job is unscheduled first, so there is always exactly one).

-- ---------------------------------------------------------------------------
-- 1. Run history
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.stock_ai_runs (
    id bigserial PRIMARY KEY,
    kind text NOT NULL CHECK (kind IN ('daily_variance', 'weekly_recipe')),
    -- daily: shop day 'YYYY-MM-DD'; weekly: ISO week 'YYYY-Www'
    period_key text NOT NULL,
    -- pending = claimed, batch not yet created (a claim left over 30 min becomes failed)
    status text NOT NULL CHECK (status IN ('pending', 'skipped', 'submitted', 'done', 'failed')),
    requested_by text NOT NULL DEFAULT 'cron' CHECK (requested_by IN ('cron', 'manual')),
    batch_id text,
    model text,
    input_tokens integer NOT NULL DEFAULT 0,
    output_tokens integer NOT NULL DEFAULT 0,
    cost_usd numeric(12, 6) NOT NULL DEFAULT 0,
    -- what was sent (compact context), so the result can be rendered and audited later
    context jsonb,
    findings jsonb,
    error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    submitted_at timestamptz,
    finished_at timestamptz,
    notified_at timestamptz,
    UNIQUE (kind, period_key)
);

CREATE INDEX IF NOT EXISTS idx_stock_ai_runs_open ON public.stock_ai_runs (status) WHERE status IN ('pending', 'submitted');
CREATE INDEX IF NOT EXISTS idx_stock_ai_runs_kind_created ON public.stock_ai_runs (kind, created_at DESC);

COMMENT ON TABLE public.stock_ai_runs IS 'Claude stock reviews (daily variance, weekly recipe audit): suggestions only, never applied automatically.';

ALTER TABLE public.stock_ai_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.stock_ai_runs FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.stock_ai_runs FROM authenticated;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        RETURN;
    END IF;
    DROP POLICY IF EXISTS stock_ai_runs_backoffice_read ON public.stock_ai_runs;
    CREATE POLICY stock_ai_runs_backoffice_read ON public.stock_ai_runs
        FOR SELECT TO authenticated USING (public.is_backoffice_staff());
END $$;

-- ---------------------------------------------------------------------------
-- 2. Daily variance context
--
-- {
--   "day": "YYYY-MM-DD", "th": {"pct": 5, "baht": 100}, "counted": <items counted>,
--   "abnormal": <abnormal items>, "sent": <items below, at most 25, largest ฿ first>,
--   "items": [{
--     "i": 1, "id": uuid (dropped before sending), "n": name, "cat": category,
--     "t": raw | prep, "u": count unit, "pu": pack unit, "uu": usage unit,
--     "per": usage units per count unit, "cf": conversion factor, "yld": yield %,
--     "uc": cost per count unit, "live": live deduction on for this item,
--     "op": opening, "os": opening source, "rc": received, "pr": produced,
--     "up": used in production, "ws": waste, "oo": other out, "su": sales usage,
--     "ex": expected close, "ct": counted close, "v": variance, "vb": variance ฿,
--     "h": [[MM-DD, v, vb, su, rc, ws], ...]   previous 13 shop days where it was counted
--     "m": [[menu, qty per dish | null, unit | null, dishes sold today, usage today], ...]
--     "b": [[base recipe, qty per batch, unit], ...]   bases that use it
--   }],
--   "exp": [[MM-DD, title, category, amount], ...]   store expenses, day before to day after
-- }
-- Quantities are in count units unless marked otherwise.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.stock_ai_setting_number(p_key text, p_default numeric)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
    SELECT COALESCE(
        (SELECT trim(value)::numeric FROM public.app_settings
          WHERE key = p_key AND trim(value) ~ '^[0-9]+(\.[0-9]+)?$'),
        p_default);
$$;

REVOKE ALL ON FUNCTION public.stock_ai_setting_number(text, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stock_ai_setting_number(text, numeric) TO service_role;

CREATE OR REPLACE FUNCTION public.stock_ai_variance_context(p_day date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_pct    numeric := public.stock_ai_setting_number('stock_variance_percent', 5);
    v_baht   numeric := public.stock_ai_setting_number('stock_variance_baht', 100);
    v_start  timestamptz := public.stock_shop_day_start(p_day);
    v_end    timestamptz := public.stock_shop_day_start(p_day + 1);
    v_live   boolean := COALESCE((SELECT s.live_posting FROM public.stock_deduction_settings s WHERE s.id), false);
    v_rows   jsonb;
    v_counted int;
    v_abnormal int;
    v_ids    uuid[];
    v_items  jsonb := '[]'::jsonb;
    v_exp    jsonb := '[]'::jsonb;
BEGIN
    -- The day's reconciliation once, as jsonb rows, with the Stock Recon "abnormal" rule:
    -- off by more than pct% of the expected close AND by more than ฿baht (unpriced: % only).
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO v_rows
    FROM public.stock_daily_reconciliation(p_day) r
    WHERE r.closing_qty IS NOT NULL;

    v_counted := jsonb_array_length(v_rows);

    WITH c AS (
        SELECT (e->>'stock_item_id')::uuid AS id,
               (e->>'variance')::numeric AS v,
               (e->>'variance_value')::numeric AS vb,
               (e->>'expected_close')::numeric AS ex,
               (e->>'unit_cost')::numeric AS uc
        FROM jsonb_array_elements(v_rows) e
    )
    SELECT COUNT(*)::int,
           (array_agg(c.id ORDER BY abs(COALESCE(c.vb, 0)) DESC, abs(c.v) DESC, c.id))[1:25]
      INTO v_abnormal, v_ids
    FROM c
    WHERE c.v IS NOT NULL AND c.v <> 0
      AND (CASE WHEN abs(COALESCE(c.ex, 0)) > 0 THEN abs(c.v) / abs(c.ex) * 100 ELSE 100 END) > v_pct
      AND (COALESCE(c.uc, 0) <= 0 OR abs(COALESCE(c.vb, 0)) > v_baht);

    IF COALESCE(v_abnormal, 0) = 0 THEN
        RETURN jsonb_build_object('day', p_day, 'th', jsonb_build_object('pct', v_pct, 'baht', v_baht),
            'counted', v_counted, 'abnormal', 0, 'sent', 0, 'items', '[]'::jsonb, 'exp', '[]'::jsonb);
    END IF;

    WITH sel AS (
        SELECT u.id, u.ord::int AS i
        FROM unnest(v_ids) WITH ORDINALITY AS u(id, ord)
    ),
    today AS (
        SELECT sel.i, e
        FROM sel
        JOIN jsonb_array_elements(v_rows) e ON (e->>'stock_item_id')::uuid = sel.id
    ),
    -- The same item on the previous 13 shop days where it was counted
    hist AS (
        SELECT h.stock_item_id AS id,
               jsonb_agg(jsonb_build_array(
                   to_char(g.d, 'MM-DD'),
                   trim_scale(round(h.variance, 3)),
                   trim_scale(round(COALESCE(h.variance_value, 0), 0)),
                   trim_scale(round(h.sales_usage, 3)),
                   trim_scale(round(h.received, 3)),
                   trim_scale(round(h.waste, 3)))
                 ORDER BY g.d) AS h
        FROM generate_series(p_day - 13, p_day - 1, interval '1 day') AS g(d)
        CROSS JOIN LATERAL public.stock_daily_reconciliation(g.d::date) h
        WHERE h.stock_item_id = ANY (v_ids) AND h.closing_qty IS NOT NULL
        GROUP BY h.stock_item_id
    ),
    -- Menus whose recipe lists the item, and menus that used it today (options, sets)
    direct AS (
        SELECT ri.ingredient_id AS id, ri.parent_menu_item_id AS menu_id,
               SUM(ri.quantity)::numeric AS q,
               MIN(COALESCE(NULLIF(trim(ri.unit), ''), si.usage_unit)) AS unit
        FROM public.recipe_ingredients ri
        JOIN public.stock_items si ON si.id = ri.ingredient_id
        WHERE ri.ingredient_id = ANY (v_ids) AND ri.parent_menu_item_id IS NOT NULL
        GROUP BY ri.ingredient_id, ri.parent_menu_item_id
    ),
    sold AS (
        SELECT x.stock_item_id AS id, x.menu_item_id AS menu_id,
               SUM(x.oq)::numeric AS dishes, SUM(x.q)::numeric AS used
        FROM (
            SELECT s.stock_item_id, s.menu_item_id, s.order_item_id,
                   MAX(COALESCE(s.order_quantity, 0)) AS oq, SUM(s.quantity) AS q
            FROM public.sale_stock_shadow s
            WHERE s.stock_item_id = ANY (v_ids)
              AND s.voided_at IS NULL
              AND s.source IN ('recipe', 'option')
              AND s.sold_at > v_start AND s.sold_at <= v_end
              AND s.menu_item_id IS NOT NULL
            GROUP BY s.stock_item_id, s.menu_item_id, s.order_item_id
        ) x
        GROUP BY x.stock_item_id, x.menu_item_id
    ),
    menus AS (
        SELECT COALESCE(d.id, so.id) AS id,
               jsonb_agg(jsonb_build_array(
                   mi.name,
                   trim_scale(round(d.q, 3)),
                   d.unit,
                   trim_scale(round(COALESCE(so.dishes, 0), 2)),
                   trim_scale(round(COALESCE(so.used, 0), 3)))
                 ORDER BY COALESCE(so.used, 0) DESC, d.q DESC NULLS LAST, mi.name) FILTER (WHERE mi.id IS NOT NULL) AS m,
               COUNT(*) AS n
        FROM direct d
        FULL JOIN sold so ON so.id = d.id AND so.menu_id = d.menu_id
        LEFT JOIN public.menu_items mi ON mi.id = COALESCE(d.menu_id, so.menu_id)
        GROUP BY COALESCE(d.id, so.id)
    ),
    bases AS (
        SELECT ri.ingredient_id AS id,
               jsonb_agg(jsonb_build_array(
                   p.name,
                   trim_scale(round(ri.quantity::numeric, 3)),
                   COALESCE(NULLIF(trim(ri.unit), ''), si.usage_unit))
                 ORDER BY p.name) AS b
        FROM public.recipe_ingredients ri
        JOIN public.stock_items p ON p.id = ri.parent_stock_item_id
        JOIN public.stock_items si ON si.id = ri.ingredient_id
        WHERE ri.ingredient_id = ANY (v_ids)
        GROUP BY ri.ingredient_id
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'i', t.i,
               'id', si.id,
               'n', si.name,
               'cat', si.category,
               't', si.item_type,
               'u', si.unit,
               'pu', si.pack_unit,
               'uu', si.usage_unit,
               'per', trim_scale(round(public.stock_usage_per_count_unit(si), 4)),
               'cf', si.conversion_factor,
               'yld', si.yield_percent,
               'uc', trim_scale(round((t.e->>'unit_cost')::numeric, 2)),
               'live', v_live AND si.deduct_live_since IS NOT NULL,
               'op', trim_scale(round((t.e->>'opening_qty')::numeric, 3)),
               'os', t.e->>'opening_source',
               'rc', trim_scale(round((t.e->>'received')::numeric, 3)),
               'pr', trim_scale(round((t.e->>'produced')::numeric, 3)),
               'up', trim_scale(round((t.e->>'used_in_production')::numeric, 3)),
               'ws', trim_scale(round((t.e->>'waste')::numeric, 3)),
               'oo', trim_scale(round((t.e->>'other_out')::numeric, 3)),
               'su', trim_scale(round((t.e->>'sales_usage')::numeric, 3)),
               'ex', trim_scale(round((t.e->>'expected_close')::numeric, 3)),
               'ct', trim_scale(round((t.e->>'closing_qty')::numeric, 3)),
               'v', trim_scale(round((t.e->>'variance')::numeric, 3)),
               'vb', trim_scale(round(COALESCE((t.e->>'variance_value')::numeric, 0), 0)),
               'h', COALESCE(hi.h, '[]'::jsonb),
               'm', COALESCE(
                   (SELECT jsonb_agg(x) FROM (SELECT x FROM jsonb_array_elements(mn.m) WITH ORDINALITY AS a(x, o) ORDER BY o LIMIT 12) q),
                   '[]'::jsonb),
               'b', COALESCE(ba.b, '[]'::jsonb)
           ) ORDER BY t.i), '[]'::jsonb)
      INTO v_items
    FROM today t
    JOIN public.stock_items si ON si.id = (t.e->>'stock_item_id')::uuid
    LEFT JOIN hist hi ON hi.id = si.id
    LEFT JOIN menus mn ON mn.id = si.id
    LEFT JOIN bases ba ON ba.id = si.id;

    -- Purchases paid but maybe not received into stock show up here (free-text titles)
    SELECT COALESCE(jsonb_agg(jsonb_build_array(to_char(x.expense_date, 'MM-DD'), x.title, x.category,
                                                trim_scale(round(x.amount::numeric, 0)))
                              ORDER BY x.expense_date, x.amount DESC), '[]'::jsonb)
      INTO v_exp
    FROM (
        SELECT e.expense_date, e.title, e.category, e.amount
        FROM public.store_expenses e
        WHERE e.expense_date::date BETWEEN p_day - 1 AND p_day + 1
        ORDER BY e.amount DESC NULLS LAST
        LIMIT 30
    ) x;

    RETURN jsonb_build_object(
        'day', p_day,
        'th', jsonb_build_object('pct', v_pct, 'baht', v_baht),
        'counted', v_counted,
        'abnormal', v_abnormal,
        'sent', jsonb_array_length(v_items),
        'items', v_items,
        'exp', v_exp);
END;
$function$;

REVOKE ALL ON FUNCTION public.stock_ai_variance_context(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stock_ai_variance_context(date) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Weekly recipe context
--
-- {
--   "since": timestamptz | null, "menus": <n>, "bases": <n>, "lines": <n>,
--   "recipes": [{
--     "i": 1, "k": "m" (menu) | "b" (base), "n": name, "c": category,
--     "p": price (menus), "tc": recipe cost at the last save, "y": [batch yield, unit] (bases),
--     "l": [[g, qty, unit, scope?], ...]   g = index into "ing"; scope "t" takeaway / "d" dine-in
--   }],
--   "ing": [[g, name, type, count unit, usage unit, usage per count unit, yield %,
--            cost per usage unit, [base batch yield, unit] | null], ...]
-- }
-- "Saved" = a recipe_versions row (the recipe editor writes one after every save that
-- changed something). p_since NULL = every menu and base that has recipe lines.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.stock_ai_recipe_context(p_since timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_out jsonb;
BEGIN
    WITH parents AS (
        SELECT DISTINCT 'm'::text AS k, ri.parent_menu_item_id AS mid, NULL::uuid AS sid
        FROM public.recipe_ingredients ri
        WHERE p_since IS NULL AND ri.parent_menu_item_id IS NOT NULL
        UNION
        SELECT DISTINCT 'b', NULL::bigint, ri.parent_stock_item_id
        FROM public.recipe_ingredients ri
        WHERE p_since IS NULL AND ri.parent_stock_item_id IS NOT NULL
        UNION
        SELECT DISTINCT CASE WHEN rv.parent_menu_item_id IS NOT NULL THEN 'm' ELSE 'b' END,
               rv.parent_menu_item_id, rv.parent_stock_item_id
        FROM public.recipe_versions rv
        WHERE p_since IS NOT NULL AND rv.created_at > p_since
    ),
    p AS (
        SELECT pa.k, pa.mid, pa.sid,
               COALESCE(mi.name, ps.name) AS name,
               CASE WHEN pa.k = 'm' THEN mi.category ELSE ps.category END AS cat,
               mi.price,
               ps.portion_yield_qty AS yq,
               COALESCE(NULLIF(trim(ps.usage_unit), ''), ps.unit) AS yu,
               (SELECT rv.total_cost FROM public.recipe_versions rv
                 WHERE (pa.k = 'm' AND rv.parent_menu_item_id = pa.mid)
                    OR (pa.k = 'b' AND rv.parent_stock_item_id = pa.sid)
                 ORDER BY rv.created_at DESC LIMIT 1) AS tc
        FROM parents pa
        LEFT JOIN public.menu_items mi ON pa.k = 'm' AND mi.id = pa.mid
        LEFT JOIN public.stock_items ps ON pa.k = 'b' AND ps.id = pa.sid
        WHERE mi.id IS NOT NULL OR ps.id IS NOT NULL
    ),
    pi AS (
        SELECT p.*, row_number() OVER (ORDER BY p.k DESC, p.name, p.mid, p.sid)::int AS i
        FROM p
    ),
    lines AS (
        SELECT pi.i, ri.ingredient_id, ri.quantity, ri.layer_order, ri.id AS line_id,
               NULLIF(trim(ri.unit), '') AS unit, ri.order_scope
        FROM pi
        JOIN public.recipe_ingredients ri
          ON (pi.k = 'm' AND ri.parent_menu_item_id = pi.mid)
          OR (pi.k = 'b' AND ri.parent_stock_item_id = pi.sid)
    ),
    ing AS (
        SELECT si.id, si.name, si.item_type, si.unit, si.usage_unit, si.yield_percent, si.portion_yield_qty,
               public.stock_usage_per_count_unit(si) AS per,
               public.stock_count_unit_cost(si) AS count_cost,
               dense_rank() OVER (ORDER BY si.name, si.id)::int AS g
        FROM public.stock_items si
        WHERE si.id IN (SELECT DISTINCT l.ingredient_id FROM lines l)
    ),
    lj AS (
        SELECT l.i,
               jsonb_agg(
                   jsonb_build_array(ing.g, trim_scale(round(l.quantity::numeric, 4)),
                                     COALESCE(l.unit, ing.usage_unit))
                   || CASE l.order_scope WHEN 'takeaway' THEN '["t"]'::jsonb
                                         WHEN 'dine_in' THEN '["d"]'::jsonb
                                         ELSE '[]'::jsonb END
                   ORDER BY l.layer_order, l.line_id) AS l,
               COUNT(*) AS n
        FROM lines l
        JOIN ing ON ing.id = l.ingredient_id
        GROUP BY l.i
    )
    SELECT jsonb_build_object(
        'since', p_since,
        'menus', (SELECT COUNT(*) FROM pi WHERE pi.k = 'm'),
        'bases', (SELECT COUNT(*) FROM pi WHERE pi.k = 'b'),
        'lines', (SELECT COALESCE(SUM(lj.n), 0) FROM lj),
        'recipes', COALESCE((
            SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                       'i', pi.i,
                       'k', pi.k,
                       'n', pi.name,
                       'c', pi.cat,
                       'p', CASE WHEN pi.k = 'm' THEN trim_scale(round(pi.price::numeric, 2)) END,
                       'tc', trim_scale(round(pi.tc, 2)),
                       'y', CASE WHEN pi.k = 'b' AND pi.yq IS NOT NULL
                                 THEN jsonb_build_array(trim_scale(round(pi.yq, 3)), pi.yu) END,
                       'l', COALESCE(lj.l, '[]'::jsonb)))
                   ORDER BY pi.i)
            FROM pi LEFT JOIN lj ON lj.i = pi.i), '[]'::jsonb),
        'ing', COALESCE((
            SELECT jsonb_agg(jsonb_build_array(
                       ing.g, ing.name, ing.item_type, ing.unit, ing.usage_unit,
                       trim_scale(round(ing.per, 4)),
                       ing.yield_percent,
                       trim_scale(round(ing.count_cost / NULLIF(ing.per, 0), 4)),
                       CASE WHEN ing.portion_yield_qty IS NOT NULL
                            THEN jsonb_build_array(trim_scale(round(ing.portion_yield_qty, 3)),
                                                   COALESCE(NULLIF(trim(ing.usage_unit), ''), ing.unit)) END)
                   ORDER BY ing.g)
            FROM ing), '[]'::jsonb))
      INTO v_out;
    RETURN v_out;
END;
$function$;

REVOKE ALL ON FUNCTION public.stock_ai_recipe_context(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stock_ai_recipe_context(timestamptz) TO service_role;

-- ---------------------------------------------------------------------------
-- 3b. Weekly recipe calibration context (owner 2026-11-29: "เพิ่มการแนะนำการปรับจากการตัด
--     สต๊อกด้วย"): how much of each item was really used between two counts, against what
--     the recipes deducted for the dishes sold in the same interval.
--
-- Per raw / stocked-prep item with at least two counts at least 3 days apart inside
-- (p_until - p_days, p_until], from the earliest to the latest of those counts:
--   act   actual out = first count + ledger movements in between - last count. Movements as in
--         stock_live_deduction_status().actual_between_counts (production source 2026-11-29):
--         count_adjust rows and the live poster's rows (ref_type 'sale_post', the same usage as
--         the shadow rows) are left out; 'opening' rows (a starting balance, not a movement)
--         are left out as well.
--   ws / sm / po  recorded waste, staff meals, used in production (ledger, positive = out)
--   sw    dishes made and thrown away (shadow source 'waste')
--   kn    known non-recipe use = ws + sm + po + sw
--   rec   recipe usage = open shadow rows (recipe + option) sold in the interval
--   ratio (act - kn) / rec: 1 = recipes match reality; 1.2 = 20% more used than deducted
--   gap / gb  act - kn - rec, in count units and baht (unit cost per count unit)
--   x     ratio > 3 or < 0.33: likely a count or unit error, not a recipe change
-- Kept: rec > 0, act - kn > 0, |ratio - 1| >= 0.15, and |gb| >= the Stock Recon baht threshold
-- (stock_variance_baht, default 100) for the whole window: a recipe that is off by that much
-- in two weeks is worth a look, and scaling the one-day bar by the window would hide exactly
-- the small steady errors calibration is for. Unpriced items: ratio only. Top 15 by |gb|.
--
-- {
--   "until", "days", "floor", "candidates": <items passing before the cap>,
--   "items": [{ "k", "id" (dropped before sending), "n", "t", "u", "uu", "per", "yld", "uc",
--               "live", "d" (days between the two counts), "c" (counts in the window),
--               "q1", "q2", "act", "ws", "sm", "po", "sw", "kn", "rec", "ratio", "gap", "gb", "x",
--               "m": [[menu, dishes sold, usage (count units), g | null, via], ...] }],
--               via: d = the menu's own line, b = through a base recipe line, o = an option
--   "rl": [[r, "m" | "b", name, price | null, [batch yield, unit] | null], ...]   recipes
--   "ln": [[g, r, k, qty, unit], ...]   recipe lines that use a calibration item
-- }
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.stock_ai_calibration_context(p_until timestamptz DEFAULT now(), p_days integer DEFAULT 14)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_until timestamptz := COALESCE(p_until, now());
    v_days  integer := GREATEST(COALESCE(p_days, 14), 1);
    v_from  timestamptz;
    v_floor numeric := public.stock_ai_setting_number('stock_variance_baht', 100);
    v_live  boolean := COALESCE((SELECT s.live_posting FROM public.stock_deduction_settings s WHERE s.id), false);
    v_out   jsonb;
BEGIN
    v_from := v_until - make_interval(days => v_days);

    WITH items AS (
        SELECT si.id
        FROM public.stock_items si
        WHERE (si.item_type = 'raw' OR (si.item_type = 'prep' AND si.prep_mode = 'stocked'))
          AND si.track_mode <> 'none'
    ),
    cnt AS (
        SELECT l.stock_item_id AS id, l.counted_qty AS q, s.created_at AS at
        FROM public.stock_count_lines l
        JOIN public.stock_count_sessions s ON s.id = l.session_id
        WHERE s.created_at > v_from AND s.created_at <= v_until
          AND l.stock_item_id IN (SELECT id FROM items)
    ),
    span AS (
        SELECT c.id, COUNT(*)::int AS n, MIN(c.at) AS a1, MAX(c.at) AS a2
        FROM cnt c
        GROUP BY c.id
        HAVING MAX(c.at) - MIN(c.at) >= interval '3 days'
    ),
    ends AS (
        SELECT sp.*,
               (SELECT c.q FROM cnt c WHERE c.id = sp.id AND c.at = sp.a1 LIMIT 1) AS q1,
               (SELECT c.q FROM cnt c WHERE c.id = sp.id AND c.at = sp.a2 LIMIT 1) AS q2
        FROM span sp
    ),
    mv AS (
        SELECT e.id,
               COALESCE(SUM(t.quantity_change), 0)::numeric AS net,
               COALESCE(-SUM(t.quantity_change) FILTER (WHERE t.reason = 'waste'), 0)::numeric AS ws,
               COALESCE(-SUM(t.quantity_change) FILTER (WHERE t.reason = 'staff_meal'), 0)::numeric AS sm,
               COALESCE(-SUM(t.quantity_change) FILTER (WHERE t.reason = 'production_out'), 0)::numeric AS po
        FROM ends e
        LEFT JOIN public.stock_transactions t
          ON t.stock_item_id = e.id
         AND t.created_at > e.a1 AND t.created_at <= e.a2
         AND t.reason IS DISTINCT FROM 'count_adjust'
         AND t.reason IS DISTINCT FROM 'opening'
         AND t.ref_type IS DISTINCT FROM 'sale_post'
        GROUP BY e.id
    ),
    sh AS (
        SELECT e.id,
               COALESCE(SUM(s.quantity) FILTER (WHERE s.source IN ('recipe', 'option')), 0)::numeric AS rec,
               COALESCE(SUM(s.quantity) FILTER (WHERE s.source = 'waste'), 0)::numeric AS sw
        FROM ends e
        LEFT JOIN public.sale_stock_shadow s
          ON s.stock_item_id = e.id AND s.voided_at IS NULL
         AND s.sold_at > e.a1 AND s.sold_at <= e.a2
        GROUP BY e.id
    ),
    calc AS (
        SELECT e.id, e.n, e.a1, e.a2, e.q1, e.q2, m.ws, m.sm, m.po, h.sw, h.rec,
               e.q1 + m.net - e.q2 AS act,
               m.ws + m.sm + m.po + h.sw AS kn,
               public.stock_count_unit_cost(si) AS uc
        FROM ends e
        JOIN mv m ON m.id = e.id
        JOIN sh h ON h.id = e.id
        JOIN public.stock_items si ON si.id = e.id
    ),
    ratio AS (
        SELECT c.*, (c.act - c.kn) / c.rec AS ratio, (c.act - c.kn - c.rec) AS gap,
               (c.act - c.kn - c.rec) * COALESCE(c.uc, 0) AS gb
        FROM calc c
        WHERE c.rec > 0 AND c.act - c.kn > 0
    ),
    pass AS (
        SELECT r.*
        FROM ratio r
        WHERE abs(r.ratio - 1) >= 0.15
          AND (COALESCE(r.uc, 0) <= 0 OR abs(r.gb) >= v_floor)
    ),
    sel AS (
        SELECT p.*, row_number() OVER (ORDER BY abs(p.gb) DESC, abs(p.ratio - 1) DESC, p.id)::int AS k
        FROM pass p
        ORDER BY abs(p.gb) DESC, abs(p.ratio - 1) DESC, p.id
        LIMIT 15
    ),
    -- Dishes sold in each item's interval, by menu and by how the usage came (recipe / option)
    sold AS (
        SELECT x.id, x.menu_id, x.src, SUM(x.oq)::numeric AS dishes, SUM(x.q)::numeric AS used
        FROM (
            SELECT sel.id, s.menu_item_id AS menu_id, s.source AS src, s.order_item_id,
                   MAX(COALESCE(s.order_quantity, 0)) AS oq, SUM(s.quantity) AS q
            FROM sel
            JOIN public.sale_stock_shadow s
              ON s.stock_item_id = sel.id AND s.voided_at IS NULL
             AND s.source IN ('recipe', 'option')
             AND s.sold_at > sel.a1 AND s.sold_at <= sel.a2
            WHERE s.menu_item_id IS NOT NULL
            GROUP BY sel.id, s.menu_item_id, s.source, s.order_item_id
        ) x
        GROUP BY x.id, x.menu_id, x.src
    ),
    -- The recipe line that carries the item for each menu: the menu's own line, else a line of
    -- a base recipe the menu uses.
    direct AS (
        SELECT so.id, so.menu_id, (array_agg(ri.id ORDER BY ri.layer_order, ri.id))[1] AS line_id
        FROM sold so
        JOIN public.recipe_ingredients ri ON ri.parent_menu_item_id = so.menu_id AND ri.ingredient_id = so.id
        WHERE so.src = 'recipe'
        GROUP BY so.id, so.menu_id
    ),
    viabase AS (
        SELECT so.id, so.menu_id, (array_agg(bl.id ORDER BY bl.layer_order, bl.id))[1] AS line_id
        FROM sold so
        JOIN public.recipe_ingredients ml ON ml.parent_menu_item_id = so.menu_id
        JOIN public.recipe_ingredients bl ON bl.parent_stock_item_id = ml.ingredient_id AND bl.ingredient_id = so.id
        WHERE so.src = 'recipe'
          AND NOT EXISTS (SELECT 1 FROM direct d WHERE d.id = so.id AND d.menu_id = so.menu_id)
        GROUP BY so.id, so.menu_id
    ),
    lns AS (
        SELECT ri.id AS line_id, ri.parent_menu_item_id AS mid, ri.parent_stock_item_id AS sid,
               ri.ingredient_id, ri.quantity, NULLIF(trim(ri.unit), '') AS unit
        FROM public.recipe_ingredients ri
        WHERE ri.id IN (SELECT d.line_id FROM direct d UNION SELECT v.line_id FROM viabase v)
    ),
    rcp AS (
        SELECT q.*, row_number() OVER (ORDER BY q.k DESC, q.name, q.mid, q.sid)::int AS r
        FROM (
            SELECT DISTINCT CASE WHEN l.mid IS NOT NULL THEN 'm' ELSE 'b' END AS k, l.mid, l.sid,
                   COALESCE(mi.name, b.name) AS name, mi.price,
                   b.portion_yield_qty AS yq, COALESCE(NULLIF(trim(b.usage_unit), ''), b.unit) AS yu
            FROM lns l
            LEFT JOIN public.menu_items mi ON mi.id = l.mid
            LEFT JOIN public.stock_items b ON b.id = l.sid
        ) q
    ),
    lni AS (
        SELECT l.*, rc.r, sel.k AS item_k, si.usage_unit AS uu,
               row_number() OVER (ORDER BY rc.r, sel.k, l.line_id)::int AS g
        FROM lns l
        JOIN rcp rc ON rc.mid IS NOT DISTINCT FROM l.mid AND rc.sid IS NOT DISTINCT FROM l.sid
        JOIN sel ON sel.id = l.ingredient_id
        JOIN public.stock_items si ON si.id = l.ingredient_id
    ),
    menus AS (
        SELECT so.id,
               jsonb_agg(jsonb_build_array(
                   mi.name,
                   trim_scale(round(so.dishes, 2)),
                   trim_scale(round(so.used, 3)),
                   lg.g,
                   CASE WHEN so.src = 'option' THEN 'o'
                        WHEN d.line_id IS NOT NULL THEN 'd'
                        WHEN vb.line_id IS NOT NULL THEN 'b' END)
                 ORDER BY so.used DESC, mi.name, so.src) AS m
        FROM sold so
        JOIN public.menu_items mi ON mi.id = so.menu_id
        LEFT JOIN direct d ON d.id = so.id AND d.menu_id = so.menu_id AND so.src = 'recipe'
        LEFT JOIN viabase vb ON vb.id = so.id AND vb.menu_id = so.menu_id AND so.src = 'recipe'
        LEFT JOIN lni lg ON lg.line_id = COALESCE(d.line_id, vb.line_id)
        GROUP BY so.id
    )
    SELECT jsonb_build_object(
        'until', v_until,
        'days', v_days,
        'floor', v_floor,
        'candidates', (SELECT COUNT(*) FROM pass),
        'items', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'k', s.k, 'id', si.id, 'n', si.name, 't', si.item_type, 'u', si.unit,
                       'uu', si.usage_unit,
                       'per', trim_scale(round(public.stock_usage_per_count_unit(si), 4)),
                       'yld', si.yield_percent,
                       'uc', trim_scale(round(COALESCE(s.uc, 0), 2)),
                       'live', v_live AND si.deduct_live_since IS NOT NULL,
                       'd', trim_scale(round(extract(epoch FROM s.a2 - s.a1)::numeric / 86400, 1)),
                       'c', s.n,
                       'q1', trim_scale(round(s.q1, 3)), 'q2', trim_scale(round(s.q2, 3)),
                       'act', trim_scale(round(s.act, 3)),
                       'ws', trim_scale(round(s.ws, 3)), 'sm', trim_scale(round(s.sm, 3)),
                       'po', trim_scale(round(s.po, 3)), 'sw', trim_scale(round(s.sw, 3)),
                       'kn', trim_scale(round(s.kn, 3)),
                       'rec', trim_scale(round(s.rec, 3)),
                       'ratio', trim_scale(round(s.ratio, 3)),
                       'gap', trim_scale(round(s.gap, 3)),
                       'gb', trim_scale(round(s.gb, 0)),
                       'x', (s.ratio > 3 OR s.ratio < 0.33),
                       'm', COALESCE(mn.m, '[]'::jsonb))
                   ORDER BY s.k)
            FROM sel s
            JOIN public.stock_items si ON si.id = s.id
            LEFT JOIN menus mn ON mn.id = s.id), '[]'::jsonb),
        'rl', COALESCE((
            SELECT jsonb_agg(jsonb_build_array(
                       rc.r, rc.k, rc.name,
                       CASE WHEN rc.k = 'm' THEN trim_scale(round(rc.price::numeric, 2)) END,
                       CASE WHEN rc.k = 'b' AND rc.yq IS NOT NULL
                            THEN jsonb_build_array(trim_scale(round(rc.yq, 3)), rc.yu) END)
                   ORDER BY rc.r)
            FROM rcp rc), '[]'::jsonb),
        'ln', COALESCE((
            SELECT jsonb_agg(jsonb_build_array(l.g, l.r, l.item_k,
                       trim_scale(round(l.quantity::numeric, 4)), COALESCE(l.unit, l.uu))
                   ORDER BY l.g)
            FROM lni l), '[]'::jsonb))
      INTO v_out;
    RETURN v_out;
END;
$function$;

REVOKE ALL ON FUNCTION public.stock_ai_calibration_context(timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stock_ai_calibration_context(timestamptz, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Dispatcher + schedule
-- ---------------------------------------------------------------------------

-- Fire-and-forget, like fn_telegram_dispatch: never raises. Nothing is called while Telegram
-- reports are off or both stock AI toggles are off.
CREATE OR REPLACE FUNCTION public.fn_stock_ai_review_dispatch(p_event text DEFAULT 'tick')
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $$
DECLARE
    v_secret text;
BEGIN
    IF COALESCE((SELECT value FROM public.app_settings WHERE key = 'telegram_enabled'), 'false') <> 'true' THEN
        RETURN;
    END IF;
    IF COALESCE((SELECT value FROM public.app_settings WHERE key = 'telegram_notify_stock_ai_daily'), 'true') = 'false'
       AND COALESCE((SELECT value FROM public.app_settings WHERE key = 'telegram_notify_stock_ai_weekly'), 'true') = 'false'
       AND NOT EXISTS (SELECT 1 FROM public.stock_ai_runs WHERE status IN ('pending', 'submitted')) THEN
        RETURN;
    END IF;

    SELECT decrypted_secret INTO v_secret FROM vault.decrypted_secrets WHERE name = 'telegram_hook_secret' LIMIT 1;
    IF v_secret IS NULL THEN
        RETURN;
    END IF;

    PERFORM net.http_post(
        url := 'https://lxfavbzmebqqsffgyyph.supabase.co/functions/v1/stock-ai-review',
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', v_secret),
        body := jsonb_build_object('event', COALESCE(p_event, 'tick')),
        timeout_milliseconds := 60000
    );
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[stock-ai] dispatch % failed: %', p_event, SQLERRM;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_stock_ai_review_dispatch(text) FROM PUBLIC, anon, authenticated;

-- Guard on cron.job (not to_regproc('cron.schedule'), which is NULL on real pg_cron because
-- schedule() is overloaded; see 20261128233000_stock_live_cron_job.sql).
DO $cron$
BEGIN
    IF to_regclass('cron.job') IS NOT NULL THEN
        EXECUTE $q$SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'stock-ai-review'$q$;
        EXECUTE $q$SELECT cron.schedule('stock-ai-review', '*/20 * * * *', 'SELECT public.fn_stock_ai_review_dispatch(''tick'')')$q$;
    END IF;
END
$cron$;

NOTIFY pgrst, 'reload schema';
