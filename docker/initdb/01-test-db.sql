-- Mirrors Supabase: extensions live in the `extensions` schema, which is on the search_path.
CREATE SCHEMA IF NOT EXISTS extensions;
ALTER DATABASE sgtraining SET search_path TO "$user", public, extensions;

-- Separate database used by the automated test suite (never holds real data).
CREATE DATABASE sgtraining_test OWNER sgtraining;
ALTER DATABASE sgtraining_test SET search_path TO "$user", public, extensions;
\connect sgtraining_test
CREATE SCHEMA IF NOT EXISTS extensions;
