-- Fixture for supabase/tests/record_menu_usage.pglite.mjs (generated 2026-11-29).
-- Loaded after stock_live_deduction_base.sql: replaces its STUB stock_requirements_for_sale
-- (test_menu_usage) and STUB stock_usage_per_count_unit with the production source of
-- 2026-11-29 (read-only dump), so menu recipes are exploded and unit-converted exactly as a
-- sale is. Tables: production columns of the recipe tables, trimmed to what these functions use.

ALTER TABLE public.menu_items
    ADD COLUMN IF NOT EXISTS category text,
    ADD COLUMN IF NOT EXISTS is_available boolean DEFAULT true;

CREATE TABLE public.recipe_ingredients (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz DEFAULT now(),
    parent_menu_item_id bigint,
    parent_stock_item_id uuid,
    ingredient_id uuid,
    quantity double precision NOT NULL,
    unit text,
    layer_order integer DEFAULT 0,
    order_scope text NOT NULL DEFAULT 'all'
);
CREATE TABLE public.option_choices (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    sweetener_factor numeric
);
CREATE TABLE public.option_choice_ingredients (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    choice_id uuid NOT NULL,
    menu_item_id bigint,
    stock_item_id uuid,
    quantity numeric NOT NULL,
    unit text,
    created_at timestamptz NOT NULL DEFAULT now(),
    linked_menu_item_id bigint,
    linked_choice_ids uuid[] NOT NULL DEFAULT '{}'::uuid[]
);
CREATE TABLE public.menu_set_components (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    set_menu_item_id bigint NOT NULL,
    component_menu_item_id bigint NOT NULL,
    quantity numeric NOT NULL DEFAULT 1,
    choice_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
    sort_order integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- The stub returned a different language; drop it so the production source replaces it cleanly.
DROP FUNCTION IF EXISTS public.stock_requirements_for_sale(bigint, numeric, jsonb, boolean);

-- ===== production functions =====

CREATE OR REPLACE FUNCTION public.stock_measure_base(p_code text)
 RETURNS TABLE(kind text, base numeric)
 LANGUAGE sql
 IMMUTABLE
AS $function$
    SELECT m.kind, m.base FROM (VALUES
        ('g', 'mass', 1::numeric), ('kg', 'mass', 1000), ('mg', 'mass', 0.001), ('ขีด', 'mass', 100),
        ('lb', 'mass', 453.592), ('oz', 'mass', 28.3495),
        ('ml', 'volume', 1), ('l', 'volume', 1000), ('oz_fl', 'volume', 29.5735),
        ('cup', 'volume', 240), ('tbsp', 'volume', 15), ('tsp', 'volume', 5)
    ) AS m(code, kind, base)
    WHERE m.code = p_code;
$function$;

CREATE OR REPLACE FUNCTION public.stock_unit_code(p_unit text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
    SELECT COALESCE(m.code, lower(trim(COALESCE(p_unit, '')))) FROM (SELECT 1) one
    LEFT JOIN (VALUES
        ('g', 'g'), ('กรัม', 'g'), ('ก.', 'g'), ('kg', 'kg'), ('กก.', 'kg'), ('กก', 'kg'), ('กิโลกรัม', 'kg'),
        ('mg', 'mg'), ('ขีด', 'ขีด'),
        ('ml', 'ml'), ('มล.', 'ml'), ('มล', 'ml'), ('มิลลิลิตร', 'ml'), ('l', 'l'), ('ลิตร', 'l'), ('ล.', 'l'),
        ('gallon', 'gallon'), ('แกลลอน', 'gallon'), ('แกลอน', 'gallon'),
        ('bottle', 'bottle'), ('ขวด', 'bottle'), ('can', 'can'), ('กระป๋อง', 'can'),
        ('pcs', 'pcs'), ('piece', 'pcs'), ('ชิ้น', 'pcs'),
        ('pack', 'pack'), ('แพ็ค', 'pack'), ('แพค', 'pack'), ('crate', 'crate'), ('ลัง', 'crate'),
        ('box', 'box'), ('กล่อง', 'box'), ('bag', 'bag'), ('ถุง', 'bag'), ('glass', 'glass'), ('แก้ว', 'glass'),
        ('portion', 'portion'), ('potion', 'portion'), ('สูตร', 'portion')
    ) AS m(name, code) ON m.name = lower(trim(COALESCE(p_unit, '')));
$function$;

CREATE OR REPLACE FUNCTION public.stock_usage_per_count_unit(p_item stock_items)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
AS $function$
    WITH u AS (
        SELECT public.stock_unit_code(p_item.pack_unit) AS pk,
               public.stock_unit_code(COALESCE(NULLIF(trim(p_item.unit), ''), p_item.pack_unit)) AS cu,
               public.stock_unit_code(p_item.usage_unit) AS uu,
               COALESCE(NULLIF(p_item.conversion_factor, 0), 1)::numeric AS f,
               COALESCE(p_item.pack_size, 0)::numeric AS ps
    )
    SELECT CASE
        WHEN cm.kind IS NOT NULL AND cm.kind = pm.kind THEN cm.base / pm.base * u.f
        WHEN u.cu = u.pk THEN u.f
        WHEN (pm.kind IS NOT NULL OR u.pk IN ('gallon', 'shot')) AND u.ps > 0 THEN u.ps * u.f
        WHEN u.ps > 0 AND u.cu <> u.uu THEN u.ps * u.f
        ELSE u.f
    END
    FROM u
    LEFT JOIN LATERAL public.stock_measure_base(u.pk) pm ON true
    LEFT JOIN LATERAL public.stock_measure_base(u.cu) cm ON true;
$function$;

CREATE OR REPLACE FUNCTION public.option_sweetener_factor(p_choice_ids uuid[])
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_factor NUMERIC := 1;
    v_f NUMERIC;
BEGIN
    IF p_choice_ids IS NULL OR cardinality(p_choice_ids) = 0 THEN
        RETURN 1;
    END IF;
    FOR v_f IN
        SELECT oc.sweetener_factor FROM public.option_choices oc
        WHERE oc.id = ANY (p_choice_ids) AND oc.sweetener_factor IS NOT NULL
    LOOP
        v_factor := v_factor * v_f;
    END LOOP;
    RETURN v_factor;
END;
$function$;

CREATE OR REPLACE FUNCTION public.stock_recipe_requirements(p_item_id uuid, p_usage_qty numeric, p_depth integer DEFAULT 0)
 RETURNS TABLE(stock_item_id uuid, stock_qty numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_item public.stock_items%ROWTYPE;
    v_per_portion NUMERIC;
    r RECORD;
BEGIN
    IF p_depth > 8 THEN
        RAISE EXCEPTION 'stock_recipe_requirements: recipe nesting too deep (loop?) at item %', p_item_id;
    END IF;

    SELECT * INTO v_item FROM public.stock_items WHERE id = p_item_id;
    IF NOT FOUND OR p_usage_qty IS NULL OR p_usage_qty = 0 THEN
        RETURN;
    END IF;

    IF v_item.item_type = 'raw' OR (v_item.item_type = 'prep' AND v_item.prep_mode = 'stocked') THEN
        -- A stocked prep with no measured yield cannot say how many portions 30 ml is:
        -- take nothing off rather than 30 portions (the stock health page lists these)
        IF v_item.item_type = 'prep' AND COALESCE(v_item.portion_yield_qty, 0) <= 0 THEN
            RETURN;
        END IF;
        stock_item_id := v_item.id;
        stock_qty := p_usage_qty
            / NULLIF(CASE WHEN v_item.item_type = 'prep' THEN COALESCE(NULLIF(v_item.conversion_factor, 0), 1)::numeric
                          ELSE public.stock_usage_per_count_unit(v_item) END, 0)
            / (LEAST(GREATEST(COALESCE(v_item.yield_percent, 100), 1), 100)::numeric / 100);
        RETURN NEXT;
        RETURN;
    END IF;

    IF v_item.item_type = 'recipe' THEN
        v_per_portion := 1;
    ELSE
        v_per_portion := COALESCE(NULLIF(v_item.portion_yield_qty, 0),
                                  COALESCE(NULLIF(v_item.pack_size, 0), 1)::numeric
                                * COALESCE(NULLIF(v_item.conversion_factor, 0), 1)::numeric);
    END IF;

    FOR r IN
        SELECT ri.ingredient_id, ri.quantity::numeric AS quantity
        FROM public.recipe_ingredients ri
        WHERE ri.parent_stock_item_id = v_item.id AND ri.ingredient_id IS NOT NULL
    LOOP
        RETURN QUERY
            SELECT * FROM public.stock_recipe_requirements(
                r.ingredient_id, r.quantity * p_usage_qty / v_per_portion, p_depth + 1);
    END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.stock_requirements_for_menu_recipe(p_menu_item_id bigint, p_quantity numeric, p_factor numeric DEFAULT 1, p_is_takeaway boolean DEFAULT false)
 RETURNS TABLE(stock_item_id uuid, stock_qty numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    r RECORD;
    v_takeaway BOOLEAN := COALESCE(p_is_takeaway, false);
    v_factor NUMERIC := COALESCE(p_factor, 1);
BEGIN
    IF p_menu_item_id IS NULL OR COALESCE(p_quantity, 0) = 0 THEN
        RETURN;
    END IF;

    FOR r IN
        SELECT ri.ingredient_id,
               ri.quantity::numeric * CASE WHEN si.is_sweetener THEN v_factor ELSE 1 END AS quantity
        FROM public.recipe_ingredients ri
        JOIN public.stock_items si ON si.id = ri.ingredient_id
        WHERE ri.parent_menu_item_id = p_menu_item_id
          AND ri.ingredient_id IS NOT NULL
          AND (
              COALESCE(ri.order_scope, 'all') = 'all'
              OR (v_takeaway AND ri.order_scope = 'takeaway')
              OR (NOT v_takeaway AND ri.order_scope = 'dine_in')
          )
    LOOP
        RETURN QUERY
            SELECT q.stock_item_id, q.stock_qty
            FROM public.stock_recipe_requirements(r.ingredient_id, r.quantity * p_quantity, 1) q;
    END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.stock_requirements_for_choice(p_choice_id uuid, p_menu_item_id bigint, p_quantity numeric, p_factor numeric DEFAULT 1, p_is_takeaway boolean DEFAULT false, p_depth integer DEFAULT 0)
 RETURNS TABLE(stock_item_id uuid, stock_qty numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    r RECORD;
    v_has_specific BOOLEAN;
    v_fixed UUID;
    v_factor NUMERIC := COALESCE(p_factor, 1);
    v_linked_factor NUMERIC;
BEGIN
    IF p_choice_id IS NULL OR COALESCE(p_quantity, 0) = 0 THEN
        RETURN;
    END IF;

    SELECT EXISTS (SELECT 1 FROM public.option_choice_ingredients oci
                   WHERE oci.choice_id = p_choice_id AND oci.menu_item_id = p_menu_item_id)
    INTO v_has_specific;

    FOR r IN
        SELECT oci.stock_item_id AS item_id,
               oci.linked_menu_item_id AS linked_id,
               oci.quantity::numeric AS quantity,
               COALESCE(oci.linked_choice_ids, '{}') AS linked_choice_ids
        FROM public.option_choice_ingredients oci
        WHERE oci.choice_id = p_choice_id
          AND (CASE WHEN v_has_specific THEN oci.menu_item_id = p_menu_item_id
                    ELSE oci.menu_item_id IS NULL END)
    LOOP
        IF r.item_id IS NOT NULL THEN
            RETURN QUERY
                SELECT q.stock_item_id, q.stock_qty
                FROM public.stock_items si
                CROSS JOIN LATERAL public.stock_recipe_requirements(
                    r.item_id,
                    r.quantity * CASE WHEN si.is_sweetener THEN v_factor ELSE 1 END * p_quantity,
                    1
                ) q
                WHERE si.id = r.item_id;
        ELSIF r.linked_id IS NOT NULL THEN
            v_linked_factor := v_factor * public.option_sweetener_factor(r.linked_choice_ids);
            RETURN QUERY
                SELECT q.stock_item_id, q.stock_qty
                FROM public.stock_requirements_for_menu_recipe(
                    r.linked_id, r.quantity * p_quantity, v_linked_factor, p_is_takeaway) q;
            IF COALESCE(p_depth, 0) < 1 THEN
                FOREACH v_fixed IN ARRAY r.linked_choice_ids
                LOOP
                    RETURN QUERY
                        SELECT q.stock_item_id, q.stock_qty
                        FROM public.stock_requirements_for_choice(
                            v_fixed, r.linked_id, r.quantity * p_quantity,
                            v_linked_factor, p_is_takeaway, COALESCE(p_depth, 0) + 1) q;
                END LOOP;
            END IF;
        END IF;
    END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.stock_requirements_for_sale(p_menu_item_id bigint, p_quantity numeric, p_options jsonb, p_is_takeaway boolean DEFAULT false)
 RETURNS TABLE(stock_item_id uuid, source text, stock_qty numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    r RECORD;
    v_choice UUID;
    v_choices UUID[] := ARRAY[]::UUID[];
    v_factor NUMERIC := 1;
    v_component_factor NUMERIC;
    v_takeaway BOOLEAN := COALESCE(p_is_takeaway, false);
BEGIN
    IF p_menu_item_id IS NULL OR COALESCE(p_quantity, 0) = 0 THEN
        RETURN;
    END IF;

    -- Chosen option ids (only entries carrying a real choice_id count)
    IF p_options IS NOT NULL AND jsonb_typeof(p_options) = 'array' THEN
        SELECT COALESCE(array_agg(DISTINCT (o->>'choice_id')::uuid), ARRAY[]::UUID[]) INTO v_choices
        FROM jsonb_array_elements(p_options) o
        WHERE jsonb_typeof(o) = 'object'
          AND (o->>'choice_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
    END IF;

    v_factor := public.option_sweetener_factor(v_choices);

    -- 1. The menu's own recipe
    RETURN QUERY
        SELECT q.stock_item_id, 'recipe'::text, q.stock_qty
        FROM public.stock_requirements_for_menu_recipe(p_menu_item_id, p_quantity, v_factor, v_takeaway) q;

    -- 2. A set: the recipe of every menu in it, with the choices the set fixes on each
    FOR r IN
        SELECT c.component_menu_item_id AS component_id,
               c.quantity::numeric AS quantity,
               COALESCE(c.choice_ids, '{}') AS choice_ids
        FROM public.menu_set_components c
        WHERE c.set_menu_item_id = p_menu_item_id
        ORDER BY c.sort_order, c.created_at
    LOOP
        v_component_factor := public.option_sweetener_factor(r.choice_ids);
        RETURN QUERY
            SELECT q.stock_item_id, 'recipe'::text, q.stock_qty
            FROM public.stock_requirements_for_menu_recipe(
                r.component_id, r.quantity * p_quantity, v_component_factor, v_takeaway) q;
        FOREACH v_choice IN ARRAY r.choice_ids
        LOOP
            RETURN QUERY
                SELECT q.stock_item_id, 'recipe'::text, q.stock_qty
                FROM public.stock_requirements_for_choice(
                    v_choice, r.component_id, r.quantity * p_quantity,
                    v_component_factor, v_takeaway, 0) q;
        END LOOP;
    END LOOP;

    -- 3. Options the customer chose
    FOREACH v_choice IN ARRAY v_choices
    LOOP
        RETURN QUERY
            SELECT q.stock_item_id, 'option'::text, q.stock_qty
            FROM public.stock_requirements_for_choice(
                v_choice, p_menu_item_id, p_quantity, v_factor, v_takeaway, 0) q;
    END LOOP;
END;
$function$;

