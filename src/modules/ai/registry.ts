import type { z } from "zod";
import { getDb } from "@/db/client";
import { aiInvocations } from "@/db/schema";
import { getEnv } from "@/lib/env";
import { DomainError, errorMessage } from "@/lib/errors";
import { EMBEDDING_DIMENSIONS } from "@/db/schema";
import { OpenAIChatProvider } from "./openai-chat";
import { getRunBudget, type Reservation, type RunBudget } from "./run-budget";
import { ensureRunBudgetRecovered } from "./run-budget-recovery";
import { OpenAIEmbeddingProvider } from "./openai-embeddings";
import {
  AiProviderError,
  type AiCallContext,
  type ChatProvider,
  type EmbeddingProvider,
  type StreamOptions,
  type StructuredRequest,
  type StructuredResult,
  type TokenUsage,
} from "./types";

let chatOverride: ChatProvider | null | undefined;
let embeddingOverride: EmbeddingProvider | null | undefined;

/** Returns null when no provider credentials are configured. */
export function getChatProvider(): ChatProvider | null {
  if (chatOverride !== undefined) return chatOverride;
  const env = getEnv();
  if (env.AI_CHAT_PROVIDER === "openai" && env.OPENAI_API_KEY) {
    return new OpenAIChatProvider(env.OPENAI_API_KEY, env.AI_CHAT_MODEL, env.AI_CHAT_EFFORT);
  }
  return null;
}

export function getEmbeddingProvider(): EmbeddingProvider | null {
  if (embeddingOverride !== undefined) return embeddingOverride;
  const env = getEnv();
  if (env.AI_EMBEDDING_DIMENSIONS !== EMBEDDING_DIMENSIONS) {
    throw new DomainError(
      "VALIDATION",
      `AI_EMBEDDING_DIMENSIONS=${env.AI_EMBEDDING_DIMENSIONS} no coincide con la columna vectorial (${EMBEDDING_DIMENSIONS}).`,
    );
  }
  if (env.AI_EMBEDDING_PROVIDER === "openai" && env.OPENAI_API_KEY) {
    return new OpenAIEmbeddingProvider(env.OPENAI_API_KEY, env.AI_EMBEDDING_MODEL, env.AI_EMBEDDING_DIMENSIONS);
  }
  return null;
}

/** Test-only injection of provider doubles. Pass `undefined` to restore env-based resolution. */
export function setAiProvidersForTests(p: { chat?: ChatProvider | null; embedding?: EmbeddingProvider | null }): void {
  chatOverride = p.chat;
  embeddingOverride = p.embedding;
}

export interface AiStatus {
  chat: { available: boolean; provider: string; model: string };
  embeddings: { available: boolean; provider: string; model: string };
}

export function getAiStatus(): AiStatus {
  const env = getEnv();
  const chat = getChatProvider();
  let embedding: EmbeddingProvider | null = null;
  try {
    embedding = getEmbeddingProvider();
  } catch {
    embedding = null;
  }
  return {
    chat: { available: !!chat, provider: chat?.name ?? env.AI_CHAT_PROVIDER, model: chat?.model ?? env.AI_CHAT_MODEL },
    embeddings: {
      available: !!embedding,
      provider: embedding?.name ?? env.AI_EMBEDDING_PROVIDER,
      model: embedding?.model ?? env.AI_EMBEDDING_MODEL,
    },
  };
}

async function logInvocation(
  ctx: AiCallContext,
  provider: string,
  model: string,
  status: string,
  usage: TokenUsage,
  latencyMs: number,
  error?: string,
  attempts = 1,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await insertInvocation(ctx, provider, model, status, usage, latencyMs, error);
      return;
    } catch (e) {
      if (attempt < attempts) {
        await new Promise((r) => setTimeout(r, 250 * attempt));
        continue;
      }
      // Usage logging must never break the main flow.
      console.error(
        `[ai] no se pudo registrar la invocación (${ctx.purpose}, ${model}, ${status}, entrada ${usage.inputTokens ?? "?"} tokens) tras ${attempt} intento(s):`,
        errorMessage(e),
      );
      return;
    }
  }
}

/** Invocation records written off the response path (see `embedTexts` `deferLog`). */
const pendingLogs = new Set<Promise<void>>();

/** Waits for the invocation records still being written in the background. */
export async function flushInvocationLogs(): Promise<void> {
  while (pendingLogs.size > 0) await Promise.all([...pendingLogs]);
}

function deferLog(write: () => Promise<void>): void {
  const p = write().finally(() => pendingLogs.delete(p));
  pendingLogs.add(p);
}

async function insertInvocation(
  ctx: AiCallContext,
  provider: string,
  model: string,
  status: string,
  usage: TokenUsage,
  latencyMs: number,
  error?: string,
): Promise<void> {
  await getDb().insert(aiInvocations).values({
    organizationId: ctx.organizationId ?? null,
    processingJobId: ctx.processingJobId ?? null,
    purpose: ctx.purpose,
    provider,
    model,
    status,
    inputTokens: usage.inputTokens ?? null,
    outputTokens: usage.outputTokens ?? null,
    latencyMs,
    errorMessage: error ?? null,
  });
}


/** Extra input the request carries besides the prompt text (JSON schema of the structured output). */
const SCHEMA_MARGIN_CHARS = 6000;

function reserveChat<S extends z.ZodType>(request: StructuredRequest<S>, ctx: AiCallContext) {
  const budget = getRunBudget(getEnv());
  if (!budget) return { budget: null, reservation: null, request };
  const reservation = budget.reserve(
    request.system.length + request.user.length + SCHEMA_MARGIN_CHARS,
    request.maxTokens ?? 16000,
    ctx.purpose,
  );
  console.log(
    `[ai-budget] ${ctx.purpose}: máx. USD ${reservation.maxCostUsd.toFixed(4)} (salida ≤ ${reservation.maxOutputTokens}) · restante antes de la llamada USD ${(budget.remainingUsd + reservation.maxCostUsd).toFixed(4)}`,
  );
  return { budget, reservation, request: { ...request, maxTokens: reservation.maxOutputTokens } };
}

