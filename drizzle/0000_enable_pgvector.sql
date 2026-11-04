-- pgvector provides the `vector` type and HNSW index used for semantic retrieval.
-- Installed in the `extensions` schema, as Supabase recommends.
CREATE SCHEMA IF NOT EXISTS extensions;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;
