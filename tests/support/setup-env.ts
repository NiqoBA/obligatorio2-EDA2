import "dotenv/config";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Tests ALWAYS run against a disposable database. Refuse anything that looks remote.
const testUrl =
  process.env.TEST_DATABASE_URL ?? "postgres://sgtraining:sgtraining_local_only@localhost:5434/sgtraining_test";
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(testUrl)) {
  throw new Error(`TEST_DATABASE_URL debe apuntar a una base local descartable (recibido host no local).`);
}
process.env.DATABASE_URL = testUrl;
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = mkdtempSync(path.join(tmpdir(), "sg-test-storage-"));
// Keep the real key available only for the opt-in live tests.
process.env.LIVE_OPENAI_API_KEY = process.env.OPENAI_API_KEY ?? "";
process.env.OPENAI_API_KEY = "";
