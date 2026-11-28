-- Live stock deduction: one read-only summary of a shop day for Telegram (and later other
-- channels). Builds on 20261128150000_stock_live_deduction.sql; apply that file first.
--
--   stock_live_summary(p_day date DEFAULT NULL) RETURNS jsonb
--
-- p_day is a shop day (05:00 to 05:00 Bangkok, stock_shop_day / stock_shop_day_start); NULL =
-- the current shop day. "Now" values (negative, pending, last_post_at) are read at call time
-- whatever the day. Called every 10 minutes by telegram-report (daily_tick), so every part is
-- a small indexed read; it writes nothing.
--
-- Shape (quantities are in each item's counting unit, values in baht, timestamps ISO):
--   day, window_start, window_end, live_posting, live_items
--   posted        poster ledger rows (ref_type 'sale_post') created in the day window
--                 { items, value, priced_items, waste_items, waste_value, top: [ { stock_item_id,
--                   name, qty, waste_qty, value, unit, pack_unit, usage_unit, conversion_factor } ] }
--                 qty = net sale usage (sale + sale_void, -sum(quantity_change)); top = 8 by value,
--                 by quantity when unpriced
--   negative      live items below 0 now { count, items: [ { stock_item_id, name, qty, unit, ... } ] }
--   pending       what the poster would post now (same rule as post_sale_stock_usage /
--                 stock_live_deduction_status): open unsettled rows of live items, sold at or after
--                 deduct_live_since and after the item's anchor (last count / opening / set)
--                 { rows, oldest_sold_at, oldest_recorded_at }  recorded = shadow row written
--   errors        stock_deduction_errors in the window { count, last_at, last_message }
--   no_recipe     menus sold in the window (bill and line not void / cancelled, not custom) whose
--                 lines have no open recipe / option shadow row { count, items: [ { menu_item_id,
--                 name, qty } ] } top 5 by quantity
--   counted_live  latest count line per live item counted in the window { count, items: [ {
--                 stock_item_id, name, kind, counted_at, system_qty, counted_qty, diff, unit_cost,
--                 value_diff, unit, ... } ] } (true variances: a count posts pending sales first)
--   last_post_at  newest poster ledger row of any live item
--
-- Apply (no table is locked beyond the catalog; safe to re-run):
--   npx supabase db query --remote -f supabase/migrations/20261128230000_stock_live_summary.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.stock_live_summary(p_day date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    c_top CONSTANT INT := 8;
    c_negative CONSTANT INT := 20;
    c_no_recipe CONSTANT INT := 5;
    c_counted CONSTANT INT := 100;
    v_day DATE;
    v_start TIMESTAMPTZ;
    v_end TIMESTAMPTZ;
    v_live BOOLEAN;
    v_live_items INT;
    v_posted JSONB;
    v_negative JSONB;
    v_pending JSONB;
    v_errors JSONB;
    v_no_recipe JSONB;
    v_counted JSONB;
    v_last_post TIMESTAMPTZ;
BEGIN
    PERFORM public.assert_stock_writer();

    v_day := COALESCE(p_day, public.stock_shop_day(now()));
    v_start := public.stock_shop_day_start(v_day);
    v_end := public.stock_shop_day_start(v_day + 1);
    v_live := COALESCE((SELECT s.live_posting FROM public.stock_deduction_settings s WHERE s.id), false);
    SELECT COUNT(*) INTO v_live_items FROM public.stock_items WHERE deduct_live_since IS NOT NULL;

    -- Poster rows of the day, per item (an item switched off later in the day still counts).
    WITH per AS (
        SELECT t.stock_item_id,
               -COALESCE(SUM(t.quantity_change) FILTER (WHERE t.reason IN ('sale', 'sale_void')), 0) AS qty,
               -COALESCE(SUM(t.quantity_change) FILTER (WHERE t.reason = 'waste'), 0) AS waste_qty
        FROM public.stock_transactions t
        WHERE t.ref_type = 'sale_post'
          AND t.created_at >= v_start AND t.created_at < v_end
        GROUP BY t.stock_item_id
    ),
    priced AS (
        SELECT p.stock_item_id, si.name, si.unit, si.pack_unit, si.usage_unit, si.conversion_factor,
               round(p.qty, 4) AS qty, round(p.waste_qty, 4) AS waste_qty,
               NULLIF(public.stock_count_unit_cost(si), 0) AS cost
        FROM per p
        JOIN public.stock_items si ON si.id = p.stock_item_id
        WHERE p.qty <> 0 OR p.waste_qty <> 0
    )
    SELECT jsonb_build_object(
        'items', COUNT(*) FILTER (WHERE qty <> 0),
        'value', round(COALESCE(SUM(qty * cost), 0), 2),
        'priced_items', COUNT(*) FILTER (WHERE qty <> 0 AND cost IS NOT NULL),
        'waste_items', COUNT(*) FILTER (WHERE waste_qty <> 0),
        'waste_value', round(COALESCE(SUM(waste_qty * cost), 0), 2),
        'top', COALESCE((
            SELECT jsonb_agg(x.j ORDER BY x.ord)
            FROM (
                SELECT jsonb_build_object(
                           'stock_item_id', p2.stock_item_id, 'name', p2.name,
                           'qty', p2.qty, 'waste_qty', p2.waste_qty,
                           'value', CASE WHEN p2.cost IS NULL THEN NULL ELSE round(p2.qty * p2.cost, 2) END,
                           'unit', p2.unit, 'pack_unit', p2.pack_unit, 'usage_unit', p2.usage_unit,
                           'conversion_factor', p2.conversion_factor) AS j,
                       row_number() OVER (ORDER BY p2.qty * p2.cost DESC NULLS LAST, p2.qty DESC, p2.name) AS ord
                FROM priced p2
                WHERE p2.qty > 0
                ORDER BY ord
                LIMIT c_top
            ) x), '[]'::jsonb))
    INTO v_posted
    FROM priced;

    -- Live items below zero now, worst value first (then quantity).
    WITH neg AS (
        SELECT si.id, si.name, si.unit, si.pack_unit, si.usage_unit, si.conversion_factor,
               round(si.current_quantity::numeric, 4) AS qty,
               NULLIF(public.stock_count_unit_cost(si), 0) AS cost
        FROM public.stock_items si
        WHERE si.deduct_live_since IS NOT NULL AND si.current_quantity < 0
    )
    SELECT jsonb_build_object(
        'count', COUNT(*),
        'items', COALESCE((
            SELECT jsonb_agg(x.j ORDER BY x.ord)
            FROM (
                SELECT jsonb_build_object(
                           'stock_item_id', n2.id, 'name', n2.name, 'qty', n2.qty,
                           'value', CASE WHEN n2.cost IS NULL THEN NULL ELSE round(n2.qty * n2.cost, 2) END,
                           'unit', n2.unit, 'pack_unit', n2.pack_unit, 'usage_unit', n2.usage_unit,
                           'conversion_factor', n2.conversion_factor) AS j,
                       row_number() OVER (ORDER BY n2.qty * n2.cost ASC NULLS LAST, n2.qty ASC, n2.name) AS ord
                FROM neg n2
                ORDER BY ord
                LIMIT c_negative
            ) x), '[]'::jsonb))
    INTO v_negative
    FROM neg;

    -- What the poster would post now (the rule of post_sale_stock_usage, as in
    -- stock_live_deduction_status). Uses idx_sale_stock_shadow_unsettled.
    SELECT jsonb_build_object(
        'rows', COUNT(s.id),
        'oldest_sold_at', MIN(s.sold_at),
        'oldest_recorded_at', MIN(s.computed_at))
    INTO v_pending
    FROM public.stock_items si
    CROSS JOIN LATERAL (
        SELECT MAX(t.created_at) AS anchor_at
        FROM public.stock_transactions t
        WHERE t.stock_item_id = si.id
          AND (t.reason IN ('count_adjust', 'opening') OR t.transaction_type = 'set')
    ) a
    JOIN public.sale_stock_shadow s
      ON s.stock_item_id = si.id
     AND s.voided_at IS NULL AND s.ledger_state IS NULL
     AND s.sold_at >= si.deduct_live_since
     AND (a.anchor_at IS NULL OR s.sold_at > a.anchor_at)
    WHERE si.deduct_live_since IS NOT NULL;

    SELECT jsonb_build_object(
        'count', COUNT(*),
        'last_at', MAX(e.created_at),
        'last_message', (SELECT left(e2.message, 200) FROM public.stock_deduction_errors e2
                          WHERE e2.created_at >= v_start AND e2.created_at < v_end
                          ORDER BY e2.created_at DESC, e2.id DESC LIMIT 1))
    INTO v_errors
    FROM public.stock_deduction_errors e
    WHERE e.created_at >= v_start AND e.created_at < v_end;

    -- Menus sold with no stock usage recorded at all. No "needs no recipe" marker exists on
    -- menu_items yet, so a menu such as a service fee shows here every day it is sold.
    WITH sold AS (
        SELECT oi.menu_item_id, COALESCE(NULLIF(oi.quantity, 0), 1) AS qty
        FROM public.order_items oi
        LEFT JOIN public.bookings b ON b.id = oi.booking_id
        WHERE oi.created_at >= v_start AND oi.created_at < v_end
          AND oi.menu_item_id IS NOT NULL
          AND NOT COALESCE(oi.is_custom, false)
          AND lower(COALESCE(oi.status, '')) NOT IN ('void', 'voided', 'cancelled', 'canceled')
          AND lower(COALESCE(b.status, '')) NOT IN ('void', 'voided', 'cancelled', 'canceled')
          AND NOT EXISTS (
              SELECT 1 FROM public.sale_stock_shadow s
              WHERE s.order_item_id = oi.id AND s.voided_at IS NULL
                AND s.source IN ('recipe', 'option'))
    ),
    per AS (
        SELECT so.menu_item_id, m.name, SUM(so.qty) AS qty
        FROM sold so
        LEFT JOIN public.menu_items m ON m.id = so.menu_item_id
        GROUP BY so.menu_item_id, m.name
    )
    SELECT jsonb_build_object(
        'count', COUNT(*),
        'items', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('menu_item_id', x.menu_item_id, 'name', x.name, 'qty', x.qty)
                             ORDER BY x.qty DESC, x.name)
            FROM (SELECT * FROM per ORDER BY qty DESC, name LIMIT c_no_recipe) x), '[]'::jsonb))
    INTO v_no_recipe
    FROM per;

    -- Latest count line per live item counted in the window (after it went live).
    WITH lines AS (
        SELECT DISTINCT ON (l.stock_item_id)
               l.stock_item_id, si.name, si.unit, si.pack_unit, si.usage_unit, si.conversion_factor,
               cs.kind, cs.created_at AS counted_at,
               l.system_qty, l.counted_qty, l.diff, l.unit_cost, l.value_diff
        FROM public.stock_count_sessions cs
        JOIN public.stock_count_lines l ON l.session_id = cs.id
        JOIN public.stock_items si ON si.id = l.stock_item_id
        WHERE cs.created_at >= v_start AND cs.created_at < v_end
          AND si.deduct_live_since IS NOT NULL
          AND cs.created_at > si.deduct_live_since   -- a count at the go-live instant is its anchor
        ORDER BY l.stock_item_id, cs.created_at DESC
    )
    SELECT jsonb_build_object(
        'count', COUNT(*),
        'items', COALESCE((
            SELECT jsonb_agg(to_jsonb(x) - 'ord' ORDER BY x.ord)
            FROM (
                SELECT l2.*, row_number() OVER (ORDER BY abs(COALESCE(l2.value_diff, 0)) DESC,
                                                         abs(COALESCE(l2.diff, 0)) DESC, l2.name) AS ord
                FROM lines l2
                ORDER BY ord
                LIMIT c_counted
            ) x), '[]'::jsonb))
    INTO v_counted
    FROM lines;

    SELECT MAX(lp.at) INTO v_last_post
    FROM public.stock_items si
    CROSS JOIN LATERAL (
        SELECT t.created_at AS at
        FROM public.stock_transactions t
        WHERE t.stock_item_id = si.id AND t.ref_type = 'sale_post'
        ORDER BY t.created_at DESC
        LIMIT 1
    ) lp
    WHERE si.deduct_live_since IS NOT NULL;

    RETURN jsonb_build_object(
        'day', v_day,
        'window_start', v_start,
        'window_end', v_end,
        'live_posting', v_live,
        'live_items', v_live_items,
        'posted', v_posted,
        'negative', v_negative,
        'pending', v_pending,
        'errors', v_errors,
        'no_recipe', v_no_recipe,
        'counted_live', v_counted,
        'last_post_at', v_last_post);
END;
$function$;

REVOKE ALL ON FUNCTION public.stock_live_summary(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stock_live_summary(date) TO authenticated, service_role;

COMMENT ON FUNCTION public.stock_live_summary(date) IS
  'Back office / telegram-report: one shop day of live stock deduction as jsonb (posted usage, negative live items, pending poster rows, errors, menus sold with no stock usage, counted live items, last poster row). Read only.';

COMMIT;

NOTIFY pgrst, 'reload schema';
