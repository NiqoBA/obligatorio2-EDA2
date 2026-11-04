import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  bibliographicReferences,
  cardEvidence,
  documentChunks,
  documentVersions,
  documents,
  knowledgeCardVersions,
  knowledgeCards,
  knowledgeCategories,
  markets,
  products,
} from "@/db/schema";
import { getEnv } from "@/lib/env";
import { DomainError, errorMessage, isDomainError } from "@/lib/errors";
import { getChatProvider } from "@/modules/ai/registry";
import { AiProviderError } from "@/modules/ai/types";
import { recordAudit } from "@/modules/audit/service";
import { chunkSegments } from "@/modules/documents/chunking";
import { detectFormat, getParser } from "@/modules/documents/parsers";
import { meaningfulCharCount } from "@/modules/documents/text";
import { extractProposals } from "@/modules/extraction/service";
import { getStorage } from "@/modules/storage";
import { heartbeat, type ProcessingJob } from "./jobs";

/** Fewer letters/digits than this means "no usable text" (e.g. scanned PDF). */
export const MIN_MEANINGFUL_CHARS = 40;

export type IngestionOutcome =
  | { kind: "done"; result: Record<string, unknown> }
  | { kind: "retry"; error: string }
  | { kind: "failed"; error: string };

/**
 * Document ingestion pipeline. Idempotent per stage so an interrupted job can
 * be safely re-run:
 *  1. text extraction + chunking (skipped if chunks already exist)
 *  2. AI extraction of card proposals (skipped if cards already exist for the version)
 * Proposals are always created as `pending_review`; nothing is published.
 */
