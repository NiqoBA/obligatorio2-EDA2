-- Practice voice (Realtime/WebRTC) for roleplays. Additive only; no audio is ever stored.
-- Scenario-level voice configuration ({ enabled, voice }); null = voice not offered.
ALTER TABLE "roleplay_scenarios" ADD COLUMN IF NOT EXISTS "voice_config" jsonb;
--> statement-breakpoint
-- Per-turn voice metadata (provider item id, timestamps, interruption, latency, dubious terms).
ALTER TABLE "roleplay_messages" ADD COLUMN IF NOT EXISTS "voice_meta" jsonb;
--> statement-breakpoint
-- A provider item is stored once per session: retries and reconnects never duplicate a turn.
CREATE UNIQUE INDEX IF NOT EXISTS "roleplay_messages_voice_item_uq"
  ON "roleplay_messages" ("session_id", ("voice_meta" ->> 'itemId'))
  WHERE "voice_meta" ? 'itemId';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "roleplay_voice_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "session_id" uuid NOT NULL REFERENCES "roleplay_sessions"("id") ON DELETE CASCADE,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE RESTRICT,
  "segment_id" text NOT NULL,
  "event_key" text NOT NULL,
  "type" text NOT NULL,
  "item_id" text,
  "turn_index" integer,
  "payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "roleplay_voice_events_key_uq" ON "roleplay_voice_events" ("session_id", "event_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "roleplay_voice_events_session_idx" ON "roleplay_voice_events" ("session_id", "occurred_at");
--> statement-breakpoint
ALTER TABLE "roleplay_voice_events" ENABLE ROW LEVEL SECURITY;
