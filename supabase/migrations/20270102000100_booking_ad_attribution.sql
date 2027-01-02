-- Optional, additive Phase 2 columns. Older POS and checkout clients omit them.
-- No backfill, permission or index changes. Fail quickly if bookings is busy.
BEGIN;
SET LOCAL lock_timeout = '1s';
ALTER TABLE public.bookings
    ADD COLUMN IF NOT EXISTS utm_source text,
    ADD COLUMN IF NOT EXISTS utm_medium text,
    ADD COLUMN IF NOT EXISTS utm_campaign text,
    ADD COLUMN IF NOT EXISTS utm_content text,
    ADD COLUMN IF NOT EXISTS attributed_at timestamptz;
COMMIT;
