import type { z } from "zod";

export interface AiCallContext {
  purpose: string;
  organizationId?: string | null;
  processingJobId?: string | null;
}

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface StructuredRequest<S extends z.ZodType> {
  /** Trusted operator instructions. */
  system: string;
  /** User turn. Untrusted content must be wrapped by the caller as data. */
  user: string;
  schema: S;
  maxTokens?: number;
  /** Per-call reasoning effort (defaults to AI_CHAT_EFFORT). Used by latency-sensitive callers. */
  effort?: "low" | "medium" | "high" | "xhigh";
}

export interface StructuredResult<T> {
  data: T;
  usage: TokenUsage;
  provider: string;
  model: string;
}

export interface StreamOptions {
  /** Raw text deltas of the structured (JSON) output, in order, as the model produces them. */
  onTextDelta: (delta: string) => void;
  /** Aborts the upstream request (client disconnected / cancelled). */
  signal?: AbortSignal;
}

/** Chat / structured-output provider (Anthropic today; others pluggable). */
export interface ChatProvider {
  readonly name: string;
  readonly model: string;
  generateStructured<S extends z.ZodType>(
    request: StructuredRequest<S>,
    ctx: AiCallContext,
  ): Promise<StructuredResult<z.infer<S>>>;
  /**
   * Same contract as `generateStructured` (validated result at the end) but forwards the
   * model's output deltas while generating. Optional: callers fall back to non-streaming.
   */
  streamStructured?<S extends z.ZodType>(
    request: StructuredRequest<S>,
    ctx: AiCallContext,
    opts: StreamOptions,
  ): Promise<StructuredResult<z.infer<S>>>;
}

export interface EmbeddingResult {
  vectors: number[][];
  usage: TokenUsage;
  provider: string;
  model: string;
}

export interface EmbeddingProvider {
  readonly name: string;
  readonly model: string;
  readonly dimensions: number;
  embed(texts: string[], ctx: AiCallContext): Promise<EmbeddingResult>;
}

/** Thrown by providers; carries the outcome category for usage logging. */
export class AiProviderError extends Error {
  constructor(
    message: string,
    public readonly outcome: "failed" | "refused" | "invalid_output",
    public readonly usage: TokenUsage = {},
    public readonly retryable = false,
  ) {
    super(message);
    this.name = "AiProviderError";
  }
}
