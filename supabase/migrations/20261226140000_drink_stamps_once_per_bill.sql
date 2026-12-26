-- Drink stamps are awarded once per bill (owner approved the approach, 2026-12-26)
--
-- APPLIED to production 2026-12-26 with the owner's yes, before the web and APK versions that call it.
--
-- process_drink_stamps() does not know which bill it is counting. When the POS loses the network
-- after the database has saved but before the answer arrives, sending the same bill again counts
-- its drinks twice. Coins do not have this problem: xhaus_checkout_log remembers the bills that
-- were already paid out. This file does the same for stamps.
--
-- 1. drink_stamp_log: one row per bill that has had its stamps and free cup settled.
-- 2. award_booking_drink_stamps(): same arithmetic as process_drink_stamps(), at most once per
--    bill. A repeat changes nothing and answers with the member's current numbers.
--
-- A bill that is voided and then closed again does not count a second time either: voiding has
-- never taken stamps back, so the first award still stands.
--
-- POS: this file only adds. process_drink_stamps() stays as it is for the POS version in use and
-- for the free cup of an online order. No existing table is changed or locked.
--
-- Apply this file alone:
--   npx supabase db query --remote --yes -f supabase/migrations/20261226140000_drink_stamps_once_per_bill.sql
-- Safe to re-run.
-- Undo (only when no released version calls it):
--   DROP FUNCTION public.award_booking_drink_stamps(UUID, UUID, INT, INT);
--   DROP TABLE public.drink_stamp_log;
-- Test: supabase/tests/drink_stamps_once_per_bill.pglite.mjs

BEGIN;

-- No foreign key to bookings, like xhaus_checkout_log: clearing old bills must not be blocked.
CREATE TABLE IF NOT EXISTS public.drink_stamp_log (
    booking_id   UUID PRIMARY KEY,
    user_id      UUID NOT NULL,
    stamps       INT NOT NULL,
    quota_used   INT NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.drink_stamp_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.drink_stamp_log FROM anon, authenticated;
GRANT SELECT ON public.drink_stamp_log TO authenticated;
DROP POLICY IF EXISTS "Admins read drink_stamp_log" ON public.drink_stamp_log;
CREATE POLICY "Admins read drink_stamp_log" ON public.drink_stamp_log
    FOR SELECT TO authenticated USING (public.is_admin());

CREATE OR REPLACE FUNCTION public.award_booking_drink_stamps(
    p_booking_id UUID,
    p_user_id UUID,
    p_stamp_count INT,
    p_quota_used INT DEFAULT 0
)
RETURNS TABLE (awarded BOOLEAN, new_stamp_count INT, new_free_quota INT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_stamps INT := GREATEST(0, COALESCE(p_stamp_count, 0));
    v_used INT := GREATEST(0, COALESCE(p_quota_used, 0));
    v_total INT;
    v_quota INT;
    v_awarded BOOLEAN := false;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.bookings b WHERE b.id = p_booking_id) THEN
        RAISE EXCEPTION 'drink stamps: bill not found' USING ERRCODE = 'P0002';
    END IF;

    SELECT COALESCE(pr.drink_stamp_count, 0), COALESCE(pr.free_drink_quota, 0)
    INTO v_total, v_quota
    FROM public.profiles pr
    WHERE pr.id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'drink stamps: member not found' USING ERRCODE = 'P0002';
    END IF;

    IF v_stamps > 0 OR v_used > 0 THEN
        -- The primary key decides who counts this bill, also when two calls arrive together
        INSERT INTO public.drink_stamp_log (booking_id, user_id, stamps, quota_used)
        VALUES (p_booking_id, p_user_id, v_stamps, v_used)
        ON CONFLICT (booking_id) DO NOTHING;
        v_awarded := FOUND;
    END IF;

    IF v_awarded THEN
        v_total := v_total + v_stamps;
        v_quota := GREATEST(0, v_quota - v_used + v_total / 10);
        v_total := v_total % 10;

        UPDATE public.profiles AS pr
        SET drink_stamp_count = v_total,
            free_drink_quota = v_quota,
            total_drinks_purchased = COALESCE(pr.total_drinks_purchased, 0) + v_stamps
        WHERE pr.id = p_user_id;
    END IF;

    RETURN QUERY SELECT v_awarded, v_total, v_quota;
END;
$$;

REVOKE ALL ON FUNCTION public.award_booking_drink_stamps(UUID, UUID, INT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.award_booking_drink_stamps(UUID, UUID, INT, INT) TO anon, authenticated, service_role;

COMMIT;
