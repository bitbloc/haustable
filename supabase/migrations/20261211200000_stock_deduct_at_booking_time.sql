-- Stock: an order placed ahead of time deducts stock at its booking time, not when it is keyed in
--
-- What happened (2026-12-11): a pickup order keyed in at 19:48 for 2026-12-14 10:30 had its whole
-- recipe usage taken out of stock two minutes later. The shadow row's sold_at was the order
-- line's created_at, and the poster settles every open row sold at or after the item went live,
-- so an order for another day looked like a sale of today. Balances showed short (three items
-- went below zero) three days before anything would be cooked.
--
-- Rule now: usage is due at the later of
--     the order line's created_at, and
--     the bill's bookings.booking_time (pickup time / reservation time).
-- Walk-in, QR, LINE MAN and POS pickup bills have booking_time at or before their lines, so
-- nothing changes for them (checked on 30 days of bills: a later booking_time is rare and
-- belongs to orders taken ahead).
--
--   1. record_sale_stock_shadow writes sold_at by that rule. Every writer goes through it
--      (order trigger, bill status trigger, rebuild_sale_stock_shadow,
--      recompute_sale_stock_shadow), so they all agree. Waste rows are not touched: what was
--      made and thrown away was used when it was thrown away.
--   2. post_sale_stock_usage leaves rows with sold_at in the future alone. They post on the
--      first run after their time (cron, every 5 minutes) and a stock count before then does
--      not absorb them, because they are sold after it.
--   3. A trigger on bookings.booking_time moves the usage when a booking is rescheduled:
--      usage not settled yet just changes its sold_at; usage already settled on a bill moved
--      into the future is recomputed (the old rows are voided, the poster returns them to
--      stock, the new rows wait for the new time). It never blocks the booking update: an
--      error is logged to stock_deduction_errors.
--   4. stock_live_summary ("ค้าง" in Telegram) and stock_live_deduction_status (pending_qty,
--      usage_14d, last_sold_at in the back office) ignore rows that are not due yet, so a
--      booking for next week is not reported as a poster that has stopped.
--   5. One-off: recompute the lines of every open bill whose booking_time is still ahead.
--      On 2026-12-11 that is the one order above; its early deduction was already returned to
--      stock by hand (rows voided, poster run), so this step only writes its usage again, due
--      2026-12-14 10:30.
--
-- Daily shadow reports (stock_daily_reconciliation, stock_shadow_carryover, the AI review
-- contexts) read sold_at windows, so the usage now shows on the day of the booking.
--
-- Not covered: a bill closed before its booking_time without the time being changed still
-- deducts at booking_time.
--
-- Locks: CREATE TRIGGER takes a short SHARE ROW EXCLUSIVE lock on bookings (waits for bills
-- being written, then blocks new writes for the instant it takes); lock_timeout 3s makes the
-- file fail instead of holding the POS. Safe to re-run.
-- Apply this file alone:
--   npx supabase db query --remote -f supabase/migrations/20261211200000_stock_deduct_at_booking_time.sql

BEGIN;

SET LOCAL lock_timeout = '3s';

