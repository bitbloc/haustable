-- Fixture for supabase/tests/stock_live_deduction.pglite.mjs (generated 2026-11-28).
-- Tables: production DDL (columns, defaults, constraints, indexes, triggers) of the stock tables,
-- trimmed to what the stock functions use. Functions: production source as of 2026-11-28
-- (read-only dump), before 20261128150000_stock_live_deduction.sql. Stubs are marked STUB.
-- The reconciliation functions (pre-migration) are in stock_live_deduction_recon_pre.sql.

-- gen_random_uuid() is core since Postgres 13.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
END $$;

-- STUB: Supabase auth. test.role '' = cron / postgres, 'authenticated' = signed-in app user.
CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('test.role', true), '') $$;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('test.uid', true), '')::uuid $$;

-- STUB: pg_cron
CREATE SCHEMA IF NOT EXISTS cron;
CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, jobname text, schedule text, command text, active boolean DEFAULT true);
CREATE OR REPLACE FUNCTION cron.schedule(p_name text, p_schedule text, p_command text) RETURNS bigint LANGUAGE sql AS
$$ INSERT INTO cron.job (jobname, schedule, command) VALUES (p_name, p_schedule, p_command) RETURNING jobid $$;
-- pg_cron has two schedule() signatures, so to_regproc('cron.schedule') is NULL (ambiguous) on a real database.
CREATE OR REPLACE FUNCTION cron.schedule(p_schedule text, p_command text) RETURNS bigint LANGUAGE sql AS
$$ INSERT INTO cron.job (jobname, schedule, command) VALUES (NULL, p_schedule, p_command) RETURNING jobid $$;
CREATE OR REPLACE FUNCTION cron.unschedule(p_jobid bigint) RETURNS boolean LANGUAGE sql AS
$$ DELETE FROM cron.job WHERE jobid = p_jobid RETURNING true $$;

CREATE TABLE public.stock_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    category text NOT NULL,
    image_url text,
    current_quantity numeric DEFAULT 0,
    unit text NOT NULL,
    base_unit text,
    unit_config jsonb DEFAULT '{}'::jsonb,
    barcode text UNIQUE,
    display_order integer DEFAULT 0,
    min_stock_threshold double precision DEFAULT 0,
    reorder_point double precision DEFAULT 0,
    par_level double precision DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
    cost_price double precision DEFAULT 0,
    pack_size double precision DEFAULT 1,
    pack_unit text DEFAULT 'unit'::text,
    usage_unit text DEFAULT 'unit'::text,
    conversion_factor double precision DEFAULT 1,
    yield_percent double precision DEFAULT 100,
    is_base_recipe boolean DEFAULT false,
    fixed_cost numeric DEFAULT 0,
    fixed_cost_details jsonb DEFAULT '[]'::jsonb,
    is_fixed_cost_included boolean DEFAULT true,
    makro_id character varying,
    makro_sku character varying,
    item_type text NOT NULL DEFAULT 'raw'::text CHECK (item_type = ANY (ARRAY['raw'::text, 'prep'::text, 'recipe'::text])),
    prep_mode text CHECK (prep_mode IS NULL OR prep_mode = ANY (ARRAY['stocked'::text, 'passthrough'::text])),
    portion_yield_qty numeric CHECK (portion_yield_qty IS NULL OR portion_yield_qty > 0),
    track_mode text NOT NULL DEFAULT 'weekly'::text CHECK (track_mode = ANY (ARRAY['daily'::text, 'weekly'::text, 'none'::text])),
    recipe_folder_id uuid,
    is_sweetener boolean NOT NULL DEFAULT false
);

CREATE TABLE public.stock_transactions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    stock_item_id uuid REFERENCES public.stock_items(id) ON DELETE CASCADE,
    transaction_type text NOT NULL,
    quantity_change numeric NOT NULL,
    performed_by text,
    note text,
    created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
    balance_after numeric,
    reason text,
    ref_type text,
    ref_id text,
    shift_id text,
    unit_cost numeric,
    occurred_at timestamptz
);
CREATE INDEX idx_stock_tx_item_created ON public.stock_transactions (stock_item_id, created_at DESC);
CREATE UNIQUE INDEX uq_stock_tx_ref ON public.stock_transactions (ref_type, ref_id, stock_item_id, reason)
    WHERE ref_type IS NOT NULL AND ref_id IS NOT NULL;

