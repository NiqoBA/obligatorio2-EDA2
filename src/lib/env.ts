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
  MAX_UPLOAD_MB: z.coerce.number().positive().max(200).default(25),

  AI_CHAT_PROVIDER: z.enum(["openai"]).default("openai"),
  AI_CHAT_MODEL: z.string().default("gpt-6.1-sol"),
  AI_CHAT_EFFORT: z.enum(["low", "medium", "high", "xhigh"]).default("high"),
  AI_EMBEDDING_PROVIDER: z.enum(["openai"]).default("openai"),
  AI_EMBEDDING_MODEL: z.string().default("text-embedding-3-small"),
  AI_EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().default(1536),
  OPENAI_API_KEY: optionalString,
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
