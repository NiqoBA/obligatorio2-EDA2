-- Manager assistant (chat that prepares scenario drafts and import batches). Additive only.
CREATE TABLE IF NOT EXISTS "assistant_conversations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE RESTRICT,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "product_id" uuid NOT NULL REFERENCES "products"("id") ON DELETE RESTRICT,
  "market_id" uuid NOT NULL REFERENCES "markets"("id") ON DELETE RESTRICT,
  "title" text DEFAULT 'Nueva conversación' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assistant_conversations_user_idx" ON "assistant_conversations" ("user_id", "updated_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "assistant_messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "conversation_id" uuid NOT NULL REFERENCES "assistant_conversations"("id") ON DELETE CASCADE,
  "role" text NOT NULL,
  "content" text NOT NULL,
  "client_message_id" text,
  "reply_to_id" uuid,
  "attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "artifact_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "assistant_messages_role_chk" CHECK ("role" in ('user', 'assistant'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assistant_messages_conversation_idx" ON "assistant_messages" ("conversation_id", "created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "assistant_messages_client_uq" ON "assistant_messages" ("conversation_id", "client_message_id") WHERE "client_message_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "assistant_messages_reply_uq" ON "assistant_messages" ("reply_to_id") WHERE "reply_to_id" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "assistant_artifacts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "conversation_id" uuid NOT NULL REFERENCES "assistant_conversations"("id") ON DELETE CASCADE,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE RESTRICT,
  "product_id" uuid NOT NULL REFERENCES "products"("id") ON DELETE RESTRICT,
  "market_id" uuid NOT NULL REFERENCES "markets"("id") ON DELETE RESTRICT,
  "kind" text NOT NULL,
  "status" text NOT NULL,
  "revision" integer DEFAULT 1 NOT NULL,
  "data" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "files" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "scenario_id" uuid REFERENCES "roleplay_scenarios"("id") ON DELETE SET NULL,
  "scenario_version_id" uuid,
  "saved_revision" integer,
  "batch_id" uuid REFERENCES "import_batches"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "assistant_artifacts_kind_chk" CHECK ("kind" in ('scenario', 'import'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assistant_artifacts_conversation_idx" ON "assistant_artifacts" ("conversation_id", "created_at");
--> statement-breakpoint
-- Same isolation as the other application tables (server-side access only).
ALTER TABLE "assistant_conversations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "assistant_messages" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "assistant_artifacts" ENABLE ROW LEVEL SECURITY;
