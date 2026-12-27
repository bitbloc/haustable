-- Categories the shop sells only through staff (POS and the staff phone), such as "Extra".
-- Customer pages (table QR, pickup, booking pre-order, /link) leave these categories out.
-- Additive: every existing category stays visible (false).
ALTER TABLE public.menu_categories
    ADD COLUMN IF NOT EXISTS staff_only boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.menu_categories.staff_only IS
    'true = sold only through staff (POS, staff phone); hidden from customer pages';