function settleChat(budget: RunBudget | null, r: Reservation | null, purpose: string, status: string, usage: { inputTokens?: number; outputTokens?: number }) {
  if (!budget || !r) return;
  const cost = budget.settle(r, purpose, status, usage);
  console.log(`[ai-budget] ${purpose} ${status}: USD ${cost.toFixed(4)} · gastado USD ${budget.spentUsd.toFixed(4)} de ${budget.limitUsd}`);
}

/** Structured generation with usage logging. Throws AI_UNAVAILABLE without credentials. */
export async function generateStructured<S extends z.ZodType>(
  request: StructuredRequest<S>,
  ctx: AiCallContext,
): Promise<StructuredResult<z.infer<S>>> {
  const provider = getChatProvider();
  if (!provider) {
    throw new DomainError("AI_UNAVAILABLE", "La extracción con IA no está disponible: falta configurar OPENAI_API_KEY.");
  }
  await ensureRunBudgetRecovered();
  const guard = reserveChat(request, ctx);
  const t0 = Date.now();
  try {
    const result = await provider.generateStructured(guard.request, ctx);
    settleChat(guard.budget, guard.reservation, ctx.purpose, "succeeded", result.usage);
    await logInvocation(ctx, result.provider, result.model, "succeeded", result.usage, Date.now() - t0);
    return result;
  } catch (e) {
    const outcome = e instanceof AiProviderError ? e.outcome : "failed";
    const usage = e instanceof AiProviderError ? e.usage : {};
    settleChat(guard.budget, guard.reservation, ctx.purpose, outcome, usage);
    await logInvocation(ctx, provider.name, provider.model, outcome, usage, Date.now() - t0, errorMessage(e));
    throw e;
  }
}

/**
 * Streaming structured generation with the same usage logging and validation as
 * `generateStructured`. Deltas are the raw structured-output text as produced by the model.
 * Providers without streaming fall back to a single non-streamed call (no fake typing).
 */
export async function streamStructured<S extends z.ZodType>(
  request: StructuredRequest<S>,
  ctx: AiCallContext,
  opts: StreamOptions,
): Promise<StructuredResult<z.infer<S>>> {
  const provider = getChatProvider();
  if (!provider) {
    throw new DomainError("AI_UNAVAILABLE", "La IA no está disponible: falta configurar OPENAI_API_KEY.");
  }
  await ensureRunBudgetRecovered();
  const guard = reserveChat(request, ctx);
  const t0 = Date.now();
  try {
    const result = provider.streamStructured
      ? await provider.streamStructured(guard.request, ctx, opts)
      : await provider.generateStructured(guard.request, ctx);
    settleChat(guard.budget, guard.reservation, ctx.purpose, "succeeded", result.usage);
    await logInvocation(ctx, result.provider, result.model, "succeeded", result.usage, Date.now() - t0);
    return result;
  } catch (e) {
    const outcome = e instanceof AiProviderError ? e.outcome : "failed";
    const usage = e instanceof AiProviderError ? e.usage : {};
    settleChat(guard.budget, guard.reservation, ctx.purpose, outcome, usage);
    const reason = opts.signal?.aborted ? `cancelled: ${errorMessage(e)}` : errorMessage(e);
    await logInvocation(ctx, provider.name, provider.model, outcome, usage, Date.now() - t0, reason);
    throw e;
  }
}

/** Embeddings with usage logging. Throws AI_UNAVAILABLE without credentials. */
/**
 * `deferLog`: the run budget is still reserved before the call and settled (in memory) before
 * returning, so the cap is enforced immediately; only the `ai_invocations` row — what rebuilds
 * the budget after a restart — is written in the background (with retries) instead of delaying
 * the caller by a database round trip.
 */
export async function embedTexts(texts: string[], ctx: AiCallContext, opts: { deferLog?: boolean } = {}) {
  const provider = getEmbeddingProvider();
  if (!provider) {
    throw new DomainError("AI_UNAVAILABLE", "Los embeddings no están disponibles: falta configurar OPENAI_API_KEY.");
  }
  await ensureRunBudgetRecovered();
  const budget = getRunBudget(getEnv());
  const rate = getEnv().AI_EMBEDDING_COST_USD_PER_1M;
  const chars = texts.reduce((a, t) => a + t.length, 0);
  const reservation = budget ? budget.reserveFixed(((chars / 3) * rate) / 1_000_000, ctx.purpose) : null;
  const t0 = Date.now();
  try {
    const result = await provider.embed(texts, ctx);
    if (budget && reservation) {
      budget.settleFixed(reservation, ctx.purpose, "succeeded", ((result.usage.inputTokens ?? Math.ceil(chars / 3)) * rate) / 1_000_000, result.usage.inputTokens ?? 0);
    }
    const latency = Date.now() - t0;
    if (opts.deferLog) deferLog(() => logInvocation(ctx, result.provider, result.model, "succeeded", result.usage, latency, undefined, 3));
    else await logInvocation(ctx, result.provider, result.model, "succeeded", result.usage, latency);
    return result;
  } catch (e) {
    if (budget && reservation) budget.settleFixed(reservation, ctx.purpose, "failed", 0);
    const outcome = e instanceof AiProviderError ? e.outcome : "failed";
    await logInvocation(ctx, provider.name, provider.model, outcome, {}, Date.now() - t0, errorMessage(e));
    throw e;
  }
}
