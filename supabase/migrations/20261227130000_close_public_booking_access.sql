-- People who are not signed in, and signed-in customers looking at someone else's data, can no longer
-- read or edit bookings, order items, member profiles, shifts, the audit log or tax documents.
--
-- Apply ONLY after the site that uses 20261227120000_customer_bill_functions.sql is live, and while the
-- shop is closed: an open customer page from before that deploy stops updating.
-- The POS and every staff browser are signed in (checked in the API logs, 2026-12-27) and pass
-- is_backoffice_staff(). Edge functions use the service role, which skips these policies.
-- Undo: supabase/security_hardening/08_close_public_booking_access_ROLLBACK.sql

BEGIN;

-- bookings ------------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Public can view bookings" ON public.bookings;
DROP POLICY IF EXISTS "Public can update bookings" ON public.bookings;
DROP POLICY IF EXISTS "Public can insert bookings" ON public.bookings;
DROP POLICY IF EXISTS bookings_staff_select ON public.bookings;
DROP POLICY IF EXISTS bookings_staff_update ON public.bookings;
DROP POLICY IF EXISTS bookings_staff_insert ON public.bookings;
DROP POLICY IF EXISTS bookings_customer_insert ON public.bookings;
CREATE POLICY bookings_staff_select ON public.bookings FOR SELECT TO authenticated
    USING ((SELECT public.is_backoffice_staff()));
CREATE POLICY bookings_staff_update ON public.bookings FOR UPDATE TO authenticated
    USING ((SELECT public.is_backoffice_staff())) WITH CHECK ((SELECT public.is_backoffice_staff()));
CREATE POLICY bookings_staff_insert ON public.bookings FOR INSERT TO authenticated
    WITH CHECK ((SELECT public.is_backoffice_staff()));
-- Guests book without an account. auto_link_booking_member may have set user_id from the phone number
-- before this check runs, so user_id is not tested here.
CREATE POLICY bookings_customer_insert ON public.bookings FOR INSERT TO anon, authenticated
    WITH CHECK (status IN ('pending', 'confirmed'));

-- order_items ---------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Public can view order items" ON public.order_items;
DROP POLICY IF EXISTS "Public can update order items" ON public.order_items;
DROP POLICY IF EXISTS "Public can delete order_items" ON public.order_items;
DROP POLICY IF EXISTS "Public can insert order items" ON public.order_items;
DROP POLICY IF EXISTS order_items_staff_all ON public.order_items;
DROP POLICY IF EXISTS order_items_new_booking_insert ON public.order_items;
CREATE POLICY order_items_staff_all ON public.order_items FOR ALL TO authenticated
    USING ((SELECT public.is_backoffice_staff())) WITH CHECK ((SELECT public.is_backoffice_staff()));
CREATE POLICY order_items_new_booking_insert ON public.order_items FOR INSERT TO anon, authenticated
    WITH CHECK (public.can_add_items_to_new_booking(booking_id));

-- profiles ------------------------------------------------------------------------------------
DROP POLICY IF EXISTS profiles_select_all ON public.profiles;
DROP POLICY IF EXISTS profiles_staff_select ON public.profiles;
CREATE POLICY profiles_staff_select ON public.profiles FOR SELECT TO authenticated
    USING ((SELECT public.is_backoffice_staff()));

-- shifts, audit log, slip registry, tax documents: staff only ---------------------------------
DROP POLICY IF EXISTS pos_shifts_read ON public.pos_shifts;
DROP POLICY IF EXISTS pos_shifts_insert ON public.pos_shifts;
DROP POLICY IF EXISTS pos_shifts_update ON public.pos_shifts;
CREATE POLICY pos_shifts_read ON public.pos_shifts FOR SELECT TO authenticated USING ((SELECT public.is_backoffice_staff()));
CREATE POLICY pos_shifts_insert ON public.pos_shifts FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_backoffice_staff()));
CREATE POLICY pos_shifts_update ON public.pos_shifts FOR UPDATE TO authenticated
    USING ((SELECT public.is_backoffice_staff())) WITH CHECK ((SELECT public.is_backoffice_staff()));

