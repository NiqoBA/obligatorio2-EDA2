import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { cardEmbeddings, documentVersions, documents, knowledgeCardVersions, knowledgeCards } from "@/db/schema";
import { getEnv } from "@/lib/env";
import { DomainError } from "@/lib/errors";
import { embedTexts, getEmbeddingProvider } from "@/modules/ai/registry";

const MAX_SEGMENT_CHARS = 6000;

type CardVersion = typeof knowledgeCardVersions.$inferSelect;

/** Text that represents a card version in the vector index. */
export function cardIndexText(v: Pick<CardVersion, "title" | "mainConcept" | "introExplanation" | "advancedExplanation" | "keyPoints" | "limitations">): string {
  return [
    `Título: ${v.title}`,
    `Concepto principal: ${v.mainConcept}`,
    `Explicación: ${v.introExplanation}`,
    `Explicación avanzada: ${v.advancedExplanation}`,
    v.keyPoints.length ? `Puntos clave:\n- ${v.keyPoints.join("\n- ")}` : "",
    v.limitations.length ? `Limitaciones:\n- ${v.limitations.join("\n- ")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function segmentText(text: string, max = MAX_SEGMENT_CHARS): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const cut = Math.max(rest.lastIndexOf("\n\n", max), rest.lastIndexOf(". ", max), Math.floor(max * 0.6));
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Embed an approved card version and (re)write its rows for the current
 * embedding model. Only approved versions are indexed.
 */
export async function indexCardVersion(
  cardVersionId: string,
  ctx: { organizationId: string; processingJobId?: string },
): Promise<{ segments: number; skipped?: string }> {
  const db = getDb();
  const [version] = await db.select().from(knowledgeCardVersions).where(eq(knowledgeCardVersions.id, cardVersionId));
  if (!version) return { segments: 0, skipped: "version_not_found" };
  if (version.status !== "approved") return { segments: 0, skipped: "not_approved" };

  // Card text derived from a CONFIDENTIAL document is not sent to the external
  // embedding provider unless that processing has been authorized.
  const [origin] = await db
    .select({ confidentiality: documents.confidentiality })
    .from(knowledgeCards)
    .innerJoin(documentVersions, eq(documentVersions.id, knowledgeCards.originDocumentVersionId))
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(eq(knowledgeCards.id, version.cardId));
  if (origin?.confidentiality === "confidential" && !getEnv().AI_CONFIDENTIAL_PROCESSING_APPROVED) {
    throw new DomainError(
      "AI_UNAVAILABLE",
      "No indexada: la ficha proviene de un documento CONFIDENCIAL y el procesamiento externo no está autorizado.",
    );
  }

  const provider = getEmbeddingProvider();
  const segments = segmentText(cardIndexText(version));
  const { vectors, model, provider: providerName } = await embedTexts(segments, {
    purpose: "card_indexing",
    organizationId: ctx.organizationId,
    processingJobId: ctx.processingJobId ?? null,
  });

  await db.transaction(async (tx) => {
    await tx
      .delete(cardEmbeddings)
      .where(and(eq(cardEmbeddings.cardVersionId, cardVersionId), eq(cardEmbeddings.model, model)));
    await tx.insert(cardEmbeddings).values(
      segments.map((content, i) => ({
        cardVersionId,
        segmentIndex: i,
        content,
        contentSha256: createHash("sha256").update(content).digest("hex"),
        provider: providerName ?? provider?.name ?? "unknown",
        model,
        embedding: vectors[i]!,
      })),
    );
  });
  return { segments: segments.length };
}
