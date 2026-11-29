-- Menu usage without a bill: deduct a menu's recipe from stock when it is made but never sold
-- (the barista's daily espresso test shot "เทสช็อต", tasting a new recipe, a staff drink).
--
-- Why: these drinks never go through the POS, so their ingredients (e.g. coffee beans) were
-- never taken off stock and showed up as an unexplained variance at the count. Staff record
-- them on /staff/stock instead. Nothing here touches bills, orders, sale_stock_shadow, the
-- POS or anything a customer sees; the menu itself (is_available, price) is not read for
-- anything but its name.
--
-- Functions (signed-in back-office staff only, through assert_stock_writer; the PIN-only POS
-- and customers are refused):
--   menu_usage_lines(p_menu_item_id, p_quantity)        internal: the recipe exploded by
--       stock_requirements_for_sale (no options, dine-in), summed per stock item, > 0 only.
--   menu_usage_preview(p_menu_item_id, p_quantity)      read only: what a record would deduct.
--   record_menu_usage(p_menu_item_id, p_quantity, p_reason, p_performed_by, p_note)
--       one post_stock_movement per stock item (delta, negative), reason waste | staff_meal,
--       ref_type 'menu_usage', one ref_id per call: '<menu_item_id>:<uuid>:<quantity>'.
--   menu_usage_today(p_menu_item_id)                    read only: the current shop day's
--       entries (05:00 Bangkok cut), one per ref_id, newest first.
--
-- Quantity of an entry: the third part of its ref_id (written only by record_menu_usage, never
-- edited by people), so "today" does not parse the free-text note and does not depend on the
-- recipe or the menu name staying the same.
--
-- The daily reconciliation already counts ledger reasons waste / staff_meal in its waste
-- column (ref_type is only excluded for 'sale_post'), so no reconciliation change is needed.
--
-- Creates functions only, locks no table. Safe to re-run.
-- Apply this file alone:
--   npx supabase db query --remote -f supabase/migrations/20261129120000_record_menu_usage.sql

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. What one record takes off stock (internal)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.menu_usage_lines(p_menu_item_id bigint, p_quantity numeric)
RETURNS TABLE(stock_item_id uuid, quantity numeric)
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $function$
    SELECT r.stock_item_id, round(SUM(r.stock_qty), 4) AS quantity
    FROM public.stock_requirements_for_sale(p_menu_item_id, p_quantity, '[]'::jsonb, false) r
    WHERE r.stock_item_id IS NOT NULL
    GROUP BY r.stock_item_id
    -- Zero (and a recipe that nets below zero) is never posted: this path only takes stock off.
    HAVING round(SUM(r.stock_qty), 4) > 0
    ORDER BY r.stock_item_id;
$function$;

REVOKE ALL ON FUNCTION public.menu_usage_lines(bigint, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.menu_usage_lines(bigint, numeric) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Preview (read only)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.menu_usage_preview(p_menu_item_id bigint, p_quantity numeric DEFAULT 1)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_qty  numeric := round(p_quantity, 2);
    v_name text;
    v_lines jsonb;
BEGIN
    PERFORM public.assert_stock_writer();
    IF v_qty IS NULL OR v_qty <= 0 OR v_qty > 100 THEN
        RETURN jsonb_build_object('success', false, 'code', 'bad_quantity');
    END IF;
    SELECT m.name INTO v_name FROM public.menu_items m WHERE m.id = p_menu_item_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'code', 'menu_not_found');
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'stock_item_id', si.id, 'name', si.name, 'quantity', l.quantity,
               'item_type', si.item_type, 'unit', si.unit, 'pack_unit', si.pack_unit,
               'pack_size', si.pack_size, 'usage_unit', si.usage_unit,
               'conversion_factor', si.conversion_factor) ORDER BY si.name, si.id), '[]'::jsonb)
      INTO v_lines
    FROM public.menu_usage_lines(p_menu_item_id, v_qty) l
    JOIN public.stock_items si ON si.id = l.stock_item_id;

    IF jsonb_array_length(v_lines) = 0 THEN
        RETURN jsonb_build_object('success', false, 'code', 'no_recipe',
                                  'menu_item_id', p_menu_item_id, 'menu_name', v_name);
    END IF;
    RETURN jsonb_build_object('success', true, 'menu_item_id', p_menu_item_id, 'menu_name', v_name,
                              'quantity', v_qty, 'lines', v_lines);
END;
$function$;

