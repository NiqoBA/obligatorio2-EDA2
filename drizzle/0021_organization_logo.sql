-- Optional logo per organization (public URL in the org-logos Storage bucket).
-- NULL = default branding: the authenticated UI stays exactly as before.
ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "logo_url" text;
