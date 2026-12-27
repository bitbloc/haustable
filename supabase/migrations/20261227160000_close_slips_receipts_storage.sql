-- Close the slips / receipts storage to outsiders.
-- Until now anyone holding the public (anon) key could list, overwrite and delete
-- every payment slip and receipt. Only back-office staff may do that now.
--
-- Kept on purpose:
--   * "Allow All Insert into Slips / Receipts": customers attach slips without signing in.
--   * Both buckets stay public, so a file still opens for someone holding its exact link
--     (POS, admin, order e-mails and LINE messages show slips by public URL).

DROP POLICY IF EXISTS "Public View Access for Slips" ON storage.objects;
DROP POLICY IF EXISTS "Allow All Update in Slips" ON storage.objects;
DROP POLICY IF EXISTS "Allow All Delete in Slips" ON storage.objects;
DROP POLICY IF EXISTS "Public View Access for Receipts" ON storage.objects;
DROP POLICY IF EXISTS "Allow All Update in Receipts" ON storage.objects;
DROP POLICY IF EXISTS "Allow All Delete in Receipts" ON storage.objects;

DROP POLICY IF EXISTS "Staff read slips and receipts" ON storage.objects;
CREATE POLICY "Staff read slips and receipts"
ON storage.objects FOR SELECT TO authenticated
USING (bucket_id IN ('slips', 'receipts') AND public.is_backoffice_staff());

DROP POLICY IF EXISTS "Staff update slips and receipts" ON storage.objects;
CREATE POLICY "Staff update slips and receipts"
ON storage.objects FOR UPDATE TO authenticated
USING (bucket_id IN ('slips', 'receipts') AND public.is_backoffice_staff())
WITH CHECK (bucket_id IN ('slips', 'receipts') AND public.is_backoffice_staff());

DROP POLICY IF EXISTS "Staff delete slips and receipts" ON storage.objects;
CREATE POLICY "Staff delete slips and receipts"
ON storage.objects FOR DELETE TO authenticated
USING (bucket_id IN ('slips', 'receipts') AND public.is_backoffice_staff());
