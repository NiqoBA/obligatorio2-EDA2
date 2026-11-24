-- «Coach» general (menú lateral): conversaciones privadas por usuario, sin plan, ligadas a un
-- producto × mercado autorizado. Additive only: existing training-coach sessions are untouched.
ALTER TYPE "learning_session_kind" ADD VALUE IF NOT EXISTS 'consult';
--> statement-breakpoint
ALTER TABLE "learning_sessions" ADD COLUMN IF NOT EXISTS "product_id" uuid REFERENCES "products"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "learning_sessions" ADD COLUMN IF NOT EXISTS "market_id" uuid REFERENCES "markets"("id") ON DELETE RESTRICT;
--> statement-breakpoint
-- Conversation title (first question, truncated) and last activity, for «Conversaciones».
ALTER TABLE "learning_sessions" ADD COLUMN IF NOT EXISTS "title" text;
--> statement-breakpoint
ALTER TABLE "learning_sessions" ADD COLUMN IF NOT EXISTS "last_message_at" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "learning_sessions_user_scope_idx"
  ON "learning_sessions" ("user_id", "kind", "product_id", "market_id", "last_message_at");
