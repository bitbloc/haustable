-- Puts back the public access removed by supabase/migrations/20261227130000_close_public_booking_access.sql,
-- exactly as it was before (policies read from production on 2026-12-27). Emergency use only: it makes
-- customer names and phone numbers readable to anyone again.
-- The functions from 20261227120000 stay; the current site needs them.
BEGIN;

DROP POLICY IF EXISTS bookings_staff_select ON public.bookings;
DROP POLICY IF EXISTS bookings_staff_update ON public.bookings;
DROP POLICY IF EXISTS bookings_staff_insert ON public.bookings;
DROP POLICY IF EXISTS bookings_customer_insert ON public.bookings;
CREATE POLICY "Public can view bookings" ON public.bookings FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "Public can update bookings" ON public.bookings FOR UPDATE TO anon, authenticated USING (true);
CREATE POLICY "Public can insert bookings" ON public.bookings FOR INSERT TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS order_items_staff_all ON public.order_items;
DROP POLICY IF EXISTS order_items_new_booking_insert ON public.order_items;
CREATE POLICY "Public can view order items" ON public.order_items FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "Public can update order items" ON public.order_items FOR UPDATE TO anon, authenticated USING (true);
CREATE POLICY "Public can delete order_items" ON public.order_items FOR DELETE TO anon, authenticated USING (true);
CREATE POLICY "Public can insert order items" ON public.order_items FOR INSERT TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS profiles_staff_select ON public.profiles;
CREATE POLICY profiles_select_all ON public.profiles FOR SELECT TO public USING (true);

DROP POLICY IF EXISTS pos_shifts_read ON public.pos_shifts;
DROP POLICY IF EXISTS pos_shifts_insert ON public.pos_shifts;
DROP POLICY IF EXISTS pos_shifts_update ON public.pos_shifts;
CREATE POLICY pos_shifts_read ON public.pos_shifts FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY pos_shifts_insert ON public.pos_shifts FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY pos_shifts_update ON public.pos_shifts FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS pos_audit_logs_staff_read ON public.pos_audit_logs;
DROP POLICY IF EXISTS pos_audit_logs_staff_insert ON public.pos_audit_logs;
CREATE POLICY "Allow read pos_audit_logs" ON public.pos_audit_logs FOR SELECT TO public USING (true);
CREATE POLICY "Allow insert pos_audit_logs" ON public.pos_audit_logs FOR INSERT TO public WITH CHECK (true);

DROP POLICY IF EXISTS payment_slips_registry_staff ON public.payment_slips_registry;
CREATE POLICY "Allow public read payment_slips_registry" ON public.payment_slips_registry FOR SELECT TO public USING (true);
CREATE POLICY "Allow insert payment_slips_registry" ON public.payment_slips_registry FOR INSERT TO public WITH CHECK (true);

DROP POLICY IF EXISTS tax_invoices_staff ON public.tax_invoices;
CREATE POLICY "Allow full access to tax_invoices" ON public.tax_invoices FOR ALL TO public USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS tax_customer_profiles_select ON public.tax_customer_profiles;
DROP POLICY IF EXISTS tax_customer_profiles_insert ON public.tax_customer_profiles;
DROP POLICY IF EXISTS tax_customer_profiles_update ON public.tax_customer_profiles;
CREATE POLICY tax_customer_profiles_select ON public.tax_customer_profiles FOR SELECT TO public USING (true);
CREATE POLICY tax_customer_profiles_insert ON public.tax_customer_profiles FOR INSERT TO public WITH CHECK (true);
CREATE POLICY tax_customer_profiles_update ON public.tax_customer_profiles FOR UPDATE TO public USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS order_item_removals_read ON public.order_item_removals;
CREATE POLICY order_item_removals_read ON public.order_item_removals FOR SELECT TO authenticated USING (true);

DROP FUNCTION public.get_member_service_history(uuid);
ALTER FUNCTION public.fn_member_service_history(uuid) RENAME TO get_member_service_history;
DROP FUNCTION public.get_member_tier_details(uuid);
ALTER FUNCTION public.fn_member_tier_details(uuid) RENAME TO get_member_tier_details;
-- search_member_crm_pos keeps its staff check: its only callers are staff screens.

GRANT EXECUTE ON FUNCTION
    public.get_member_service_history(uuid),
    public.get_member_tier_details(uuid),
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
TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
