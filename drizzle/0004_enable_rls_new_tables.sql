-- New tables follow the same rule as 0002: server-only access, no Data API access.
ALTER TABLE "public"."user_permission_grants" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."content_validity_policies" ENABLE ROW LEVEL SECURITY;
