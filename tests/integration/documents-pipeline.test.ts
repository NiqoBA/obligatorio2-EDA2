import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import {
  auditLogs,
  bibliographicReferences,
  cardEvidence,
  documentChunks,
  documentVersions,
  knowledgeCardVersions,
  knowledgeCards,
  processingJobs,
} from "@/db/schema";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import { AiProviderError } from "@/modules/ai/types";
import { getDocumentDetail, listDocuments, reprocessVersion, uploadDocument } from "@/modules/documents/service";
import { claimNextJob } from "@/modules/processing/jobs";
import { drainJobs } from "@/modules/processing/runner";
import { resetDatabase } from "../support/db";
import { FakeChatProvider, fragmentsOf } from "../support/fake-ai";
import { makeDocx, makePdf } from "../support/files";
import { createScenario, type Scenario } from "../support/fixtures";

const PAGE_1 = "HER2DX es una prueba genomica de ejemplo para este test.\nEl informe se entrega al medico tratante.";
const PAGE_2 = "Referencias\nGarcia M. Revista de Prueba. 2020. doi:10.1000/test.42";

/** Canned model: one card citing fragment F0 literally + one invented card + one reference. */
function cannedExtraction(user: string) {
  const frags = fragmentsOf(user);
  const first = frags[0]!;
  const refFrag = frags.find((f) => f.content.includes("Garcia"));
  return {
    cards: [
      {
        title: "Qué es la prueba",
        category_slug: "fundamentos",
        main_concept: "Definición general según el documento.",
        intro_explanation: "Introducción basada en el documento.",
        advanced_explanation: "Detalle técnico basado en el documento.",
        key_points: ["El informe se entrega al médico tratante"],
        learning_objectives: ["Describir la prueba"],
        prerequisites: [],
        limitations: ["Documento de prueba"],
        difficulty: "basic",
        content_type: "product_information",
        evidence: [{ fragment_id: first.id, quote: "HER2DX es una prueba genomica de ejemplo para este test." }],
      },
      {
        title: "Dato inventado",
        category_slug: "fundamentos",
        main_concept: "Afirmación sin soporte.",
        intro_explanation: "x".repeat(20),
        advanced_explanation: "y".repeat(20),
        key_points: [],
        learning_objectives: [],
        prerequisites: [],
        limitations: [],
        difficulty: "advanced",
        content_type: "scientific_evidence",
        evidence: [{ fragment_id: first.id, quote: "La prueba reduce la mortalidad en un 50% en todos los pacientes." }],
      },
    ],
    references: refFrag
      ? [
          {
            fragment_id: refFrag.id,
            citation_text: "Garcia M. Revista de Prueba. 2020.",
            authors: "Garcia M",
            title: null,
            journal: "Revista de Prueba",
            year: 2020,
            doi: "10.1000/test.42",
          },
        ]
      : [],
    embedded_instructions_detected: false,
    notes: "",
  };
}

let s: Scenario;
beforeEach(async () => {
  await resetDatabase();
  s = await createScenario();
});
afterAll(closeDb);

const meta = (marketId?: string) => ({
  productId: s.product.id,
  marketId: marketId ?? s.mx.id,
  title: "Manual de prueba",
  documentType: "product_manual" as const,
  confidentiality: "internal" as const,
});

