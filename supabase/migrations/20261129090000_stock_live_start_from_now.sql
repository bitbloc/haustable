-- Live stock deduction: choose where an item starts when it goes live.
-- Builds on 20261128150000_stock_live_deduction.sql; apply that file first.
--
-- What: set_stock_live_deduction gets a third parameter, p_from_last_count boolean DEFAULT false.
--   false (the default): deduct_live_since := now(). Sales recorded before this moment are never
--         posted and the balance is not touched; only sales from now on are deducted.
--   true:  the earlier behaviour, deduct_live_since := last count (else now), so the next poster
--         run back-posts every sale since that count.
--   The returned jsonb gains 'from_last_count' (the start that was used). already_live,
--   not_stocked, not_found and switching off are unchanged.
--
-- Why: going live used to always back-post from the last count. Items last counted long ago, or
-- with a recipe that is still off, would be driven far below zero by that one post. Starting from
-- now keeps today's balance and only deducts what is sold afterwards; back-posting stays available
-- as an explicit choice.
--
-- Compatibility: PostgREST cannot pick between two overloads called with the same named
-- arguments, so the two-argument function is dropped and the three-argument one created in one
-- transaction. A caller that still sends only (p_item_ids, p_live) reaches the new function
-- through the default and gets "from now". Guard, row lock, grants and result shape are as before.
--
-- Rows already flagged live keep their deduct_live_since. Shadow rows sold before an item's
-- deduct_live_since stay unsettled (ledger_state NULL) for good; the poster never selects them,
-- and the reconciliation still counts them by time of sale, as for an item that never went live.
--
-- stock_live_deduction_status() is unchanged: for an item that is not live, pending_qty is the
-- shadow usage since its last count (what a back-post would post) and projected_qty the balance
-- after such a back-post; for a live item both describe what is really waiting to be posted.
--
-- No table is locked beyond the function catalog. Safe to re-run.
-- Apply this file alone:
--   npx supabase db query --remote -f supabase/migrations/20261129090000_stock_live_start_from_now.sql

BEGIN;

SET LOCAL lock_timeout = '3s';

DROP FUNCTION IF EXISTS public.set_stock_live_deduction(uuid[], boolean);

CREATE OR REPLACE FUNCTION public.set_stock_live_deduction(
    p_item_ids uuid[],
    p_live boolean,
    p_from_last_count boolean DEFAULT false)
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
    v_from_last BOOLEAN := COALESCE(p_from_last_count, false);   -- NULL = the safe default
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
                IF v_from_last THEN
                    SELECT MAX(t.created_at) INTO v_anchor
                    FROM public.stock_transactions t
                    WHERE t.stock_item_id = v_req
                      AND (t.reason IN ('count_adjust', 'opening') OR t.transaction_type = 'set');
                    -- Back-post: the balance becomes the expected balance the reconciliation
                    -- already shows; shadow usage since the last count is posted on the next run.
                    v_since := COALESCE(v_anchor, now());
                ELSE
                    -- From now: earlier sales are never posted, the balance stays as it is.
                    v_since := now();
                END IF;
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

    RETURN jsonb_build_object('success', true, 'live', p_live, 'from_last_count', v_from_last,
                              'changed', v_changed, 'items', v_out);
END;
$function$;

REVOKE ALL ON FUNCTION public.set_stock_live_deduction(uuid[], boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_stock_live_deduction(uuid[], boolean, boolean) TO authenticated, service_role;

COMMENT ON FUNCTION public.set_stock_live_deduction(uuid[], boolean, boolean) IS
  'Owner / admin: switch live deduction on or off (NULL) for raw / stocked-prep items. On: deduct_live_since = now (default; only later sales are deducted) or, with p_from_last_count, the last count, else now (back-posts sales since that count). Returns one result per item.';

COMMIT;

NOTIFY pgrst, 'reload schema';
