-- Hotfix Sprint 3.5 — cola de revisión tras consolidación.
-- Non-destructive: only adds nullable columns. Card versions/content/evidence are untouched.
-- A card with superseded_by_card_id set has been incorporated into a consolidated card
-- (or is a duplicate consolidated card) and leaves the main review queue. Reversible.

ALTER TABLE "knowledge_cards" ADD COLUMN IF NOT EXISTS "superseded_by_card_id" uuid;
ALTER TABLE "knowledge_cards" ADD COLUMN IF NOT EXISTS "superseded_by_proposal_id" uuid;
ALTER TABLE "knowledge_cards" ADD COLUMN IF NOT EXISTS "superseded_reason" text;
ALTER TABLE "knowledge_cards" ADD COLUMN IF NOT EXISTS "superseded_at" timestamp with time zone;

DO $$ BEGIN
  ALTER TABLE "knowledge_cards"
    ADD CONSTRAINT "knowledge_cards_superseded_by_card_id_fk"
    FOREIGN KEY ("superseded_by_card_id") REFERENCES "public"."knowledge_cards"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "knowledge_cards"
    ADD CONSTRAINT "knowledge_cards_superseded_reason_chk"
    CHECK ("superseded_reason" IS NULL OR "superseded_reason" IN ('consolidation', 'duplicate_consolidation'));
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "knowledge_cards"
    ADD CONSTRAINT "knowledge_cards_superseded_complete"
    CHECK (("superseded_by_card_id" IS NULL) = ("superseded_at" IS NULL)
       AND ("superseded_by_card_id" IS NULL) = ("superseded_reason" IS NULL)
       AND ("superseded_by_card_id" IS NULL OR "superseded_by_card_id" <> "id"));
EXCEPTION WHEN duplicate_object THEN null;
END $$;

CREATE INDEX IF NOT EXISTS "knowledge_cards_superseded_by_idx" ON "knowledge_cards" ("superseded_by_card_id");
