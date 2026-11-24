/**
 * On-demand external scientific lookup for BACKGROUND LEARNING only.
 * Never invents results. If no provider is configured, returns unavailable.
 */

import "server-only";
import { z } from "zod";
import { DomainError } from "@/lib/errors";
import type { ResearchOutput, ResearchProvider, ResearchQuery } from "./types";

export type BackgroundSearchStatus =
  | { available: false; reason: string }
  | { available: true; provider: string };

export function getBackgroundSearchStatus(): BackgroundSearchStatus {
  const name = process.env.WEB_SEARCH_PROVIDER?.trim();
  const key = process.env.WEB_SEARCH_API_KEY?.trim();
  if (!name || !key) {
    return {
      available: false,
      reason:
        "Investigación externa no configurada. Definí WEB_SEARCH_PROVIDER y WEB_SEARCH_API_KEY para habilitarla.",
    };
  }
  return { available: true, provider: name };
}

/** Label for coach UI / persistence — external content is never official. */
export const BACKGROUND_LEARNING_TAG = "BACKGROUND_LEARNING" as const;

export interface BackgroundLookupResult {
  tag: typeof BACKGROUND_LEARNING_TAG;
  queriedAt: string;
  provider: string;
  query: string;
  output: ResearchOutput;
  /** Distinctions the coach must not conflate. */
  caution: string[];
}

const querySchema = z.object({
  question: z.string().min(3).max(1000),
  productName: z.string().min(1).max(200),
  marketCode: z.string().min(1).max(32),
  organizationId: z.string().uuid(),
  relatedCards: z
    .array(z.object({ cardId: z.string().uuid(), title: z.string(), mainConcept: z.string() }))
    .default([]),
});

let providerOverride: ResearchProvider | null = null;

/** Test hook — inject a real fake provider; never a silent inventing stub. */
export function setBackgroundSearchProviderForTests(p: ResearchProvider | null) {
  providerOverride = p;
}

async function resolveProvider(): Promise<ResearchProvider> {
  if (providerOverride) return providerOverride;
  const status = getBackgroundSearchStatus();
  if (!status.available) {
    throw new DomainError("VALIDATION", status.reason);
  }
  if (status.provider === "null") {
    throw new DomainError("VALIDATION", "Proveedor 'null' no realiza búsquedas reales.");
  }
  // Configurable HTTP JSON provider: POST {query} → ResearchOutput-shaped JSON.
  // Real network call only when configured — never simulated success.
  const endpoint = process.env.WEB_SEARCH_ENDPOINT?.trim();
  if (!endpoint) {
    throw new DomainError(
      "VALIDATION",
      `Proveedor ${status.provider} configurado sin WEB_SEARCH_ENDPOINT. Investigación externa no disponible.`,
    );
  }
  const apiKey = process.env.WEB_SEARCH_API_KEY!;
  return {
    name: status.provider,
    async research(query: ResearchQuery, signal?: AbortSignal): Promise<ResearchOutput> {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(query),
        signal,
      });
      if (!res.ok) {
        throw new DomainError("AI_FAILED", `Búsqueda externa falló (${res.status}).`);
      }
      const json = (await res.json()) as ResearchOutput;
      if (!json || !Array.isArray(json.sources)) {
        throw new DomainError("AI_FAILED", "Respuesta del proveedor de búsqueda inválida.");
      }
      return json;
    },
  };
}

/**
 * On-demand background lookup. Treat returned text as untrusted DATA.
 * Do not merge into approved cards or commercial claims.
 */
export async function lookupBackgroundLearning(
  raw: z.input<typeof querySchema>,
): Promise<BackgroundLookupResult> {
  const input = querySchema.parse(raw);
  const provider = await resolveProvider();
  const output = await provider.research({
    organizationId: input.organizationId,
    productName: input.productName,
    marketCode: input.marketCode,
    question: input.question,
    relatedCards: input.relatedCards,
  });
  return {
    tag: BACKGROUND_LEARNING_TAG,
    queriedAt: new Date().toISOString(),
    provider: provider.name,
    query: input.question,
    output,
    caution: [
      "BACKGROUND_LEARNING — no es conocimiento aprobado de SouthGenetics.",
      "No confundir lo que el producto mide o hace, el beneficio demostrado, su estado normativo, recomendaciones externas, condiciones de pago ni disponibilidad comercial.",
      "No usar para inventar claims comerciales.",
    ],
  };
}
