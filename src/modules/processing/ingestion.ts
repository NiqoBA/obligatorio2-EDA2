import { asc, eq } from "drizzle-orm";
import { productTopics, resolveTopicId } from "@/modules/catalog/topics";
import { getDb } from "@/db/client";
import {
  bibliographicReferences,
  cardEvidence,
  documentChunks,
  documentVersions,
  documents,
  importBatchItems,
  importBatches,
  knowledgeCardVersions,
  knowledgeCards,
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
import { classifyDocumentText } from "@/modules/import/classify";
import { syncBatchItemFromVersion } from "@/modules/import/batch-service";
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
  await syncBatchItemFromVersion(version.id, "extracting");

  // ── Stage 1: text extraction & chunking ────────────────────────────────
  let chunks = await db
    .select()
    .from(documentChunks)
    .where(eq(documentChunks.documentVersionId, version.id))
    .orderBy(asc(documentChunks.chunkIndex), asc(documentChunks.id));

  const warnings: string[] = [];
  if (chunks.length === 0) {
    await heartbeat(job.id, workerId, "extracting_text");
    try {
      const data = await getStorage().get(version.storageKey);
      const format = detectFormat(data, version.originalFilename);
      const parsed = await getParser(format).parse(data);
      warnings.push(...parsed.warnings);
      const fullText = parsed.segments.map((s) => s.text).join("\n\n");

      if (parsed.needsAttention || meaningfulCharCount(fullText) < MIN_MEANINGFUL_CHARS) {
        const detail = parsed.needsAttention
          ? parsed.warnings[0] ??
            "Extracción incompleta o formato sin extractor adecuado. Requiere atención."
          : "El documento no contiene texto extraíble. Si es un PDF escaneado, se requiere OCR (no disponible en esta versión).";
        await db
          .update(documentVersions)
          .set({
            status: parsed.needsAttention ? "needs_attention" : "empty",
            extractor: parsed.extractor,
            pageCount: parsed.pageCount ?? null,
            characterCount: fullText.length,
            statusDetail: detail,
            processedAt: new Date(),
          })
          .where(eq(documentVersions.id, version.id));
        await syncBatchItemFromVersion(version.id, "needs_attention", detail);
        return { kind: "done", result: { empty: true, needsAttention: !!parsed.needsAttention, warnings } };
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
        .orderBy(asc(documentChunks.chunkIndex), asc(documentChunks.id));
    } catch (e) {
      // Invalid/corrupt files will not get better with retries.
      const message = errorMessage(e);
      const permanent = isDomainError(e) && ["VALIDATION", "UNSUPPORTED_FORMAT"].includes(e.code);
      await db
        .update(documentVersions)
        .set({ status: permanent ? "failed" : "uploaded", statusDetail: message })
        .where(eq(documentVersions.id, version.id));
      if (permanent) await syncBatchItemFromVersion(version.id, "failed", message);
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
    await syncBatchItemFromVersion(version.id, "ready_for_consolidation", "Ya existían propuestas");
    return { kind: "done", result: { chunks: chunks.length, aiSkipped: "already_extracted" } };
  }

  const { isConfidentialExternalAiAuthorized } = await import("@/modules/import/confidential-ai");
  const aiAuth = await isConfidentialExternalAiAuthorized({
    documentVersionId: version.id,
    confidentiality: document.confidentiality,
  });
  if (!aiAuth.allowed) {
    await markVersion(
      version.id,
      "text_only",
      "Texto extraído y fragmentado. El documento está clasificado como CONFIDENCIAL y el procesamiento con proveedores de IA externos no está autorizado para este lote (ni flag global). No se envió contenido a OpenAI.",
    );
    await syncBatchItemFromVersion(
      version.id,
      "needs_attention",
      "Confidencial: IA externa no autorizada. Texto local disponible.",
    );
    return { kind: "done", result: { chunks: chunks.length, aiSkipped: "confidential_not_authorized", warnings } };
  }

  if (!getChatProvider()) {
    await markVersion(
      version.id,
      "text_only",
      "Texto extraído y fragmentado. La extracción de fichas con IA no está disponible: falta configurar OPENAI_API_KEY.",
    );
    await syncBatchItemFromVersion(version.id, "needs_attention", "IA no configurada");
    return { kind: "done", result: { chunks: chunks.length, aiSkipped: "not_configured", warnings } };
  }

  // Classification only for versions that belong to an import batch (avoids extra LLM on single uploads)
  const [batchItem] = await db
    .select({ id: importBatchItems.id })
    .from(importBatchItems)
    .where(eq(importBatchItems.documentVersionId, version.id))
    .limit(1);
  if (batchItem) {
    await heartbeat(job.id, workerId, "classifying");
    await syncBatchItemFromVersion(version.id, "classifying");
    try {
      const excerpt = chunks
        .slice(0, 8)
        .map((c) => c.content)
        .join("\n\n");
      const classification = await classifyDocumentText({
        organizationId: document.organizationId,
        productName: product.name,
        marketName: market.name,
        filename: version.originalFilename,
        excerpt,
        processingJobId: job.id,
      });
      await db
        .update(importBatchItems)
        .set({ classification, updatedAt: new Date() })
        .where(eq(importBatchItems.documentVersionId, version.id));
      if (document.documentType === "other" && classification.documentType) {
        const allowed = new Set([
          "scientific_presentation",
          "publication",
          "product_manual",
          "commercial_guide",
          "sop",
          "faq",
          "partner_material",
          "other",
        ]);
        if (allowed.has(classification.documentType)) {
          await db
            .update(documents)
            .set({ documentType: classification.documentType as typeof document.documentType })
            .where(eq(documents.id, document.id));
        }
      }
    } catch (e) {
      warnings.push(`Clasificación omitida: ${errorMessage(e)}`);
    }
  }

  await heartbeat(job.id, workerId, "ai_extraction");
  await syncBatchItemFromVersion(version.id, "analyzing");

  // Soft budget gate for batch-authorized confidential processing.
  {
    const [bi] = await db
      .select({
        batchId: importBatchItems.batchId,
        budget: importBatches.aiBudgetUsd,
        filename: importBatchItems.originalFilename,
      })
      .from(importBatchItems)
      .innerJoin(importBatches, eq(importBatches.id, importBatchItems.batchId))
      .where(eq(importBatchItems.documentVersionId, version.id))
      .limit(1);
    if (bi?.budget != null) {
      const { getBatchAiSpend } = await import("@/modules/import/ai-reprocess");
      const { WINDOW_MAX_CHARS } = await import("@/modules/extraction/service");
      const spend = await getBatchAiSpend(bi.batchId);
      const chars = chunks.reduce((a, c) => a + c.content.length, 0);
      const windows = Math.max(1, Math.ceil(chars / WINDOW_MAX_CHARS));
      const env = getEnv();
      const estIn = Math.ceil(chars / 4) + windows * 2500 + 4000;
      const estOut = windows * 3500 + 800;
      const estCost =
        (estIn * env.AI_COST_USD_PER_1M_INPUT + estOut * env.AI_COST_USD_PER_1M_OUTPUT) / 1_000_000;
      if (spend.estCostUsd + estCost * 1.15 > bi.budget) {
        const detail = `Presupuesto del lote agotado (gastado~USD ${spend.estCostUsd.toFixed(2)} + est. USD ${estCost.toFixed(2)} > USD ${bi.budget.toFixed(2)}). No se envió a OpenAI.`;
        await markVersion(version.id, "text_only", detail);
        await syncBatchItemFromVersion(version.id, "needs_attention", detail);
        return {
          kind: "done",
          result: { chunks: chunks.length, aiSkipped: "budget_exhausted", estCostUsd: estCost, spend },
        };
      }
    }
  }

  // Topics are free: the product's existing ones go to the AI as suggestions, never as a closed list.
  const topics = await productTopics(db, document.organizationId, document.productId);

  let extraction;
  try {
    extraction = await extractProposals({
      organizationId: document.organizationId,
      processingJobId: job.id,
      productName: product.name,
      marketName: market.name,
      documentTitle: document.title,
      documentType: document.documentType,
      topics: topics.map((t) => t.name),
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
          // Cards extracted from a document inherit its audience (base or countries).
          scope: document.scope,
          audienceMarketIds: document.audienceMarketIds,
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
          categoryId: await resolveTopicId(
            tx,
            { organizationId: document.organizationId, productId: document.productId, topic: proposal.topic },
            topics,
          ),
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

  await syncBatchItemFromVersion(version.id, "ready_for_consolidation", "Propuestas generadas (pendientes de revisión)");
  return { kind: "done", result: { chunks: chunks.length, ...extraction.stats, warnings } };
}

async function markVersion(versionId: string, status: "processed" | "text_only", detail: string) {
  await getDb()
    .update(documentVersions)
    .set({ status, statusDetail: detail, processedAt: new Date() })
    .where(eq(documentVersions.id, versionId));
}
