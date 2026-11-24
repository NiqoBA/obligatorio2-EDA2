-- White-label branding per account (server-controlled, persisted on the account row).
-- NULL = the organization's default branding (SouthGenetics). Only known brands are allowed.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "ui_brand" text;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "users" ADD CONSTRAINT "users_ui_brand_chk" CHECK ("ui_brand" IS NULL OR "ui_brand" IN ('vacademy'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
