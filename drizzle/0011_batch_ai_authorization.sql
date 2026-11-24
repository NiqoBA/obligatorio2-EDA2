ALTER TABLE "import_batches" ADD COLUMN IF NOT EXISTS "ai_external_authorized_at" timestamp with time zone;
ALTER TABLE "import_batches" ADD COLUMN IF NOT EXISTS "ai_external_authorized_by_id" uuid;
ALTER TABLE "import_batches" ADD COLUMN IF NOT EXISTS "ai_external_provider" text;
ALTER TABLE "import_batches" ADD COLUMN IF NOT EXISTS "ai_external_purpose" text;
ALTER TABLE "import_batches" ADD COLUMN IF NOT EXISTS "ai_external_scope" text;
ALTER TABLE "import_batches" ADD COLUMN IF NOT EXISTS "ai_external_notes" text;
ALTER TABLE "import_batches" ADD COLUMN IF NOT EXISTS "ai_budget_usd" real;
DO $$ BEGIN
  ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_ai_external_authorized_by_id_users_id_fk"
    FOREIGN KEY ("ai_external_authorized_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
