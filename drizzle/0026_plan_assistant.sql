-- Plan mode · the Asistente works on the plan (stage 3) and publishing keeps the plan's layout.
-- 1) A «plan» card in the Asistente (points to the plan draft through data.proposalId).
ALTER TABLE "assistant_artifacts" DROP CONSTRAINT IF EXISTS "assistant_artifacts_kind_chk";
--> statement-breakpoint
ALTER TABLE "assistant_artifacts" ADD CONSTRAINT "assistant_artifacts_kind_chk" CHECK ("kind" in ('scenario', 'import', 'plan'));
--> statement-breakpoint
-- 2) Published plan layout per program version: phase texts, complementary material and the light
--    editorial layer (slide titles / hidden). NULL for versions published card by card.
ALTER TABLE "learning_program_versions" ADD COLUMN IF NOT EXISTS "plan_layout" jsonb;