export async function runIngestion(job: ProcessingJob, workerId: string): Promise<IngestionOutcome> {
  const db = getDb();
  if (!job.documentVersionId) return { kind: "failed", error: "Trabajo sin versión de documento" };

  const [ctx] = await db
    .select({ version: documentVersions, document: documents, product: products, market: markets })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .innerJoin(products, eq(products.id, documents.productId))
    .innerJoin(markets, eq(markets.id, documents.marketId))
    .where(eq(documentVersions.id, job.documentVersionId));
  if (!ctx) return { kind: "failed", error: "La versión del documento no existe" };
  const { version, document, product, market } = ctx;

  await db.update(documentVersions).set({ status: "processing", statusDetail: null }).where(eq(documentVersions.id, version.id));

  // ── Stage 1: text extraction & chunking ────────────────────────────────
  let chunks = await db
    .select()
    .from(documentChunks)
    .where(eq(documentChunks.documentVersionId, version.id))
    .orderBy(asc(documentChunks.chunkIndex));

  const warnings: string[] = [];
  if (chunks.length === 0) {
    await heartbeat(job.id, workerId, "extracting_text");
    try {
      const data = await getStorage().get(version.storageKey);
      const format = detectFormat(data, version.originalFilename);
      const parsed = await getParser(format).parse(data);
      warnings.push(...parsed.warnings);
      const fullText = parsed.segments.map((s) => s.text).join("\n\n");

      if (meaningfulCharCount(fullText) < MIN_MEANINGFUL_CHARS) {
        await db
          .update(documentVersions)
          .set({
            status: "empty",
            extractor: parsed.extractor,
            pageCount: parsed.pageCount ?? null,
            characterCount: fullText.length,
            statusDetail:
              "El documento no contiene texto extraíble. Si es un PDF escaneado, se requiere OCR (no disponible en esta versión).",
            processedAt: new Date(),
          })
          .where(eq(documentVersions.id, version.id));
        return { kind: "done", result: { empty: true, warnings } };
      }

      const pieces = chunkSegments(parsed.segments);
      await heartbeat(job.id, workerId, "chunking");
      await db.transaction(async (tx) => {
        await tx.insert(documentChunks).values(
          pieces.map((c) => ({
            documentVersionId: version.id,
            chunkIndex: c.chunkIndex,
            content: c.content,
            pageStart: c.pageStart ?? null,
            pageEnd: c.pageEnd ?? null,
            sectionTitle: c.sectionTitle ?? null,
            charStart: c.charStart,
            charEnd: c.charEnd,
            contentSha256: c.contentSha256,
          })),
        );
        await tx
          .update(documentVersions)
          .set({
            extractor: parsed.extractor,
            pageCount: parsed.pageCount ?? null,
            characterCount: fullText.length,
          })
          .where(eq(documentVersions.id, version.id));
      });
      chunks = await db
        .select()
        .from(documentChunks)
        .where(eq(documentChunks.documentVersionId, version.id))
        .orderBy(asc(documentChunks.chunkIndex));
    } catch (e) {
      // Invalid/corrupt files will not get better with retries.
      const message = errorMessage(e);
      const permanent = isDomainError(e) && ["VALIDATION", "UNSUPPORTED_FORMAT"].includes(e.code);
      await db
        .update(documentVersions)
        .set({ status: permanent ? "failed" : "uploaded", statusDetail: message })
        .where(eq(documentVersions.id, version.id));
      return permanent ? { kind: "failed", error: message } : { kind: "retry", error: message };
    }
  }

  // ── Stage 2: AI extraction ─────────────────────────────────────────────
  const existing = await db
    .select({ id: knowledgeCards.id })
    .from(knowledgeCards)
    .where(eq(knowledgeCards.originDocumentVersionId, version.id))
    .limit(1);
  if (existing.length > 0) {
    await markVersion(version.id, "processed", "Las propuestas de fichas ya fueron generadas para esta versión.");
    return { kind: "done", result: { chunks: chunks.length, aiSkipped: "already_extracted" } };
  }

  if (document.confidentiality === "confidential" && !getEnv().AI_CONFIDENTIAL_PROCESSING_APPROVED) {
    await markVersion(
      version.id,
      "text_only",
      "Texto extraído y fragmentado. El documento está clasificado como CONFIDENCIAL y el procesamiento con proveedores de IA externos no está autorizado (AI_CONFIDENTIAL_PROCESSING_APPROVED). No se envió contenido a OpenAI.",
    );
    return { kind: "done", result: { chunks: chunks.length, aiSkipped: "confidential_not_authorized", warnings } };
  }

  if (!getChatProvider()) {
    await markVersion(
      version.id,
      "text_only",
      "Texto extraído y fragmentado. La extracción de fichas con IA no está disponible: falta configurar OPENAI_API_KEY.",
    );
    return { kind: "done", result: { chunks: chunks.length, aiSkipped: "not_configured", warnings } };
  }

  await heartbeat(job.id, workerId, "ai_extraction");
  const categories = await db
    .select({ id: knowledgeCategories.id, slug: knowledgeCategories.slug, name: knowledgeCategories.name })
    .from(knowledgeCategories)
    .where(eq(knowledgeCategories.organizationId, document.organizationId));

  let extraction;
  try {
    extraction = await extractProposals({
      organizationId: document.organizationId,
      processingJobId: job.id,
      productName: product.name,
      marketName: market.name,
      documentTitle: document.title,
      documentType: document.documentType,
      categories,
      chunks,
      onProgress: (done, total) => heartbeat(job.id, workerId, `ai_extraction ${done}/${total}`),
    });
  } catch (e) {
    const message = errorMessage(e);
    const retryable = e instanceof AiProviderError ? e.retryable : !(e instanceof DomainError);
    await markVersion(version.id, "text_only", `Texto extraído, pero la extracción con IA falló: ${message}`);
    return retryable ? { kind: "retry", error: message } : { kind: "failed", error: message };
  }

  await heartbeat(job.id, workerId, "saving_proposals");
  await db.transaction(async (tx) => {
    for (const proposal of extraction.cards) {
      const [card] = await tx
        .insert(knowledgeCards)
        .values({
          organizationId: document.organizationId,
          productId: document.productId,
          marketId: document.marketId,
          originDocumentVersionId: version.id,
        })
        .returning();
      const [cv] = await tx
        .insert(knowledgeCardVersions)
        .values({
          cardId: card!.id,
          versionNumber: 1,
          status: "pending_review",
          origin: "ai_extraction",
          title: proposal.title,
          categoryId: proposal.categoryId,
          mainConcept: proposal.mainConcept,
          introExplanation: proposal.introExplanation,
          advancedExplanation: proposal.advancedExplanation,
          keyPoints: proposal.keyPoints,
          learningObjectives: proposal.learningObjectives,
          prerequisites: proposal.prerequisites,
          limitations: proposal.limitations,
          difficulty: proposal.difficulty,
          contentType: proposal.contentType,
          usageClassification: "pending_review",
          processingJobId: job.id,
          changeSummary: `Propuesta generada por IA a partir de "${document.title}" (v${version.versionNumber}).`,
        })
        .returning();
      await tx.update(knowledgeCards).set({ currentVersionId: cv!.id }).where(eq(knowledgeCards.id, card!.id));
      await tx.insert(cardEvidence).values(
        proposal.evidence.map((ev) => ({
          cardVersionId: cv!.id,
          kind: "document_chunk" as const,
          chunkId: ev.chunkId,
          quote: ev.quote,
          locator: ev.locator,
        })),
      );
    }
    if (extraction.references.length > 0) {
      await tx.insert(bibliographicReferences).values(
        extraction.references.map((r) => ({
          organizationId: document.organizationId,
          origin: "extracted_from_document" as const,
          citationText: r.citationText,
          authors: r.authors,
          title: r.title,
          journal: r.journal,
          year: r.year,
          doi: r.doi,
          chunkId: r.chunkId,
          documentVersionId: version.id,
        })),
      );
    }
    await tx
      .update(documentVersions)
      .set({
        status: "processed",
        processedAt: new Date(),
        statusDetail: extraction.stats.embeddedInstructionsDetected
          ? "Atención: el documento contiene texto con instrucciones dirigidas a un sistema de IA. Fueron ignoradas; revisa las propuestas con cuidado."
          : null,
      })
      .where(eq(documentVersions.id, version.id));
    await recordAudit(tx, {
      organizationId: document.organizationId,
      actorId: null,
      action: "document.ai_extraction_completed",
      entityType: "document_version",
      entityId: version.id,
      marketId: document.marketId,
      metadata: { ...extraction.stats, notes: undefined },
    });
  });

  return { kind: "done", result: { chunks: chunks.length, ...extraction.stats, warnings } };
}

async function markVersion(versionId: string, status: "processed" | "text_only", detail: string) {
  await getDb()
    .update(documentVersions)
    .set({ status, statusDetail: detail, processedAt: new Date() })
    .where(eq(documentVersions.id, versionId));
}
