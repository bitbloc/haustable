-- Stock: what is waiting for its booking time, for the back office
-- Builds on 20261211200000_stock_deduct_at_booking_time.sql; apply that file first.
--
-- Why: since that migration an order for another day is deducted at its booking time. Until
-- then its usage is in no balance, no "รอตัด" figure and no Telegram line, so the owner could
-- not see that stock on the shelf is already spoken for.
--
--   stock_waiting_usage() RETURNS jsonb
--     as_of     now()
--     bookings  open bills with usage that is not due yet, soonest first
--               [ { booking_id, due_at, booking_type, source, status, customer, pax,
--                   lines: [ { order_item_id, menu_item_id, name, qty, waiting } ] } ]
--               lines are all lines of the bill, so the order reads whole. waiting = false:
--               the line has no recipe usage (no recipe yet), nothing is deducted for it.
--     items     that usage per stock item, in its counting unit
--               [ { stock_item_id, name, unit, category, qty, bookings, first_due_at,
--                   current_quantity, live } ]
--               live = the item is deducted for real (deduct_live_since); for an item still in
--               shadow mode the figure is recipe usage only, nothing will be posted.
--
-- "Waiting" is the rule of post_sale_stock_usage turned round: open recipe / option rows, not
-- settled, with sold_at after now. Read only; guard and grants as stock_live_deduction_status.
-- The back office hides its section when this function is missing.
--
-- Locks: none beyond the function catalog. Safe to re-run.
-- Apply this file alone:
--   npx supabase db query --remote -f supabase/migrations/20261211230000_stock_waiting_usage.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.stock_waiting_usage()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_bookings JSONB;
    v_items JSONB;
BEGIN
    PERFORM public.assert_stock_writer();

    WITH w AS (
        SELECT DISTINCT s.booking_id, s.order_item_id
        FROM public.sale_stock_shadow s
        WHERE s.voided_at IS NULL AND s.ledger_state IS NULL
          AND s.sold_at > now()
          AND s.source IN ('recipe', 'option')
          AND s.booking_id IS NOT NULL
    ),
    per AS (
        SELECT oi.booking_id,
               jsonb_agg(jsonb_build_object(
                             'order_item_id', oi.id,
                             'menu_item_id', oi.menu_item_id,
                             'name', COALESCE(m.name, NULLIF(btrim(oi.custom_name), '')),
                             'qty', COALESCE(oi.quantity, 1),
                             'waiting', EXISTS (SELECT 1 FROM w WHERE w.order_item_id = oi.id))
                         ORDER BY oi.id) AS lines
        FROM public.order_items oi
        LEFT JOIN public.menu_items m ON m.id = oi.menu_item_id
        WHERE oi.booking_id IN (SELECT w.booking_id FROM w)
        GROUP BY oi.booking_id
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
                        'booking_id', b.id,
                        'due_at', b.booking_time,
                        'booking_type', b.booking_type,
                        'source', b.source,
                        'status', b.status,
                        'customer', COALESCE(NULLIF(btrim(b.pickup_contact_name), ''), NULLIF(btrim(b.customer_name), '')),
                        'pax', b.pax,
                        'lines', p.lines)
                    ORDER BY b.booking_time, b.id), '[]'::jsonb)
    INTO v_bookings
    FROM per p
    JOIN public.bookings b ON b.id = p.booking_id;

    WITH w AS (
        SELECT s.stock_item_id,
               round(SUM(s.quantity), 4) AS qty,
               COUNT(DISTINCT s.booking_id) AS bookings,
               MIN(s.sold_at) AS first_due_at
        FROM public.sale_stock_shadow s
        WHERE s.voided_at IS NULL AND s.ledger_state IS NULL
          AND s.sold_at > now()
          AND s.source IN ('recipe', 'option')
          AND s.booking_id IS NOT NULL
        GROUP BY s.stock_item_id
        HAVING round(SUM(s.quantity), 4) <> 0
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
                        'stock_item_id', si.id,
                        'name', si.name,
                        'unit', si.unit,
                        'category', si.category,
                        'qty', w.qty,
                        'bookings', w.bookings,
                        'first_due_at', w.first_due_at,
                        'current_quantity', round(COALESCE(si.current_quantity, 0)::numeric, 4),
                        'live', si.deduct_live_since IS NOT NULL)
                    ORDER BY si.name, si.id), '[]'::jsonb)
    INTO v_items
    FROM w
    JOIN public.stock_items si ON si.id = w.stock_item_id;

    RETURN jsonb_build_object('as_of', now(), 'bookings', v_bookings, 'items', v_items);
END;
$function$;

REVOKE ALL ON FUNCTION public.stock_waiting_usage() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stock_waiting_usage() TO authenticated, service_role;

COMMENT ON FUNCTION public.stock_waiting_usage() IS
  'Back office: recipe usage of open bills that is waiting for its booking time (not deducted yet), per bill and per stock item. Read only.';

COMMIT;

NOTIFY pgrst, 'reload schema';
