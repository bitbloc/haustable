-- Migration: 20261226180000_customer_bill_page.sql
-- Description: Two small things behind the customer bill page (/table/:id/status, from "ask for the
-- bill" until the table leaves):
--   * customer_feedback   what a guest writes in "tell the shop directly". Goes to Telegram.
--   * bill_page_events    one row per bill and step (seen / review pressed), for the daily summary.
-- Guests never touch either table: they go through two functions that ask for the bill's own token.
-- Adds only. Nothing existing is changed, so the POS is not affected.

CREATE TABLE IF NOT EXISTS public.customer_feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- One-way mark of the bill, only to stop one bill from sending many messages. The page tells the
    -- guest that no name or phone goes with the message, so neither they nor the bill id is kept.
    bill_key TEXT NOT NULL,
    table_name TEXT,
    message TEXT NOT NULL CHECK (char_length(message) BETWEEN 1 AND 1000),
    lang TEXT
);
CREATE INDEX IF NOT EXISTS idx_customer_feedback_created_at ON public.customer_feedback (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_feedback_bill_key ON public.customer_feedback (bill_key);

CREATE TABLE IF NOT EXISTS public.bill_page_events (
    bill_key TEXT NOT NULL,
    event TEXT NOT NULL CHECK (event IN ('view', 'review')),
    stage TEXT NOT NULL CHECK (stage IN ('requested', 'paid')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (bill_key, event)  -- counts bills, not taps
);
CREATE INDEX IF NOT EXISTS idx_bill_page_events_created_at ON public.bill_page_events (created_at DESC);

ALTER TABLE public.customer_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bill_page_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.customer_feedback, public.bill_page_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.customer_feedback, public.bill_page_events TO authenticated;
GRANT ALL ON public.customer_feedback, public.bill_page_events TO service_role;

DROP POLICY IF EXISTS "customer_feedback_backoffice_read" ON public.customer_feedback;
CREATE POLICY "customer_feedback_backoffice_read" ON public.customer_feedback
    FOR SELECT TO authenticated USING (public.is_backoffice_staff());

DROP POLICY IF EXISTS "bill_page_events_backoffice_read" ON public.bill_page_events;
CREATE POLICY "bill_page_events_backoffice_read" ON public.bill_page_events
    FOR SELECT TO authenticated USING (public.is_backoffice_staff());

-- The bill a token belongs to, if it is from the last day and was not cancelled.
CREATE OR REPLACE FUNCTION public.fn_bill_by_token(p_tracking_token TEXT)
RETURNS TABLE (bill_key TEXT, table_name TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT encode(sha256(convert_to(b.id::text, 'UTF8')), 'hex'), t.table_name::text
    FROM public.bookings b
    LEFT JOIN public.tables_layout t ON t.id = b.table_id
    WHERE length(p_tracking_token) >= 32
      AND b.tracking_token::text = p_tracking_token
      AND b.booking_time > now() - INTERVAL '24 hours'
      AND b.status NOT IN ('void', 'cancelled', 'no_show')
    ORDER BY b.booking_time DESC
    LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.fn_bill_by_token(TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.submit_customer_feedback(p_tracking_token TEXT, p_message TEXT, p_lang TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_message TEXT := btrim(COALESCE(p_message, ''), E' \t\r\n');
    v_bill RECORD;
    v_id UUID;
BEGIN
    IF v_message = '' THEN
        RETURN jsonb_build_object('success', false, 'reason', 'empty');
    END IF;
    IF char_length(v_message) > 1000 THEN
        RETURN jsonb_build_object('success', false, 'reason', 'too_long');
    END IF;

    SELECT * INTO v_bill FROM public.fn_bill_by_token(p_tracking_token);
    IF v_bill.bill_key IS NULL THEN
        RETURN jsonb_build_object('success', false, 'reason', 'bill_not_found');
    END IF;

    -- One sender at a time per bill, so two taps cannot both pass the count below
    PERFORM pg_advisory_xact_lock(hashtextextended(v_bill.bill_key, 0));
    IF (SELECT count(*) FROM public.customer_feedback f WHERE f.bill_key = v_bill.bill_key) >= 3 THEN
        RETURN jsonb_build_object('success', false, 'reason', 'too_many');
    END IF;

    INSERT INTO public.customer_feedback (bill_key, table_name, message, lang)
    VALUES (v_bill.bill_key, v_bill.table_name, v_message, left(p_lang, 5))
    RETURNING id INTO v_id;

    -- Never raises: the message is kept even when Telegram is off or unreachable
    PERFORM public.fn_telegram_dispatch('customer_feedback', jsonb_build_object('feedback_id', v_id));

    RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.log_bill_page_event(p_tracking_token TEXT, p_event TEXT, p_stage TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF p_event NOT IN ('view', 'review') OR p_stage NOT IN ('requested', 'paid') THEN
        RETURN;
    END IF;
    INSERT INTO public.bill_page_events (bill_key, event, stage)
    SELECT f.bill_key, p_event, p_stage FROM public.fn_bill_by_token(p_tracking_token) f
    ON CONFLICT (bill_key, event) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_customer_feedback(TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.log_bill_page_event(TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_customer_feedback(TEXT, TEXT, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.log_bill_page_event(TEXT, TEXT, TEXT) TO anon, authenticated, service_role;