-- ---------------------------------------------------------------------------
-- 1. Shadow usage is due at the later of the line's time and the bill's booking time
--    (record_sale_stock_shadow of 20261124101000; changes marked [booking time])
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.record_sale_stock_shadow(
    p_order_item_id bigint,
    p_booking_id uuid,
    p_menu_item_id bigint,
    p_quantity numeric,
    p_options jsonb,
    p_sold_at timestamp with time zone,
    p_is_deleted boolean DEFAULT false,
    p_item_channel text DEFAULT NULL::text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_is_takeaway BOOLEAN;
    v_bill_status TEXT;
    v_booking_time TIMESTAMPTZ;   -- [booking time]
BEGIN
    -- Recomputing a sale line must not touch the waste recorded for it.
    UPDATE public.sale_stock_shadow
    SET voided_at = now()
    WHERE order_item_id = p_order_item_id AND voided_at IS NULL
      AND source IN ('recipe', 'option');

    IF p_is_deleted OR p_menu_item_id IS NULL THEN
        RETURN;
    END IF;

    -- A voided or cancelled bill sold nothing.
    IF p_booking_id IS NOT NULL THEN
        SELECT lower(COALESCE(b.status, '')), b.booking_time
        INTO v_bill_status, v_booking_time
        FROM public.bookings b WHERE b.id = p_booking_id;
        IF v_bill_status IN ('void', 'cancelled') THEN
            RETURN;
        END IF;
    END IF;

    v_is_takeaway := public.is_takeaway_sale(p_booking_id, p_item_channel);

    -- [booking time] An order for later is used when it is due, not when it is keyed in.
    -- GREATEST skips a NULL booking_time.
    INSERT INTO public.sale_stock_shadow
        (order_item_id, booking_id, menu_item_id, stock_item_id, source, quantity, order_quantity, sold_at)
    SELECT p_order_item_id, p_booking_id, p_menu_item_id, r.stock_item_id, r.source,
           round(SUM(r.stock_qty), 4), p_quantity,
           GREATEST(COALESCE(p_sold_at, now()), v_booking_time)
    FROM public.stock_requirements_for_sale(p_menu_item_id, COALESCE(p_quantity, 1), p_options, v_is_takeaway) r
    GROUP BY r.stock_item_id, r.source
    HAVING round(SUM(r.stock_qty), 4) <> 0;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_sale_stock_shadow(bigint, uuid, bigint, numeric, jsonb, timestamptz, boolean, text)
    FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. The poster: usage that is not due yet waits
--    (post_sale_stock_usage of 20261128150000, two lines added, marked [booking time])
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.post_sale_stock_usage(
    p_item_ids uuid[] DEFAULT NULL,
    p_wait boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
-- Backstop only: the poster never waits on a shadow row (SKIP LOCKED), and in cron mode
-- never on a stock item either. This bounds the one wait it can have (p_wait = true: another
-- writer such as a receipt or a count holding the item).
SET lock_timeout TO '2s'
AS $function$
DECLARE
    c_max_items CONSTANT INT := 150;   -- keeps one run a short transaction
    v_enabled BOOLEAN;
    v_run UUID := gen_random_uuid();
    v_id UUID;
    v_since TIMESTAMPTZ;
    v_anchor TIMESTAMPTZ;
    v_batch UUID;
    v_post_sale NUMERIC;
    v_post_waste NUMERIC;
    v_rev_sale NUMERIC;
    v_rev_waste NUMERIC;
    v_n_post INT;
    v_n_absorb INT;
    v_n_rev INT;
    v_n_rev_silent INT;
    v_net NUMERIC;
    v_items INT := 0;
    v_skipped INT := 0;
    v_errors INT := 0;
    v_rows_posted INT := 0;
    v_rows_absorbed INT := 0;
    v_rows_reversed INT := 0;
    v_rows_reversed_silent INT := 0;
    v_ledger_rows INT := 0;
    v_candidates INT := 0;
BEGIN
    SELECT s.live_posting INTO v_enabled FROM public.stock_deduction_settings s WHERE s.id;
    IF NOT COALESCE(v_enabled, false) THEN
        RETURN jsonb_build_object('success', true, 'enabled', false);
    END IF;

    FOR v_id IN
        SELECT si.id
        FROM public.stock_items si
        WHERE (p_item_ids IS NULL OR si.id = ANY (p_item_ids))
          AND (
              (si.deduct_live_since IS NOT NULL AND EXISTS (
                  SELECT 1 FROM public.sale_stock_shadow s
                  WHERE s.stock_item_id = si.id
                    AND s.voided_at IS NULL AND s.ledger_state IS NULL
                    AND s.sold_at >= si.deduct_live_since
                    AND s.sold_at <= now()))   -- [booking time] not due yet: it waits
              OR EXISTS (
                  SELECT 1 FROM public.sale_stock_shadow s
                  WHERE s.stock_item_id = si.id
                    AND s.ledger_state = 'posted' AND s.voided_at IS NOT NULL)
          )
        ORDER BY si.id            -- stable lock order
        LIMIT c_max_items + 1
    LOOP
        v_candidates := v_candidates + 1;
        EXIT WHEN v_candidates > c_max_items;

        BEGIN
            -- The stock item: skip it this run if another writer holds it (cron), or wait
            -- (count). NO KEY UPDATE, not UPDATE: it does not conflict with the FOR KEY SHARE a
            -- POS insert into sale_stock_shadow takes on this row, so sales are never held up
            -- by it; it still conflicts with other writers' NO KEY UPDATE / UPDATE.
            IF COALESCE(p_wait, false) THEN
                SELECT si.deduct_live_since INTO v_since
                FROM public.stock_items si WHERE si.id = v_id
                FOR NO KEY UPDATE;
            ELSE
                SELECT si.deduct_live_since INTO v_since
                FROM public.stock_items si WHERE si.id = v_id
                FOR NO KEY UPDATE SKIP LOCKED;
            END IF;
            IF NOT FOUND THEN
                v_skipped := v_skipped + 1;
                CONTINUE;
            END IF;

            SELECT MAX(t.created_at) INTO v_anchor
            FROM public.stock_transactions t
            WHERE t.stock_item_id = v_id
              AND (t.reason IN ('count_adjust', 'opening') OR t.transaction_type = 'set');

            v_batch := gen_random_uuid();   -- one per item and run: ledger ref_id

            -- Shadow rows: SKIP LOCKED always. The order trigger locks rows of one order line
            -- across several items, the poster rows of one item across several lines: waiting
            -- here could deadlock with a POS order. A skipped row is settled on a later run.
            -- The other direction is not free: a POS void of a line whose rows are locked here
            -- waits until this run commits (see "Waiting" in the header).
            WITH locked AS (
                SELECT s.id, s.source, s.quantity, s.sold_at, s.voided_at, s.posted_at
                FROM public.sale_stock_shadow s
                WHERE s.stock_item_id = v_id
                  AND (
                      (v_since IS NOT NULL
                       AND s.voided_at IS NULL AND s.ledger_state IS NULL
                       AND s.sold_at >= v_since
                       AND s.sold_at <= now())   -- [booking time]
                      OR (s.ledger_state = 'posted' AND s.voided_at IS NOT NULL)
                  )
                FOR UPDATE SKIP LOCKED
            ),
            cls AS (
                SELECT l.id,
                       CASE
                           WHEN l.voided_at IS NULL THEN
                               CASE WHEN v_anchor IS NULL OR l.sold_at > v_anchor THEN 'post' ELSE 'absorb' END
                           ELSE
                               CASE WHEN v_anchor IS NULL OR l.posted_at > v_anchor THEN 'reverse' ELSE 'reverse_silent' END
                       END AS act
                FROM locked l
            ),
            upd AS (
                UPDATE public.sale_stock_shadow s
                SET ledger_state = CASE c.act WHEN 'post' THEN 'posted'
                                              WHEN 'absorb' THEN 'absorbed'
                                              ELSE 'reversed' END,
                    posted_at = CASE WHEN c.act = 'post' THEN now() ELSE s.posted_at END,
                    post_batch = CASE WHEN c.act = 'post' THEN v_batch ELSE s.post_batch END,
                    reversed_at = CASE WHEN c.act IN ('reverse', 'reverse_silent') THEN now() ELSE s.reversed_at END,
                    reverse_batch = CASE WHEN c.act = 'reverse' THEN v_batch ELSE s.reverse_batch END
                FROM cls c
                WHERE s.id = c.id
                RETURNING c.act, s.source, s.quantity
            )
            SELECT COALESCE(SUM(u.quantity) FILTER (WHERE u.act = 'post' AND u.source <> 'waste'), 0),
                   COALESCE(SUM(u.quantity) FILTER (WHERE u.act = 'post' AND u.source = 'waste'), 0),
                   COALESCE(SUM(u.quantity) FILTER (WHERE u.act = 'reverse' AND u.source <> 'waste'), 0),
                   COALESCE(SUM(u.quantity) FILTER (WHERE u.act = 'reverse' AND u.source = 'waste'), 0),
                   COUNT(*) FILTER (WHERE u.act = 'post'),
                   COUNT(*) FILTER (WHERE u.act = 'absorb'),
                   COUNT(*) FILTER (WHERE u.act = 'reverse'),
                   COUNT(*) FILTER (WHERE u.act = 'reverse_silent')
            INTO v_post_sale, v_post_waste, v_rev_sale, v_rev_waste,
                 v_n_post, v_n_absorb, v_n_rev, v_n_rev_silent
            FROM upd u;

            -- One ledger row per item and run for sales, one for waste; a zero net posts
            -- nothing (the order trigger's void + identical re-insert never reaches the ledger).
            v_net := round(v_post_sale - v_rev_sale, 4);
            IF v_net <> 0 THEN
                PERFORM public.post_stock_movement(
                    v_id, 'delta', -v_net,
                    CASE WHEN v_net > 0 THEN 'sale' ELSE 'sale_void' END,
                    'System',
                    CASE WHEN v_net > 0 THEN 'ตัดสต๊อกตามยอดขาย' ELSE 'คืนสต๊อกจากรายการขายที่ยกเลิก' END,
                    'sale_post', v_batch::text);
                v_ledger_rows := v_ledger_rows + 1;
            END IF;

            v_net := round(v_post_waste - v_rev_waste, 4);
            IF v_net <> 0 THEN
                PERFORM public.post_stock_movement(
                    v_id, 'delta', -v_net, 'waste', 'System',
                    CASE WHEN v_net > 0 THEN 'ทำแล้วทิ้ง (จากบิล)' ELSE 'ยกเลิกรายการทำแล้วทิ้ง' END,
                    'sale_post', v_batch::text);
                v_ledger_rows := v_ledger_rows + 1;
            END IF;

            v_items := v_items + 1;
            v_rows_posted := v_rows_posted + v_n_post;
            v_rows_absorbed := v_rows_absorbed + v_n_absorb;
            v_rows_reversed := v_rows_reversed + v_n_rev;
            v_rows_reversed_silent := v_rows_reversed_silent + v_n_rev_silent;
        EXCEPTION WHEN OTHERS THEN
            -- This item's work is rolled back; the others still post.
            v_errors := v_errors + 1;
            INSERT INTO public.stock_deduction_errors (order_item_id, message)
            VALUES (NULL, left('sale post ' || v_id::text || ': ' || SQLERRM, 500));
        END;
    END LOOP;

    RETURN jsonb_build_object(
        'success', true,
        'enabled', true,
        'run_id', v_run,
        'items', v_items,
        'skipped', v_skipped,
        'errors', v_errors,
        'rows_posted', v_rows_posted,
        'rows_absorbed', v_rows_absorbed,
        'rows_reversed', v_rows_reversed,
        'rows_reversed_silent', v_rows_reversed_silent,
        'ledger_rows', v_ledger_rows,
        'more', v_candidates > c_max_items);
END;
$function$;

-- ---------------------------------------------------------------------------
-- 3. A booking is rescheduled: its usage moves with it
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.trg_fn_booking_time_stock_shadow()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_mode TEXT;
    v_row JSONB;
BEGIN
    SELECT mode INTO v_mode FROM public.stock_deduction_settings WHERE id;
    IF COALESCE(v_mode, 'off') = 'off' THEN
        RETURN NULL;
    END IF;

    -- A void / cancelled bill has no open usage to move.
    IF lower(COALESCE(NEW.status, '')) IN ('void', 'cancelled') THEN
        RETURN NULL;
    END IF;

    BEGIN
        IF NEW.booking_time > now() AND EXISTS (
            SELECT 1 FROM public.sale_stock_shadow s
            WHERE s.booking_id = NEW.id AND s.voided_at IS NULL
              AND s.source IN ('recipe', 'option')
              AND s.ledger_state IN ('posted', 'absorbed'))
        THEN
            -- Moved into the future after its usage was settled: write the lines again. The
            -- old rows are voided (the poster returns posted ones to stock), the new rows
            -- wait for the new time.
            FOR v_row IN SELECT to_jsonb(oi) FROM public.order_items oi WHERE oi.booking_id = NEW.id
            LOOP
                PERFORM public.record_sale_stock_shadow(
                    (v_row->>'id')::bigint,
                    NEW.id,
                    CASE WHEN COALESCE((v_row->>'is_custom')::boolean, false) THEN NULL
                         ELSE NULLIF(v_row->>'menu_item_id', '')::bigint END,
                    COALESCE(NULLIF(v_row->>'quantity', '')::numeric, 1),
                    v_row->'selected_options',
                    NULLIF(v_row->>'created_at', '')::timestamptz,
                    COALESCE(v_row->>'status', '') IN ('void', 'cancelled'),
                    NULLIF(v_row->>'channel', ''));
            END LOOP;
        ELSE
            -- Usage not settled yet only changes when it is due. Settled rows stay as they are.
            UPDATE public.sale_stock_shadow s
            SET sold_at = GREATEST(oi.created_at, NEW.booking_time)
            FROM public.order_items oi
            WHERE s.booking_id = NEW.id
              AND oi.id = s.order_item_id
              AND s.voided_at IS NULL AND s.ledger_state IS NULL
              AND s.source IN ('recipe', 'option')
              AND s.sold_at IS DISTINCT FROM GREATEST(oi.created_at, NEW.booking_time);
        END IF;
    EXCEPTION WHEN OTHERS THEN
        -- Rescheduling a booking must never fail because of stock bookkeeping.
        INSERT INTO public.stock_deduction_errors (order_item_id, message)
        VALUES (NULL, 'bill ' || NEW.id::text || ' booking time change: ' || left(SQLERRM, 400));
    END;
    RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.trg_fn_booking_time_stock_shadow() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_booking_time_stock_shadow ON public.bookings;
CREATE TRIGGER trg_booking_time_stock_shadow
    AFTER UPDATE OF booking_time ON public.bookings
    FOR EACH ROW
    WHEN (OLD.booking_time IS DISTINCT FROM NEW.booking_time)
    EXECUTE FUNCTION public.trg_fn_booking_time_stock_shadow();

-- ---------------------------------------------------------------------------
-- 4. Read models: usage of a later booking is neither "waiting" nor "sold" yet
--    (stock_live_summary of 20261128230000 and stock_live_deduction_status of
--    20261129230000, lines added and marked [booking time]; return types unchanged)
-- ---------------------------------------------------------------------------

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
     AND s.sold_at <= now()   -- [booking time] usage of a later booking is not waiting yet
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
                 WHERE s.stock_item_id = i.id AND s.voided_at IS NULL
                   AND s.sold_at <= now()) AS last_sold_at   -- [booking time]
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
                            AND (i.deduct_live_since IS NULL OR s.sold_at >= i.deduct_live_since)
                            AND s.sold_at <= now()), 0)   -- [booking time]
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
                              AND s.sold_at > now() - interval '14 days'
                              AND s.sold_at <= now()), 0), 4),   -- [booking time]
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

