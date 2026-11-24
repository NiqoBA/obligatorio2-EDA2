-- Last slide viewed of a study presentation (resume reading). Additive only.
CREATE TABLE IF NOT EXISTS "study_presentation_progress" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE RESTRICT,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "plan_id" uuid NOT NULL REFERENCES "learning_plans"("id") ON DELETE CASCADE,
  "presentation_key" text NOT NULL,
  "slide_key" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "study_presentation_progress_uq" ON "study_presentation_progress" ("plan_id", "presentation_key");
--> statement-breakpoint
ALTER TABLE "study_presentation_progress" ENABLE ROW LEVEL SECURITY;
