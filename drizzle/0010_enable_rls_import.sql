-- RLS for Sprint 3.5 import / consolidation tables
ALTER TABLE "public"."import_batches" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."import_batch_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."card_consolidation_proposals" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."knowledge_conflicts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."document_relations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
