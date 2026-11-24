import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { approvalRecords, cardEvidence, documentChunks, documentVersions, documents, knowledgeCardVersions } from "@/db/schema";
import { proposeCardFromSources } from "@/modules/cards/proposal-service";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

let s: Scenario;
let chunkMx: string;
let chunkCo: string;
const TEXT = "Los cánceres de mama caracterizados por la sobreexpresión del receptor 2 del factor de crecimiento epidérmico humano (HER2) son frecuentes.";

async function chunk(marketId: string, content: string) {
  const db = getDb();
  const [d] = await db.insert(documents).values({ organizationId: s.org.id, productId: s.product.id, marketId, title: "Revisión sintética", documentType: "publication", confidentiality: "internal", createdById: s.admin.userId }).returning();
  const [v] = await db.insert(documentVersions).values({ documentId: d!.id, versionNumber: 1, storageKey: `k/${d!.id}`, originalFilename: "r.pdf", mimeType: "application/pdf", sizeBytes: 1, sha256: "a".repeat(64), uploadedById: s.admin.userId, status: "processed" }).returning();
  await db.update(documents).set({ currentVersionId: v!.id }).where(eq(documents.id, d!.id));
  const [c] = await db.insert(documentChunks).values({ documentVersionId: v!.id, chunkIndex: 0, content, contentSha256: "b".repeat(64), charStart: 0, charEnd: content.length, pageStart: 2 }).returning();
  return c!.id;
}

const base = () => ({
  productId: s.product.id,
  marketId: s.mx.id,
  categorySlug: "fundamentos",
  title: "Qué es HER2 y qué significa HER2 positivo",
  mainConcept: "HER2 es el receptor 2 del factor de crecimiento epidérmico humano.",
  introExplanation: "Explicación introductoria basada en la fuente.",
  advancedExplanation: "Profundización basada en la fuente.",
  keyPoints: ["Punto clave."],
  learningObjectives: ["Explicar qué es HER2."],
  prerequisites: [],
  limitations: ["Ficha introductoria; no describe tratamientos."],
  difficulty: "basic" as const,
  contentType: "scientific_evidence" as const,
  changeSummary: "Propuesta introductoria redactada desde fuentes.",
  evidence: [{ chunkId: chunkMx, quote: "caracterizados por la sobreexpresión del receptor 2 del factor de crecimiento epidérmico humano (HER2)" }],
});

beforeEach(async () => {
  await resetDatabase();
  s = await createScenario();
  chunkMx = await chunk(s.mx.id, TEXT);
  chunkCo = await chunk(s.co.id, TEXT);
});
afterAll(closeDb);

describe("propuesta de ficha desde fuentes (flujo de revisión existente)", () => {
  it("crea la versión 1 pendiente de revisión, con su cita literal y el registro de envío", async () => {
    const r = await proposeCardFromSources(s.manager, base());
    const [v] = await getDb().select().from(knowledgeCardVersions).where(eq(knowledgeCardVersions.id, r.versionId));
    expect(v).toMatchObject({ status: "pending_review", usageClassification: "pending_review", authorId: s.manager.userId, origin: "manual" });
    const ev = await getDb().select().from(cardEvidence).where(eq(cardEvidence.cardVersionId, r.versionId));
    expect(ev).toMatchObject([{ chunkId: chunkMx, locator: "p. 2" }]);
    const rec = await getDb().select().from(approvalRecords).where(eq(approvalRecords.cardVersionId, r.versionId));
    expect(rec.map((x) => x.action)).toEqual(["submitted"]);
  });

  it("rechaza citas que no están en la fuente, fuentes de otro mercado y fichas sin fuente o sin límites", async () => {
    await expect(proposeCardFromSources(s.manager, { ...base(), evidence: [{ chunkId: chunkMx, quote: "HER2DX reduce la mortalidad a la mitad" }] })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(proposeCardFromSources(s.manager, { ...base(), evidence: [{ chunkId: chunkCo, quote: "caracterizados por la sobreexpresión" }] })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(proposeCardFromSources(s.manager, { ...base(), evidence: [] })).rejects.toThrow();
    await expect(proposeCardFromSources(s.manager, { ...base(), limitations: [] })).rejects.toThrow();
    await expect(proposeCardFromSources(s.rep, base())).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(proposeCardFromSources(s.managerCo, base())).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
