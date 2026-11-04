import { defineConfig } from "vitest/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));

/**
 * END-TO-END suite against the REAL Supabase project and OpenAI (costs tokens,
 * writes synthetic data into an isolated "[E2E]" organization).
 *   RUN_SUPABASE_E2E=1 pnpm test:e2e
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(root, "src"),
      "server-only": path.resolve(root, "tests/support/empty.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/e2e/**/*.e2e.ts"],
    setupFiles: ["dotenv/config"],
    fileParallelism: false,
    testTimeout: 600_000,
    hookTimeout: 300_000,
  },
});
