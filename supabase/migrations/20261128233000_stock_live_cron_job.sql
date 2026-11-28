-- Schedule the live deduction poster (repair of 20261128150000_stock_live_deduction.sql)
--
-- That migration guarded its pg_cron block with to_regproc('cron.schedule'). pg_cron has two
-- schedule() signatures, and to_regproc() returns NULL for an ambiguous name, so on production
-- the block was skipped and the job 'stock-sale-post' was never created (found right after
-- applying, 2026-11-28; nothing was live, so no sale went unposted). Without the job, live
-- items would be posted only inside stock counts.
--
-- The guard is now the cron.job table, which cannot be ambiguous. The job is a no-op while
-- stock_deduction_settings.live_posting is false.
--
-- Apply this file alone:
--   npx supabase db query --remote -f supabase/migrations/20261128233000_stock_live_cron_job.sql
-- Safe to re-run (the job is unscheduled first, so there is always exactly one).

DO $cron$
BEGIN
    IF to_regclass('cron.job') IS NOT NULL THEN
        EXECUTE $q$SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'stock-sale-post'$q$;
        EXECUTE $q$SELECT cron.schedule('stock-sale-post', '*/5 * * * *', 'SELECT public.post_sale_stock_usage()')$q$;
    END IF;
END
$cron$;
