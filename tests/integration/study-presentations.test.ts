import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { seedPedagogy } from "@/db/seed-pedagogy";
import {
  EMBEDDING_DIMENSIONS,
  cardEmbeddings,
  cardEvidence,
  cardStudyProgress,
  documentChunks,
  documentVersions,
  documents,
  knowledgeCardVersions,
  knowledgeCards,
  objectiveCardLinks,
  objectiveProgress,
  studyPresentationProgress,
} from "@/db/schema";
import { getEnv } from "@/lib/env";
import { createLearningPlan } from "@/modules/learning/plan-service";
import {
  getComplementaryPresentation,
  getPhasePresentation,
  getTrainingOverview,
  locateStudyCard,
  locateStudyObjective,
  getStudyProgram,
  savePresentationPosition,
} from "@/modules/learning/study-service";
import { resumeIndex } from "@/modules/learning/presentation";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

const MODEL = getEnv().AI_EMBEDDING_MODEL;
let axis = 1;
function vec(c: number) {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  v[0] = c;
  v[axis++] = Math.sqrt(1 - c * c);
  return v;
}

describe("Capacitación · presentaciones por fase y material complementario", () => {
  let s: Scenario;
  let scope: { productId: string; marketId: string; isDemo: boolean };
  let phase0: { id: string; code: string; title: string }[];

  beforeEach(async () => {
    await resetDatabase();
    s = await createScenario();
    axis = 1;
    scope = { productId: s.product.id, marketId: s.mx.id, isDemo: false };
    await seedPedagogy(getDb(), { organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, actorId: s.admin.userId });
    await createLearningPlan(s.rep, { productId: s.product.id, marketId: s.mx.id, route: "from_scratch" });
    const program = await getStudyProgram(s.rep, scope);
    phase0 = program.phases.find((p) => p.orderIndex === 0)!.objectives.map((o) => ({ id: o.id, code: o.code, title: o.title }));
  });

  afterAll(closeDb);

  async function card(title: string, o: { similarity?: number; status?: "approved" | "pending_review"; quote?: string } = {}) {
    const db = getDb();
    const status = o.status ?? "approved";
    const [c] = await db.insert(knowledgeCards).values({ organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id }).returning();
    const [v] = await db
      .insert(knowledgeCardVersions)
      .values({
        cardId: c!.id,
        versionNumber: 1,
        status,
        origin: "manual",
        title,
        mainConcept: `Concepto de ${title}.`,
        introExplanation: `Explicación de ${title}.`,
        advancedExplanation: `Profundización de ${title}.`,
        keyPoints: ["Punto clave uno.", "Punto clave dos."],
        limitations: [`Límite científico de ${title}.`],
        difficulty: "basic",
        contentType: "scientific_evidence",
        usageClassification: status === "approved" ? "scientific_educational" : "pending_review",
        ...(status === "approved"
          ? { reviewerId: s.manager2.userId, reviewedAt: new Date(), expiresAt: new Date(Date.now() + 365 * 86_400_000) }
          : {}),
      })
      .returning();
    await db
      .update(knowledgeCards)
      .set({ currentVersionId: v!.id, publishedVersionId: status === "approved" ? v!.id : null })
      .where(eq(knowledgeCards.id, c!.id));
    await db.insert(cardEmbeddings).values({
      cardVersionId: v!.id,
      segmentIndex: 0,
      content: title,
      contentSha256: "x".repeat(64),
      provider: "test",
      model: MODEL,
      embedding: vec(o.similarity ?? 0.8),
    });
    if (o.quote) {
      const [d] = await db
        .insert(documents)
        .values({ organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, title: "Documento sintético", documentType: "publication", confidentiality: "internal", createdById: s.admin.userId })
        .returning();
      const [dv] = await db
        .insert(documentVersions)
        .values({ documentId: d!.id, versionNumber: 1, storageKey: `k/${d!.id}`, originalFilename: "doc.pdf", mimeType: "application/pdf", sizeBytes: 1, sha256: "y".repeat(64), uploadedById: s.admin.userId, status: "processed" })
        .returning();
      const [ch] = await db.insert(documentChunks).values({ documentVersionId: dv!.id, chunkIndex: 0, content: o.quote, contentSha256: "z".repeat(64), charStart: 0, charEnd: o.quote.length }).returning();
      await db.insert(cardEvidence).values({ cardVersionId: v!.id, kind: "document_chunk", chunkId: ch!.id, quote: o.quote, locator: "p. 4" });
    }
    return { cardId: c!.id, versionId: v!.id };
  }
  const link = (objectiveId: string, cardId: string) => getDb().insert(objectiveCardLinks).values({ objectiveId, cardId });

  it("Fase 0: bloques en el orden del programa, transición 02 con el título completo, solo fichas elegibles, citas incluidas", async () => {
    expect(phase0.length).toBeGreaterThanOrEqual(2);
    const [o1, o2] = phase0;
    const a = await card("Heterogeneidad", { quote: "Biological heterogeneity" });
    const b = await card("Pruebas multigénicas");
    const c = await card("Receptores hormonales");
    const d = await card("Ki67");
    const e = await card("TILs");
    const pend = await card("Pendiente", { status: "pending_review" });
    for (const x of [a, b]) await link(o1!.id, x.cardId);
    for (const x of [c, d, e, pend]) await link(o2!.id, x.cardId);

    const p = await getPhasePresentation(s.rep, scope, 0);
    expect(p.blocks.slice(0, 2).map((bl) => [bl.code, bl.cards.length])).toEqual([
      [o1!.code, 2],
      [o2!.code, 3],
    ]);
    const sections = p.slides.filter((sl) => sl.kind === "section");
    expect(sections[0]).toMatchObject({ number: "02", code: o2!.code, title: o2!.title });
    const covered = [...new Set(p.slides.flatMap((sl) => (sl.kind === "card" ? [sl.cardId] : [])))];
    expect(covered).toEqual([a, b, c, d, e].map((x) => x.cardId));
    expect(covered).not.toContain(pend.cardId);
    const aSlides = p.slides.filter((sl) => sl.kind === "card" && sl.cardId === a.cardId);
    // Sources are not slides: the citation travels in the card details («Ver detalle y fuentes»).
    expect(aSlides.every((sl) => sl.kind === "card" && sl.layout !== "sources" && sl.evidence.length === 0)).toBe(true);
    expect(p.details[a.cardId]!.evidence[0]).toMatchObject({ quote: "Biological heterogeneity", locator: "p. 4" });
    // A position saved on a former sources slide resumes on the same card's last slide.
    const lastA = p.slides.findLastIndex((sl) => sl.kind === "card" && sl.cardId === a.cardId);
    expect(resumeIndex(p.slides, `card:${a.cardId}:9`)).toBe(lastA);
    expect(
      aSlides.some((sl) => sl.kind === "card" && sl.paragraphs.length > 0 && sl.aside.some((a) => a.kind === "limits" && a.items.includes("Límite científico de Heterogeneidad."))),
    ).toBe(true);
  });

  it("retomar: guarda la última diapositiva, registra la ficha como abierta (no estudiada) y no toca el dominio", async () => {
    const [o1] = phase0;
    const a = await card("Heterogeneidad");
    await link(o1!.id, a.cardId);
    const p = await getPhasePresentation(s.rep, scope, 0);
    const slide = p.slides.find((sl) => sl.kind === "card" && sl.cardId === a.cardId)!;
    const progressBefore = await getDb().select().from(objectiveProgress);
    await savePresentationPosition(s.rep, scope, { presentationKey: p.key, slideKey: slide.key, objectiveId: o1!.id, cardId: a.cardId });
    const again = await getPhasePresentation(s.rep, scope, 0);
    expect(again.savedSlideKey).toBe(slide.key);
    expect(again.blocks[0]!.cards[0]!.status).toBe("opened");
    const [study] = await getDb().select().from(cardStudyProgress).where(eq(cardStudyProgress.cardId, a.cardId));
    expect(study!.status).toBe("opened");
    expect(await getDb().select().from(objectiveProgress)).toEqual(progressBefore);
    // One row per plan × presentation (moving updates it).
    await savePresentationPosition(s.rep, scope, { presentationKey: p.key, slideKey: "cover" });
    expect(await getDb().select().from(studyPresentationProgress)).toHaveLength(1);
  });

  it("valida en el servidor: ficha ajena al objetivo, claves inválidas y otro usuario sin plan", async () => {
    const [o1, o2] = phase0;
    const a = await card("Heterogeneidad");
    await link(o1!.id, a.cardId);
    await expect(
      savePresentationPosition(s.rep, scope, { presentationKey: "phase:0", slideKey: `card:${a.cardId}:1`, objectiveId: o2!.id, cardId: a.cardId }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(savePresentationPosition(s.rep, scope, { presentationKey: "otra", slideKey: "cover" })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(savePresentationPosition(s.rep, scope, { presentationKey: "phase:0", slideKey: "<script>" })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(getPhasePresentation(s.manager2, scope, 0)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getPhasePresentation(s.rep, { ...scope, marketId: s.co.id }, 0)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getPhasePresentation(s.rep, scope, 42)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("material complementario: reutiliza la búsqueda actual, una ficha repetida aparece una vez con sus objetivos", async () => {
    const [o1, o2] = phase0;
    const a = await card("Principal 1", { similarity: 0.9 });
    const b = await card("Principal 2", { similarity: 0.9 });
    await link(o1!.id, a.cardId);
    await link(o2!.id, b.cardId);
    const extra = await card("Complementaria compartida", { similarity: 0.9 });
    const p = await getComplementaryPresentation(s.rep, scope);
    const slides = p.slides.filter((sl) => sl.kind === "card" && sl.cardId === extra.cardId);
    expect(slides.length).toBeGreaterThan(0);
    const blocksWithExtra = p.blocks.filter((bl) => bl.cards.some((c) => c.cardId === extra.cardId));
    expect(blocksWithExtra).toHaveLength(1);
    const first = slides[0]!;
    expect(first.kind === "card" && first.relatedObjectives?.map((r) => r.id).sort()).toEqual([o1!.id, o2!.id].sort());
    // Main material never repeats as complementary.
    expect(p.slides.some((sl) => sl.kind === "card" && (sl.cardId === a.cardId || sl.cardId === b.cardId))).toBe(false);
  });

  it("Mi capacitación: sin historial ofrece empezar en el primer bloque con material; con historial retoma la misma diapositiva", async () => {
    const [o1, o2] = phase0;
    const a = await card("Heterogeneidad");
    const b = await card("Receptores");
    await link(o1!.id, a.cardId);
    await link(o2!.id, b.cardId);
    const fresh = await getTrainingOverview(s.rep, scope);
    expect(fresh.continue).toMatchObject({ mode: "start", phaseOrder: 0, block: { number: "01" } });
    expect(fresh.continue!.slides[0]!.kind).toBe("card");
    expect(fresh.phases.find((p) => p.orderIndex === 0)!.blocks.slice(0, 2).map((x) => x.number)).toEqual(["01", "02"]);

    const p = await getPhasePresentation(s.rep, scope, 0);
    const target = p.slides.find((sl) => sl.kind === "card" && sl.cardId === b.cardId)!;
    await savePresentationPosition(s.rep, scope, { presentationKey: p.key, slideKey: target.key, objectiveId: o2!.id, cardId: b.cardId });
    const again = await getTrainingOverview(s.rep, scope);
    expect(again.continue).toMatchObject({ mode: "resume", slideKey: target.key, block: { number: "02" } });
    expect(again.continue!.index).toBe(p.slides.findIndex((sl) => sl.key === target.key));
    // Reading never changes mastery or marks as studied.
    expect(again.totals.cardsStudied).toBe(0);
    // A saved key that no longer exists falls back to the start of the phase, never to a fake slide.
    await savePresentationPosition(s.rep, scope, { presentationKey: p.key, slideKey: "card:00000000-0000-0000-0000-000000000000:9" });
    expect((await getTrainingOverview(s.rep, scope)).continue).toMatchObject({ mode: "resume", index: 0 });
  });

  it("enlaces de estudio: una ficha del plan se ubica en su fase y objetivo; una ficha fuera del programa queda como consulta", async () => {
    const [o1] = phase0;
    const a = await card("Del programa");
    const outside = await card("Solo búsqueda");
    await link(o1!.id, a.cardId);
    expect(await locateStudyCard(s.rep, scope, a.cardId)).toEqual({ phaseOrder: 0, objectiveId: o1!.id });
    expect(await locateStudyCard(s.rep, scope, outside.cardId)).toBeNull();
    expect(await locateStudyObjective(s.rep, scope, o1!.id)).toEqual({ phaseOrder: 0, objectiveId: o1!.id });
    expect(await locateStudyObjective(s.rep, scope, "00000000-0000-0000-0000-000000000000")).toBeNull();
    await expect(locateStudyCard(s.rep, { ...scope, marketId: s.co.id }, a.cardId)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
