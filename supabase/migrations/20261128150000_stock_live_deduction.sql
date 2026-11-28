-- Live stock deduction: an asynchronous poster that moves sale shadow usage into the real
-- ledger, per stock item, switched on item by item (roadmap Phase 2, "เปิดจริงทีละหมวด").
--
-- The POS sale path does not change. trg_order_item_stock_shadow and record_sale_stock_shadow
-- keep writing only sale_stock_shadow rows, exactly as before. A separate poster
-- (post_sale_stock_usage, pg_cron every 5 minutes, and inside every stock count) reads those
-- rows afterwards and posts their net usage to stock_transactions through post_stock_movement.
-- An order can therefore never fail because of the ledger. What it can and cannot wait for is
-- under "Waiting" below.
--
-- Applying this migration changes no behaviour: the global switch
-- (stock_deduction_settings.live_posting) is left false and no item is flagged live.
--
-- 1. Columns
--      stock_items.deduct_live_since        NULL = shadow only; set = sale usage of shadow rows
--                                           sold at or after it is posted to the ledger
--      stock_deduction_settings.live_posting global kill switch (default false)
--      sale_stock_shadow.ledger_state       NULL (unsettled) | posted | absorbed | reversed
--      sale_stock_shadow.posted_at / post_batch / reversed_at / reverse_batch
--
--    Row lifecycle: NULL -> 'posted' (its usage is in the ledger) or 'absorbed' (a count taken
--    after the sale already covers it; nothing posted). A posted row that is later voided ->
--    'reversed': stock is given back through the ledger, unless a count happened after it was
--    posted (the count already trued the balance up), in which case nothing is posted.
--    Rows voided before they were settled are never posted.
--
--    "Anchor" = the item's last physical sync: max(created_at) of its stock_transactions with
--    reason count_adjust / opening or transaction_type 'set' (the reconciliation's definition).
--    Only what happened after the anchor moves the ledger. This keeps late offline orders,
--    recomputed recipes and items going live days after their last count from deducting twice.
--
-- 2. Functions
--      post_stock_movement            production source, its stock_items lock is now
--                                     FOR NO KEY UPDATE (was FOR UPDATE); nothing else changed
--      post_sale_stock_usage(p_item_ids uuid[], p_wait boolean)  internal poster (cron, counts)
--      set_stock_live_deduction(p_item_ids uuid[], p_live boolean) owner / admin, per item switch
--      set_stock_live_posting(p_enabled boolean)                   owner / admin, global switch
--      stock_live_posting_enabled()                                read the global switch
--      stock_live_deduction_status()                               back office, read only
--      submit_stock_count             posts pending sales of each counted item first
--      stock_daily_reconciliation     poster ledger rows are not counted twice (see below)
--      stock_shadow_carryover         prior_shadow_usage = shadow usage not yet in the ledger
--      purge_system_data              deleting orders does not hand posted stock back
--
--    Reconciliation rule: a poster ledger row (ref_type 'sale_post') is the same usage as the
--    shadow rows it came from, so the expected balance counts it once. Shadow usage keeps
--    counting by time of sale (sales_usage, waste) as before; poster rows are left out of the
--    day's movements; the opening carry is "shadow since the anchor that is not yet in the
--    ledger" = shadow since anchor + poster rows since anchor. With no live item there are no
--    poster rows and every output is identical to before.
--
-- 3. pg_cron job 'stock-sale-post' every 5 minutes (skipped where pg_cron is absent).
--
-- Waiting (row locks on stock_items and sale_stock_shadow):
--    * A POS insert of shadow rows takes FOR KEY SHARE on the stock item through the foreign
--      key. The poster, post_stock_movement and set_stock_live_deduction lock stock_items rows
--      FOR NO KEY UPDATE, which does not conflict with FOR KEY SHARE (none of them changes a
--      key column), so a POS order never waits for them when it records a sale.
--    * The poster never waits for a POS transaction: shadow rows are locked SKIP LOCKED, and in
--      cron mode the stock item is too.
--    * A POS edit or void of a line already sold updates its shadow rows (voided_at). If a
--      poster run is settling those same rows at that moment, that POS statement waits until
--      the poster's transaction commits. One run is one short transaction (at most 150 items,
--      a few ledger rows each), but nothing on the POS side bounds this wait.
--    * Writers still serialise on the stock item row (FOR NO KEY UPDATE conflicts with itself
--      and with FOR UPDATE): the poster inside a stock count (p_wait) waits up to 2s for a
--      receipt, production or another count holding the item, then gives up on that item
--      (logged; the count still runs and absorbs the sale).
--    * Unchanged by this file: submit_stock_count, receive_stock and produce_prep keep their own
--      FOR UPDATE on stock_items, so a POS sale of an item being counted or received waits for
--      that transaction, as before. The poster step inside a count makes the count's
--      transaction a little longer.
--
-- Locks: ADD COLUMN with a NULL / constant default is a catalog change (no rewrite), but it
-- takes ACCESS EXCLUSIVE on stock_items, sale_stock_shadow and stock_deduction_settings until
-- COMMIT. lock_timeout 3s makes the migration fail rather than queue behind a POS transaction.
--
-- Apply this file alone (owner approval first: it briefly locks tables the POS writes):
--   npx supabase db query --remote -f supabase/migrations/20261128150000_stock_live_deduction.sql
-- Safe to re-run.

