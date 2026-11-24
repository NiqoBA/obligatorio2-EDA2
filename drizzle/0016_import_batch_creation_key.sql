-- Stable operation id for import batches created by another flow (manager assistant card).
-- Additive only: nullable column + partial unique index; existing batches are untouched.
ALTER TABLE "import_batches" ADD COLUMN IF NOT EXISTS "creation_key" text;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "import_batches_creation_key_uq" ON "import_batches" ("organization_id", "creation_key") WHERE "creation_key" IS NOT NULL;
