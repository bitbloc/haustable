-- Sweetness of the drink in a set, and a sweetness recipe per menu (2026-12-06)
--
-- A rice + drink set had one option group (the drink). Customers typed the sweetness into the
-- note, so the bar read free text and stock always deducted the normal recipe.
--
-- 1. A sweetness level can carry its own stock rules for one menu
--    (option_choice_ingredients rows with that menu_item_id). ชาไทย หวานน้อย is not half of the
--    normal recipe: it swaps the sweetened base for black tea base, milk, milk mix and creamer.
--    These rows are amounts for that level as written: the level's multiplier is NOT applied
--    to them. The multiplier still scales the sweetener lines of the recipe and of the other
--    options, exactly as before. No such row existed before this file, so no past sale changes.
--
-- 2. On a set, the sweetness the customer picked follows the drink: its rules written for the
--    drink's own menu are deducted too (the multiplier already reached the drink's recipe).
--
-- 3. menu_choice_follow_ups(): which choices lead to a second question. A choice that deducts
--    another menu's recipe (the set drink) asks that menu's sweetness group, unless the rule
--    already fixes a level. Read by the order sheet on the customer page, the POS and the
--    staff page, which cannot read option_choice_ingredients (back-office only). Ids only.
--
-- 4. Which level is preselected: option_choices.is_default for the group, and
--    menu_items.option_defaults {group_id: choice_id} for one menu. Until now the first
--    choice in display order was preselected, which is "ไม่หวาน".
--
-- 5. Data (owner, 2026-12-06): หวานปกติ is the default level; อเมริกาโน่ and แอโร่กาโน่ stay
--    on ไม่หวาน; sweetness recipes of ชาไทย (เย็น, ร้อน), อเมริกาโน่ and แอโร่กาโน่.
--
-- POS: nothing here can stop an order. The two new columns have constant defaults (no table
-- rewrite). Both order_items triggers that reach the stock functions swallow their errors.
--
-- Apply this file alone:
--   npx supabase db query --remote --yes -f supabase/migrations/20261206120000_set_drink_sweetness.sql
-- Safe to re-run (seed rows never overwrite what was edited since).

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. Preselected choice
-- ------------------------------------------------------------------------------
ALTER TABLE public.option_choices
    ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT false;
COMMENT ON COLUMN public.option_choices.is_default IS
  'Preselected when the group is required and single-choice. None marked = the first available choice.';

ALTER TABLE public.menu_items
    ADD COLUMN IF NOT EXISTS option_defaults JSONB NOT NULL DEFAULT '{}'::jsonb;
COMMENT ON COLUMN public.menu_items.option_defaults IS
  'Preselected choice of an option group for this menu only: {"<option_group_id>": "<choice_id>"}. Wins over option_choices.is_default.';

-- ------------------------------------------------------------------------------
-- 2. Stock rules of one choice: a sweetness level's own rows are taken as written
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.stock_requirements_for_choice(
    p_choice_id UUID,
    p_menu_item_id BIGINT,
    p_quantity NUMERIC,
    p_factor NUMERIC DEFAULT 1,
    p_is_takeaway BOOLEAN DEFAULT false,
    p_depth INT DEFAULT 0
)
RETURNS TABLE (stock_item_id UUID, stock_qty NUMERIC)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    r RECORD;
    v_has_specific BOOLEAN;
    v_fixed UUID;
    v_factor NUMERIC := COALESCE(p_factor, 1);
    v_linked_factor NUMERIC;
    v_is_level BOOLEAN;
BEGIN
    IF p_choice_id IS NULL OR COALESCE(p_quantity, 0) = 0 THEN
        RETURN;
    END IF;

    SELECT EXISTS (SELECT 1 FROM public.option_choice_ingredients oci
                   WHERE oci.choice_id = p_choice_id AND oci.menu_item_id = p_menu_item_id)
    INTO v_has_specific;

    -- A sweetness level (หวานน้อย...) states its own amounts: 10 ml of syrup at "less sweet"
    -- is 10 ml, not 10 ml times the level's 0.5.
    SELECT EXISTS (SELECT 1 FROM public.option_choices oc
                   WHERE oc.id = p_choice_id AND oc.sweetener_factor IS NOT NULL)
    INTO v_is_level;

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
                    r.quantity * CASE WHEN si.is_sweetener AND NOT v_is_level THEN v_factor ELSE 1 END * p_quantity,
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
$$;

