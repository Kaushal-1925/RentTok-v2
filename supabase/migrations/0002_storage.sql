-- 0002_storage.sql
-- Supabase Storage buckets and object policies. Supabase-hosted environments only:
-- the native local stack uses the API's disk-backed `local` storage driver and skips this file.
--
-- Public buckets: anyone (anon + authenticated) may read; no client write policies.
-- Private buckets: no anon/authenticated policies at all; NestJS issues short-lived signed URLs
-- after authorization checks, and uploads through the service role.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'storage') THEN
    RAISE EXCEPTION '0002_storage.sql requires Supabase Storage (schema "storage" is missing). Skip this migration on the native local stack.';
  END IF;
END
$$;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('listing-photos', 'listing-photos', true, 10485760, ARRAY['image/jpeg', 'image/png', 'image/webp']),
  ('avatars', 'avatars', true, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp']),
  ('chat-attachments', 'chat-attachments', false, 10485760, ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
  ('agreement-documents', 'agreement-documents', false, 15728640, ARRAY['application/pdf']),
  ('rent-receipts', 'rent-receipts', false, 15728640, ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp']),
  ('verification-documents', 'verification-documents', false, 15728640, ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE
SET public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Public read policies (anon + authenticated) for public buckets only.
DROP POLICY IF EXISTS "rentok_public_read_listing_photos" ON storage.objects;
CREATE POLICY "rentok_public_read_listing_photos" ON storage.objects
  FOR SELECT TO anon, authenticated
  USING (bucket_id = 'listing-photos');

DROP POLICY IF EXISTS "rentok_public_read_avatars" ON storage.objects;
CREATE POLICY "rentok_public_read_avatars" ON storage.objects
  FOR SELECT TO anon, authenticated
  USING (bucket_id = 'avatars');

-- Private buckets (chat-attachments, agreement-documents, rent-receipts, verification-documents):
-- deliberately no policies. RLS on storage.objects denies all non-service-role access.
-- No client INSERT/UPDATE/DELETE policies exist for any bucket.
