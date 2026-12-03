-- Publish menu_items to Supabase Realtime.
--
-- The POS menu grid, the table ordering page and the admin menu list already subscribe to
-- postgres_changes on menu_items, but the table was never in the publication, so those
-- subscriptions never fired: a screen only saw a menu change when it reloaded its menu
-- (app start, coming back to the foreground, network back).
--
-- With the table published, a screen that is left open reloads its menu within a second of
-- any change, including the sale-window job (20261204100000) opening and closing an item.
--
-- Side effect to know about: every menu_items UPDATE now reaches every open screen, including
-- the stock columns written when a stock-counted item is sold. Each screen debounces
-- (300-500 ms) and reloads the menu in the background.
--
-- Apply by hand, separately from the sale-window file:
--   npx supabase db query --remote --yes -f supabase/migrations/20261204101000_menu_items_realtime.sql
-- Undo: ALTER PUBLICATION supabase_realtime DROP TABLE public.menu_items;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
         WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'menu_items'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.menu_items;
    END IF;
END $$;
