-- Bill lines the receive page remembers ("อ่านจากบิล" on /staff/stock/receive).
--
-- What: one table and four functions.
--   stock_bill_aliases            a bill line (by vendor + printed code, or vendor + name when no
--                                 code is printed) -> the stock item it is, or NULL = "not a stock
--                                 item, skip it", and how many counted units one bill unit adds.
--   stock_bill_key(text)          the key a bill text is stored under: ASCII letters lower-cased,
--                                 everything that is not a-z, 0-9 or the Thai block removed.
--   stock_bill_vendor_key(text)   'makro' for every Makro / CP Axtra spelling and branch, else
--                                 the vendor's key without company words and branch; '' -> 'other'.
--   stock_bill_aliases_for(p_vendor)          read this vendor's remembered lines
--   save_stock_bill_aliases(p_vendor, p_lines) remember what staff confirmed (after receive_stock
--                                 succeeded); confirmed_count goes up while the answer stays the
--                                 same and restarts at 1 when staff change it.
--   The two key functions are twins of billKey / vendorKey in src/utils/stockBillMatch.js and
--   supabase/functions/stock-bill-match/billMatch.ts. Change all three together.
--
-- Why: bill names ("BRAND item 500ก.") differ from the shop's stock names, and most items have
--   no Makro code saved, so plain matching fails. The edge function stock-bill-match asks Claude
--   once per bill; what staff confirm is kept here so the same line is matched without asking
--   next time.
--
-- Access: RLS on, no table grants to anon / authenticated. Read and write only through the two
--   SECURITY DEFINER functions, guarded by assert_stock_writer() (back-office staff, service
--   role, direct sessions). Touches no sales, POS or existing stock function or table.
-- Safe to re-run. Apply this file alone:
--   npx supabase db query --remote -f supabase/migrations/20261130100000_stock_bill_aliases.sql

BEGIN;

SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.stock_bill_aliases (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_key TEXT NOT NULL,
    code TEXT,
    name_key TEXT,
    bill_name TEXT,
    stock_item_id UUID REFERENCES public.stock_items(id) ON DELETE CASCADE,
    factor NUMERIC NOT NULL DEFAULT 1 CHECK (factor > 0),
    confirmed_count INT NOT NULL DEFAULT 1,
    last_confirmed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by UUID DEFAULT auth.uid(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT stock_bill_aliases_has_key CHECK (code IS NOT NULL OR name_key IS NOT NULL)
);

COMMENT ON TABLE public.stock_bill_aliases IS
    'Bill line -> stock item (NULL = not stock) remembered from staff-confirmed bill reads. Written by save_stock_bill_aliases only.';

CREATE UNIQUE INDEX IF NOT EXISTS stock_bill_aliases_vendor_code_key
    ON public.stock_bill_aliases (vendor_key, code) WHERE code IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS stock_bill_aliases_vendor_name_key
    ON public.stock_bill_aliases (vendor_key, name_key) WHERE code IS NULL;
CREATE INDEX IF NOT EXISTS stock_bill_aliases_item_idx
    ON public.stock_bill_aliases (stock_item_id);

ALTER TABLE public.stock_bill_aliases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.stock_bill_aliases FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.stock_bill_aliases TO service_role;

-- Keys --------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.stock_bill_key(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
    SELECT regexp_replace(
        translate(COALESCE(p_text, ''), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'),
        '[^a-z0-9\u0E00-\u0E7F]', '', 'g');
$$;

CREATE OR REPLACE FUNCTION public.stock_bill_vendor_key(p_vendor text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
DECLARE
    v_key TEXT := public.stock_bill_key(p_vendor);
    v_out TEXT;
    v_word TEXT;
BEGIN
    IF v_key = '' THEN
        RETURN 'other';
    END IF;
    -- Same list and order as MAKRO_MARKERS in stockBillMatch.js / billMatch.ts
    IF EXISTS (SELECT 1 FROM unnest(ARRAY[
        'makro', 'แม็คโคร', 'แมคโคร', 'แม็กโคร', 'แมกโคร',
        'ซีพีแอ็กซ์ตร้า', 'ซีพีแอกซ์ตร้า', 'ซีพีแอ็กซ์ตรา', 'cpaxtra', 'axtra'
    ]) AS m WHERE strpos(v_key, m) > 0) THEN
        RETURN 'makro';
    END IF;
    v_out := regexp_replace(v_key, 'สาขา.*$', '');
    -- Same list and order as COMPANY_WORDS
    FOREACH v_word IN ARRAY ARRAY['ห้างหุ้นส่วนจำกัด', 'สำนักงานใหญ่', 'บริษัท', 'จำกัด', 'มหาชน', 'หจก'] LOOP
        v_out := replace(v_out, v_word, '');
    END LOOP;
    RETURN CASE WHEN v_out = '' THEN v_key ELSE v_out END;
END;
$$;

REVOKE ALL ON FUNCTION public.stock_bill_key(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.stock_bill_vendor_key(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stock_bill_key(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.stock_bill_vendor_key(text) TO authenticated, service_role;

-- Read --------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.stock_bill_aliases_for(p_vendor text)
RETURNS TABLE(
    vendor_key text,
    code text,
    name_key text,
    bill_name text,
    stock_item_id uuid,
    factor numeric,
    confirmed_count int,
    last_confirmed_at timestamptz)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
    PERFORM public.assert_stock_writer();
    RETURN QUERY
    SELECT a.vendor_key, a.code, a.name_key, a.bill_name, a.stock_item_id, a.factor,
           a.confirmed_count, a.last_confirmed_at
    FROM public.stock_bill_aliases a
    WHERE a.vendor_key = public.stock_bill_vendor_key(p_vendor)
    ORDER BY a.confirmed_count DESC, a.last_confirmed_at DESC
    LIMIT 2000;
END;
$function$;

REVOKE ALL ON FUNCTION public.stock_bill_aliases_for(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stock_bill_aliases_for(text) TO authenticated, service_role;

-- Write -------------------------------------------------------------------------------------

-- p_lines: [{ code, name, stock_item_id (null = not stock), factor }], at most 300.
-- Lines with neither a code nor a name, an unknown item, or an unreadable factor are skipped
-- (counted in "skipped"), never an error: remembering must not undo a saved receipt.
CREATE OR REPLACE FUNCTION public.save_stock_bill_aliases(p_vendor text, p_lines jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_vendor TEXT := public.stock_bill_vendor_key(p_vendor);
    v_line JSONB;
    v_code TEXT;
    v_name TEXT;
    v_bill_name TEXT;
    v_item_text TEXT;
    v_item UUID;
    v_factor_text TEXT;
    v_factor NUMERIC;
    v_saved INT := 0;
    v_skipped INT := 0;
BEGIN
    PERFORM public.assert_stock_writer();
    IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN
        RAISE EXCEPTION 'save_stock_bill_aliases: p_lines must be an array';
    END IF;
    IF jsonb_array_length(p_lines) > 300 THEN
        RAISE EXCEPTION 'save_stock_bill_aliases: at most 300 lines';
    END IF;

    FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
        IF jsonb_typeof(v_line) <> 'object' THEN
            v_skipped := v_skipped + 1;
            CONTINUE;
        END IF;
        v_code := NULLIF(public.stock_bill_key(v_line->>'code'), '');
        v_bill_name := NULLIF(left(trim(COALESCE(v_line->>'name', '')), 200), '');
        v_name := NULLIF(public.stock_bill_key(v_bill_name), '');
        v_item_text := NULLIF(trim(COALESCE(v_line->>'stock_item_id', '')), '');
        v_factor_text := NULLIF(trim(COALESCE(v_line->>'factor', '')), '');

        IF v_code IS NULL AND v_name IS NULL THEN
            v_skipped := v_skipped + 1;
            CONTINUE;
        END IF;
        IF v_item_text IS NOT NULL AND v_item_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
            v_skipped := v_skipped + 1;
            CONTINUE;
        END IF;
        v_item := v_item_text::uuid;
        IF v_item IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.stock_items WHERE id = v_item) THEN
            v_skipped := v_skipped + 1;
            CONTINUE;
        END IF;
        IF v_factor_text IS NULL THEN
            v_factor := 1;
        ELSIF v_factor_text ~ '^[0-9]+(\.[0-9]+)?$' THEN
            v_factor := round(v_factor_text::numeric, 4);
        ELSE
            v_skipped := v_skipped + 1;
            CONTINUE;
        END IF;
        IF v_factor <= 0 OR v_factor > 100000 THEN
            v_skipped := v_skipped + 1;
            CONTINUE;
        END IF;

        IF v_code IS NOT NULL THEN
            INSERT INTO public.stock_bill_aliases AS a
                (vendor_key, code, name_key, bill_name, stock_item_id, factor)
            VALUES (v_vendor, v_code, v_name, v_bill_name, v_item, v_factor)
            ON CONFLICT (vendor_key, code) WHERE code IS NOT NULL DO UPDATE SET
                confirmed_count = CASE WHEN a.stock_item_id IS NOT DISTINCT FROM EXCLUDED.stock_item_id
                                        AND a.factor = EXCLUDED.factor
                                       THEN a.confirmed_count + 1 ELSE 1 END,
                stock_item_id = EXCLUDED.stock_item_id,
                factor = EXCLUDED.factor,
                name_key = COALESCE(EXCLUDED.name_key, a.name_key),
                bill_name = COALESCE(EXCLUDED.bill_name, a.bill_name),
                last_confirmed_at = now();
        ELSE
            INSERT INTO public.stock_bill_aliases AS a
                (vendor_key, code, name_key, bill_name, stock_item_id, factor)
            VALUES (v_vendor, NULL, v_name, v_bill_name, v_item, v_factor)
            ON CONFLICT (vendor_key, name_key) WHERE code IS NULL DO UPDATE SET
                confirmed_count = CASE WHEN a.stock_item_id IS NOT DISTINCT FROM EXCLUDED.stock_item_id
                                        AND a.factor = EXCLUDED.factor
                                       THEN a.confirmed_count + 1 ELSE 1 END,
                stock_item_id = EXCLUDED.stock_item_id,
                factor = EXCLUDED.factor,
                bill_name = COALESCE(EXCLUDED.bill_name, a.bill_name),
                last_confirmed_at = now();
        END IF;
        v_saved := v_saved + 1;
    END LOOP;

    RETURN jsonb_build_object('success', true, 'vendor_key', v_vendor, 'saved', v_saved, 'skipped', v_skipped);
END;
$function$;

REVOKE ALL ON FUNCTION public.save_stock_bill_aliases(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_stock_bill_aliases(text, jsonb) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
