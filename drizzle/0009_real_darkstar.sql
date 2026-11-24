CREATE TYPE "public"."consolidation_status" AS ENUM('proposed', 'accepted', 'edited', 'rejected', 'merged', 'split');--> statement-breakpoint
CREATE TYPE "public"."import_batch_status" AS ENUM('draft', 'uploading', 'queued', 'processing', 'ready_for_consolidation', 'consolidating', 'pending_review', 'completed', 'cancelled', 'failed');--> statement-breakpoint
CREATE TYPE "public"."import_item_stage" AS ENUM('uploaded', 'validating', 'classifying', 'extracting', 'analyzing', 'ready_for_consolidation', 'consolidating', 'pending_review', 'completed', 'failed', 'cancelled', 'needs_attention', 'duplicate_exact');--> statement-breakpoint
CREATE TYPE "public"."knowledge_conflict_kind" AS ENUM('different_figures', 'different_population', 'indication_mismatch', 'outdated_vs_newer', 'commercial_exceeds_evidence', 'cross_market_terms', 'methodological_difference', 'other');--> statement-breakpoint
CREATE TYPE "public"."knowledge_conflict_status" AS ENUM('open', 'resolved', 'dismissed');--> statement-breakpoint
ALTER TYPE "public"."document_version_status" ADD VALUE 'needs_attention' BEFORE 'failed';--> statement-breakpoint
ALTER TYPE "public"."job_kind" ADD VALUE 'batch_classify';--> statement-breakpoint
ALTER TYPE "public"."job_kind" ADD VALUE 'batch_consolidate';--> statement-breakpoint
ALTER TYPE "public"."job_kind" ADD VALUE 'batch_conflict_scan';--> statement-breakpoint
CREATE TABLE "card_consolidation_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"batch_id" uuid,
	"product_id" uuid NOT NULL,
	"market_id" uuid NOT NULL,
	"status" "consolidation_status" DEFAULT 'proposed' NOT NULL,
	"title" text NOT NULL,
	"main_concept" text NOT NULL,
	"proposal" jsonb NOT NULL,
	"source_card_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source_version_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"differences" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"resulting_card_id" uuid,
	"review_notes" text,
	"reviewed_by_id" uuid,
	"reviewed_at" timestamp with time zone,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_relations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"document_id_a" uuid NOT NULL,
	"document_id_b" uuid NOT NULL,
	"relation" text NOT NULL,
	"confidence" real,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "import_batch_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"original_filename" text NOT NULL,
	"relative_path" text,
	"mime_type" text,
	"size_bytes" integer,
	"sha256" text,
	"stage" "import_item_stage" DEFAULT 'uploaded' NOT NULL,
	"status_detail" text,
	"document_id" uuid,
	"document_version_id" uuid,
	"duplicate_of_document_id" uuid,
	"classification" jsonb,
	"metadata_overrides" jsonb DEFAULT '{}'::jsonb,
	"from_zip" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "import_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"market_id" uuid NOT NULL,
	"title" text NOT NULL,
	"status" "import_batch_status" DEFAULT 'draft' NOT NULL,
	"default_confidentiality" text DEFAULT 'confidential' NOT NULL,
	"ai_processing_confirmed" boolean DEFAULT false NOT NULL,
	"estimated_ai_cost_usd" real,
	"recorded_ai_cost_usd" real,
	"item_count" integer DEFAULT 0 NOT NULL,
	"completed_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"duplicate_count" integer DEFAULT 0 NOT NULL,
	"needs_attention_count" integer DEFAULT 0 NOT NULL,
	"created_by_id" uuid NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge_conflicts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"batch_id" uuid,
	"product_id" uuid NOT NULL,
	"market_id" uuid NOT NULL,
	"kind" "knowledge_conflict_kind" NOT NULL,
	"status" "knowledge_conflict_status" DEFAULT 'open' NOT NULL,
	"summary" text NOT NULL,
	"explanation" text,
	"claim_a" text NOT NULL,
	"claim_b" text NOT NULL,
	"source_card_version_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source_document_version_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"resolution" text,
	"resolved_by_id" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "card_consolidation_proposals" ADD CONSTRAINT "card_consolidation_proposals_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_consolidation_proposals" ADD CONSTRAINT "card_consolidation_proposals_batch_id_import_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_consolidation_proposals" ADD CONSTRAINT "card_consolidation_proposals_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_consolidation_proposals" ADD CONSTRAINT "card_consolidation_proposals_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_consolidation_proposals" ADD CONSTRAINT "card_consolidation_proposals_resulting_card_id_knowledge_cards_id_fk" FOREIGN KEY ("resulting_card_id") REFERENCES "public"."knowledge_cards"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_consolidation_proposals" ADD CONSTRAINT "card_consolidation_proposals_reviewed_by_id_users_id_fk" FOREIGN KEY ("reviewed_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_consolidation_proposals" ADD CONSTRAINT "card_consolidation_proposals_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_relations" ADD CONSTRAINT "document_relations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_relations" ADD CONSTRAINT "document_relations_document_id_a_documents_id_fk" FOREIGN KEY ("document_id_a") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_relations" ADD CONSTRAINT "document_relations_document_id_b_documents_id_fk" FOREIGN KEY ("document_id_b") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batch_items" ADD CONSTRAINT "import_batch_items_batch_id_import_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batch_items" ADD CONSTRAINT "import_batch_items_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batch_items" ADD CONSTRAINT "import_batch_items_document_version_id_document_versions_id_fk" FOREIGN KEY ("document_version_id") REFERENCES "public"."document_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batch_items" ADD CONSTRAINT "import_batch_items_duplicate_of_document_id_documents_id_fk" FOREIGN KEY ("duplicate_of_document_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_conflicts" ADD CONSTRAINT "knowledge_conflicts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_conflicts" ADD CONSTRAINT "knowledge_conflicts_batch_id_import_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_conflicts" ADD CONSTRAINT "knowledge_conflicts_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_conflicts" ADD CONSTRAINT "knowledge_conflicts_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_conflicts" ADD CONSTRAINT "knowledge_conflicts_resolved_by_id_users_id_fk" FOREIGN KEY ("resolved_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "card_consolidation_batch_idx" ON "card_consolidation_proposals" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "card_consolidation_scope_idx" ON "card_consolidation_proposals" USING btree ("organization_id","product_id","market_id");--> statement-breakpoint
CREATE INDEX "document_relations_a_idx" ON "document_relations" USING btree ("document_id_a");--> statement-breakpoint
CREATE INDEX "document_relations_b_idx" ON "document_relations" USING btree ("document_id_b");--> statement-breakpoint
CREATE INDEX "import_batch_items_batch_idx" ON "import_batch_items" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "import_batch_items_sha_idx" ON "import_batch_items" USING btree ("sha256");--> statement-breakpoint
CREATE UNIQUE INDEX "import_batch_items_batch_sha_uq" ON "import_batch_items" USING btree ("batch_id","sha256");--> statement-breakpoint
CREATE INDEX "import_batches_scope_idx" ON "import_batches" USING btree ("organization_id","product_id","market_id");--> statement-breakpoint
CREATE INDEX "import_batches_status_idx" ON "import_batches" USING btree ("status");--> statement-breakpoint
CREATE INDEX "knowledge_conflicts_batch_idx" ON "knowledge_conflicts" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "knowledge_conflicts_status_idx" ON "knowledge_conflicts" USING btree ("status");