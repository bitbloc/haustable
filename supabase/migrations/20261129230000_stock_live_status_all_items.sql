-- Live stock deduction: the back office "ตัดจริง" list shows every stocked item.
-- Builds on 20261128150000_stock_live_deduction.sql; apply that file first.
--
-- What: stock_live_deduction_status() returned only raw / stocked-prep items that were live or
--   had a sale in the last 30 days, so items in no menu recipe, items used only inside a base
--   recipe and items unsold for 30 days were missing from the list. It now returns every raw /
--   stocked-prep item, and three new columns at the end say how sales reach it:
--     sold_by_menu    a menu recipe or option uses it (directly, or through a recipe / passthrough
--                     prep), so a sale can deduct it
--     in_base_recipe  an ingredient of a stocked prep: deducted when that base is produced ("ผลิต")
--     last_sold_at    latest non-voided shadow usage (NULL = never)
--   Every other column, the guard, ordering and grants are as before.
--
-- Why: the owner checks which items are live and which are not; hidden items looked like
-- items that had been forgotten.
--
-- Compatibility: the return type changes, so the function is dropped and created again in one
-- transaction. The back office reads the new columns when present and works without them.
-- Read only: no table is written or locked beyond the function catalog. Safe to re-run.
-- Apply this file alone:
--   npx supabase db query --remote -f supabase/migrations/20261129230000_stock_live_status_all_items.sql

BEGIN;

SET LOCAL lock_timeout = '3s';

DROP FUNCTION IF EXISTS public.stock_live_deduction_status();

CREATE OR REPLACE FUNCTION public.stock_live_deduction_status()
RETURNS TABLE(
    stock_item_id uuid,
    name text,
    category text,
    unit text,
    item_type text,
    track_mode text,
    current_quantity numeric,
    unit_cost numeric,
    deduct_live_since timestamptz,
    last_count_at timestamptz,
    pending_qty numeric,
    projected_qty numeric,
    usage_14d numeric,
    prev_count_at timestamptz,
    latest_count_at timestamptz,
    actual_between_counts numeric,
    shadow_between_counts numeric,
    live_posting boolean,
    sold_by_menu boolean,
    in_base_recipe boolean,
    last_sold_at timestamptz)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_live BOOLEAN;
