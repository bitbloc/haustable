-- Publish the menu tables to Supabase Realtime.
--
-- The POS menu grid, the table ordering page, the customer menu and the admin menu pages
-- already subscribe to postgres_changes on these tables, but none of them was in the
-- publication, so the subscriptions never fired: a screen only saw a menu change when it
-- reloaded its menu (app start, coming back to the foreground, network back).
--
-- All five go in together on purpose. A channel that lists several tables gets NO events at
-- all when one of them is not published: Realtime answers the join with "ok" and then sends a
-- system error ("Unable to subscribe to changes with given parameters ... table:
-- menu_categories"), which the app does not listen for. Measured 2026-12-04 on the POS
-- read-only preview with only menu_items published: a channel on menu_items alone received
-- the UPDATE, the POS channel (menu_items + menu_item_options + menu_categories) did not.
--
--   POS menu grid        : menu_items, menu_item_options, menu_categories
--   table ordering page  : menu_items, menu_categories (+ app_settings, already published)
--   admin menu list      : menu_items, menu_categories, option_groups
--   customer menu hooks  : all five
--
-- With the tables published, a screen that is left open reloads its menu within a second of
-- any change, including the sale-window job (20261204100000) opening and closing an item.
--
-- Side effect to know about: every write to these tables now reaches every open screen,
-- including the menu_items stock columns written when a stock-counted item is sold. Each
-- screen debounces (300-500 ms) and reloads the menu in the background. The other four
-- tables only change when someone edits the menu in the back office.
--
-- Apply by hand, separately from the sale-window file (safe to run again):
--   npx supabase db query --remote --yes -f supabase/migrations/20261204101000_menu_items_realtime.sql
-- Undo, per table: ALTER PUBLICATION supabase_realtime DROP TABLE public.<table>;

DO $$
DECLARE
    v_table text;
BEGIN
    FOREACH v_table IN ARRAY ARRAY['menu_items', 'menu_categories', 'menu_item_options', 'option_groups', 'option_choices']
    LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_publication_tables
             WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = v_table
        ) THEN
            EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_table);
        END IF;
    END LOOP;
END $$;
