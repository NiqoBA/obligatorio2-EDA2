-- Incremental consolidation groups/runs (Sprint 3.5 hotfix).
-- Preserves existing proposals/conflicts; adds resumable per-group state.

DO $$ BEGIN
  CREATE TYPE "public"."consolidation_group_status" AS ENUM (
    'pending',
    'processing',
    'completed',
    'failed',
    'deferred_budget',
    'skipped'
  );
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "public"."consolidation_run_status" AS ENUM (
    'planning',
    'running',
    'completed',
    'partial',
    'failed',
    'cancelled'
  );
EXCEPTION WHEN duplicate_object THEN null;
END $$;

CREATE TABLE IF NOT EXISTS "card_consolidation_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "batch_id" uuid NOT NULL,
  "status" "consolidation_run_status" DEFAULT 'planning' NOT NULL,
  "total_groups" integer DEFAULT 0 NOT NULL,
  "completed_groups" integer DEFAULT 0 NOT NULL,
  "failed_groups" integer DEFAULT 0 NOT NULL,
  "deferred_groups" integer DEFAULT 0 NOT NULL,
  "pending_groups" integer DEFAULT 0 NOT NULL,
  "estimated_cost_usd" real,
  "recorded_cost_usd" real DEFAULT 0 NOT NULL,
  "config" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "last_error" text,
  "created_by_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

DO $$ BEGIN
  ALTER TABLE "card_consolidation_runs"
    ADD CONSTRAINT "card_consolidation_runs_organization_id_organizations_id_fk"
    FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  ALTER TABLE "card_consolidation_runs"
    ADD CONSTRAINT "card_consolidation_runs_batch_id_import_batches_id_fk"
    FOREIGN KEY ("batch_id") REFERENCES "public"."import_batches"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  ALTER TABLE "card_consolidation_runs"
    ADD CONSTRAINT "card_consolidation_runs_created_by_id_users_id_fk"
    FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

CREATE INDEX IF NOT EXISTS "card_consolidation_runs_batch_idx" ON "card_consolidation_runs" ("batch_id");
CREATE INDEX IF NOT EXISTS "card_consolidation_runs_status_idx" ON "card_consolidation_runs" ("status");

CREATE TABLE IF NOT EXISTS "card_consolidation_groups" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "batch_id" uuid NOT NULL,
  "run_id" uuid NOT NULL,
  "status" "consolidation_group_status" DEFAULT 'pending' NOT NULL,
  "theme_key" text NOT NULL,
  "title" text NOT NULL,
  "content_type" text,
  "usage_bucket" text,
  "source_card_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "source_version_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "partition_index" integer DEFAULT 0 NOT NULL,
  "partition_count" integer DEFAULT 1 NOT NULL,
  "related_conflict_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "proposal_id" uuid,
  "attempts" integer DEFAULT 0 NOT NULL,
  "max_attempts" integer DEFAULT 2 NOT NULL,
  "last_error" text,
  "input_token_estimate" integer,
  "output_token_estimate" integer,
  "input_tokens" integer,
  "output_tokens" integer,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

DO $$ BEGIN
  ALTER TABLE "card_consolidation_groups"
    ADD CONSTRAINT "card_consolidation_groups_organization_id_organizations_id_fk"
    FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  ALTER TABLE "card_consolidation_groups"
    ADD CONSTRAINT "card_consolidation_groups_batch_id_import_batches_id_fk"
    FOREIGN KEY ("batch_id") REFERENCES "public"."import_batches"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  ALTER TABLE "card_consolidation_groups"
    ADD CONSTRAINT "card_consolidation_groups_run_id_card_consolidation_runs_id_fk"
    FOREIGN KEY ("run_id") REFERENCES "public"."card_consolidation_runs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  ALTER TABLE "card_consolidation_groups"
    ADD CONSTRAINT "card_consolidation_groups_proposal_id_card_consolidation_proposals_id_fk"
    FOREIGN KEY ("proposal_id") REFERENCES "public"."card_consolidation_proposals"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "card_consolidation_groups_idempotency_uq"
  ON "card_consolidation_groups" ("batch_id", "theme_key", "partition_index");
CREATE INDEX IF NOT EXISTS "card_consolidation_groups_run_status_idx"
  ON "card_consolidation_groups" ("run_id", "status");
CREATE INDEX IF NOT EXISTS "card_consolidation_groups_batch_idx"
  ON "card_consolidation_groups" ("batch_id");

ALTER TABLE "card_consolidation_proposals" ADD COLUMN IF NOT EXISTS "group_id" uuid;
DO $$ BEGIN
  ALTER TABLE "card_consolidation_proposals"
    ADD CONSTRAINT "card_consolidation_proposals_group_id_card_consolidation_groups_id_fk"
    FOREIGN KEY ("group_id") REFERENCES "public"."card_consolidation_groups"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

ALTER TABLE "knowledge_conflicts" ADD COLUMN IF NOT EXISTS "related_group_ids" jsonb DEFAULT '[]'::jsonb;

-- RLS (match import tables pattern)
ALTER TABLE "card_consolidation_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "card_consolidation_groups" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS card_consolidation_runs_org ON "card_consolidation_runs";
CREATE POLICY card_consolidation_runs_org ON "card_consolidation_runs"
  FOR ALL USING (organization_id::text = coalesce(current_setting('app.organization_id', true), organization_id::text))
  WITH CHECK (organization_id::text = coalesce(current_setting('app.organization_id', true), organization_id::text));
DROP POLICY IF EXISTS card_consolidation_groups_org ON "card_consolidation_groups";
CREATE POLICY card_consolidation_groups_org ON "card_consolidation_groups"
  FOR ALL USING (organization_id::text = coalesce(current_setting('app.organization_id', true), organization_id::text))
  WITH CHECK (organization_id::text = coalesce(current_setting('app.organization_id', true), organization_id::text));