BEGIN;

SET LOCAL lock_timeout = '3s';

-- ---------------------------------------------------------------------------
-- 1. Columns and indexes
-- ---------------------------------------------------------------------------

ALTER TABLE public.stock_items
    ADD COLUMN IF NOT EXISTS deduct_live_since timestamptz;

ALTER TABLE public.stock_deduction_settings
    ADD COLUMN IF NOT EXISTS live_posting boolean NOT NULL DEFAULT false;

ALTER TABLE public.sale_stock_shadow
    ADD COLUMN IF NOT EXISTS ledger_state text,
    ADD COLUMN IF NOT EXISTS posted_at timestamptz,
    ADD COLUMN IF NOT EXISTS post_batch uuid,
    ADD COLUMN IF NOT EXISTS reversed_at timestamptz,
    ADD COLUMN IF NOT EXISTS reverse_batch uuid;

DO $do$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.sale_stock_shadow'::regclass
          AND conname = 'sale_stock_shadow_ledger_state_check'
    ) THEN
        ALTER TABLE public.sale_stock_shadow
            ADD CONSTRAINT sale_stock_shadow_ledger_state_check
            CHECK (ledger_state IS NULL OR ledger_state IN ('posted', 'absorbed', 'reversed')) NOT VALID;
        ALTER TABLE public.sale_stock_shadow
            VALIDATE CONSTRAINT sale_stock_shadow_ledger_state_check;
    END IF;
END
$do$;

-- Pending: open rows not settled yet (the poster's and the status page's scan).
CREATE INDEX IF NOT EXISTS idx_sale_stock_shadow_unsettled
    ON public.sale_stock_shadow (stock_item_id, sold_at)
    WHERE voided_at IS NULL AND ledger_state IS NULL;

-- To reverse: posted rows that were voided afterwards (small: settled within one run).
CREATE INDEX IF NOT EXISTS idx_sale_stock_shadow_to_reverse
    ON public.sale_stock_shadow (stock_item_id)
    WHERE ledger_state = 'posted' AND voided_at IS NOT NULL;

-- Trace a ledger row (ref_id) back to its shadow rows.
CREATE INDEX IF NOT EXISTS idx_sale_stock_shadow_post_batch
    ON public.sale_stock_shadow (post_batch)
    WHERE post_batch IS NOT NULL;

COMMENT ON COLUMN public.stock_items.deduct_live_since IS
  'NULL = sales are recorded in sale_stock_shadow only. Set = shadow usage sold at or after this time (and after the item''s last count) is posted to the ledger by post_sale_stock_usage.';
COMMENT ON COLUMN public.stock_deduction_settings.live_posting IS
  'Global switch for post_sale_stock_usage. false = nothing is posted or reversed, whatever the items say.';
COMMENT ON COLUMN public.sale_stock_shadow.ledger_state IS
  'NULL = not settled | posted = in the ledger (post_batch = stock_transactions.ref_id, ref_type sale_post) | absorbed = sold before a later count, nothing posted | reversed = posted, then voided; reverse_batch set when stock was given back through the ledger, NULL when a count already covered it.';