-- ------------------------------------------------------------------------------
-- 3. What one sale deducts: the sweetness chosen on a set follows the drink
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.stock_requirements_for_sale(
    p_menu_item_id BIGINT,
    p_quantity NUMERIC,
    p_options JSONB,
    p_is_takeaway BOOLEAN DEFAULT false
)
RETURNS TABLE (stock_item_id UUID, source TEXT, stock_qty NUMERIC)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    r RECORD;
    v_choice UUID;
    v_choices UUID[] := ARRAY[]::UUID[];
    v_levels UUID[] := ARRAY[]::UUID[];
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

    -- 4. A chosen option that deducts another menu's recipe (the drink of a set): the
    --    sweetness level picked on this line also brings the rules written for that menu.
    --    Step 3 only looked for rules of the level on the set itself.
    SELECT COALESCE(array_agg(oc.id), ARRAY[]::UUID[]) INTO v_levels
    FROM public.option_choices oc
    WHERE oc.id = ANY (v_choices) AND oc.sweetener_factor IS NOT NULL;

    IF cardinality(v_levels) > 0 THEN
        FOR r IN
            SELECT oci.linked_menu_item_id AS linked_id, oci.quantity::numeric AS quantity
            FROM public.option_choice_ingredients oci
            WHERE oci.choice_id = ANY (v_choices)
              AND oci.linked_menu_item_id IS NOT NULL
              AND oci.linked_menu_item_id <> p_menu_item_id
              AND (CASE WHEN EXISTS (SELECT 1 FROM public.option_choice_ingredients s
                                     WHERE s.choice_id = oci.choice_id AND s.menu_item_id = p_menu_item_id)
                        THEN oci.menu_item_id = p_menu_item_id
                        ELSE oci.menu_item_id IS NULL END)
        LOOP
            RETURN QUERY
                SELECT q.stock_item_id, 'option'::text, q.stock_qty
                FROM public.option_choice_ingredients lv
                CROSS JOIN LATERAL public.stock_recipe_requirements(
                    lv.stock_item_id, lv.quantity::numeric * r.quantity * p_quantity, 1) q
                WHERE lv.choice_id = ANY (v_levels)
                  AND lv.menu_item_id = r.linked_id
                  AND lv.stock_item_id IS NOT NULL;
        END LOOP;
    END IF;
END;
$$;

-- ------------------------------------------------------------------------------
-- 4. Second questions of a choice (read by the order sheets)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.menu_choice_follow_ups()
RETURNS TABLE (
    choice_id UUID,
    for_menu_item_id BIGINT,
    linked_menu_item_id BIGINT,
    group_id UUID,
    default_choice_id UUID
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT oci.choice_id,
           oci.menu_item_id,
           oci.linked_menu_item_id,
           mio.option_group_id,
           -- the linked menu's own default, when it still names a choice of this group
           (SELECT d.id FROM public.option_choices d
            WHERE d.group_id = mio.option_group_id
              AND d.id::text = lm.option_defaults ->> mio.option_group_id::text)
    FROM public.option_choice_ingredients oci
    JOIN public.menu_items lm ON lm.id = oci.linked_menu_item_id
    JOIN public.menu_item_options mio ON mio.menu_item_id = oci.linked_menu_item_id
    WHERE oci.linked_menu_item_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.option_choices c
                  WHERE c.group_id = mio.option_group_id AND c.sweetener_factor IS NOT NULL)
      -- the rule already fixes a level of this group: nothing to ask
      AND NOT EXISTS (SELECT 1 FROM public.option_choices f
                      WHERE f.group_id = mio.option_group_id
                        AND f.id = ANY (COALESCE(oci.linked_choice_ids, '{}')));
$$;

REVOKE ALL ON FUNCTION public.menu_choice_follow_ups() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.menu_choice_follow_ups() TO anon, authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 5. Data
-- ------------------------------------------------------------------------------

-- Default level of every sweetness group that has none yet: the level that leaves the
-- recipe as it is (multiplier 1).
UPDATE public.option_choices oc SET is_default = true
WHERE oc.sweetener_factor = 1
  AND NOT EXISTS (SELECT 1 FROM public.option_choices x
                  WHERE x.group_id = oc.group_id AND x.is_default)
  AND oc.id = (SELECT y.id FROM public.option_choices y
               WHERE y.group_id = oc.group_id AND y.sweetener_factor = 1
               ORDER BY y.display_order, y.id LIMIT 1);

-- อเมริกาโน่ (55) and แอโร่กาโน่ (124) are served without syrup unless asked: ไม่หวาน stays preselected.
UPDATE public.menu_items mi
SET option_defaults = mi.option_defaults
    || jsonb_build_object('aca32fcd-5e54-415e-bf9f-34493203fe03', 'b1d32141-4ab1-400c-ae1d-af1126e6ba88')
WHERE mi.id IN (55, 124)
  AND NOT (mi.option_defaults ? 'aca32fcd-5e54-415e-bf9f-34493203fe03')
  AND EXISTS (SELECT 1 FROM public.option_choices c
              WHERE c.id = 'b1d32141-4ab1-400c-ae1d-af1126e6ba88'
                AND c.group_id = 'aca32fcd-5e54-415e-bf9f-34493203fe03');