CREATE TABLE public.sale_stock_shadow (
    id bigserial PRIMARY KEY,
    order_item_id bigint NOT NULL,
    booking_id uuid,
    menu_item_id bigint,
    stock_item_id uuid NOT NULL REFERENCES public.stock_items(id) ON DELETE CASCADE,
    source text NOT NULL CHECK (source = ANY (ARRAY['recipe'::text, 'option'::text, 'waste'::text])),
    quantity numeric NOT NULL,
    order_quantity numeric,
    sold_at timestamptz NOT NULL DEFAULT now(),
    computed_at timestamptz NOT NULL DEFAULT now(),
    voided_at timestamptz,
    removal_id bigint
);
CREATE INDEX idx_sale_stock_shadow_item_sold ON public.sale_stock_shadow (stock_item_id, sold_at) WHERE voided_at IS NULL;
CREATE INDEX idx_sale_stock_shadow_open ON public.sale_stock_shadow (order_item_id) WHERE voided_at IS NULL;
CREATE INDEX idx_sale_stock_shadow_removal ON public.sale_stock_shadow (removal_id) WHERE removal_id IS NOT NULL;

CREATE TABLE public.stock_deduction_settings (
    id boolean PRIMARY KEY DEFAULT true CHECK (id),
    mode text NOT NULL DEFAULT 'shadow'::text CHECK (mode = ANY (ARRAY['off'::text, 'shadow'::text])),
    updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.stock_deduction_settings (id, mode) VALUES (true, 'shadow');

CREATE TABLE public.stock_deduction_errors (
    id bigserial PRIMARY KEY,
    order_item_id bigint,
    message text,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.stock_count_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK (kind = ANY (ARRAY['opening'::text, 'spot'::text, 'closing'::text])),
    shop_day date NOT NULL,
    blind boolean NOT NULL DEFAULT false,
    performed_by text,
    note text,
    line_count integer NOT NULL DEFAULT 0,
    value_diff numeric NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.stock_count_lines (
    id bigserial PRIMARY KEY,
    session_id uuid NOT NULL REFERENCES public.stock_count_sessions(id) ON DELETE CASCADE,
    stock_item_id uuid NOT NULL REFERENCES public.stock_items(id) ON DELETE CASCADE,
    system_qty numeric,
    counted_qty numeric NOT NULL,
    diff numeric,
    unit_cost numeric,
    value_diff numeric,
    note text,
    UNIQUE (session_id, stock_item_id)
);

-- Trimmed: only the columns the stock functions read.
CREATE TABLE public.bookings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    status text,
    booking_type text,
    order_type text,
    source text,
    staff_remark text,
    table_id uuid
);
CREATE TABLE public.menu_items (id bigint PRIMARY KEY, name text);
CREATE TABLE public.order_items (
    id bigserial PRIMARY KEY,
    booking_id uuid REFERENCES public.bookings(id) ON DELETE CASCADE,
    menu_item_id bigint,
    quantity numeric DEFAULT 1,
    selected_options jsonb,
    channel text,
    status text,
    is_custom boolean DEFAULT false,
    name text,
    price_at_time numeric,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.order_item_removals (
    id bigserial PRIMARY KEY,
    order_item_id bigint NOT NULL,
    booking_id uuid,
    menu_item_id bigint,
    item_name text,
    quantity_before numeric NOT NULL,
    quantity_after numeric NOT NULL,
    quantity_removed numeric NOT NULL CHECK (quantity_removed > 0),
    unit_price numeric,
    selected_options jsonb,
    reason text NOT NULL CHECK (reason = ANY (ARRAY['not_made'::text, 'made_wasted'::text])),
    removed_by text,
    note text,
    removed_at timestamptz NOT NULL DEFAULT now(),
    cancelled_at timestamptz,
    source text,
    removed_by_id uuid,
    table_name text,
    destination text,
    slip_claimed_at timestamptz,
    slip_claimed_by text,
    slip_printed_at timestamptz
);

-- STUB: what one unit of a menu takes from stock (production: recipes, options, sets).
CREATE TABLE public.test_menu_usage (menu_item_id bigint, stock_item_id uuid, source text, qty numeric);
CREATE OR REPLACE FUNCTION public.stock_requirements_for_sale(p_menu_item_id bigint, p_quantity numeric, p_options jsonb, p_is_takeaway boolean DEFAULT false)
RETURNS TABLE(stock_item_id uuid, source text, stock_qty numeric) LANGUAGE sql STABLE AS
$$ SELECT u.stock_item_id, u.source, u.qty * p_quantity FROM public.test_menu_usage u WHERE u.menu_item_id = p_menu_item_id $$;

-- STUB: one counted unit = conversion_factor recipe units (production reads unit codes).
CREATE OR REPLACE FUNCTION public.stock_usage_per_count_unit(p_item public.stock_items) RETURNS numeric LANGUAGE sql IMMUTABLE AS
$$ SELECT COALESCE(NULLIF(p_item.conversion_factor, 0), 1)::numeric $$;

-- STUB: back-office checks read test.staff / test.admin.
CREATE OR REPLACE FUNCTION public.is_backoffice_staff() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT COALESCE(current_setting('test.staff', true), '') = '1' $$;
CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT COALESCE(current_setting('test.admin', true), '') = '1' $$;

-- STUB: purge implementation, orders part only (production checks a passcode, not copied here).
CREATE OR REPLACE FUNCTION public.purge_system_data_impl(p_category text, p_passcode text, p_reset_stock_qty boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
    IF p_category IN ('orders', 'all_operational') THEN
        DELETE FROM public.order_items;
        DELETE FROM public.bookings;
    END IF;
    RETURN jsonb_build_object('category', p_category);
END $$;


-- ===== production functions =====

CREATE OR REPLACE FUNCTION public.is_takeaway_sale(p_booking_id uuid, p_item_channel text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_b RECORD;
BEGIN
    IF lower(trim(COALESCE(p_item_channel, ''))) IN ('pickup', 'takeaway', 'delivery', 'lineman') THEN
        RETURN true;
    END IF;

    IF p_booking_id IS NULL THEN
        RETURN false;
    END IF;

    SELECT booking_type, order_type, source, staff_remark, table_id
    INTO v_b
    FROM public.bookings
    WHERE id = p_booking_id;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    IF lower(COALESCE(v_b.booking_type, '')) IN ('pickup', 'delivery', 'hausmade')
       OR lower(COALESCE(v_b.order_type, '')) LIKE '%pickup%'
       OR lower(COALESCE(v_b.source, '')) IN ('lineman', 'grab', 'delivery')
       OR lower(COALESCE(v_b.staff_remark, '')) LIKE '%lineman%'
       OR lower(COALESCE(v_b.staff_remark, '')) LIKE '%ออเดอร์กลับบ้าน%'
       OR lower(COALESCE(v_b.staff_remark, '')) LIKE '%walk-in pick-up%'
    THEN
        RETURN true;
    END IF;

    RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION public.stock_shop_day(p_at timestamp with time zone)
 RETURNS date
 LANGUAGE sql
 IMMUTABLE
AS $function$
    SELECT ((p_at AT TIME ZONE 'Asia/Bangkok') - interval '5 hours')::date;
$function$;

CREATE OR REPLACE FUNCTION public.stock_shop_day_start(p_day date)
 RETURNS timestamp with time zone
 LANGUAGE sql
 IMMUTABLE
AS $function$
    SELECT (p_day::timestamp + interval '5 hours') AT TIME ZONE 'Asia/Bangkok';
$function$;

CREATE OR REPLACE FUNCTION public.stock_count_unit_cost(p_item stock_items)
 RETURNS numeric
 LANGUAGE sql
 STABLE
AS $function$
    SELECT CASE
        WHEN p_item.item_type = 'prep' THEN COALESCE(p_item.cost_price, 0)::numeric
        ELSE COALESCE(p_item.cost_price, 0)::numeric
             / NULLIF(COALESCE(NULLIF(p_item.pack_size, 0), 1)::numeric
                      * COALESCE(NULLIF(p_item.conversion_factor, 0), 1)::numeric, 0)
             * public.stock_usage_per_count_unit(p_item)
    END;
$function$;

CREATE OR REPLACE FUNCTION public.assert_stock_writer()
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
    IF COALESCE(auth.role(), '') IN ('', 'service_role') OR public.is_backoffice_staff() THEN
        RETURN;
    END IF;
    RAISE EXCEPTION 'stock: back-office staff only' USING ERRCODE = '42501';
END;
$function$;

CREATE OR REPLACE FUNCTION public.handle_stock_transaction()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_old NUMERIC;
BEGIN
    IF COALESCE(current_setting('stock.ledger_writer', true), '') = '1' THEN
        RETURN NEW;
    END IF;

    NEW.occurred_at := COALESCE(NEW.occurred_at, NEW.created_at, now());

    SELECT COALESCE(current_quantity, 0)::numeric INTO v_old
    FROM public.stock_items WHERE id = NEW.stock_item_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN NEW;
    END IF;

    IF NEW.transaction_type = 'set' THEN
        -- The quantity itself was (or was not) changed by a direct update, which
        -- trigger 4b records. Counting this row's own number too would double it.
        IF COALESCE(NEW.quantity_change, 0) <> 0 THEN
            NEW.note := concat_ws(' | ', NEW.note, 'Δ' || NEW.quantity_change);
            NEW.quantity_change := 0;
        END IF;
        NEW.balance_after := v_old;
        NEW.reason := COALESCE(NEW.reason, 'count_adjust');
        RETURN NEW;
    END IF;

    NEW.balance_after := v_old + COALESCE(NEW.quantity_change, 0);
    NEW.reason := COALESCE(NEW.reason, CASE WHEN NEW.transaction_type = 'audit' THEN 'opening' ELSE 'adjust' END);

    PERFORM set_config('stock.ledger_writer', '1', true);
    UPDATE public.stock_items
    SET current_quantity = NEW.balance_after, updated_at = now()
    WHERE id = NEW.stock_item_id;
    PERFORM set_config('stock.ledger_writer', '', true);

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.log_direct_stock_quantity_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_old NUMERIC := 0;
    v_new NUMERIC := COALESCE(NEW.current_quantity, 0)::numeric;
BEGIN
    IF COALESCE(current_setting('stock.ledger_writer', true), '') = '1' THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' THEN
        v_old := COALESCE(OLD.current_quantity, 0)::numeric;
    END IF;
    IF v_new = v_old THEN
        RETURN NEW;
    END IF;

    PERFORM set_config('stock.ledger_writer', '1', true);
    INSERT INTO public.stock_transactions
        (stock_item_id, transaction_type, quantity_change, balance_after, reason, performed_by, note, occurred_at)
    VALUES
        (NEW.id, 'set', v_new - v_old, v_new,
         CASE WHEN TG_OP = 'INSERT' THEN 'opening' ELSE 'count_adjust' END,
         'System',
         CASE WHEN TG_OP = 'INSERT' THEN 'ยอดเริ่มต้นตอนสร้างรายการ' ELSE 'แก้ยอดโดยตรง (ไม่ผ่าน post_stock_movement)' END,
         now());
    PERFORM set_config('stock.ledger_writer', '', true);
    RETURN NEW;
END;
$function$;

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
    FROM public.stock_items WHERE id = p_item_id FOR UPDATE;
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

CREATE OR REPLACE FUNCTION public.stock_rebaseline_ledger()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_count INTEGER;
BEGIN
    PERFORM set_config('stock.ledger_writer', '1', true);
    WITH gap AS (
        SELECT si.id,
               COALESCE(si.current_quantity, 0)::numeric AS qty,
               COALESCE(si.current_quantity, 0)::numeric
                 - COALESCE((SELECT SUM(st.quantity_change) FROM public.stock_transactions st
                             WHERE st.stock_item_id = si.id), 0)::numeric AS diff
        FROM public.stock_items si
    ), ins AS (
        INSERT INTO public.stock_transactions
            (stock_item_id, transaction_type, quantity_change, balance_after, reason, performed_by, note, occurred_at)
        SELECT id, 'set', diff, qty, 'opening', 'System', 'ยอดยกมา (ตั้งต้น ledger)', now()
        FROM gap WHERE round(diff, 4) <> 0
        RETURNING 1
    )
    SELECT COUNT(*) INTO v_count FROM ins;
    PERFORM set_config('stock.ledger_writer', '', true);
    RETURN v_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.trg_fn_stock_tx_rebaseline()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
    PERFORM public.stock_rebaseline_ledger();
    RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.sync_stock_item_type()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
    IF TG_OP = 'INSERT' THEN
        -- Older callers only know is_base_recipe: treat as stocked prep, never hidden 'recipe'.
        IF NEW.item_type = 'raw' AND COALESCE(NEW.is_base_recipe, false) THEN
            NEW.item_type := 'prep';
        END IF;
    ELSIF NEW.item_type IS NOT DISTINCT FROM OLD.item_type
          AND NEW.is_base_recipe IS DISTINCT FROM OLD.is_base_recipe THEN
        -- Older callers toggled the homemade checkbox: switch between raw and stocked prep,
        -- never hidden 'recipe' (which wipes units and removes the item from /staff/stock).
        NEW.item_type := CASE WHEN COALESCE(NEW.is_base_recipe, false) THEN 'prep' ELSE 'raw' END;
    END IF;

    NEW.is_base_recipe := (NEW.item_type <> 'raw');

    IF NEW.item_type = 'prep' THEN
        NEW.prep_mode := COALESCE(NEW.prep_mode, 'stocked');

        -- A prep is counted in "สูตร": one spelling in the data (from 20261123211000).
        IF lower(COALESCE(NEW.unit, '')) IN ('portion', 'potion', 'สูตร')
           OR lower(COALESCE(NEW.pack_unit, '')) IN ('portion', 'potion', 'สูตร') THEN
            NEW.unit := 'portion';
            NEW.pack_unit := 'portion';
        END IF;

        IF TG_OP = 'UPDATE'
           AND NEW.portion_yield_qty IS NOT DISTINCT FROM OLD.portion_yield_qty
           AND NEW.conversion_factor IS DISTINCT FROM OLD.conversion_factor
           AND COALESCE(NEW.conversion_factor, 0) > 0 THEN
            -- Caller edited conversion_factor directly (e.g. StockItemForm): keep yield in sync.
            NEW.portion_yield_qty := round(NEW.conversion_factor::numeric, 4);
        ELSIF NEW.portion_yield_qty IS NULL AND COALESCE(NEW.conversion_factor, 0) > 1 THEN
            NEW.portion_yield_qty := round(NEW.conversion_factor::numeric, 4);
        END IF;
        IF NEW.portion_yield_qty IS NOT NULL THEN
            NEW.pack_size := 1;
            NEW.conversion_factor := NEW.portion_yield_qty;
        END IF;
    ELSE
        NEW.prep_mode := NULL;
        NEW.portion_yield_qty := NULL;
        IF NEW.item_type = 'recipe' THEN
            -- One unit of a per-glass / per-dish recipe is one serving.
            NEW.pack_size := 1;
            NEW.conversion_factor := 1;
            NEW.yield_percent := 100;
            NEW.usage_unit := 'unit';
            NEW.pack_unit := 'unit';
        END IF;
    END IF;

    IF TG_OP = 'UPDATE' AND NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
        NEW.updated_at := timezone('utc'::text, now());
    END IF;

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_sale_stock_shadow(p_order_item_id bigint, p_booking_id uuid, p_menu_item_id bigint, p_quantity numeric, p_options jsonb, p_sold_at timestamp with time zone, p_is_deleted boolean DEFAULT false, p_item_channel text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_is_takeaway BOOLEAN;
    v_bill_status TEXT;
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
        SELECT lower(COALESCE(b.status, '')) INTO v_bill_status
        FROM public.bookings b WHERE b.id = p_booking_id;
        IF v_bill_status IN ('void', 'cancelled') THEN
            RETURN;
        END IF;
    END IF;

    v_is_takeaway := public.is_takeaway_sale(p_booking_id, p_item_channel);

    INSERT INTO public.sale_stock_shadow
        (order_item_id, booking_id, menu_item_id, stock_item_id, source, quantity, order_quantity, sold_at)
    SELECT p_order_item_id, p_booking_id, p_menu_item_id, r.stock_item_id, r.source,
           round(SUM(r.stock_qty), 4), p_quantity, COALESCE(p_sold_at, now())
    FROM public.stock_requirements_for_sale(p_menu_item_id, COALESCE(p_quantity, 1), p_options, v_is_takeaway) r
    GROUP BY r.stock_item_id, r.source
    HAVING round(SUM(r.stock_qty), 4) <> 0;
END;
$function$;

CREATE OR REPLACE FUNCTION public.trg_fn_order_item_stock_shadow()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_mode TEXT;
    v_row JSONB;
    v_id BIGINT;
BEGIN
    SELECT mode INTO v_mode FROM public.stock_deduction_settings WHERE id;
    IF COALESCE(v_mode, 'off') = 'off' THEN
        RETURN NULL;
    END IF;

    v_row := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
    v_id := (v_row->>'id')::bigint;

    BEGIN
        PERFORM public.record_sale_stock_shadow(
            v_id,
            NULLIF(v_row->>'booking_id', '')::uuid,
            CASE WHEN COALESCE((v_row->>'is_custom')::boolean, false) THEN NULL
                 ELSE NULLIF(v_row->>'menu_item_id', '')::bigint END,
            COALESCE(NULLIF(v_row->>'quantity', '')::numeric, 1),
            v_row->'selected_options',
            NULLIF(v_row->>'created_at', '')::timestamptz,
            TG_OP = 'DELETE' OR COALESCE(v_row->>'status', '') IN ('void', 'cancelled'),
            NULLIF(v_row->>'channel', ''));
    EXCEPTION WHEN OTHERS THEN
        INSERT INTO public.stock_deduction_errors (order_item_id, message)
        VALUES (v_id, left(SQLERRM, 500));
    END;
    RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.trg_fn_booking_status_stock_shadow()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_mode TEXT;
    v_was BOOLEAN := lower(COALESCE(OLD.status, '')) IN ('void', 'cancelled');
    v_is BOOLEAN := lower(COALESCE(NEW.status, '')) IN ('void', 'cancelled');
    v_row JSONB;
BEGIN
    IF v_was = v_is THEN
        RETURN NULL;
    END IF;

    SELECT mode INTO v_mode FROM public.stock_deduction_settings WHERE id;
    IF COALESCE(v_mode, 'off') = 'off' THEN
        RETURN NULL;
    END IF;

    BEGIN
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
    EXCEPTION WHEN OTHERS THEN
        -- Voiding a bill must never fail because of stock bookkeeping.
        INSERT INTO public.stock_deduction_errors (order_item_id, message)
        VALUES (NULL, 'bill ' || NEW.id::text || ' status change: ' || left(SQLERRM, 400));
    END;
    RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.log_order_item_removal(p_order_item_id bigint, p_new_quantity numeric, p_reason text, p_removed_by text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_row JSONB;
    v_before NUMERIC;
    v_after NUMERIC;
    v_removed NUMERIC;
    v_menu BIGINT;
    v_name TEXT;
    v_id BIGINT;
    v_lines INT := 0;
BEGIN
    IF p_reason IS NULL OR p_reason NOT IN ('not_made', 'made_wasted') THEN
        RAISE EXCEPTION 'log_order_item_removal: unknown reason %', p_reason;
    END IF;

    SELECT to_jsonb(oi) INTO v_row
    FROM public.order_items oi
    WHERE oi.id = p_order_item_id
    FOR UPDATE;
    IF v_row IS NULL THEN
        RAISE EXCEPTION 'log_order_item_removal: order item % not found', p_order_item_id;
    END IF;

    v_before := COALESCE(NULLIF(v_row->>'quantity', '')::numeric, 1);
    v_after := GREATEST(COALESCE(p_new_quantity, 0), 0);
    v_removed := v_before - v_after;
    IF v_removed <= 0 THEN
        RAISE EXCEPTION 'log_order_item_removal: nothing removed (% -> %)', v_before, v_after;
    END IF;

    v_menu := CASE WHEN COALESCE((v_row->>'is_custom')::boolean, false) THEN NULL
                   ELSE NULLIF(v_row->>'menu_item_id', '')::bigint END;
    IF v_menu IS NOT NULL THEN
        SELECT mi.name INTO v_name FROM public.menu_items mi WHERE mi.id = v_menu;
    END IF;
    v_name := COALESCE(NULLIF(v_row->>'name', ''), NULLIF(v_row->>'item_name', ''), NULLIF(v_row->>'custom_name', ''), v_name);

    INSERT INTO public.order_item_removals
        (order_item_id, booking_id, menu_item_id, item_name, quantity_before, quantity_after,
         quantity_removed, unit_price, selected_options, reason, removed_by, note)
    VALUES
        (p_order_item_id, NULLIF(v_row->>'booking_id', '')::uuid, v_menu, v_name, v_before, v_after,
         v_removed, NULLIF(v_row->>'price_at_time', '')::numeric, v_row->'selected_options',
         p_reason, NULLIF(trim(p_removed_by), ''), NULLIF(trim(p_note), ''))
    RETURNING id INTO v_id;

    IF p_reason = 'made_wasted' AND v_menu IS NOT NULL THEN
        BEGIN
            INSERT INTO public.sale_stock_shadow
                (order_item_id, booking_id, menu_item_id, stock_item_id, source, quantity, order_quantity, sold_at, removal_id)
            SELECT p_order_item_id, NULLIF(v_row->>'booking_id', '')::uuid, v_menu, r.stock_item_id, 'waste',
                   round(SUM(r.stock_qty), 4), v_removed, now(), v_id
            FROM public.stock_requirements_for_sale(v_menu, v_removed, v_row->'selected_options') r
            GROUP BY r.stock_item_id
            HAVING round(SUM(r.stock_qty), 4) <> 0;
            GET DIAGNOSTICS v_lines = ROW_COUNT;
        EXCEPTION WHEN OTHERS THEN
            -- The removal itself is still recorded; a broken recipe must not block the bill.
            INSERT INTO public.stock_deduction_errors (order_item_id, message)
            VALUES (p_order_item_id, 'removal waste: ' || left(SQLERRM, 480));
        END;
    END IF;

    RETURN jsonb_build_object('success', true, 'removal_id', v_id,
                              'quantity_removed', v_removed, 'waste_lines', v_lines);
END;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_order_item_removal(p_removal_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_found BOOLEAN;
BEGIN
    UPDATE public.order_item_removals
    SET cancelled_at = now()
    WHERE id = p_removal_id AND cancelled_at IS NULL
    RETURNING true INTO v_found;

    UPDATE public.sale_stock_shadow
    SET voided_at = now()
    WHERE removal_id = p_removal_id AND voided_at IS NULL;

    RETURN jsonb_build_object('success', COALESCE(v_found, false));
END;
$function$;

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

CREATE OR REPLACE FUNCTION public.purge_system_data(p_category text, p_passcode text, p_reset_stock_qty boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Not authorized: owner/admin login required' USING ERRCODE = '42501';
    END IF;
    RETURN public.purge_system_data_impl(p_category, p_passcode, p_reset_stock_qty);
END;
$function$;


-- ===== production triggers =====
CREATE TRIGGER trg_sync_stock_item_type BEFORE INSERT OR UPDATE ON public.stock_items FOR EACH ROW EXECUTE FUNCTION sync_stock_item_type();
CREATE TRIGGER trg_stock_items_direct_qty AFTER INSERT OR UPDATE OF current_quantity ON public.stock_items FOR EACH ROW EXECUTE FUNCTION log_direct_stock_quantity_change();
CREATE TRIGGER trg_stock_transaction_sync BEFORE INSERT ON public.stock_transactions FOR EACH ROW EXECUTE FUNCTION handle_stock_transaction();
CREATE TRIGGER trg_stock_tx_rebaseline AFTER DELETE ON public.stock_transactions FOR EACH STATEMENT EXECUTE FUNCTION trg_fn_stock_tx_rebaseline();
CREATE TRIGGER trg_order_item_stock_shadow AFTER INSERT OR DELETE OR UPDATE OF menu_item_id, quantity, selected_options, channel, status, booking_id ON public.order_items FOR EACH ROW EXECUTE FUNCTION trg_fn_order_item_stock_shadow();
CREATE TRIGGER trg_booking_status_stock_shadow AFTER UPDATE OF status ON public.bookings FOR EACH ROW WHEN ((old.status IS DISTINCT FROM new.status)) EXECUTE FUNCTION trg_fn_booking_status_stock_shadow();