-- ---------------------------------------------------------------------------
-- 1b. post_stock_movement: lock the stock item FOR NO KEY UPDATE
--     (production source of 2026-11-28, identical to 20261124100000_stock_writer_role_guard.sql;
--     the only change is the marked lock. Grants are kept by CREATE OR REPLACE.)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.post_stock_movement(p_item_id uuid, p_mode text, p_quantity numeric, p_reason text DEFAULT NULL::text, p_performed_by text DEFAULT 'Staff'::text, p_note text DEFAULT NULL::text, p_ref_type text DEFAULT NULL::text, p_ref_id text DEFAULT NULL::text, p_shift_id text DEFAULT NULL::text, p_occurred_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_old NUMERIC;
    v_new NUMERIC;
    v_delta NUMERIC;
    v_type TEXT;
    v_reason TEXT;
    v_tx_id UUID;
BEGIN
    PERFORM public.assert_stock_writer();
    IF p_mode NOT IN ('delta', 'set') THEN
        RAISE EXCEPTION 'post_stock_movement: p_mode must be delta or set, got %', p_mode;
    END IF;
    IF p_quantity IS NULL THEN
        RAISE EXCEPTION 'post_stock_movement: p_quantity is required';
    END IF;

    -- Retry of an automatic movement that was already posted: return it unchanged.
    IF p_ref_type IS NOT NULL AND p_ref_id IS NOT NULL THEN
        SELECT id, balance_after, quantity_change INTO v_tx_id, v_new, v_delta
        FROM public.stock_transactions
        WHERE ref_type = p_ref_type AND ref_id = p_ref_id AND stock_item_id = p_item_id
          AND reason = COALESCE(p_reason, CASE WHEN p_mode = 'set' THEN 'count_adjust' ELSE 'adjust' END);
        IF FOUND THEN
            RETURN jsonb_build_object('success', true, 'duplicate', true, 'transaction_id', v_tx_id,
                                      'new_quantity', v_new, 'quantity_change', v_delta);
        END IF;
    END IF;

    SELECT COALESCE(current_quantity, 0)::numeric INTO v_old
    -- [live deduction] was FOR UPDATE, which conflicts with the FOR KEY SHARE a POS insert into
    -- sale_stock_shadow takes on this row. NO KEY UPDATE still serialises writers.
    FROM public.stock_items WHERE id = p_item_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'post_stock_movement: stock item % not found', p_item_id;
    END IF;

    IF p_mode = 'set' THEN
        v_new := round(p_quantity, 4);
        v_delta := v_new - v_old;
        v_type := 'set';
        v_reason := COALESCE(p_reason, 'count_adjust');
    ELSE
        v_delta := round(p_quantity, 4);
        v_new := v_old + v_delta;
        v_type := CASE WHEN v_delta >= 0 THEN 'in' ELSE 'out' END;
        v_reason := COALESCE(p_reason, 'adjust');
    END IF;

    IF v_reason NOT IN ('opening', 'purchase', 'sale', 'sale_void', 'waste', 'staff_meal',
                        'production_in', 'production_out', 'transfer', 'count_adjust', 'adjust') THEN
        RAISE EXCEPTION 'post_stock_movement: unknown reason %', v_reason;
    END IF;

    -- Tell the compatibility triggers this change is already being recorded here.
    PERFORM set_config('stock.ledger_writer', '1', true);

    UPDATE public.stock_items
    SET current_quantity = v_new, updated_at = now()
    WHERE id = p_item_id;

    INSERT INTO public.stock_transactions
        (stock_item_id, transaction_type, quantity_change, balance_after, reason,
         performed_by, note, ref_type, ref_id, shift_id, occurred_at)
    VALUES
        (p_item_id, v_type, v_delta, v_new, v_reason,
         COALESCE(p_performed_by, 'Staff'), p_note, p_ref_type, p_ref_id, p_shift_id, COALESCE(p_occurred_at, now()))
    RETURNING id INTO v_tx_id;

    PERFORM set_config('stock.ledger_writer', '', true);

    RETURN jsonb_build_object('success', true, 'transaction_id', v_tx_id,
                              'old_quantity', v_old, 'new_quantity', v_new, 'quantity_change', v_delta);
END;
$function$;

-- ---------------------------------------------------------------------------
-- 2. The poster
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
                    AND s.sold_at >= si.deduct_live_since))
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
                       AND s.sold_at >= v_since)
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