-- Sweetness recipes. A level of a menu is seeded only while it has no rule at all, so
-- nothing edited in the back office is overwritten.
--   levels: b1d32141 ไม่หวาน · 3cd035cf หวานน้อย · 5c45ff46 หวานปกติ · 1dae8901 หวานมาก
--   items:  8d4afc0f เบสชาไทย · 22f23f37 เบสชาดำ · a8945d30 นมสด M-Milk · 7f6bd657 เบสนมมิกซ์
--           a931d9f3 นมข้นจืด · 20c88005 คอฟฟี่ดรีมมี่ · 03d9d3a0 ไซรัป มิตรผล
WITH thai_tea AS (
    -- ชาไทย เย็น (67) / ร้อน (174): the sweetened base the normal recipe uses, taken back out
    SELECT ri.parent_menu_item_id AS menu_id, SUM(ri.quantity)::numeric AS base_qty
    FROM public.recipe_ingredients ri
    WHERE ri.parent_menu_item_id IN (67, 174)
      AND ri.ingredient_id = '8d4afc0f-e6ae-4dcb-aa1f-c584983d5ed3'
    GROUP BY ri.parent_menu_item_id
),
seed (choice_id, menu_id, stock_item_id, quantity, unit) AS (
    -- ชาไทย หวานน้อย: เบสชาดำ 120, นมสด 20, เบสนมมิกซ์ 60, ดรีมมี่ 6 g
    SELECT '3cd035cf-500b-4f8b-881e-973eeb535e78'::uuid, t.menu_id, v.item::uuid, COALESCE(v.qty, -t.base_qty), v.unit
    FROM thai_tea t
    CROSS JOIN (VALUES
        ('8d4afc0f-e6ae-4dcb-aa1f-c584983d5ed3', NULL::numeric, 'ml'),
        ('22f23f37-b63c-4e81-b84f-1340101a9892', 120, 'ml'),
        ('a8945d30-f978-4e13-9b59-3c2a7f0d7017', 20, 'ml'),
        ('7f6bd657-752f-492b-b47e-dc9f41812c34', 60, 'ml'),
        ('20c88005-fb2f-42d6-9e21-1124984e51d1', 6, 'g')
    ) v(item, qty, unit)
    UNION ALL
    -- ชาไทย ไม่หวาน: เบสชาดำ 150, นมสด 25, นมข้นจืด 25, ดรีมมี่ 6 g
    SELECT 'b1d32141-4ab1-400c-ae1d-af1126e6ba88'::uuid, t.menu_id, v.item::uuid, COALESCE(v.qty, -t.base_qty), v.unit
    FROM thai_tea t
    CROSS JOIN (VALUES
        ('8d4afc0f-e6ae-4dcb-aa1f-c584983d5ed3', NULL::numeric, 'ml'),
        ('22f23f37-b63c-4e81-b84f-1340101a9892', 150, 'ml'),
        ('a8945d30-f978-4e13-9b59-3c2a7f0d7017', 25, 'ml'),
        ('a931d9f3-de84-4418-a44e-53e4cc3e5756', 25, 'ml'),
        ('20c88005-fb2f-42d6-9e21-1124984e51d1', 6, 'g')
    ) v(item, qty, unit)
    UNION ALL
    -- ชาไทย หวานมาก: the normal recipe plus 10 ml of syrup
    SELECT '1dae8901-4315-41bc-a66b-c25740ae75f6'::uuid, t.menu_id,
           '03d9d3a0-0312-49ca-81dd-1825deee7f76'::uuid, 10, 'ml'
    FROM thai_tea t
    UNION ALL
    -- อเมริกาโน่ (55) / แอโร่กาโน่ (124): syrup 15 ml at หวานปกติ, 10 ml at หวานน้อย.
    -- หวานมาก was not given: 18 ml (15 x the level's 1.2) until the owner says otherwise.
    SELECT v.choice::uuid, m.menu_id, '03d9d3a0-0312-49ca-81dd-1825deee7f76'::uuid, v.qty, 'ml'
    FROM (VALUES (55::bigint), (124::bigint)) m(menu_id)
    CROSS JOIN (VALUES
        ('5c45ff46-b62e-43e2-8f97-c3d48d57217a', 15::numeric),
        ('3cd035cf-500b-4f8b-881e-973eeb535e78', 10),
        ('1dae8901-4315-41bc-a66b-c25740ae75f6', 18)
    ) v(choice, qty)
)
INSERT INTO public.option_choice_ingredients (choice_id, menu_item_id, stock_item_id, quantity, unit)
SELECT s.choice_id, s.menu_id, s.stock_item_id, s.quantity, s.unit
FROM seed s
WHERE EXISTS (SELECT 1 FROM public.option_choices c WHERE c.id = s.choice_id)
  AND EXISTS (SELECT 1 FROM public.menu_items m WHERE m.id = s.menu_id)
  AND EXISTS (SELECT 1 FROM public.stock_items i WHERE i.id = s.stock_item_id)
  AND NOT EXISTS (SELECT 1 FROM public.option_choice_ingredients x
                  WHERE x.choice_id = s.choice_id AND x.menu_item_id = s.menu_id);

COMMIT;

NOTIFY pgrst, 'reload schema';

-- Check (read-only):
--   SELECT * FROM menu_choice_follow_ups();
--   SELECT oc.name, oci.menu_item_id, si.name, oci.quantity
--   FROM option_choice_ingredients oci JOIN option_choices oc ON oc.id = oci.choice_id
--   JOIN stock_items si ON si.id = oci.stock_item_id
--   WHERE oc.sweetener_factor IS NOT NULL ORDER BY oci.menu_item_id, oc.display_order;
