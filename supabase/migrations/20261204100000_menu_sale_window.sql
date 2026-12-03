-- Sell a menu item only inside a daily time window (Bangkok time), e.g. Happy Hour 14:00-17:00.
--
-- The database flips menu_items.is_available itself, so every reader that already
-- filters on is_available (POS, table ordering, staff order RPC, /link, pick-up)
-- follows the window with no client change. That matters for the POS: its APK
-- bundles the web code and is only updated by flash drive.
--
--   sale_from / sale_until : the window. Both NULL = no window (the item is manual as before).
--                            sale_from > sale_until means the window crosses midnight.
--   sale_window_open       : the window state the database last applied. The job below only
--                            acts when the real state differs from it, i.e. at the two edges.
--                            A manual "หมด" in the middle of a window therefore stays until
--                            the next edge instead of being switched back on a minute later.
--
-- Apply by hand (remote migration history is untracked):
--   npx supabase db query --remote --yes -f supabase/migrations/20261204100000_menu_sale_window.sql

-- 1. Columns
ALTER TABLE public.menu_items
    ADD COLUMN IF NOT EXISTS sale_from time,
    ADD COLUMN IF NOT EXISTS sale_until time,
    ADD COLUMN IF NOT EXISTS sale_window_open boolean;

ALTER TABLE public.menu_items DROP CONSTRAINT IF EXISTS menu_items_sale_window_pair;
ALTER TABLE public.menu_items ADD CONSTRAINT menu_items_sale_window_pair CHECK (
    (sale_from IS NULL AND sale_until IS NULL)
    OR (sale_from IS NOT NULL AND sale_until IS NOT NULL AND sale_from <> sale_until)
);

-- 2. Is the window open at p_at? NULL when the item has no window.
CREATE OR REPLACE FUNCTION public.menu_sale_window_is_open(
    p_from time,
    p_until time,
    p_at timestamptz DEFAULT now()
) RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
    SELECT CASE
        WHEN p_from IS NULL OR p_until IS NULL THEN NULL
        WHEN p_from < p_until THEN t.now_bkk >= p_from AND t.now_bkk < p_until
        ELSE t.now_bkk >= p_from OR t.now_bkk < p_until
    END
    FROM (SELECT (p_at AT TIME ZONE 'Asia/Bangkok')::time AS now_bkk) t
$$;

-- 3. Setting or changing a window applies it at once; clearing it hands the item back to manual.
CREATE OR REPLACE FUNCTION public.trg_menu_items_sale_window()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.sale_from IS NULL OR NEW.sale_until IS NULL THEN
        NEW.sale_window_open := NULL;
    ELSIF TG_OP = 'INSERT'
        OR NEW.sale_from IS DISTINCT FROM OLD.sale_from
        OR NEW.sale_until IS DISTINCT FROM OLD.sale_until THEN
        NEW.sale_window_open := public.menu_sale_window_is_open(NEW.sale_from, NEW.sale_until);
        NEW.is_available := NEW.sale_window_open;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS menu_items_sale_window ON public.menu_items;
CREATE TRIGGER menu_items_sale_window
    BEFORE INSERT OR UPDATE ON public.menu_items
    FOR EACH ROW EXECUTE FUNCTION public.trg_menu_items_sale_window();

-- 4. The job: switch every item whose window state changed since it was last applied.
CREATE OR REPLACE FUNCTION public.apply_menu_sale_windows(p_at timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_changed integer;
BEGIN
    UPDATE public.menu_items m
       SET is_available = w.is_open,
           sale_window_open = w.is_open
      FROM (
            SELECT id, public.menu_sale_window_is_open(sale_from, sale_until, p_at) AS is_open
              FROM public.menu_items
             WHERE sale_from IS NOT NULL AND sale_until IS NOT NULL
           ) w
     WHERE m.id = w.id
       AND m.sale_window_open IS DISTINCT FROM w.is_open;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
    RETURN v_changed;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_menu_sale_windows(timestamptz) FROM PUBLIC, anon, authenticated;

-- 5. Every 5 minutes (pg_cron runs in UTC; the function converts to Bangkok time itself).
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'menu-sale-windows') THEN
        PERFORM cron.unschedule('menu-sale-windows');
    END IF;
END $$;

SELECT cron.schedule(
    'menu-sale-windows',
    '*/5 * * * *',
    $$SELECT public.apply_menu_sale_windows()$$
);
