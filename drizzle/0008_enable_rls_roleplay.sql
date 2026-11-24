-- RLS for Sprint 3 roleplay tables (server-only access via service role / direct).
ALTER TABLE "public"."roleplay_scenarios" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."roleplay_scenario_versions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."roleplay_sessions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."roleplay_messages" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."roleplay_evaluations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."roleplay_coach_links" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
