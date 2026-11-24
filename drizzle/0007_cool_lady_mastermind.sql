CREATE TYPE "public"."compliance_gate" AS ENUM('pass', 'fail', 'incomplete');--> statement-breakpoint
CREATE TYPE "public"."physician_attitude" AS ENUM('receptive', 'neutral', 'skeptical', 'resistant', 'hostile');--> statement-breakpoint
CREATE TYPE "public"."readiness_provisional" AS ENUM('not_ready', 'needs_practice', 'provisionally_ready', 'incomplete_evidence');--> statement-breakpoint
CREATE TYPE "public"."roleplay_session_status" AS ENUM('active', 'paused', 'completed', 'abandoned');--> statement-breakpoint
CREATE TYPE "public"."roleplay_speaker" AS ENUM('physician', 'representative', 'system');--> statement-breakpoint
CREATE TYPE "public"."rubric_criterion_result" AS ENUM('demonstrated', 'partial', 'incorrect', 'incomplete');--> statement-breakpoint
CREATE TYPE "public"."scenario_mode" AS ENUM('practice', 'evaluated');--> statement-breakpoint
CREATE TYPE "public"."scenario_status" AS ENUM('draft', 'published', 'archived');--> statement-breakpoint
CREATE TABLE "roleplay_coach_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"evaluation_id" uuid NOT NULL,
	"objective_id" uuid,
	"card_id" uuid,
	"competency_id" uuid,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "roleplay_evaluations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"scenario_version_id" uuid NOT NULL,
	"overall_score" real,
	"dimension_scores" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"strengths" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"weaknesses" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"objections_handled" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"objections_pending" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"critical_errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"compliance_gate" "compliance_gate" DEFAULT 'incomplete' NOT NULL,
	"readiness_provisional" "readiness_provisional" DEFAULT 'incomplete_evidence' NOT NULL,
	"visit_summary" text,
	"observable_outcome" text,
	"coach_recommendations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"llm_raw" jsonb,
	"is_official" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "roleplay_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"turn_index" integer NOT NULL,
	"speaker" "roleplay_speaker" NOT NULL,
	"content" text NOT NULL,
	"modality" text DEFAULT 'text' NOT NULL,
	"assisted" boolean DEFAULT false NOT NULL,
	"physician_state_after" jsonb,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "roleplay_scenario_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scenario_id" uuid NOT NULL,
	"version_number" integer NOT NULL,
	"status" "scenario_status" DEFAULT 'draft' NOT NULL,
	"mode" "scenario_mode" DEFAULT 'practice' NOT NULL,
	"difficulty" "difficulty_level" DEFAULT 'basic' NOT NULL,
	"public_config" jsonb NOT NULL,
	"hidden_config" jsonb NOT NULL,
	"rubric" jsonb NOT NULL,
	"competency_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"approved_card_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"changelog" text,
	"published_at" timestamp with time zone,
	"published_by_id" uuid,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "roleplay_scenarios" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"market_id" uuid NOT NULL,
	"locale" text DEFAULT 'es-MX' NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"status" "scenario_status" DEFAULT 'draft' NOT NULL,
	"published_version_id" uuid,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "roleplay_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"scenario_version_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"market_id" uuid NOT NULL,
	"mode" "scenario_mode" NOT NULL,
	"status" "roleplay_session_status" DEFAULT 'active' NOT NULL,
	"is_demo" boolean DEFAULT false NOT NULL,
	"hint_paused" boolean DEFAULT false NOT NULL,
	"physician_state" jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "roleplay_coach_links" ADD CONSTRAINT "roleplay_coach_links_evaluation_id_roleplay_evaluations_id_fk" FOREIGN KEY ("evaluation_id") REFERENCES "public"."roleplay_evaluations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_coach_links" ADD CONSTRAINT "roleplay_coach_links_objective_id_learning_objectives_id_fk" FOREIGN KEY ("objective_id") REFERENCES "public"."learning_objectives"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_coach_links" ADD CONSTRAINT "roleplay_coach_links_card_id_knowledge_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."knowledge_cards"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_coach_links" ADD CONSTRAINT "roleplay_coach_links_competency_id_competencies_id_fk" FOREIGN KEY ("competency_id") REFERENCES "public"."competencies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_evaluations" ADD CONSTRAINT "roleplay_evaluations_session_id_roleplay_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."roleplay_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_evaluations" ADD CONSTRAINT "roleplay_evaluations_scenario_version_id_roleplay_scenario_versions_id_fk" FOREIGN KEY ("scenario_version_id") REFERENCES "public"."roleplay_scenario_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_messages" ADD CONSTRAINT "roleplay_messages_session_id_roleplay_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."roleplay_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_scenario_versions" ADD CONSTRAINT "roleplay_scenario_versions_scenario_id_roleplay_scenarios_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."roleplay_scenarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_scenario_versions" ADD CONSTRAINT "roleplay_scenario_versions_published_by_id_users_id_fk" FOREIGN KEY ("published_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_scenario_versions" ADD CONSTRAINT "roleplay_scenario_versions_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_scenarios" ADD CONSTRAINT "roleplay_scenarios_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_scenarios" ADD CONSTRAINT "roleplay_scenarios_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_scenarios" ADD CONSTRAINT "roleplay_scenarios_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_scenarios" ADD CONSTRAINT "roleplay_scenarios_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_sessions" ADD CONSTRAINT "roleplay_sessions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_sessions" ADD CONSTRAINT "roleplay_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_sessions" ADD CONSTRAINT "roleplay_sessions_scenario_version_id_roleplay_scenario_versions_id_fk" FOREIGN KEY ("scenario_version_id") REFERENCES "public"."roleplay_scenario_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_sessions" ADD CONSTRAINT "roleplay_sessions_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roleplay_sessions" ADD CONSTRAINT "roleplay_sessions_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "roleplay_coach_links_eval_idx" ON "roleplay_coach_links" USING btree ("evaluation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "roleplay_evaluations_session_uq" ON "roleplay_evaluations" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "roleplay_messages_session_turn_uq" ON "roleplay_messages" USING btree ("session_id","turn_index");--> statement-breakpoint
CREATE INDEX "roleplay_messages_session_idx" ON "roleplay_messages" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rsv_scenario_version_uq" ON "roleplay_scenario_versions" USING btree ("scenario_id","version_number");--> statement-breakpoint
CREATE UNIQUE INDEX "roleplay_scenarios_org_slug_uq" ON "roleplay_scenarios" USING btree ("organization_id","slug");--> statement-breakpoint
CREATE INDEX "roleplay_scenarios_scope_idx" ON "roleplay_scenarios" USING btree ("organization_id","product_id","market_id");--> statement-breakpoint
CREATE INDEX "roleplay_sessions_user_status_idx" ON "roleplay_sessions" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "roleplay_sessions_scope_idx" ON "roleplay_sessions" USING btree ("organization_id","product_id","market_id");