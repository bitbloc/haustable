-- Customer pages stop reading and editing bookings / order_items / profiles directly.
-- ADDITIVE ONLY: nothing is closed here, so it is safe to apply while the shop is open.
-- 20261227130000_close_public_booking_access.sql removes the public access once the site uses these.
--
-- Rules for every function below
--   * no customer name, phone, address, slip or free-text remark is ever returned with a bill
--   * a phone that only knows the table number sees what is on the table (as anyone sitting there does)
--   * the member on a bill is reported as yes / no; the id is echoed only to the phone that already has it

-- ---------------------------------------------------------------------------------------------
-- Internal: one bill as the customer pages read it. Not callable from the API.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_customer_bill_json(p_booking public.bookings, p_member_id uuid, p_with_token boolean)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $$
    SELECT jsonb_build_object(
        'id', p_booking.id,
        'table_id', p_booking.table_id,
        'status', p_booking.status,
        'booking_type', p_booking.booking_type,
        'booking_time', p_booking.booking_time,
        'created_at', p_booking.created_at,
        'updated_at', p_booking.updated_at,
        'pax', p_booking.pax,
        'total_amount', p_booking.total_amount,
        'deposit_amount', p_booking.deposit_amount,
        'xhaus_earned', p_booking.xhaus_earned,
        'has_member', p_booking.user_id IS NOT NULL,
        'user_id', CASE WHEN p_booking.user_id IS NOT NULL
                         AND (p_booking.user_id = p_member_id OR p_booking.user_id = auth.uid())
                        THEN p_booking.user_id END,
        -- The token also opens the tracking page, which shows contact details. A bill that carries a
        -- contact (a reservation) gives it only to a phone that already has it.
        'tracking_token', CASE WHEN p_with_token
                                 OR COALESCE(p_booking.pickup_contact_phone, p_booking.customer_phone, p_booking.phone_number,
                                             p_booking.pickup_contact_name, p_booking.customer_name, '') = ''
                               THEN p_booking.tracking_token END,
        -- Only the two tags the pages look for; staff remarks stay inside the shop
        'staff_remark', concat_ws(' ',
            CASE WHEN p_booking.staff_remark LIKE '%[CALL_BILL]%' THEN '[CALL_BILL]' END,
            CASE WHEN p_booking.staff_remark LIKE '%[CALL_STAFF]%' THEN '[CALL_STAFF]' END),
        'tables_layout', (SELECT jsonb_build_object('id', t.id, 'table_name', t.table_name)
                          FROM public.tables_layout t WHERE t.id = p_booking.table_id),
        'order_items', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', oi.id,
                       'menu_item_id', oi.menu_item_id,
                       'quantity', oi.quantity,
                       'price_at_time', oi.price_at_time,
                       'status', oi.status,
                       'selected_options', oi.selected_options,
                       'custom_name', oi.custom_name,
                       'is_custom', oi.is_custom,
                       'created_at', oi.created_at,
                       'menu_items', CASE WHEN m.id IS NOT NULL THEN jsonb_build_object(
                           'id', m.id, 'name', m.name, 'name_en', m.name_en, 'name_zh', m.name_zh,
                           'name_lo', m.name_lo, 'image_url', m.image_url) END
                   ) ORDER BY oi.id)
            FROM public.order_items oi
            LEFT JOIN public.menu_items m ON m.id = oi.menu_item_id
            WHERE oi.booking_id = p_booking.id
        ), '[]'::jsonb)
    );
$$;

