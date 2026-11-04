import type { z } from "zod";
import { getDb } from "@/db/client";
import { aiInvocations } from "@/db/schema";
import { getEnv } from "@/lib/env";
import { DomainError, errorMessage } from "@/lib/errors";
import { EMBEDDING_DIMENSIONS } from "@/db/schema";
import { OpenAIChatProvider } from "./openai-chat";
import { OpenAIEmbeddingProvider } from "./openai-embeddings";
import {
  AiProviderError,
  type AiCallContext,
  type ChatProvider,
  type EmbeddingProvider,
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
): Promise<void> {
  try {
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
  } catch (e) {
    // Usage logging must never break the main flow.
    console.error("[ai] no se pudo registrar la invocación:", errorMessage(e));
  }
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
  const t0 = Date.now();
  try {
    const result = await provider.generateStructured(request, ctx);
    await logInvocation(ctx, result.provider, result.model, "succeeded", result.usage, Date.now() - t0);
    return result;
  } catch (e) {
    const outcome = e instanceof AiProviderError ? e.outcome : "failed";
    const usage = e instanceof AiProviderError ? e.usage : {};
    await logInvocation(ctx, provider.name, provider.model, outcome, usage, Date.now() - t0, errorMessage(e));
    throw e;
  }
}

/** Embeddings with usage logging. Throws AI_UNAVAILABLE without credentials. */
export async function embedTexts(texts: string[], ctx: AiCallContext) {
  const provider = getEmbeddingProvider();
  if (!provider) {
    throw new DomainError("AI_UNAVAILABLE", "Los embeddings no están disponibles: falta configurar OPENAI_API_KEY.");
  }
  const t0 = Date.now();
  try {
    const result = await provider.embed(texts, ctx);
    await logInvocation(ctx, result.provider, result.model, "succeeded", result.usage, Date.now() - t0);
    return result;
  } catch (e) {
    const outcome = e instanceof AiProviderError ? e.outcome : "failed";
    await logInvocation(ctx, provider.name, provider.model, outcome, {}, Date.now() - t0, errorMessage(e));
    throw e;
  }
}
