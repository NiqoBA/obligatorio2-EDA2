CREATE TYPE "public"."content_type" AS ENUM('scientific_evidence', 'product_information', 'commercial_message', 'sop', 'pricing');--> statement-breakpoint
CREATE TYPE "public"."document_confidentiality" AS ENUM('public', 'internal', 'confidential');--> statement-breakpoint
ALTER TYPE "public"."approval_action" ADD VALUE 'revalidated';--> statement-breakpoint
ALTER TYPE "public"."approval_action" ADD VALUE 'invalidated';--> statement-breakpoint
CREATE TABLE "user_permission_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"permission" text NOT NULL,
	"granted_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "content_validity_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"content_type" "content_type" NOT NULL,
	"validity_months" integer,
	"requires_explicit_expiry" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cvp_months_or_explicit" CHECK ("content_validity_policies"."requires_explicit_expiry" OR ("content_validity_policies"."validity_months" IS NOT NULL AND "content_validity_policies"."validity_months" BETWEEN 1 AND 60))
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "must_change_password" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "created_by_id" uuid;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "confidentiality" "document_confidentiality" DEFAULT 'confidential' NOT NULL;--> statement-breakpoint
ALTER TABLE "knowledge_card_versions" ADD COLUMN "content_type" "content_type";--> statement-breakpoint
ALTER TABLE "knowledge_card_versions" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "knowledge_card_versions" ADD COLUMN "last_revalidated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "knowledge_card_versions" ADD COLUMN "last_revalidated_by_id" uuid;--> statement-breakpoint
ALTER TABLE "knowledge_card_versions" ADD COLUMN "invalidated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "knowledge_card_versions" ADD COLUMN "invalidated_by_id" uuid;--> statement-breakpoint
ALTER TABLE "knowledge_card_versions" ADD COLUMN "invalidation_reason" text;--> statement-breakpoint
ALTER TABLE "user_permission_grants" ADD CONSTRAINT "user_permission_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_permission_grants" ADD CONSTRAINT "user_permission_grants_granted_by_id_users_id_fk" FOREIGN KEY ("granted_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_validity_policies" ADD CONSTRAINT "content_validity_policies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "upg_user_permission_uq" ON "user_permission_grants" USING btree ("user_id","permission");--> statement-breakpoint
CREATE UNIQUE INDEX "cvp_org_type_uq" ON "content_validity_policies" USING btree ("organization_id","content_type");--> statement-breakpoint
ALTER TABLE "knowledge_card_versions" ADD CONSTRAINT "knowledge_card_versions_last_revalidated_by_id_users_id_fk" FOREIGN KEY ("last_revalidated_by_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_card_versions" ADD CONSTRAINT "knowledge_card_versions_invalidated_by_id_users_id_fk" FOREIGN KEY ("invalidated_by_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kcv_expires_idx" ON "knowledge_card_versions" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "knowledge_card_versions" ADD CONSTRAINT "kcv_approved_requires_validity" CHECK ("knowledge_card_versions"."status" <> 'approved' OR ("knowledge_card_versions"."expires_at" IS NOT NULL AND "knowledge_card_versions"."content_type" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "knowledge_card_versions" ADD CONSTRAINT "kcv_invalidation_complete" CHECK ("knowledge_card_versions"."invalidated_at" IS NULL OR ("knowledge_card_versions"."invalidated_by_id" IS NOT NULL AND "knowledge_card_versions"."invalidation_reason" IS NOT NULL));