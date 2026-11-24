-- RLS for Sprint 2 pedagogy tables (server-only access).
ALTER TABLE "public"."competencies" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."learning_programs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."learning_program_versions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."learning_phases" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."learning_objectives" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."objective_prerequisites" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."objective_card_links" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."assessment_blueprints" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."assessment_blueprint_versions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."assessment_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."assessment_attempts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."assessment_answers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."assessment_competency_scores" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."learning_plans" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."learning_sessions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."learning_messages" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."learning_activities" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."competency_evidence" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."competency_mastery" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."objective_progress" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."commercial_claims" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."curriculum_proposals" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