describe("carga de documentos", () => {
  it("un gerente autorizado carga un PDF: se guarda original, versión, trabajo y auditoría", async () => {
    const pdf = await makePdf([PAGE_1, PAGE_2]);
    const res = await uploadDocument(s.manager, meta(), { filename: "manual.pdf", data: pdf });
    const db = getDb();
    const [version] = await db.select().from(documentVersions).where(eq(documentVersions.id, res.versionId));
    expect(version).toMatchObject({ versionNumber: 1, status: "uploaded", mimeType: "application/pdf", sizeBytes: pdf.length });
    expect(version!.sha256).toMatch(/^[a-f0-9]{64}$/);
    const [job] = await db.select().from(processingJobs).where(eq(processingJobs.id, res.jobId));
    expect(job).toMatchObject({ kind: "document_ingestion", status: "queued" });
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.action, "document.uploaded"));
    expect(audits).toHaveLength(1);
  });

  it("rechaza duplicados en el mismo producto y mercado", async () => {
    const pdf = await makePdf([PAGE_1]);
    await uploadDocument(s.manager, meta(), { filename: "a.pdf", data: pdf });
    await expect(uploadDocument(s.manager, { ...meta(), title: "Otro" }, { filename: "b.pdf", data: pdf })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("rechaza formatos inválidos y archivos vacíos", async () => {
    await expect(
      uploadDocument(s.manager, meta(), { filename: "x.pdf", data: Buffer.from("no soy un pdf") }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
    await expect(uploadDocument(s.manager, meta(), { filename: "x.txt", data: Buffer.alloc(0) })).rejects.toMatchObject({
      code: "VALIDATION",
    });
  });

  it("representantes y usuarios de otro mercado no pueden cargar ni listar", async () => {
    const pdf = await makePdf([PAGE_1]);
    await expect(uploadDocument(s.rep, meta(), { filename: "a.pdf", data: pdf })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(uploadDocument(s.managerCo, meta(), { filename: "a.pdf", data: pdf })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const { documentId } = await uploadDocument(s.manager, meta(), { filename: "a.pdf", data: pdf });
    await expect(getDocumentDetail(s.managerCo, documentId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await listDocuments(s.managerCo, { productId: s.product.id, marketId: s.co.id })).toHaveLength(0);
  });
});

describe("pipeline de procesamiento", () => {
  it("extrae texto con páginas, fragmenta y genera propuestas pendientes con evidencia verificada", async () => {
    const chat = new FakeChatProvider(cannedExtraction);
    setAiProvidersForTests({ chat, embedding: null });
    const { versionId, jobId } = await uploadDocument(s.manager, meta(), {
      filename: "manual.pdf",
      data: await makePdf([PAGE_1, PAGE_2]),
    });
    await drainJobs();

    const db = getDb();
    const [version] = await db.select().from(documentVersions).where(eq(documentVersions.id, versionId));
    expect(version).toMatchObject({ status: "processed", pageCount: 2, extractor: "pdf/unpdf" });
    const chunks = await db.select().from(documentChunks).where(eq(documentChunks.documentVersionId, versionId));
    expect(chunks.map((c) => c.pageStart).sort()).toEqual([1, 2]);

    // The prompt treated the document as delimited data.
    expect(chat.calls).toHaveLength(1);
    expect(chat.calls[0]!.user).toContain("<documento>");
    expect(chat.calls[0]!.system).not.toContain("HER2DX es una prueba");

    const cards = await db
      .select({ card: knowledgeCards, version: knowledgeCardVersions })
      .from(knowledgeCards)
      .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.currentVersionId))
      .where(eq(knowledgeCards.originDocumentVersionId, versionId));
    expect(cards).toHaveLength(1); // the invented card was discarded
    expect(cards[0]!.version).toMatchObject({
      status: "pending_review",
      usageClassification: "pending_review",
      origin: "ai_extraction",
      authorId: null,
    });
    expect(cards[0]!.card.publishedVersionId).toBeNull();

    const evidence = await db.select().from(cardEvidence).where(eq(cardEvidence.cardVersionId, cards[0]!.version.id));
    expect(evidence).toHaveLength(1);
    expect(evidence[0]!.locator).toBe("p. 1");

    const refs = await db.select().from(bibliographicReferences).where(eq(bibliographicReferences.documentVersionId, versionId));
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ doi: "10.1000/test.42", year: 2020, isVerified: false });

    const [job] = await db.select().from(processingJobs).where(eq(processingJobs.id, jobId));
    expect(job!.status).toBe("succeeded");
    expect(job!.result).toMatchObject({ cardsKept: 1, evidenceRejected: 1, cardsDiscardedNoEvidence: 1 });
  });

  it("sin proveedor de IA: extrae texto y lo indica claramente, sin simular fichas", async () => {
    const { versionId } = await uploadDocument(s.manager, meta(), {
      filename: "faq.docx",
      data: await makeDocx([{ heading: "Preguntas", paragraphs: ["Respuesta de prueba con suficiente texto para procesar."] }]),
    });
    await drainJobs();
    const db = getDb();
    const [version] = await db.select().from(documentVersions).where(eq(documentVersions.id, versionId));
    expect(version!.status).toBe("text_only");
    expect(version!.statusDetail).toMatch(/OPENAI_API_KEY/);
    expect(await db.select().from(knowledgeCards)).toHaveLength(0);
    const chunks = await db.select().from(documentChunks).where(eq(documentChunks.documentVersionId, versionId));
    expect(chunks[0]!.sectionTitle).toBe("Preguntas");
  });

  it("documentos CONFIDENCIALES no se envían a la IA sin autorización interna", async () => {
    const chat = new FakeChatProvider(cannedExtraction);
    setAiProvidersForTests({ chat, embedding: null });
    const { versionId } = await uploadDocument(s.manager, { ...meta(), confidentiality: "confidential" }, {
      filename: "conf.pdf",
      data: await makePdf([PAGE_1]),
    });
    await drainJobs();
    const [version] = await getDb().select().from(documentVersions).where(eq(documentVersions.id, versionId));
    expect(version!.status).toBe("text_only");
    expect(version!.statusDetail).toMatch(/CONFIDENCIAL/);
    expect(chat.calls).toHaveLength(0);
  });

  it("exige declarar la confidencialidad al cargar", async () => {
    const { confidentiality: _c, ...withoutConfidentiality } = meta();
    await expect(
      uploadDocument(s.manager, withoutConfidentiality as never, { filename: "x.pdf", data: await makePdf([PAGE_1]) }),
    ).rejects.toThrow();
  });

  it("marca como vacío un PDF sin texto extraíble", async () => {
    setAiProvidersForTests({ chat: new FakeChatProvider(cannedExtraction), embedding: null });
    const { versionId } = await uploadDocument(s.manager, meta(), { filename: "scan.pdf", data: await makePdf([null, null]) });
    await drainJobs();
    const [version] = await getDb().select().from(documentVersions).where(eq(documentVersions.id, versionId));
    expect(version!.status).toBe("empty");
    expect(version!.statusDetail).toMatch(/OCR/);
  });

  it("errores transitorios de IA se reintentan; al agotar intentos queda fallido con texto conservado", async () => {
    let calls = 0;
    setAiProvidersForTests({
      chat: new FakeChatProvider(() => {
        calls++;
        throw new AiProviderError("timeout simulado", "failed", {}, true);
      }),
      embedding: null,
    });
    const { versionId, jobId } = await uploadDocument(s.manager, meta(), {
      filename: "m.pdf",
      data: await makePdf([PAGE_1]),
    });
    const db = getDb();
    for (let i = 0; i < 3; i++) {
      await db.update(processingJobs).set({ runAfter: new Date(0) }).where(eq(processingJobs.id, jobId));
      await drainJobs();
    }
    const [job] = await db.select().from(processingJobs).where(eq(processingJobs.id, jobId));
    expect(calls).toBe(3);
    expect(job).toMatchObject({ status: "failed", attempts: 3 });
    expect(job!.lastError).toMatch(/timeout simulado/);
    const [version] = await db.select().from(documentVersions).where(eq(documentVersions.id, versionId));
    expect(version!.status).toBe("text_only");
    // Chunks from the first attempt were reused, not duplicated.
    const chunks = await db.select().from(documentChunks).where(eq(documentChunks.documentVersionId, versionId));
    expect(chunks).toHaveLength(1);

    // After fixing the provider, a manager can reprocess.
    setAiProvidersForTests({ chat: new FakeChatProvider(cannedExtraction), embedding: null });
    await reprocessVersion(s.manager, versionId);
    await drainJobs();
    const [after] = await db.select().from(documentVersions).where(eq(documentVersions.id, versionId));
    expect(after!.status).toBe("processed");
  });

  it("un trabajo interrumpido (lease vencido) se retoma; uno en curso no se duplica", async () => {
    setAiProvidersForTests({ chat: new FakeChatProvider(cannedExtraction), embedding: null });
    const { jobId } = await uploadDocument(s.manager, meta(), { filename: "m.pdf", data: await makePdf([PAGE_1]) });
    const claimed = await claimNextJob("worker-que-muere");
    expect(claimed!.id).toBe(jobId);
    expect(await claimNextJob("otro-worker")).toBeNull(); // still leased

    await getDb().execute(sql`UPDATE processing_jobs SET locked_until = now() - interval '1 minute' WHERE id = ${jobId}`);
    expect(await drainJobs()).toBe(1);
    const [job] = await getDb().select().from(processingJobs).where(eq(processingJobs.id, jobId));
    expect(job).toMatchObject({ status: "succeeded", attempts: 2 });
  });

  it("no permite reprocesar si ya hay un trabajo activo", async () => {
    const { versionId } = await uploadDocument(s.manager, meta(), { filename: "m.pdf", data: await makePdf([PAGE_1]) });
    await expect(reprocessVersion(s.manager, versionId)).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
