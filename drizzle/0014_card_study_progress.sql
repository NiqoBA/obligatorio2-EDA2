-- Self-paced study progress (reading ≠ mastery). Additive only: no existing data is modified.
CREATE TABLE IF NOT EXISTS "card_study_progress" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE RESTRICT,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "plan_id" uuid NOT NULL REFERENCES "learning_plans"("id") ON DELETE CASCADE,
  "objective_id" uuid NOT NULL REFERENCES "learning_objectives"("id") ON DELETE CASCADE,
  "card_id" uuid NOT NULL REFERENCES "knowledge_cards"("id") ON DELETE CASCADE,
  "card_version_id" uuid REFERENCES "knowledge_card_versions"("id") ON DELETE SET NULL,
  "status" text DEFAULT 'opened' NOT NULL,
  "first_opened_at" timestamp with time zone DEFAULT now() NOT NULL,
  "studied_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "card_study_progress_status_chk" CHECK ("status" in ('opened', 'studied'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "card_study_progress_uq" ON "card_study_progress" ("plan_id", "objective_id", "card_id");
CREATE INDEX IF NOT EXISTS "card_study_progress_user_idx" ON "card_study_progress" ("user_id", "plan_id");
-- Same isolation as the other application tables (server-side access only).
ALTER TABLE "card_study_progress" ENABLE ROW LEVEL SECURITY;