-- ---------------------------------------------------------------------------
-- 5. One-off: open bills whose booking time is still ahead get their usage written again,
--    due at the booking time. Usage already posted for them is voided here and returned to
--    stock by the next poster run.
-- ---------------------------------------------------------------------------

DO $repair$
DECLARE
    v_mode TEXT;
    v_row JSONB;
    v_lines INT := 0;
BEGIN
    SELECT mode INTO v_mode FROM public.stock_deduction_settings WHERE id;
    IF COALESCE(v_mode, 'off') = 'off' THEN
        RETURN;
    END IF;

    FOR v_row IN
        SELECT to_jsonb(oi)
        FROM public.order_items oi
        JOIN public.bookings b ON b.id = oi.booking_id
        WHERE b.booking_time > now()
          AND lower(COALESCE(b.status, '')) NOT IN ('void', 'cancelled')
        ORDER BY oi.id
    LOOP
        PERFORM public.record_sale_stock_shadow(
            (v_row->>'id')::bigint,
            (v_row->>'booking_id')::uuid,
            CASE WHEN COALESCE((v_row->>'is_custom')::boolean, false) THEN NULL
                 ELSE NULLIF(v_row->>'menu_item_id', '')::bigint END,
            COALESCE(NULLIF(v_row->>'quantity', '')::numeric, 1),
            v_row->'selected_options',
            NULLIF(v_row->>'created_at', '')::timestamptz,
            COALESCE(v_row->>'status', '') IN ('void', 'cancelled'),
            NULLIF(v_row->>'channel', ''));
        v_lines := v_lines + 1;
    END LOOP;
    RAISE NOTICE 'stock_deduct_at_booking_time: % order line(s) of future bookings recomputed', v_lines;
END;
$repair$;

COMMIT;
