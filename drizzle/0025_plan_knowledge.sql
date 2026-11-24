-- Plan mode · integrated knowledge (stage 1).
-- 1) Knowledge given by the manager (in the Asistente) is a card with source «gerente»: its own
--    origin and evidence kind (who said it, verbatim, when), traceable like a document quote.
ALTER TYPE "card_origin" ADD VALUE IF NOT EXISTS 'manager';
--> statement-breakpoint
ALTER TYPE "evidence_kind" ADD VALUE IF NOT EXISTS 'manager_statement';
--> statement-breakpoint
ALTER TABLE "card_evidence" ADD COLUMN IF NOT EXISTS "stated_by_id" uuid REFERENCES "users"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "card_evidence" DROP CONSTRAINT IF EXISTS "card_evidence_target";
--> statement-breakpoint
ALTER TABLE "card_evidence" ADD CONSTRAINT "card_evidence_target" CHECK (
  ("kind"::text = 'document_chunk' AND "chunk_id" IS NOT NULL)
  OR ("kind"::text = 'bibliographic_reference' AND "reference_id" IS NOT NULL)
  OR ("kind"::text = 'external_source' AND "source_id" IS NOT NULL)
  OR ("kind"::text = 'manager_statement' AND "quote" IS NOT NULL)
);
--> statement-breakpoint
-- 2) What sellers must never promise to a client. Same multi-market scope model as content.
CREATE TABLE IF NOT EXISTS "product_restrictions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE RESTRICT,
  "product_id" uuid NOT NULL REFERENCES "products"("id") ON DELETE RESTRICT,
  "market_id" uuid NOT NULL REFERENCES "markets"("id") ON DELETE RESTRICT,
  "scope" text NOT NULL DEFAULT 'markets',
  "audience_market_ids" uuid[] NOT NULL DEFAULT '{}'::uuid[],
  "text" text NOT NULL,
  "source" text NOT NULL DEFAULT 'manager',
  "status" text NOT NULL DEFAULT 'active',
  "question_id" uuid,
  "created_by_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "product_restrictions_scope_chk" CHECK ("scope" IN ('base', 'markets')),
  CONSTRAINT "product_restrictions_audience_chk" CHECK (
    ("scope" = 'base' AND cardinality("audience_market_ids") = 0)
    OR ("scope" = 'markets' AND cardinality("audience_market_ids") >= 1)
  ),
  CONSTRAINT "product_restrictions_source_chk" CHECK ("source" IN ('manager', 'document')),
  CONSTRAINT "product_restrictions_status_chk" CHECK ("status" IN ('active', 'retired'))
);
--> statement-breakpoint
DROP TRIGGER IF EXISTS "product_restrictions_audience_default" ON "product_restrictions";
--> statement-breakpoint
CREATE TRIGGER "product_restrictions_audience_default" BEFORE INSERT ON "product_restrictions" FOR EACH ROW EXECUTE FUNCTION content_audience_default();
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_restrictions_scope_idx" ON "product_restrictions" ("organization_id", "product_id", "status");
--> statement-breakpoint
-- 3) Questions the Asistente asks the manager (the only interruptions): contradictions between
--    documents and «what must never be promised».
CREATE TABLE IF NOT EXISTS "plan_questions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE RESTRICT,
  "product_id" uuid NOT NULL REFERENCES "products"("id") ON DELETE CASCADE,
  "market_id" uuid NOT NULL REFERENCES "markets"("id") ON DELETE RESTRICT,
  "kind" text NOT NULL,
  "status" text NOT NULL DEFAULT 'open',
  "conflict_id" uuid REFERENCES "knowledge_conflicts"("id") ON DELETE SET NULL,
  "question" text NOT NULL,
  "context" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "answer" text,
  "answered_by_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "answered_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "plan_questions_kind_chk" CHECK ("kind" IN ('contradiction', 'restriction')),
  CONSTRAINT "plan_questions_status_chk" CHECK ("status" IN ('open', 'answered', 'dismissed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "plan_questions_conflict_uq" ON "plan_questions" ("conflict_id") WHERE "conflict_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "plan_questions_restriction_uq" ON "plan_questions" ("product_id", "market_id") WHERE "kind" = 'restriction';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "plan_questions_open_idx" ON "plan_questions" ("organization_id", "product_id", "status");
--> statement-breakpoint
ALTER TABLE "product_restrictions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "plan_questions" ENABLE ROW LEVEL SECURITY;