DROP POLICY IF EXISTS "Allow read pos_audit_logs" ON public.pos_audit_logs;
DROP POLICY IF EXISTS "Allow insert pos_audit_logs" ON public.pos_audit_logs;
DROP POLICY IF EXISTS pos_audit_logs_staff_read ON public.pos_audit_logs;
DROP POLICY IF EXISTS pos_audit_logs_staff_insert ON public.pos_audit_logs;
CREATE POLICY pos_audit_logs_staff_read ON public.pos_audit_logs FOR SELECT TO authenticated USING ((SELECT public.is_backoffice_staff()));
CREATE POLICY pos_audit_logs_staff_insert ON public.pos_audit_logs FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_backoffice_staff()));

DROP POLICY IF EXISTS "Allow public read payment_slips_registry" ON public.payment_slips_registry;
DROP POLICY IF EXISTS "Allow insert payment_slips_registry" ON public.payment_slips_registry;
DROP POLICY IF EXISTS payment_slips_registry_staff ON public.payment_slips_registry;
-- Customers register a slip through register_payment_slip()
CREATE POLICY payment_slips_registry_staff ON public.payment_slips_registry FOR ALL TO authenticated
    USING ((SELECT public.is_backoffice_staff())) WITH CHECK ((SELECT public.is_backoffice_staff()));

DROP POLICY IF EXISTS "Allow all access to tax_invoices" ON public.tax_invoices;
DROP POLICY IF EXISTS "Allow full access to tax_invoices" ON public.tax_invoices;
DROP POLICY IF EXISTS tax_invoices_staff ON public.tax_invoices;
CREATE POLICY tax_invoices_staff ON public.tax_invoices FOR ALL TO authenticated
    USING ((SELECT public.is_backoffice_staff())) WITH CHECK ((SELECT public.is_backoffice_staff()));

DROP POLICY IF EXISTS tax_customer_profiles_select ON public.tax_customer_profiles;
DROP POLICY IF EXISTS tax_customer_profiles_insert ON public.tax_customer_profiles;
DROP POLICY IF EXISTS tax_customer_profiles_update ON public.tax_customer_profiles;
CREATE POLICY tax_customer_profiles_select ON public.tax_customer_profiles FOR SELECT TO authenticated USING ((SELECT public.is_backoffice_staff()));
CREATE POLICY tax_customer_profiles_insert ON public.tax_customer_profiles FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_backoffice_staff()));
CREATE POLICY tax_customer_profiles_update ON public.tax_customer_profiles FOR UPDATE TO authenticated
    USING ((SELECT public.is_backoffice_staff())) WITH CHECK ((SELECT public.is_backoffice_staff()));

-- removed items -------------------------------------------------------------------------------
DROP POLICY IF EXISTS order_item_removals_read ON public.order_item_removals;
CREATE POLICY order_item_removals_read ON public.order_item_removals FOR SELECT TO authenticated
    USING ((SELECT public.is_backoffice_staff()));