BEGIN
    PERFORM public.assert_stock_writer();
    v_live := COALESCE((SELECT s.live_posting FROM public.stock_deduction_settings s WHERE s.id), false);

    RETURN QUERY
    WITH RECURSIVE
    -- [all items] Stock items a sale reaches: menu recipes and option ingredients, followed down
    -- through recipes and passthrough preps as stock_recipe_requirements() does.
    reach(id) AS (
        SELECT ri.ingredient_id FROM public.recipe_ingredients ri
        WHERE ri.parent_menu_item_id IS NOT NULL AND ri.ingredient_id IS NOT NULL
        UNION
        SELECT o.stock_item_id FROM public.option_choice_ingredients o
        WHERE o.stock_item_id IS NOT NULL
        UNION
        SELECT ri.ingredient_id
        FROM reach r
        JOIN public.stock_items p ON p.id = r.id
        JOIN public.recipe_ingredients ri ON ri.parent_stock_item_id = p.id
        WHERE ri.ingredient_id IS NOT NULL
          AND NOT (p.item_type = 'raw' OR (p.item_type = 'prep' AND p.prep_mode = 'stocked'))
    ),
    -- [all items] Every raw / stocked-prep item, not only those live or sold in 30 days, so the
    -- back office sees what is not selected and why sales cannot move it.
    items AS (
        SELECT si.*
        FROM public.stock_items si
        WHERE (si.item_type = 'raw' OR (si.item_type = 'prep' AND si.prep_mode = 'stocked'))
    ),
    -- Kept apart from items: items must stay castable to stock_items for stock_count_unit_cost().
    used AS (
        SELECT i.id,
               (i.id IN (SELECT r.id FROM reach r)) AS sold_by_menu,
               EXISTS (SELECT 1 FROM public.recipe_ingredients ri
                       JOIN public.stock_items p ON p.id = ri.parent_stock_item_id
                       WHERE ri.ingredient_id = i.id
                         AND p.item_type = 'prep' AND p.prep_mode = 'stocked') AS in_base_recipe,
               (SELECT MAX(s.sold_at) FROM public.sale_stock_shadow s
                 WHERE s.stock_item_id = i.id AND s.voided_at IS NULL) AS last_sold_at
        FROM items i
    ),
    anc AS (
        SELECT i.id,
               (SELECT MAX(t.created_at) FROM public.stock_transactions t
                 WHERE t.stock_item_id = i.id
                   AND (t.reason IN ('count_adjust', 'opening') OR t.transaction_type = 'set')) AS anchor_at
        FROM items i
    ),
    -- What the poster would post now (or would post if the item went live now).
    pend AS (
        SELECT i.id,
               COALESCE((SELECT SUM(s.quantity) FROM public.sale_stock_shadow s
                          WHERE s.stock_item_id = i.id
                            AND s.voided_at IS NULL AND s.ledger_state IS NULL
                            AND (a.anchor_at IS NOT NULL OR i.deduct_live_since IS NOT NULL)
                            AND (a.anchor_at IS NULL OR s.sold_at > a.anchor_at)
                            AND (i.deduct_live_since IS NULL OR s.sold_at >= i.deduct_live_since)), 0)
             - COALESCE((SELECT SUM(s.quantity) FROM public.sale_stock_shadow s
                          WHERE s.stock_item_id = i.id
                            AND s.ledger_state = 'posted' AND s.voided_at IS NOT NULL
                            AND (a.anchor_at IS NULL OR s.posted_at > a.anchor_at)), 0) AS qty
        FROM items i JOIN anc a ON a.id = i.id
    ),
    cnt AS (
        SELECT l.stock_item_id, l.counted_qty, s.created_at
        FROM public.stock_count_lines l
        JOIN public.stock_count_sessions s ON s.id = l.session_id
        WHERE l.stock_item_id IN (SELECT id FROM items)
    ),
    c2 AS (
        SELECT DISTINCT ON (c.stock_item_id) c.stock_item_id, c.counted_qty, c.created_at
        FROM cnt c
        ORDER BY c.stock_item_id, c.created_at DESC
    ),
    c1 AS (
        SELECT DISTINCT ON (c.stock_item_id) c.stock_item_id, c.counted_qty, c.created_at
        FROM cnt c JOIN c2 ON c2.stock_item_id = c.stock_item_id
        WHERE c.created_at <= c2.created_at - interval '1 day'
        ORDER BY c.stock_item_id, c.created_at DESC
    ),
    acc AS (
        SELECT c2.stock_item_id AS id,
               c1.created_at AS prev_at,
               c2.created_at AS latest_at,
               c1.counted_qty
                 + COALESCE((SELECT SUM(t.quantity_change) FROM public.stock_transactions t
                              WHERE t.stock_item_id = c2.stock_item_id
                                AND t.created_at > c1.created_at AND t.created_at <= c2.created_at
                                AND t.reason IS DISTINCT FROM 'count_adjust'
                                AND t.ref_type IS DISTINCT FROM 'sale_post'), 0)
                 - c2.counted_qty AS actual_qty,
               COALESCE((SELECT SUM(s.quantity) FROM public.sale_stock_shadow s
                          WHERE s.stock_item_id = c2.stock_item_id AND s.voided_at IS NULL
                            AND s.sold_at > c1.created_at AND s.sold_at <= c2.created_at), 0) AS shadow_qty
        FROM c2 JOIN c1 ON c1.stock_item_id = c2.stock_item_id
    )
    SELECT i.id, i.name, i.category, i.unit, i.item_type, i.track_mode,
           round(COALESCE(i.current_quantity, 0)::numeric, 4),
           round(public.stock_count_unit_cost(i::public.stock_items), 4),
           i.deduct_live_since,
           a.anchor_at,
           round(p.qty, 4),
           round(COALESCE(i.current_quantity, 0)::numeric - p.qty, 4),
           round(COALESCE((SELECT SUM(s.quantity) FROM public.sale_stock_shadow s
                            WHERE s.stock_item_id = i.id AND s.voided_at IS NULL
                              AND s.sold_at > now() - interval '14 days'), 0), 4),
           ac.prev_at,
           ac.latest_at,
           round(ac.actual_qty, 4),
           round(ac.shadow_qty, 4),
           v_live,
           u.sold_by_menu,
           u.in_base_recipe,
           u.last_sold_at
    FROM items i
    JOIN anc a ON a.id = i.id
    JOIN pend p ON p.id = i.id
    JOIN used u ON u.id = i.id
    LEFT JOIN acc ac ON ac.id = i.id
    ORDER BY i.category, i.name;
END;
$function$;

REVOKE ALL ON FUNCTION public.stock_live_deduction_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stock_live_deduction_status() TO authenticated, service_role;

COMMENT ON FUNCTION public.stock_live_deduction_status() IS
  'Back office: every raw / stocked-prep item, with pending usage (what going live posts now), usage in 14 days, actual vs shadow usage between the latest two counts at least a day apart, and how sales reach it (sold_by_menu, in_base_recipe, last_sold_at).';

COMMIT;

NOTIFY pgrst, 'reload schema';
