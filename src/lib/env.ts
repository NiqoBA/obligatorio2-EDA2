import { z } from "zod";

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined));

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL es obligatorio"),

  NEXT_PUBLIC_SUPABASE_URL: optionalString,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: optionalString,
  SUPABASE_SECRET_KEY: optionalString,

  STORAGE_DRIVER: z.enum(["supabase", "local"]).default("supabase"),
  SUPABASE_STORAGE_BUCKET: z.string().default("documents"),
  STORAGE_LOCAL_DIR: z.string().default("./storage"),
  /** Max size for a single document via the knowledge upload UI. */
  MAX_UPLOAD_MB: z.coerce.number().positive().max(512).default(25),
  /** Max files per import batch (after ZIP expansion). */
  IMPORT_BATCH_MAX_FILES: z.coerce.number().int().positive().max(500).default(50),
  /** Max size of one document inside a batch (after ZIP expansion). */
  IMPORT_BATCH_MAX_FILE_MB: z.coerce.number().positive().max(512).default(60),
  /** Max size of a ZIP container before expansion. */
  IMPORT_BATCH_MAX_ZIP_MB: z.coerce.number().positive().max(2048).default(200),
  /** Max uncompressed bytes across a ZIP (ZIP bomb guard). */
  IMPORT_BATCH_MAX_UNCOMPRESSED_MB: z.coerce.number().positive().max(2000).default(200),
  /** Max entries inside a single ZIP. */
  IMPORT_BATCH_MAX_ZIP_ENTRIES: z.coerce.number().int().positive().max(2000).default(100),
  /**
   * Multipart bodies larger than this must use direct/chunked storage upload
   * (avoids Next.js / reverse-proxy body limits).
   */
  IMPORT_BATCH_PROXY_MB: z.coerce.number().positive().max(100).default(15),
  /** Chunk size for resumable batch uploads through the app API. */
  IMPORT_BATCH_CHUNK_MB: z.coerce.number().positive().max(10).default(4),
  /** Soft concurrency hint for batch item processing (worker still claims one job at a time). */
  IMPORT_BATCH_CONCURRENCY: z.coerce.number().int().positive().max(10).default(3),
  /** Rough USD estimate per 1M input tokens (display only). */
  AI_COST_USD_PER_1M_INPUT: z.coerce.number().nonnegative().default(2),
  AI_COST_USD_PER_1M_OUTPUT: z.coerce.number().nonnegative().default(8),
  /** Embedding price (text-embedding-3-small list price). Used for budget accounting. */
  /** Optional hard cap (USD) for all AI calls of this process run, e.g. an authorized QA run. */
  AI_RUN_BUDGET_USD: z.coerce.number().nonnegative().optional(),
  /** Start of the capped run (ISO): a restarted process charges what was recorded since then. */
  AI_RUN_BUDGET_SINCE: optionalString,
  AI_EMBEDDING_COST_USD_PER_1M: z.coerce.number().nonnegative().default(0.02),

  AI_CHAT_PROVIDER: z.enum(["openai"]).default("openai"),
  AI_CHAT_MODEL: z.string().default("gpt-6.1-sol"),
  AI_CHAT_EFFORT: z.enum(["low", "medium", "high", "xhigh"]).default("high"),
  AI_EMBEDDING_PROVIDER: z.enum(["openai"]).default("openai"),
  AI_EMBEDDING_MODEL: z.string().default("text-embedding-3-small"),
  AI_EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().default(1536),
  OPENAI_API_KEY: optionalString,
  /**
   * Practice voice (Realtime over WebRTC). Off by default: a live voice visit spends audio tokens,
   * so it must be switched on explicitly per environment (and per scenario).
   */
  ROLEPLAY_VOICE_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  ROLEPLAY_VOICE_MODEL: z.string().default("gpt-realtime-2.1-mini"),
  /** Must be supported on the Realtime endpoint (gpt-transcribe is not, per OpenAI's model page). */
  ROLEPLAY_VOICE_TRANSCRIBE_MODEL: z.string().default("gpt-4o-transcribe"),
  /** Max connection segments per visit (each reconnect opens one) — bounds spend per visit. */
  ROLEPLAY_VOICE_MAX_SEGMENTS: z.coerce.number().int().positive().max(20).default(6),
  /** Max minutes of one voice segment (the client closes it; the provider caps sessions too). */
  ROLEPLAY_VOICE_MAX_SEGMENT_MINUTES: z.coerce.number().positive().max(60).default(15),
  /** gpt-realtime-2.1-mini list prices (USD per 1M tokens), per OpenAI's model page (Nov 2026). */
  ROLEPLAY_VOICE_COST_AUDIO_IN_PER_1M: z.coerce.number().nonnegative().default(10),
  ROLEPLAY_VOICE_COST_AUDIO_OUT_PER_1M: z.coerce.number().nonnegative().default(20),
  ROLEPLAY_VOICE_COST_TEXT_IN_PER_1M: z.coerce.number().nonnegative().default(0.6),
  ROLEPLAY_VOICE_COST_TEXT_OUT_PER_1M: z.coerce.number().nonnegative().default(2.4),
  ROLEPLAY_VOICE_COST_CACHED_IN_PER_1M: z.coerce.number().nonnegative().default(0.3),
  ROLEPLAY_VOICE_COST_CACHED_TEXT_IN_PER_1M: z.coerce.number().nonnegative().default(0.06),
  /** gpt-4o-transcribe official prices: USD 2.50 / 1M audio-in tokens, 10 / 1M text-out, ≈0.006 / min. */
  ROLEPLAY_VOICE_TRANSCRIBE_AUDIO_IN_PER_1M: z.coerce.number().nonnegative().default(2.5),
  ROLEPLAY_VOICE_TRANSCRIBE_TEXT_OUT_PER_1M: z.coerce.number().nonnegative().default(10),
  ROLEPLAY_VOICE_TRANSCRIBE_USD_PER_MIN: z.coerce.number().nonnegative().default(0.006),
  /** Upper bound per minute for audio still pending transcription at a cut (2× the official estimate). */
  ROLEPLAY_VOICE_TRANSCRIBE_PENDING_USD_PER_MIN: z.coerce.number().nonnegative().default(0.012),
  /** Caps fixed by the server on every voice call: they bound the cost of ONE response. */
  ROLEPLAY_VOICE_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().max(4096).default(600),
  ROLEPLAY_VOICE_CONTEXT_TOKENS: z.coerce.number().int().positive().max(32000).default(6000),
  /** Longest representative turn: the server hangs up a turn that runs longer (bounds pending transcription). */
  ROLEPLAY_VOICE_MAX_TURN_MINUTES: z.coerce.number().positive().max(10).default(2),
  /** Controlled QA only: max responses per voice call (the server cancels and hangs up beyond it). */
  ROLEPLAY_VOICE_QA_MAX_RESPONSES: z.coerce.number().int().positive().optional(),
  /** Part of AI_RUN_BUDGET_USD kept for what follows the voice (chat turns + final evaluation). */
  ROLEPLAY_VOICE_RESERVE_USD: z.coerce.number().nonnegative().default(0.26),
  /**
   * Internal authorization to send documents classified as CONFIDENTIAL to the
   * external AI provider. Default false: such documents are only parsed locally.
   */
  AI_CONFIDENTIAL_PROCESSING_APPROVED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  /** development | staging | production. Demo data is refused in production. */
  APP_ENV: z.enum(["development", "staging", "production"]).default("development"),
  /** Public base URL of the app (used for auth redirects). */
  APP_URL: z.string().url().default("http://localhost:3100"),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

/** Validated server environment. Never import this from client components. */
export function getEnv(): Env {
  if (!cached) {
    const parsed = envSchema.safeParse(process.env);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      throw new Error(`Configuración de entorno inválida: ${issues}`);
    }
    cached = parsed.data;
  }
  return cached;
}

/** Test helper: forget the cached environment after mutating process.env. */
export function resetEnvCache(): void {
  cached = undefined;
}

export function requireSupabaseConfig(): { url: string; publishableKey: string } {
  const env = getEnv();
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
    throw new Error("Faltan NEXT_PUBLIC_SUPABASE_URL o NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  }
  return { url: env.NEXT_PUBLIC_SUPABASE_URL, publishableKey: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY };
}