-- functions that read or change the same data past the policies ----------------------------------
-- Same body as before, plus the staff check.
CREATE OR REPLACE FUNCTION public.search_member_crm_pos(p_term text)
RETURNS TABLE(id uuid, display_name text, nickname text, phone_number text, current_tier text,
              xhaus_balance numeric, drink_stamp_count integer, free_drink_quota integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_clean TEXT := TRIM(COALESCE(p_term, ''));
    v_norm_phone TEXT := REPLACE(REPLACE(v_clean, '-', ''), ' ', '');
BEGIN
    IF NOT public.is_backoffice_staff() AND COALESCE(auth.role(), '') <> 'service_role' THEN
        RAISE EXCEPTION 'staff only' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
    SELECT p.id, p.display_name, p.nickname, p.phone_number, p.current_tier, p.xhaus_balance, p.drink_stamp_count, p.free_drink_quota
    FROM public.profiles p
    WHERE v_clean = ''
       OR (v_norm_phone <> '' AND REPLACE(REPLACE(COALESCE(p.phone_number, ''), '-', ''), ' ', '') ILIKE '%' || v_norm_phone || '%')
       OR p.display_name ILIKE '%' || v_clean || '%'
       OR p.nickname ILIKE '%' || v_clean || '%'
    ORDER BY p.created_at DESC
    LIMIT 40;
END;
$$;

-- Visit history and spending: the member themself or staff. The old functions keep their bodies under
-- a new name that the API cannot call; other database functions that use them go through the same check.
ALTER FUNCTION public.get_member_service_history(uuid) RENAME TO fn_member_service_history;
CREATE FUNCTION public.get_member_service_history(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    IF auth.uid() IS DISTINCT FROM p_user_id AND NOT public.is_backoffice_staff()
       AND COALESCE(auth.role(), '') <> 'service_role' THEN
        RAISE EXCEPTION 'not your history' USING ERRCODE = '42501';
    END IF;
    RETURN public.fn_member_service_history(p_user_id);
END;
$$;

-- The tier is on the front of the card, so anyone holding the member id still gets it; the amounts are not.
ALTER FUNCTION public.get_member_tier_details(uuid) RENAME TO fn_member_tier_details;
CREATE FUNCTION public.get_member_tier_details(p_user_id uuid)
RETURNS TABLE(accumulated_spent_12m numeric, accumulated_spent_13m numeric, current_tier text,
              multiplier numeric, discount_rate numeric, is_in_grace_period boolean)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
    WITH viewer AS (
        -- no API role at all = called inside the database (cron, trigger)
        SELECT COALESCE(auth.role(), 'service_role') = 'service_role'
               OR auth.uid() = p_user_id OR public.is_backoffice_staff() AS sees_amounts
    )
    SELECT CASE WHEN v.sees_amounts THEN t.accumulated_spent_12m ELSE 0 END,
           CASE WHEN v.sees_amounts THEN t.accumulated_spent_13m ELSE 0 END,
           t.current_tier, t.multiplier, t.discount_rate, t.is_in_grace_period
    FROM public.fn_member_tier_details(p_user_id) t, viewer v;
$$;

REVOKE ALL ON FUNCTION public.fn_member_service_history(uuid), public.fn_member_tier_details(uuid),
    public.find_profile_by_name(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_member_service_history(uuid), public.get_member_tier_details(uuid)
    TO anon, authenticated, service_role;

-- Used by the POS and the back office only, always signed in. The grant is repeated so it never depends on PUBLIC.
REVOKE EXECUTE ON FUNCTION
    public.search_member_crm_pos(text),
    public.process_checkout_xhaus(uuid, numeric, numeric, numeric, uuid),
    public.process_drink_stamps(uuid, integer, integer),
    public.award_booking_drink_stamps(uuid, uuid, integer, integer),
    public.refund_booking_loyalty(uuid),
    public.log_order_item_removal(bigint, numeric, text, text, text),
    public.cancel_order_item_removal(bigint),
    public.restore_order_stock(uuid),
    public.claim_order_items_for_print(bigint[], text),
    public.mark_order_items_printed(bigint[], text),
    public.release_order_items_print_claim(bigint[], text),
    public.claim_staff_removal_slips(text),
    public.settle_staff_removal_slips(bigint[], text, boolean),
    public.log_pos_audit_event(text, text, text, uuid, numeric, text, jsonb, uuid),
    public.log_pos_audit_event(text, text, text, uuid, numeric, text, jsonb, uuid, text),
    public.reissue_tax_invoice(uuid, text, jsonb)
FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
    public.search_member_crm_pos(text),
    public.process_checkout_xhaus(uuid, numeric, numeric, numeric, uuid),
    public.process_drink_stamps(uuid, integer, integer),
    public.award_booking_drink_stamps(uuid, uuid, integer, integer),
    public.refund_booking_loyalty(uuid),
    public.log_order_item_removal(bigint, numeric, text, text, text),
    public.cancel_order_item_removal(bigint),
    public.restore_order_stock(uuid),
    public.claim_order_items_for_print(bigint[], text),
    public.mark_order_items_printed(bigint[], text),
    public.release_order_items_print_claim(bigint[], text),
    public.claim_staff_removal_slips(text),
    public.settle_staff_removal_slips(bigint[], text, boolean),
    public.log_pos_audit_event(text, text, text, uuid, numeric, text, jsonb, uuid),
    public.log_pos_audit_event(text, text, text, uuid, numeric, text, jsonb, uuid, text),
    public.reissue_tax_invoice(uuid, text, jsonb)
TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
