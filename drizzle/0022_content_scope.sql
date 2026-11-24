-- Multi-market content scope (etapa 1). Purely additive: existing rows keep exactly their market.
--
-- scope = 'base'    → visible in every market where the product is available (audience_market_ids = '{}').
-- scope = 'markets' → visible only in audience_market_ids (at least one market).
-- market_id stays NOT NULL and now means «origin market» (where the content was created).
--
-- Restrictive by default: an INSERT that omits the scope gets scope = 'markets' and, through the
-- trigger below, audience_market_ids = ARRAY[market_id] (only its own market). Nothing becomes
-- visible in every market unless scope = 'base' is written explicitly.
CREATE OR REPLACE FUNCTION content_audience_default() RETURNS trigger AS $$
BEGIN
  IF NEW.scope = 'markets' AND cardinality(NEW.audience_market_ids) = 0 THEN
    NEW.audience_market_ids := ARRAY[NEW.market_id];
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "scope" text NOT NULL DEFAULT 'markets';
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "audience_market_ids" uuid[] NOT NULL DEFAULT '{}'::uuid[];
UPDATE "documents" SET "audience_market_ids" = ARRAY["market_id"] WHERE "scope" = 'markets' AND cardinality("audience_market_ids") = 0;
DO $$ BEGIN
  ALTER TABLE "documents" ADD CONSTRAINT "documents_scope_chk" CHECK ("scope" IN ('base', 'markets'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "documents" ADD CONSTRAINT "documents_audience_chk" CHECK (
    ("scope" = 'base' AND cardinality("audience_market_ids") = 0)
    OR ("scope" = 'markets' AND cardinality("audience_market_ids") >= 1)
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DROP TRIGGER IF EXISTS "documents_audience_default" ON "documents";
CREATE TRIGGER "documents_audience_default" BEFORE INSERT ON "documents" FOR EACH ROW EXECUTE FUNCTION content_audience_default();
CREATE INDEX IF NOT EXISTS "documents_audience_idx" ON "documents" USING gin ("audience_market_ids");
--> statement-breakpoint
ALTER TABLE "import_batches" ADD COLUMN IF NOT EXISTS "scope" text NOT NULL DEFAULT 'markets';
ALTER TABLE "import_batches" ADD COLUMN IF NOT EXISTS "audience_market_ids" uuid[] NOT NULL DEFAULT '{}'::uuid[];
UPDATE "import_batches" SET "audience_market_ids" = ARRAY["market_id"] WHERE "scope" = 'markets' AND cardinality("audience_market_ids") = 0;
DO $$ BEGIN
  ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_scope_chk" CHECK ("scope" IN ('base', 'markets'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_audience_chk" CHECK (
    ("scope" = 'base' AND cardinality("audience_market_ids") = 0)
    OR ("scope" = 'markets' AND cardinality("audience_market_ids") >= 1)
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DROP TRIGGER IF EXISTS "import_batches_audience_default" ON "import_batches";
CREATE TRIGGER "import_batches_audience_default" BEFORE INSERT ON "import_batches" FOR EACH ROW EXECUTE FUNCTION content_audience_default();
CREATE INDEX IF NOT EXISTS "import_batches_audience_idx" ON "import_batches" USING gin ("audience_market_ids");
--> statement-breakpoint
ALTER TABLE "knowledge_cards" ADD COLUMN IF NOT EXISTS "scope" text NOT NULL DEFAULT 'markets';
ALTER TABLE "knowledge_cards" ADD COLUMN IF NOT EXISTS "audience_market_ids" uuid[] NOT NULL DEFAULT '{}'::uuid[];
UPDATE "knowledge_cards" SET "audience_market_ids" = ARRAY["market_id"] WHERE "scope" = 'markets' AND cardinality("audience_market_ids") = 0;
DO $$ BEGIN
  ALTER TABLE "knowledge_cards" ADD CONSTRAINT "knowledge_cards_scope_chk" CHECK ("scope" IN ('base', 'markets'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "knowledge_cards" ADD CONSTRAINT "knowledge_cards_audience_chk" CHECK (
    ("scope" = 'base' AND cardinality("audience_market_ids") = 0)
    OR ("scope" = 'markets' AND cardinality("audience_market_ids") >= 1)
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DROP TRIGGER IF EXISTS "knowledge_cards_audience_default" ON "knowledge_cards";
CREATE TRIGGER "knowledge_cards_audience_default" BEFORE INSERT ON "knowledge_cards" FOR EACH ROW EXECUTE FUNCTION content_audience_default();
CREATE INDEX IF NOT EXISTS "knowledge_cards_audience_idx" ON "knowledge_cards" USING gin ("audience_market_ids");
--> statement-breakpoint
ALTER TABLE "commercial_claims" ADD COLUMN IF NOT EXISTS "scope" text NOT NULL DEFAULT 'markets';
ALTER TABLE "commercial_claims" ADD COLUMN IF NOT EXISTS "audience_market_ids" uuid[] NOT NULL DEFAULT '{}'::uuid[];
UPDATE "commercial_claims" SET "audience_market_ids" = ARRAY["market_id"] WHERE "scope" = 'markets' AND cardinality("audience_market_ids") = 0;
DO $$ BEGIN
  ALTER TABLE "commercial_claims" ADD CONSTRAINT "commercial_claims_scope_chk" CHECK ("scope" IN ('base', 'markets'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "commercial_claims" ADD CONSTRAINT "commercial_claims_audience_chk" CHECK (
    ("scope" = 'base' AND cardinality("audience_market_ids") = 0)
    OR ("scope" = 'markets' AND cardinality("audience_market_ids") >= 1)
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DROP TRIGGER IF EXISTS "commercial_claims_audience_default" ON "commercial_claims";
CREATE TRIGGER "commercial_claims_audience_default" BEFORE INSERT ON "commercial_claims" FOR EACH ROW EXECUTE FUNCTION content_audience_default();
CREATE INDEX IF NOT EXISTS "commercial_claims_audience_idx" ON "commercial_claims" USING gin ("audience_market_ids");
--> statement-breakpoint
ALTER TABLE "learning_programs" ADD COLUMN IF NOT EXISTS "scope" text NOT NULL DEFAULT 'markets';
ALTER TABLE "learning_programs" ADD COLUMN IF NOT EXISTS "audience_market_ids" uuid[] NOT NULL DEFAULT '{}'::uuid[];
UPDATE "learning_programs" SET "audience_market_ids" = ARRAY["market_id"] WHERE "scope" = 'markets' AND cardinality("audience_market_ids") = 0;
DO $$ BEGIN
  ALTER TABLE "learning_programs" ADD CONSTRAINT "learning_programs_scope_chk" CHECK ("scope" IN ('base', 'markets'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "learning_programs" ADD CONSTRAINT "learning_programs_audience_chk" CHECK (
    ("scope" = 'base' AND cardinality("audience_market_ids") = 0)
    OR ("scope" = 'markets' AND cardinality("audience_market_ids") >= 1)
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DROP TRIGGER IF EXISTS "learning_programs_audience_default" ON "learning_programs";
CREATE TRIGGER "learning_programs_audience_default" BEFORE INSERT ON "learning_programs" FOR EACH ROW EXECUTE FUNCTION content_audience_default();
CREATE INDEX IF NOT EXISTS "learning_programs_audience_idx" ON "learning_programs" USING gin ("audience_market_ids");
--> statement-breakpoint
ALTER TABLE "roleplay_scenarios" ADD COLUMN IF NOT EXISTS "scope" text NOT NULL DEFAULT 'markets';
ALTER TABLE "roleplay_scenarios" ADD COLUMN IF NOT EXISTS "audience_market_ids" uuid[] NOT NULL DEFAULT '{}'::uuid[];
UPDATE "roleplay_scenarios" SET "audience_market_ids" = ARRAY["market_id"] WHERE "scope" = 'markets' AND cardinality("audience_market_ids") = 0;
DO $$ BEGIN
  ALTER TABLE "roleplay_scenarios" ADD CONSTRAINT "roleplay_scenarios_scope_chk" CHECK ("scope" IN ('base', 'markets'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "roleplay_scenarios" ADD CONSTRAINT "roleplay_scenarios_audience_chk" CHECK (
    ("scope" = 'base' AND cardinality("audience_market_ids") = 0)
    OR ("scope" = 'markets' AND cardinality("audience_market_ids") >= 1)
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DROP TRIGGER IF EXISTS "roleplay_scenarios_audience_default" ON "roleplay_scenarios";
CREATE TRIGGER "roleplay_scenarios_audience_default" BEFORE INSERT ON "roleplay_scenarios" FOR EACH ROW EXECUTE FUNCTION content_audience_default();
CREATE INDEX IF NOT EXISTS "roleplay_scenarios_audience_idx" ON "roleplay_scenarios" USING gin ("audience_market_ids");
--> statement-breakpoint
ALTER TABLE "assessment_blueprints" ADD COLUMN IF NOT EXISTS "scope" text NOT NULL DEFAULT 'markets';
ALTER TABLE "assessment_blueprints" ADD COLUMN IF NOT EXISTS "audience_market_ids" uuid[] NOT NULL DEFAULT '{}'::uuid[];
UPDATE "assessment_blueprints" SET "audience_market_ids" = ARRAY["market_id"] WHERE "scope" = 'markets' AND cardinality("audience_market_ids") = 0;
DO $$ BEGIN
  ALTER TABLE "assessment_blueprints" ADD CONSTRAINT "assessment_blueprints_scope_chk" CHECK ("scope" IN ('base', 'markets'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "assessment_blueprints" ADD CONSTRAINT "assessment_blueprints_audience_chk" CHECK (
    ("scope" = 'base' AND cardinality("audience_market_ids") = 0)
    OR ("scope" = 'markets' AND cardinality("audience_market_ids") >= 1)
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DROP TRIGGER IF EXISTS "assessment_blueprints_audience_default" ON "assessment_blueprints";
CREATE TRIGGER "assessment_blueprints_audience_default" BEFORE INSERT ON "assessment_blueprints" FOR EACH ROW EXECUTE FUNCTION content_audience_default();
CREATE INDEX IF NOT EXISTS "assessment_blueprints_audience_idx" ON "assessment_blueprints" USING gin ("audience_market_ids");
--> statement-breakpoint
-- The product defines its base language (NULL = the market's locale, as before).
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "base_locale" text;
UPDATE "products" p SET "base_locale" = (
  SELECT m."locale" FROM "product_markets" pm JOIN "markets" m ON m."id" = pm."market_id"
  WHERE pm."product_id" = p."id" ORDER BY pm."created_at" LIMIT 1
) WHERE p."base_locale" IS NULL;