-- The open bill on a table. With a token, that exact bill comes first (it may be a reservation).
-- Without one, an advance reservation that has not been seated is never returned.
CREATE OR REPLACE FUNCTION public.customer_table_bill(
    p_table_id bigint, p_tracking_token text DEFAULT NULL, p_member_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_row public.bookings;
BEGIN
    IF length(COALESCE(p_tracking_token, '')) >= 32 THEN
        SELECT b.* INTO v_row
        FROM public.bookings b
        WHERE b.tracking_token = p_tracking_token
          AND b.table_id = p_table_id
          AND b.status IN ('pending', 'confirmed', 'seated', 'preparing', 'ready')
          AND b.booking_time >= now() - INTERVAL '16 hours'
        ORDER BY b.booking_time DESC
        LIMIT 1;
        IF v_row.id IS NOT NULL THEN
            RETURN public.fn_customer_bill_json(v_row, p_member_id, true);
        END IF;
    END IF;

    SELECT b.* INTO v_row
    FROM public.bookings b
    WHERE b.table_id = p_table_id
      AND b.status IN ('pending', 'confirmed', 'seated', 'preparing', 'ready')
      AND NOT (b.status IN ('pending', 'confirmed') AND COALESCE(b.booking_type, '') = 'dine_in')
      AND b.booking_time >= now() - INTERVAL '16 hours'
    ORDER BY b.booking_time DESC
    LIMIT 1;
    IF v_row.id IS NULL THEN
        RETURN NULL;
    END IF;
    RETURN public.fn_customer_bill_json(v_row, p_member_id, false);
END;
$$;

-- A bill this phone was following, by its token or its id (both unguessable), whatever its status is now.
-- The page needs to tell "paid" from "cancelled by staff".
CREATE OR REPLACE FUNCTION public.customer_followed_bill(
    p_tracking_token text DEFAULT NULL, p_booking_id uuid DEFAULT NULL, p_member_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_row public.bookings;
    v_by_token boolean := length(COALESCE(p_tracking_token, '')) >= 32;
BEGIN
    IF NOT v_by_token AND p_booking_id IS NULL THEN
        RETURN NULL;
    END IF;
    SELECT b.* INTO v_row
    FROM public.bookings b
    WHERE CASE WHEN v_by_token THEN b.tracking_token = p_tracking_token ELSE b.id = p_booking_id END
      AND b.booking_time >= now() - INTERVAL '24 hours'
    ORDER BY b.booking_time DESC
    LIMIT 1;
    IF v_row.id IS NULL THEN
        RETURN NULL;
    END IF;
    RETURN public.fn_customer_bill_json(v_row, p_member_id, v_by_token);
END;
$$;

-- "Call staff" / "ask for the bill" on an open bill.
CREATE OR REPLACE FUNCTION public.customer_call_from_bill(p_booking_id uuid, p_kind text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_tag text := CASE p_kind WHEN 'bill' THEN '[CALL_BILL]' WHEN 'staff' THEN '[CALL_STAFF]' END;
    v_remark text;
    v_base text;
BEGIN
    IF v_tag IS NULL THEN
        RAISE EXCEPTION 'customer_call_from_bill: unknown kind';
    END IF;
    SELECT COALESCE(b.staff_remark, '') INTO v_remark
    FROM public.bookings b
    WHERE b.id = p_booking_id
      AND b.status IN ('pending', 'confirmed', 'seated', 'preparing', 'ready')
      AND b.booking_time >= now() - INTERVAL '16 hours'
    FOR UPDATE;
    IF NOT FOUND THEN
        RETURN false;
    END IF;

    v_base := btrim(replace(v_remark, v_tag, ''));
    -- A repeated call clears the tag first, so the POS sees a change and rings again
    IF position(v_tag IN v_remark) > 0 THEN
        UPDATE public.bookings SET staff_remark = v_base WHERE id = p_booking_id;
    END IF;
    UPDATE public.bookings SET staff_remark = btrim(v_tag || ' ' || v_base) WHERE id = p_booking_id;
    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.customer_set_pax(p_booking_id uuid, p_pax integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    IF p_pax IS NULL OR p_pax < 1 OR p_pax > 100 THEN
        RETURN false;
    END IF;
    UPDATE public.bookings SET pax = p_pax
    WHERE id = p_booking_id
      AND status IN ('pending', 'confirmed', 'seated', 'preparing', 'ready')
      AND booking_time >= now() - INTERVAL '16 hours';
    RETURN FOUND;
END;
$$;

-- Only ever claims an open bill that has no member; the row lock settles two phones racing.
CREATE OR REPLACE FUNCTION public.customer_join_bill(p_booking_id uuid, p_member_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_member_id) THEN
        RETURN false;
    END IF;
    UPDATE public.bookings SET user_id = p_member_id
    WHERE id = p_booking_id
      AND user_id IS NULL
      AND status IN ('pending', 'confirmed', 'seated', 'preparing', 'ready')
      AND booking_time >= now() - INTERVAL '16 hours';
    RETURN FOUND;
END;
$$;

-- An order sent without a confirmed location waits for staff. Needs the token the order returned.
CREATE OR REPLACE FUNCTION public.customer_mark_unverified(p_tracking_token text, p_note text DEFAULT '')
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_note text := left(btrim(COALESCE(p_note, '')), 500);
BEGIN
    IF length(COALESCE(p_tracking_token, '')) < 32 THEN
        RETURN false;
    END IF;
    UPDATE public.bookings
    SET status = 'pending',
        staff_remark = '[QR:AUTO-SUBMIT] [GPS_UNVERIFIED] [WAITING_APPROVAL]'
                       || CASE WHEN v_note <> '' THEN ' [NOTE: ' || v_note || ']' ELSE '' END
    WHERE tracking_token = p_tracking_token
      AND source = 'qr'
      AND status IN ('pending', 'seated')
      AND booking_time >= now() - INTERVAL '16 hours';
    RETURN FOUND;
END;
$$;

-- ---------------------------------------------------------------------------------------------
-- Tracking page (the link the customer got after booking)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.customer_arrived(p_tracking_token text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    IF length(COALESCE(p_tracking_token, '')) < 32 THEN
        RETURN false;
    END IF;
    UPDATE public.bookings
    SET customer_note = btrim(regexp_replace(COALESCE(customer_note, ''), '\s*\[CUSTOMER_ARRIVED\][^\n]*', '', 'gi')
                              || E'\n[CUSTOMER_ARRIVED] Customer arrived at shop ('
                              || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'HH24:MI:SS') || ')', E' \n'),
        staff_remark = btrim(regexp_replace(COALESCE(staff_remark, ''), '\s*\[CUSTOMER_ARRIVED\]', '', 'gi')
                             || ' [CUSTOMER_ARRIVED]')
    WHERE tracking_token = p_tracking_token
      AND status IN ('pending', 'confirmed', 'approved', 'paid', 'seated', 'preparing', 'ready')
      AND (token_expires_at IS NULL OR token_expires_at > now());
    RETURN FOUND;
END;
$$;

-- Same rule as the button on the page: before the booking time, 24 h ahead when a deposit was paid.
CREATE OR REPLACE FUNCTION public.customer_cancel_booking(p_tracking_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_row public.bookings;
BEGIN
    IF length(COALESCE(p_tracking_token, '')) < 32 THEN
        RETURN jsonb_build_object('success', false, 'reason', 'not_found');
    END IF;
    SELECT b.* INTO v_row FROM public.bookings b
    WHERE b.tracking_token = p_tracking_token
    FOR UPDATE;
    IF v_row.id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'reason', 'not_found');
    END IF;
    IF v_row.status NOT IN ('pending', 'confirmed', 'approved', 'paid') THEN
        RETURN jsonb_build_object('success', false, 'reason', 'status');
    END IF;
    -- plpgsql ends an IF condition at the first THEN, so the CASE needs its parentheses
    IF v_row.booking_time <= (now() + CASE
        WHEN COALESCE(v_row.deposit_amount, 0) > 0 OR v_row.payment_slip_url IS NOT NULL
        THEN INTERVAL '24 hours' ELSE INTERVAL '0' END) THEN
        RETURN jsonb_build_object('success', false, 'reason', 'too_late');
    END IF;

    UPDATE public.bookings SET status = 'cancelled' WHERE id = v_row.id;
    PERFORM public.refund_booking_loyalty(v_row.id);
    RETURN jsonb_build_object('success', true);
END;
$$;

-- ---------------------------------------------------------------------------------------------
-- Which tables are taken, for the booking page and the /link page. Times and states only.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.table_occupancy(p_from timestamptz, p_to timestamptz, p_table_id bigint DEFAULT NULL)
RETURNS TABLE (table_id bigint, booking_time timestamptz, end_time timestamptz, booking_type text,
               status text, source text, deposit_amount numeric)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
    SELECT b.table_id, b.booking_time, b.end_time, b.booking_type, b.status,
           split_part(COALESCE(b.source, ''), ':', 1),
           CASE WHEN COALESCE(b.deposit_amount, 0) > 0 THEN 1 ELSE 0 END::numeric
    FROM public.bookings b
    WHERE b.table_id IS NOT NULL
      AND b.booking_time BETWEEN p_from AND LEAST(p_to, p_from + INTERVAL '3 days')
      AND b.status IN ('pending', 'confirmed', 'seated', 'preparing', 'ready', 'approved', 'paid')
      AND (p_table_id IS NULL OR b.table_id = p_table_id);
$$;

-- ---------------------------------------------------------------------------------------------
-- Member card: the front of a stamp card, for someone who gives the full phone number or holds the id.
-- Same fields as src/utils/memberCardFields.js.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_member_card_json(p public.profiles)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
    SELECT jsonb_build_object(
        'id', p.id, 'display_name', p.display_name, 'nickname', p.nickname, 'phone_number', p.phone_number,
        'xhaus_balance', p.xhaus_balance, 'drink_stamp_count', p.drink_stamp_count,
        'free_drink_quota', p.free_drink_quota, 'current_tier', p.current_tier);
$$;

CREATE OR REPLACE FUNCTION public.member_card(p_member_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
    SELECT public.fn_member_card_json(p) FROM public.profiles p WHERE p.id = p_member_id;
$$;

CREATE OR REPLACE FUNCTION public.member_card_by_phone(p_phone text)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
    SELECT public.fn_member_card_json(p)
    FROM public.profiles p
    WHERE length(regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g')) BETWEEN 9 AND 15
      AND regexp_replace(COALESCE(p.phone_number, ''), '\D', '', 'g') = regexp_replace(p_phone, '\D', '', 'g')
    ORDER BY p.created_at
    LIMIT 1;
$$;

-- ---------------------------------------------------------------------------------------------
-- Who may add items to a bill without being staff: the page that has just created the booking.
-- Used by the insert policy in the closing migration.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_add_items_to_new_booking(p_booking_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.bookings b
        WHERE b.id = p_booking_id
          AND b.status IN ('pending', 'confirmed')
          AND b.created_at > now() - INTERVAL '15 minutes'
    );
$$;

REVOKE ALL ON FUNCTION public.fn_customer_bill_json(public.bookings, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_member_card_json(public.profiles) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.customer_table_bill(bigint, text, uuid),
    public.customer_followed_bill(text, uuid, uuid),
    public.customer_call_from_bill(uuid, text),
    public.customer_set_pax(uuid, integer),
    public.customer_join_bill(uuid, uuid),
    public.customer_mark_unverified(text, text),
    public.customer_arrived(text),
    public.customer_cancel_booking(text),
    public.table_occupancy(timestamptz, timestamptz, bigint),
    public.member_card(uuid),
    public.member_card_by_phone(text),
    public.can_add_items_to_new_booking(uuid)
TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