REVOKE ALL ON FUNCTION public.post_sale_stock_usage(uuid[], boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.post_sale_stock_usage(uuid[], boolean) TO service_role;

COMMENT ON FUNCTION public.post_sale_stock_usage(uuid[], boolean) IS
  'Internal (pg_cron stock-sale-post, submit_stock_count): post the net shadow usage of live items to the ledger (ref_type sale_post, ref_id = batch), reverse posted rows that were voided. No-op unless stock_deduction_settings.live_posting.';

-- ---------------------------------------------------------------------------
-- 3. Back-office switches
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_stock_live_deduction(p_item_ids uuid[], p_live boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_req UUID;
    v_item RECORD;
    v_anchor TIMESTAMPTZ;
    v_since TIMESTAMPTZ;
    v_status TEXT;
    v_out JSONB := '[]'::jsonb;
    v_changed INT := 0;
BEGIN
    -- Owner / admin only (moves real balances); internal callers with no JWT and the service
    -- role pass, as in assert_stock_writer.
    IF NOT (COALESCE(auth.role(), '') IN ('', 'service_role') OR public.is_admin()) THEN
        RAISE EXCEPTION 'Not authorized: owner/admin login required' USING ERRCODE = '42501';
    END IF;
    IF p_item_ids IS NULL OR cardinality(p_item_ids) = 0 OR p_live IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'NO_ITEMS');
    END IF;

    FOR v_req IN SELECT DISTINCT u FROM unnest(p_item_ids) u WHERE u IS NOT NULL ORDER BY u
    LOOP
        SELECT si.id, si.name, si.item_type, si.prep_mode, si.deduct_live_since
        INTO v_item
        FROM public.stock_items si WHERE si.id = v_req
        FOR NO KEY UPDATE;   -- only deduct_live_since changes; POS inserts are not held up

        v_since := NULL;
        IF NOT FOUND THEN
            v_status := 'not_found';
        ELSIF p_live THEN
            IF NOT (v_item.item_type = 'raw' OR (v_item.item_type = 'prep' AND v_item.prep_mode = 'stocked')) THEN
                v_status := 'not_stocked';
            ELSIF v_item.deduct_live_since IS NOT NULL THEN
                v_status := 'already_live';
                v_since := v_item.deduct_live_since;
            ELSE
                SELECT MAX(t.created_at) INTO v_anchor
                FROM public.stock_transactions t
                WHERE t.stock_item_id = v_req
                  AND (t.reason IN ('count_adjust', 'opening') OR t.transaction_type = 'set');
                -- Going live makes the balance the expected balance the reconciliation already
                -- shows: shadow usage since the last count is posted on the next run.
                v_since := COALESCE(v_anchor, now());
                UPDATE public.stock_items SET deduct_live_since = v_since WHERE id = v_req;
                v_status := 'live';
                v_changed := v_changed + 1;
            END IF;
        ELSE
            IF v_item.deduct_live_since IS NULL THEN
                v_status := 'already_shadow';
            ELSE
                -- Rows already posted stay posted; later voids of them are still reversed.
                UPDATE public.stock_items SET deduct_live_since = NULL WHERE id = v_req;
                v_status := 'shadow';
                v_changed := v_changed + 1;
            END IF;
        END IF;

        v_out := v_out || jsonb_build_object(
            'stock_item_id', v_req,
            'name', CASE WHEN v_status = 'not_found' THEN NULL ELSE v_item.name END,
            'status', v_status,
            'deduct_live_since', v_since);
    END LOOP;

    RETURN jsonb_build_object('success', true, 'live', p_live, 'changed', v_changed, 'items', v_out);
END;
$function$;

REVOKE ALL ON FUNCTION public.set_stock_live_deduction(uuid[], boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_stock_live_deduction(uuid[], boolean) TO authenticated, service_role;

COMMENT ON FUNCTION public.set_stock_live_deduction(uuid[], boolean) IS
  'Owner / admin: switch live deduction on (deduct_live_since = last count, else now) or off (NULL) for raw / stocked-prep items. Returns one result per item.';

CREATE OR REPLACE FUNCTION public.set_stock_live_posting(p_enabled boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_now BOOLEAN;
BEGIN
    IF NOT (COALESCE(auth.role(), '') IN ('', 'service_role') OR public.is_admin()) THEN
        RAISE EXCEPTION 'Not authorized: owner/admin login required' USING ERRCODE = '42501';
    END IF;
    IF p_enabled IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'NO_VALUE');
    END IF;

    UPDATE public.stock_deduction_settings
    SET live_posting = p_enabled, updated_at = now()
    WHERE id
    RETURNING live_posting INTO v_now;

    RETURN jsonb_build_object(
        'success', v_now IS NOT NULL,
        'live_posting', v_now,
        'live_items', (SELECT COUNT(*) FROM public.stock_items WHERE deduct_live_since IS NOT NULL));
END;
$function$;

REVOKE ALL ON FUNCTION public.set_stock_live_posting(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_stock_live_posting(boolean) TO authenticated, service_role;

COMMENT ON FUNCTION public.set_stock_live_posting(boolean) IS
  'Owner / admin: global switch for live stock deduction (stock_deduction_settings.live_posting).';

CREATE OR REPLACE FUNCTION public.stock_live_posting_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
    SELECT COALESCE((SELECT s.live_posting FROM public.stock_deduction_settings s WHERE s.id), false);
$function$;

REVOKE ALL ON FUNCTION public.stock_live_posting_enabled() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stock_live_posting_enabled() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Status for the back office (read only)
-- ---------------------------------------------------------------------------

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
    live_posting boolean)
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
    WITH items AS (
        SELECT si.*
        FROM public.stock_items si
        WHERE (si.item_type = 'raw' OR (si.item_type = 'prep' AND si.prep_mode = 'stocked'))
          AND (si.deduct_live_since IS NOT NULL
               OR EXISTS (SELECT 1 FROM public.sale_stock_shadow s
                          WHERE s.stock_item_id = si.id AND s.voided_at IS NULL
                            AND s.sold_at > now() - interval '30 days'))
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
           v_live
    FROM items i
    JOIN anc a ON a.id = i.id
    JOIN pend p ON p.id = i.id
    LEFT JOIN acc ac ON ac.id = i.id
    ORDER BY i.category, i.name;
END;
$function$;

REVOKE ALL ON FUNCTION public.stock_live_deduction_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stock_live_deduction_status() TO authenticated, service_role;

COMMENT ON FUNCTION public.stock_live_deduction_status() IS
  'Back office: raw / stocked-prep items that are live or sold in the last 30 days, with pending usage (what going live posts now), usage in 14 days and actual vs shadow usage between the latest two counts at least a day apart.';

-- ---------------------------------------------------------------------------
-- 5. submit_stock_count: post pending sales of each item before reading its system quantity
--    (production source of 2026-11-28; only the marked block is new)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.submit_stock_count(p_kind text, p_lines jsonb, p_performed_by text DEFAULT 'Staff'::text, p_note text DEFAULT NULL::text, p_blind boolean DEFAULT false, p_shop_day date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_session UUID;
    v_line JSONB;
    v_item public.stock_items%ROWTYPE;
    v_counted NUMERIC;
    v_sys NUMERIC;
    v_cost NUMERIC;
    v_count INT := 0;
    v_value NUMERIC := 0;
    v_label TEXT;
BEGIN
    PERFORM public.assert_stock_writer();
    IF p_kind NOT IN ('opening', 'spot', 'closing') THEN
        RAISE EXCEPTION 'submit_stock_count: unknown kind %', p_kind;
    END IF;
    IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
        RAISE EXCEPTION 'submit_stock_count: no lines';
    END IF;

    v_label := CASE p_kind WHEN 'opening' THEN 'นับเปิดร้าน' WHEN 'closing' THEN 'นับปิดร้าน' ELSE 'นับระหว่างวัน' END;

    INSERT INTO public.stock_count_sessions (kind, shop_day, blind, performed_by, note)
    VALUES (p_kind, COALESCE(p_shop_day, public.stock_shop_day(now())), COALESCE(p_blind, false),
            COALESCE(p_performed_by, 'Staff'), p_note)
    RETURNING id INTO v_session;

    FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines)
    LOOP
        v_counted := NULLIF(v_line->>'counted_qty', '')::numeric;
        IF v_counted IS NULL OR v_counted < 0 THEN
            RAISE EXCEPTION 'submit_stock_count: invalid count for item %', v_line->>'stock_item_id';
        END IF;

        -- [live deduction] Sales up to now go into the balance first, so the count compares
        -- against a balance that has every sale. Rows posted here share this transaction's
        -- now() with the count, so they count as "before the count". A failure here must not
        -- fail the count: the sales then stay unposted and the count absorbs them.
        BEGIN
            PERFORM public.post_sale_stock_usage(ARRAY[(v_line->>'stock_item_id')::uuid], true);
        EXCEPTION WHEN OTHERS THEN
            INSERT INTO public.stock_deduction_errors (order_item_id, message)
            VALUES (NULL, left('count pre-post ' || COALESCE(v_line->>'stock_item_id', '?') || ': ' || SQLERRM, 500));
        END;

        SELECT * INTO v_item FROM public.stock_items
        WHERE id = (v_line->>'stock_item_id')::uuid
        FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'submit_stock_count: item % not found', v_line->>'stock_item_id';
        END IF;

        v_sys := COALESCE(v_item.current_quantity, 0)::numeric;
        v_cost := public.stock_count_unit_cost(v_item);

        PERFORM public.post_stock_movement(v_item.id, 'set', v_counted, 'count_adjust',
                                           COALESCE(p_performed_by, 'Staff'),
                                           COALESCE(NULLIF(v_line->>'note', ''), v_label),
                                           'count_session', v_session::text);

        INSERT INTO public.stock_count_lines
            (session_id, stock_item_id, system_qty, counted_qty, diff, unit_cost, value_diff, note)
        VALUES
            (v_session, v_item.id, v_sys, v_counted, v_counted - v_sys, v_cost,
             round((v_counted - v_sys) * COALESCE(v_cost, 0), 2), NULLIF(v_line->>'note', ''));

        v_count := v_count + 1;
        v_value := v_value + round((v_counted - v_sys) * COALESCE(v_cost, 0), 2);
    END LOOP;

    UPDATE public.stock_count_sessions
    SET line_count = v_count, value_diff = v_value
    WHERE id = v_session;

    RETURN jsonb_build_object(
        'success', true,
        'session_id', v_session,
        'kind', p_kind,
        'shop_day', COALESCE(p_shop_day, public.stock_shop_day(now())),
        'line_count', v_count,
        'value_diff', v_value,
        'lines', (SELECT jsonb_agg(jsonb_build_object(
                        'stock_item_id', l.stock_item_id, 'name', si.name, 'unit', si.unit,
                        'system_qty', l.system_qty, 'counted_qty', l.counted_qty,
                        'diff', l.diff, 'value_diff', l.value_diff)
                    ORDER BY abs(COALESCE(l.value_diff, 0)) DESC, abs(l.diff) DESC)
                  FROM public.stock_count_lines l
                  JOIN public.stock_items si ON si.id = l.stock_item_id
                  WHERE l.session_id = v_session)
    );
END;
$function$;

-- ---------------------------------------------------------------------------
-- 6. Reconciliation: count poster ledger rows once
--    (production source of 2026-11-28; changes marked [live deduction])
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.stock_daily_reconciliation(p_day date)
 RETURNS TABLE(stock_item_id uuid, name text, category text, unit text, item_type text, track_mode text, opening_qty numeric, opening_source text, received numeric, produced numeric, used_in_production numeric, waste numeric, other_out numeric, sales_usage numeric, expected_close numeric, closing_qty numeric, closing_counted_at timestamp with time zone, variance numeric, unit_cost numeric, variance_value numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_start TIMESTAMPTZ := public.stock_shop_day_start(p_day);
    v_end   TIMESTAMPTZ := public.stock_shop_day_start(p_day + 1);
    v_mode  TEXT;
BEGIN
    SELECT COALESCE((SELECT mode FROM public.stock_deduction_settings WHERE id), 'shadow')
      INTO v_mode;

    RETURN QUERY
    WITH items AS (
        SELECT si.*
        FROM public.stock_items si
        WHERE (si.item_type = 'raw' OR (si.item_type = 'prep' AND si.prep_mode = 'stocked'))
          AND si.track_mode <> 'none'
    ),
    op AS (
        SELECT DISTINCT ON (l.stock_item_id) l.stock_item_id, l.counted_qty, s.created_at
        FROM public.stock_count_lines l
        JOIN public.stock_count_sessions s ON s.id = l.session_id
        WHERE s.shop_day = p_day AND s.kind = 'opening'
        ORDER BY l.stock_item_id, s.created_at DESC
    ),
    cl AS (
        SELECT DISTINCT ON (l.stock_item_id) l.stock_item_id, l.counted_qty, s.created_at
        FROM public.stock_count_lines l
        JOIN public.stock_count_sessions s ON s.id = l.session_id
        LEFT JOIN op ON op.stock_item_id = l.stock_item_id
        WHERE s.shop_day = p_day
          AND s.kind IN ('closing', 'spot')
          AND (op.created_at IS NULL OR s.created_at >= op.created_at)
        ORDER BY l.stock_item_id, (s.kind = 'closing') DESC, s.created_at DESC
    ),
    win AS (
        SELECT i.id,
               COALESCE(op.created_at, v_start) AS w_start,
               COALESCE(cl.created_at, v_end) AS w_end,
               op.counted_qty AS op_qty,
               cl.counted_qty AS cl_qty,
               cl.created_at AS cl_at
        FROM items i
        LEFT JOIN op ON op.stock_item_id = i.id
        LEFT JOIN cl ON cl.stock_item_id = i.id
    ),
    -- Ledger balance at the window start. 'opening' rows (starting balance of an item
    -- created or re-baselined during the day) belong to the opening, not to receipts.
    bal AS (
        SELECT w.id,
               COALESCE(SUM(t.quantity_change), 0)::numeric AS qty,
               COALESCE(BOOL_OR(t.reason = 'opening' AND t.created_at > w.w_start AND t.created_at <= w.w_end), false) AS has_day_opening
        FROM win w
        LEFT JOIN public.stock_transactions t
          ON t.stock_item_id = w.id
         AND (t.created_at <= w.w_start
              OR (t.reason = 'opening' AND t.created_at <= w.w_end))
        GROUP BY w.id
    ),
    -- Last physical sync point before w_start (count or set/opening reset, else first tx).
    prev_anchor AS (
        SELECT w.id,
               COALESCE(
                   GREATEST(
                       (SELECT MAX(s.created_at)
                          FROM public.stock_count_lines l
                          JOIN public.stock_count_sessions s ON s.id = l.session_id
                         WHERE l.stock_item_id = w.id AND s.created_at <= w.w_start),
                       (SELECT MAX(t.created_at)
                          FROM public.stock_transactions t
                         WHERE t.stock_item_id = w.id
                           AND (t.reason IN ('count_adjust', 'opening') OR t.transaction_type = 'set')
                           AND t.created_at <= w.w_start)
                   ),
                   (SELECT MIN(t.created_at)
                      FROM public.stock_transactions t
                     WHERE t.stock_item_id = w.id AND t.created_at <= w.w_start)
               ) AS anchor_at
        FROM win w
        WHERE v_mode = 'shadow' AND w.op_qty IS NULL
    ),
    -- Un-deducted shadow usage between the last physical anchor and today's 05:00 window start.
    prior_sh AS (
        SELECT pa.id, COALESCE(SUM(s.quantity), 0)::numeric AS qty
        FROM prev_anchor pa
        JOIN win w ON w.id = pa.id
        JOIN bal b ON b.id = pa.id
        JOIN public.sale_stock_shadow s
          ON s.stock_item_id = pa.id
         AND s.voided_at IS NULL
         AND s.source IN ('recipe', 'option', 'waste')
         AND s.sold_at > pa.anchor_at
         AND s.sold_at <= w.w_start
        WHERE v_mode = 'shadow'
          AND pa.anchor_at IS NOT NULL
          AND NOT b.has_day_opening
        GROUP BY pa.id
    ),
    -- [live deduction] Part of that shadow usage the poster already put into the ledger
    -- (negative = stock taken out). It is in bal already, so it is not carried again.
    prior_lp AS (
        SELECT pa.id, COALESCE(SUM(t.quantity_change), 0)::numeric AS qty
        FROM prev_anchor pa
        JOIN win w ON w.id = pa.id
        JOIN bal b ON b.id = pa.id
        JOIN public.stock_transactions t
          ON t.stock_item_id = pa.id
         AND t.ref_type = 'sale_post'
         AND t.created_at > pa.anchor_at
         AND t.created_at <= w.w_start
        WHERE v_mode = 'shadow'
          AND pa.anchor_at IS NOT NULL
          AND NOT b.has_day_opening
        GROUP BY pa.id
    ),
    mv AS (
        SELECT w.id,
               COALESCE(SUM(t.quantity_change) FILTER (WHERE t.reason = 'purchase'
                     OR (t.reason IN ('adjust', 'transfer') AND t.quantity_change > 0)), 0)::numeric AS received,
               COALESCE(SUM(t.quantity_change) FILTER (WHERE t.reason = 'production_in'), 0)::numeric AS produced,
               COALESCE(SUM(t.quantity_change) FILTER (WHERE t.reason = 'production_out'), 0)::numeric AS used_prod,
               COALESCE(SUM(t.quantity_change) FILTER (WHERE t.reason IN ('waste', 'staff_meal')), 0)::numeric AS waste,
               COALESCE(SUM(t.quantity_change) FILTER (WHERE t.reason IN ('adjust', 'transfer') AND t.quantity_change < 0), 0)::numeric AS other_out
        FROM win w
        JOIN public.stock_transactions t
          ON t.stock_item_id = w.id AND t.created_at > w.w_start AND t.created_at <= w.w_end
         AND t.reason IN ('purchase', 'adjust', 'transfer', 'production_in', 'production_out', 'waste', 'staff_meal')
         -- [live deduction] poster rows are the shadow usage counted in sales / sw below
         AND t.ref_type IS DISTINCT FROM 'sale_post'
        GROUP BY w.id
    ),
    sales AS (
        SELECT w.id, COALESCE(SUM(s.quantity), 0)::numeric AS qty
        FROM win w
        JOIN public.sale_stock_shadow s
          ON s.stock_item_id = w.id AND s.voided_at IS NULL
         AND s.source IN ('recipe', 'option')
         AND s.sold_at > w.w_start AND s.sold_at <= w.w_end
        GROUP BY w.id
    ),
    -- Dishes made and thrown away (removed from a bill as "made, then wasted").
    -- Stored as positive usage, folded into the waste column.
    sw AS (
        SELECT w.id, COALESCE(SUM(s.quantity), 0)::numeric AS qty
        FROM win w
        JOIN public.sale_stock_shadow s
          ON s.stock_item_id = w.id AND s.voided_at IS NULL
         AND s.source = 'waste'
         AND s.sold_at > w.w_start AND s.sold_at <= w.w_end
        GROUP BY w.id
    ),
    eff AS (
        SELECT i.id,
               -- [live deduction] carry = shadow since the anchor not yet in the ledger
               COALESCE(w.op_qty, b.qty - (COALESCE(ps.qty, 0) + COALESCE(pl.qty, 0))) AS eff_open,
               CASE
                   WHEN w.op_qty IS NOT NULL THEN 'count'
                   WHEN COALESCE(ps.qty, 0) + COALESCE(pl.qty, 0) > 0 THEN 'shadow_carry'
                   ELSE 'ledger'
               END AS eff_open_source
        FROM items i
        JOIN win w ON w.id = i.id
        JOIN bal b ON b.id = i.id
        LEFT JOIN prior_sh ps ON ps.id = i.id
        LEFT JOIN prior_lp pl ON pl.id = i.id
    )
    SELECT i.id, i.name, i.category, i.unit, i.item_type, i.track_mode,
           round(e.eff_open, 4),
           e.eff_open_source,
           round(COALESCE(m.received, 0), 4),
           round(COALESCE(m.produced, 0), 4),
           round(-COALESCE(m.used_prod, 0), 4),
           round(-(COALESCE(m.waste, 0) - COALESCE(sx.qty, 0)), 4),
           round(-COALESCE(m.other_out, 0), 4),
           round(COALESCE(sa.qty, 0), 4),
           round(e.eff_open + COALESCE(m.received, 0) + COALESCE(m.produced, 0)
                 + COALESCE(m.used_prod, 0) + (COALESCE(m.waste, 0) - COALESCE(sx.qty, 0)) + COALESCE(m.other_out, 0)
                 - COALESCE(sa.qty, 0), 4),
           w.cl_qty,
           w.cl_at,
           CASE WHEN w.cl_qty IS NULL THEN NULL ELSE round(w.cl_qty - (
                e.eff_open + COALESCE(m.received, 0) + COALESCE(m.produced, 0)
                + COALESCE(m.used_prod, 0) + (COALESCE(m.waste, 0) - COALESCE(sx.qty, 0)) + COALESCE(m.other_out, 0)
                - COALESCE(sa.qty, 0)), 4) END,
           round(public.stock_count_unit_cost(i::public.stock_items), 4),
           CASE WHEN w.cl_qty IS NULL THEN NULL ELSE round((w.cl_qty - (
                e.eff_open + COALESCE(m.received, 0) + COALESCE(m.produced, 0)
                + COALESCE(m.used_prod, 0) + (COALESCE(m.waste, 0) - COALESCE(sx.qty, 0)) + COALESCE(m.other_out, 0)
                - COALESCE(sa.qty, 0))) * public.stock_count_unit_cost(i::public.stock_items), 2) END
    FROM items i
    JOIN win w ON w.id = i.id
    JOIN eff e ON e.id = i.id
    LEFT JOIN mv m ON m.id = i.id
    LEFT JOIN sales sa ON sa.id = i.id
    LEFT JOIN sw sx ON sx.id = i.id
    WHERE i.track_mode = 'daily'
       OR w.op_qty IS NOT NULL OR w.cl_qty IS NOT NULL
       OR m.id IS NOT NULL OR sa.id IS NOT NULL OR sx.id IS NOT NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.stock_shadow_carryover(p_day date)
 RETURNS TABLE(stock_item_id uuid, anchor_at timestamp with time zone, anchor_kind text, raw_opening_qty numeric, prior_shadow_usage numeric, days_since_anchor integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_start TIMESTAMPTZ := public.stock_shop_day_start(p_day);
    v_end   TIMESTAMPTZ := public.stock_shop_day_start(p_day + 1);
    v_mode  TEXT;
BEGIN
    SELECT COALESCE((SELECT mode FROM public.stock_deduction_settings WHERE id), 'shadow')
      INTO v_mode;

    IF v_mode <> 'shadow' THEN
        RETURN;
    END IF;

    RETURN QUERY
    WITH items AS (
        SELECT si.id
        FROM public.stock_items si
        WHERE (si.item_type = 'raw' OR (si.item_type = 'prep' AND si.prep_mode = 'stocked'))
          AND si.track_mode <> 'none'
    ),
    op AS (
        SELECT DISTINCT l.stock_item_id
        FROM public.stock_count_lines l
        JOIN public.stock_count_sessions s ON s.id = l.session_id
        WHERE s.shop_day = p_day AND s.kind = 'opening'
    ),
    anchors AS (
        SELECT i.id,
               (SELECT MAX(s.created_at)
                  FROM public.stock_count_lines l
                  JOIN public.stock_count_sessions s ON s.id = l.session_id
                 WHERE l.stock_item_id = i.id AND s.created_at <= v_start) AS max_count_at,
               (SELECT MAX(t.created_at)
                  FROM public.stock_transactions t
                 WHERE t.stock_item_id = i.id
                   AND (t.reason IN ('count_adjust', 'opening') OR t.transaction_type = 'set')
                   AND t.created_at <= v_start) AS max_reset_at,
               (SELECT MIN(t.created_at)
                  FROM public.stock_transactions t
                 WHERE t.stock_item_id = i.id AND t.created_at <= v_start) AS min_tx_at,
               EXISTS (
                   SELECT 1 FROM public.stock_transactions t
                    WHERE t.stock_item_id = i.id
                      AND t.reason = 'opening'
                      AND t.created_at > v_start AND t.created_at <= v_end
               ) AS has_day_opening
        FROM items i
        LEFT JOIN op ON op.stock_item_id = i.id
        WHERE op.stock_item_id IS NULL
    ),
    resolved AS (
        SELECT a.id,
               COALESCE(GREATEST(a.max_count_at, a.max_reset_at), a.min_tx_at) AS anchor_at,
               CASE
                   WHEN a.max_count_at IS NOT NULL AND (a.max_reset_at IS NULL OR a.max_count_at >= a.max_reset_at) THEN 'count'
                   WHEN a.max_reset_at IS NOT NULL THEN 'reset'
                   WHEN a.min_tx_at IS NOT NULL THEN 'purchase'
                   ELSE NULL
               END AS anchor_kind
        FROM anchors a
        WHERE NOT a.has_day_opening
    ),
    bal AS (
        SELECT r.id, COALESCE(SUM(t.quantity_change), 0)::numeric AS qty
        FROM resolved r
        LEFT JOIN public.stock_transactions t
          ON t.stock_item_id = r.id AND t.created_at <= v_start
        GROUP BY r.id
    ),
    prior_sh AS (
        SELECT r.id, COALESCE(SUM(s.quantity), 0)::numeric AS qty
        FROM resolved r
        JOIN public.sale_stock_shadow s
          ON s.stock_item_id = r.id
         AND s.voided_at IS NULL
         AND s.source IN ('recipe', 'option', 'waste')
         AND s.sold_at > r.anchor_at
         AND s.sold_at <= v_start
        WHERE r.anchor_at IS NOT NULL
        GROUP BY r.id
    ),
    -- [live deduction] the part of it the poster already put into the ledger (negative)
    prior_lp AS (
        SELECT r.id, COALESCE(SUM(t.quantity_change), 0)::numeric AS qty
        FROM resolved r
        JOIN public.stock_transactions t
          ON t.stock_item_id = r.id
         AND t.ref_type = 'sale_post'
         AND t.created_at > r.anchor_at
         AND t.created_at <= v_start
        WHERE r.anchor_at IS NOT NULL
        GROUP BY r.id
    )
    SELECT r.id,
           r.anchor_at,
           r.anchor_kind,
           round(b.qty, 4),
           round(COALESCE(ps.qty, 0) + COALESCE(pl.qty, 0), 4),
           CASE
               WHEN r.anchor_at IS NULL THEN NULL
               ELSE GREATEST(0, (p_day - public.stock_shop_day(r.anchor_at))::integer)
           END
    FROM resolved r
    JOIN bal b ON b.id = r.id
    LEFT JOIN prior_sh ps ON ps.id = r.id
    LEFT JOIN prior_lp pl ON pl.id = r.id
    WHERE r.anchor_at IS NOT NULL;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 7. Purge: deleting orders deletes records, it does not give posted stock back
--    (production wrapper of 2026-11-28 plus the settle step; the implementation is untouched)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.purge_system_data(p_category text, p_passcode text, p_reset_stock_qty boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_result JSONB;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Not authorized: owner/admin login required' USING ERRCODE = '42501';
    END IF;
    v_result := public.purge_system_data_impl(p_category, p_passcode, p_reset_stock_qty);

    -- [live deduction] Deleting order lines voids their shadow rows (trigger, this transaction's
    -- now()). Settle the posted ones as reversed with no ledger movement, so the next poster
    -- run does not hand every sale since the last count back to stock.
    IF p_category IN ('orders', 'all_operational') THEN
        UPDATE public.sale_stock_shadow
        SET ledger_state = 'reversed', reversed_at = now()
        WHERE ledger_state = 'posted' AND voided_at = now();
    END IF;

    RETURN v_result;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 8. pg_cron: run the poster every 5 minutes (no-op while live_posting is false)
-- ---------------------------------------------------------------------------

DO $cron$
BEGIN
    -- Not to_regproc('cron.schedule'): pg_cron has two schedule() signatures, so that is NULL
    -- (ambiguous) on a real database and the job was never created. See 20261128233000.
    IF to_regclass('cron.job') IS NOT NULL THEN
        EXECUTE $q$SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'stock-sale-post'$q$;
        EXECUTE $q$SELECT cron.schedule('stock-sale-post', '*/5 * * * *', 'SELECT public.post_sale_stock_usage()')$q$;
    END IF;
END
$cron$;

COMMIT;

NOTIFY pgrst, 'reload schema';