REVOKE ALL ON FUNCTION public.menu_usage_preview(bigint, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.menu_usage_preview(bigint, numeric) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Record
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.record_menu_usage(
    p_menu_item_id bigint,
    p_quantity numeric,
    p_reason text DEFAULT 'waste',
    p_performed_by text DEFAULT 'Staff',
    p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_qty    numeric := round(p_quantity, 2);
    v_reason text := COALESCE(NULLIF(trim(p_reason), ''), 'waste');
    v_by     text := COALESCE(NULLIF(trim(p_performed_by), ''), 'Staff');
    v_extra  text := NULLIF(left(trim(COALESCE(p_note, '')), 200), '');
    v_name   text;
    v_ref    text;
    v_note   text;
    v_lines  jsonb := '[]'::jsonb;
    r        record;
BEGIN
    PERFORM public.assert_stock_writer();

    IF v_reason NOT IN ('waste', 'staff_meal') THEN
        RETURN jsonb_build_object('success', false, 'code', 'bad_reason');
    END IF;
    IF v_qty IS NULL OR v_qty <= 0 OR v_qty > 100 THEN
        RETURN jsonb_build_object('success', false, 'code', 'bad_quantity');
    END IF;
    SELECT m.name INTO v_name FROM public.menu_items m WHERE m.id = p_menu_item_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'code', 'menu_not_found');
    END IF;

    v_ref  := p_menu_item_id::text || ':' || gen_random_uuid()::text || ':' || trim_scale(v_qty)::text;
    v_note := v_name || ' ×' || trim_scale(v_qty)::text || COALESCE(' · ' || v_extra, '');

    -- Stable order (by stock item id) so two records at once lock items in the same order.
    FOR r IN
        SELECT l.stock_item_id, l.quantity, si.name
        FROM public.menu_usage_lines(p_menu_item_id, v_qty) l
        JOIN public.stock_items si ON si.id = l.stock_item_id
        ORDER BY l.stock_item_id
    LOOP
        PERFORM public.post_stock_movement(r.stock_item_id, 'delta', -r.quantity, v_reason, v_by,
                                           v_note, 'menu_usage', v_ref);
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
            'stock_item_id', r.stock_item_id, 'name', r.name, 'quantity', r.quantity));
    END LOOP;

    -- Nothing was written: the menu has no recipe that reaches a stock item.
    IF jsonb_array_length(v_lines) = 0 THEN
        RETURN jsonb_build_object('success', false, 'code', 'no_recipe');
    END IF;

    RETURN jsonb_build_object('success', true, 'menu_item_id', p_menu_item_id, 'menu_name', v_name,
                              'quantity', v_qty, 'reason', v_reason, 'ref_id', v_ref, 'lines', v_lines);
END;
$function$;

REVOKE ALL ON FUNCTION public.record_menu_usage(bigint, numeric, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_menu_usage(bigint, numeric, text, text, text) TO authenticated, service_role;

COMMENT ON FUNCTION public.record_menu_usage(bigint, numeric, text, text, text) IS
  'Deduct a menu''s recipe from stock without a bill (test shot, tasting, staff drink). Reason waste | staff_meal; ref_type menu_usage, ref_id <menu_item_id>:<uuid>:<quantity>. Never touches orders or sale_stock_shadow.';

-- ---------------------------------------------------------------------------
-- 4. Today's entries (read only)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.menu_usage_today(p_menu_item_id bigint DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_day   date := public.stock_shop_day(now());
    v_start timestamptz := public.stock_shop_day_start(public.stock_shop_day(now()));
    v_end   timestamptz := public.stock_shop_day_start(public.stock_shop_day(now()) + 1);
    v_entries jsonb;
BEGIN
    PERFORM public.assert_stock_writer();

    WITH tx AS (
        SELECT t.ref_id, t.reason, t.performed_by, t.created_at
        FROM public.stock_transactions t
        WHERE t.ref_type = 'menu_usage'
          AND t.created_at >= v_start AND t.created_at < v_end
          AND t.ref_id ~ '^[0-9]+:[0-9a-f-]{36}:[0-9]+(\.[0-9]+)?$'
    ),
    entries AS (
        SELECT r.ref_id,
               split_part(r.ref_id, ':', 1)::bigint AS menu_item_id,
               split_part(r.ref_id, ':', 3)::numeric AS quantity,
               min(r.reason) AS reason,
               min(r.performed_by) AS performed_by,
               min(r.created_at) AS created_at,
               count(*) AS line_count
        FROM tx r
        GROUP BY r.ref_id
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'ref_id', e.ref_id, 'menu_item_id', e.menu_item_id, 'menu_name', m.name,
               'quantity', e.quantity, 'reason', e.reason, 'performed_by', e.performed_by,
               'created_at', e.created_at, 'line_count', e.line_count)
             ORDER BY e.created_at DESC, e.ref_id), '[]'::jsonb)
      INTO v_entries
    FROM entries e
    LEFT JOIN public.menu_items m ON m.id = e.menu_item_id
    WHERE p_menu_item_id IS NULL OR e.menu_item_id = p_menu_item_id;

    RETURN jsonb_build_object('shop_day', v_day, 'entries', v_entries);
END;
$function$;

REVOKE ALL ON FUNCTION public.menu_usage_today(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.menu_usage_today(bigint) TO authenticated, service_role;

COMMIT;
