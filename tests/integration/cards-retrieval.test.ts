import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import {
  approvalRecords,
  auditLogs,
  cardEmbeddings,
  knowledgeCardVersions,
  knowledgeCards,
  userPermissionGrants,
} from "@/db/schema";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import {
  approveVersion,
  archiveCard,
  authorizeCommercial,
  editCard,
  getCardDetail,
  invalidateVersion,
  listCards,
  rejectVersion,
  revalidateVersion,
} from "@/modules/cards/service";
import { uploadDocument } from "@/modules/documents/service";
import { drainJobs } from "@/modules/processing/runner";
import { loadCardTexts, searchByVector, searchInputSchema, searchKnowledge } from "@/modules/retrieval/search";
import { loadActorByAuthUserId } from "@/modules/auth/service";
import { users } from "@/db/schema";
import { resetDatabase } from "../support/db";
import { FakeChatProvider, FakeEmbeddingProvider, fragmentsOf } from "../support/fake-ai";
import { makePdf } from "../support/files";
import { createScenario, type Scenario } from "../support/fixtures";

const TEXT_SAMPLES =
  "Las muestras de tejido se envian en bloque de parafina al laboratorio central.\nEl tiempo de entrega del informe se comunica al medico.";

/** One card per fragment, quoting its first line literally. */
function cardPerFragment(user: string) {
  return {
    cards: fragmentsOf(user).map((f, i) => {
      const quote = f.content.split("\n")[0]!;
      return {
        title: `Ficha ${i}: ${quote.slice(0, 40)}`,
        topic: "Proceso operativo",
        main_concept: quote,
        intro_explanation: quote,
        advanced_explanation: quote,
        key_points: [quote],
        learning_objectives: [],
        prerequisites: [],
        limitations: [],
        difficulty: "basic",
        content_type: "sop",
        evidence: [{ fragment_id: f.id, quote }],
      };
    }),
    references: [],
    embedded_instructions_detected: false,
    notes: "",
  };
}

let s: Scenario;
const embedding = new FakeEmbeddingProvider();

/** Upload a document in `marketId`, run the pipeline, return the proposed card ids. */
async function proposeCards(uploader = s.manager, marketId = s.mx.id, text = TEXT_SAMPLES): Promise<string[]> {
  const { versionId } = await uploadDocument(
    uploader,
    { productId: s.product.id, marketId, title: `Doc ${marketId}`, documentType: "sop", confidentiality: "internal" },
    { filename: "sop.pdf", data: await makePdf([text]) },
  );
  await drainJobs();
  const cards = await getDb().select().from(knowledgeCards).where(eq(knowledgeCards.originDocumentVersionId, versionId));
  return cards.map((c) => c.id);
}

async function currentVersionId(cardId: string) {
  const [c] = await getDb().select().from(knowledgeCards).where(eq(knowledgeCards.id, cardId));
  return c!.currentVersionId!;
}

const search = (actor = s.rep, query = "bloque de parafina muestras tejido", marketId = s.mx.id) =>
  searchKnowledge(actor, { query, productId: s.product.id, marketId });

beforeEach(async () => {
  await resetDatabase();
  s = await createScenario();
  setAiProvidersForTests({ chat: new FakeChatProvider(cardPerFragment), embedding });
});
afterAll(closeDb);

describe("revisión y aprobación de fichas", () => {
  it("lo pendiente no aparece en búsquedas oficiales ni para representantes", async () => {
    const [cardId] = await proposeCards();
    expect(await search()).toEqual([]);
    expect(await listCards(s.rep, { productId: s.product.id, marketId: s.mx.id })).toHaveLength(0);
    await expect(getCardDetail(s.rep, cardId!)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await listCards(s.manager, { productId: s.product.id, marketId: s.mx.id })).toHaveLength(1);
  });

  it("aprobar publica, indexa y permite recuperar con procedencia trazable", async () => {
    const [cardId] = await proposeCards();
    const versionId = await currentVersionId(cardId!);
    const { indexingJobId } = await approveVersion(s.manager, versionId, { usageClassification: "internal_operational", contentType: "sop" });
    expect(indexingJobId).toBeTruthy();
    await drainJobs();

    const rows = await getDb().select().from(cardEmbeddings).where(eq(cardEmbeddings.cardVersionId, versionId));
    expect(rows.length).toBeGreaterThan(0);

    const results = await search();
    expect(results).toHaveLength(1);
    const r = results[0]!;
    expect(r).toMatchObject({ cardId, cardVersionId: versionId, usageClassification: "internal_operational" });
    expect(r.score).toBeGreaterThan(0);
    expect(r.citations).toHaveLength(1);
    expect(r.citations[0]).toMatchObject({ locator: "p. 1", documentVersionNumber: 1, originalFilename: "sop.pdf" });
    expect(r.citations[0]!.quote).toContain("bloque de parafina");

    const history = await getDb().select().from(approvalRecords).where(eq(approvalRecords.cardVersionId, versionId));
    expect(history.map((h) => h.action)).toEqual(["approved"]);
  });

  it("búsqueda liviana: mismas fichas y orden, sin textos completos; loadCardTexts los completa", async () => {
    const ids = await proposeCards(s.manager, s.mx.id, `${TEXT_SAMPLES}\nEl informe incluye el puntaje y su interpretación.`);
    for (const id of ids) await approveVersion(s.manager, await currentVersionId(id), { usageClassification: "internal_operational", contentType: "sop" });
    await drainJobs();
    const query = "bloque de parafina muestras tejido";
    const params = searchInputSchema.parse({ query, productId: s.product.id, marketId: s.mx.id });
    const [vector] = (await embedding.embed([query])).vectors;
    const full = await searchByVector(s.rep, params, vector!, embedding.model, { withEvidence: false });
    const lean = await searchByVector(s.rep, params, vector!, embedding.model, { withEvidence: false, lean: true });
    expect(full.length).toBeGreaterThan(0);
    expect(lean.map((r) => [r.cardVersionId, r.score, r.matchedSegment, r.title])).toEqual(full.map((r) => [r.cardVersionId, r.score, r.matchedSegment, r.title]));
    expect(new Set(full.map((r) => r.cardVersionId)).size).toBe(full.length);
    for (const r of lean) expect(r).toMatchObject({ mainConcept: "", introExplanation: "", keyPoints: [], limitations: [] });
    const texts = await loadCardTexts(lean.map((r) => r.cardVersionId));
    for (const r of full) {
      expect(texts.get(r.cardVersionId)).toEqual({ mainConcept: r.mainConcept, introExplanation: r.introExplanation, keyPoints: r.keyPoints, limitations: r.limitations });
    }
  });

  it("separación por mercado: el contenido aprobado de MX no se recupera desde CO", async () => {
    const [cardId] = await proposeCards();
    await approveVersion(s.manager, await currentVersionId(cardId!), { usageClassification: "scientific_educational", contentType: "sop" });
    await drainJobs();
    expect(await search(s.admin, undefined, s.co.id)).toEqual([]);
    await expect(search(s.managerCo)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getCardDetail(s.managerCo, cardId!)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("una nueva versión en revisión no reemplaza a la publicada hasta ser aprobada (doble revisión)", async () => {
    const [cardId] = await proposeCards();
    const v1 = await currentVersionId(cardId!);
    await approveVersion(s.manager, v1, { usageClassification: "internal_operational", contentType: "sop" });
    await drainJobs();

    const detail = await getCardDetail(s.manager, cardId!);
    const base = detail.versions[0]!;
    const v2 = await editCard(s.manager, cardId!, {
      baseVersionId: base.id,
      title: "Envío de muestras (revisado)",
      categoryId: null,
      mainConcept: "Concepto revisado por el gerente con más precisión.",
      introExplanation: "Explicación introductoria revisada.",
      advancedExplanation: "Explicación avanzada revisada.",
      keyPoints: ["Uno"],
      learningObjectives: [],
      prerequisites: [],
      limitations: [],
      difficulty: "intermediate",
      changeSummary: "Precisión del concepto",
      submitForReview: true,
    });
    expect(v2).toMatchObject({ versionNumber: 2, status: "pending_review", authorId: s.manager.userId });

    // Still serving v1.
    expect((await search())[0]!.cardVersionId).toBe(v1);
    // Evidence was carried over to v2.
    const after = await getCardDetail(s.manager, cardId!);
    expect(after.versions.find((v) => v.id === v2.id)!.evidence).toHaveLength(1);

    // Author cannot approve own edit; a second manager can.
    await expect(approveVersion(s.manager, v2.id, { usageClassification: "internal_operational", contentType: "sop" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await approveVersion(s.manager2, v2.id, { usageClassification: "internal_operational", contentType: "sop" });
    await drainJobs();
    const results = await search();
    expect(results[0]!.cardVersionId).toBe(v2.id);
    const [old] = await getDb().select().from(knowledgeCardVersions).where(eq(knowledgeCardVersions.id, v1));
    expect(old!.status).toBe("superseded");
  });

  it("editar con una versión base desactualizada es un conflicto", async () => {
    const [cardId] = await proposeCards();
    const v1 = await currentVersionId(cardId!);
    const edit = {
      baseVersionId: v1,
      title: "Título editado",
      categoryId: null,
      mainConcept: "Concepto editado suficiente.",
      introExplanation: "Introducción editada.",
      advancedExplanation: "Avanzada editada.",
      keyPoints: [],
      learningObjectives: [],
      prerequisites: [],
      limitations: [],
      difficulty: "basic" as const,
      changeSummary: "Primera edición",
    };
    await editCard(s.manager, cardId!, edit);
    await expect(editCard(s.manager2, cardId!, edit)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("rechazar exige observaciones y no publica", async () => {
    const [cardId] = await proposeCards();
    const v = await currentVersionId(cardId!);
    await expect(rejectVersion(s.manager, v, "corto")).rejects.toMatchObject({ code: "VALIDATION" });
    await rejectVersion(s.manager, v, "La cita no respalda la afirmación principal.");
    const [row] = await getDb().select().from(knowledgeCardVersions).where(eq(knowledgeCardVersions.id, v));
    expect(row).toMatchObject({ status: "rejected", reviewNotes: "La cita no respalda la afirmación principal." });
    expect(await search(s.manager)).toEqual([]);
  });

  it("autorización comercial: paso separado, permiso commercial_approve, filtrable en la búsqueda", async () => {
    const [cardId] = await proposeCards();
    const v = await currentVersionId(cardId!);
    // Scientific approval cannot grant commercial use.
    await expect(
      approveVersion(s.admin, v, { usageClassification: "commercial_authorized" as never, contentType: "commercial_message" }),
    ).rejects.toThrow();
    await approveVersion(s.manager, v, { usageClassification: "scientific_educational", contentType: "commercial_message" });
    await drainJobs();
    // A manager without the grant cannot authorize commercially.
    await expect(authorizeCommercial(s.manager2, v, { confirm: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(authorizeCommercial(s.admin, v, { confirm: false as never })).rejects.toThrow();
    // The same non-author person may complete both approvals.
    await authorizeCommercial(s.admin, v, { confirm: true, notes: "Revisado por cumplimiento" });
    const [row] = await getDb().select().from(knowledgeCardVersions).where(eq(knowledgeCardVersions.id, v));
    expect(row).toMatchObject({ usageClassification: "commercial_authorized", commercialAuthorizedById: s.admin.userId });
    const actions = (await getDb().select().from(approvalRecords).where(eq(approvalRecords.cardVersionId, v))).map((r) => r.action);
    expect(actions.sort()).toEqual(["approved", "commercially_authorized"]);

    const onlyScientific = await searchKnowledge(s.rep, {
      query: "bloque de parafina",
      productId: s.product.id,
      marketId: s.mx.id,
      usageClassifications: ["scientific_educational"],
    });
    expect(onlyScientific).toEqual([]);
    expect(await search()).toHaveLength(1);
  });

  it("commercial_approve puede concederse individualmente a un usuario no admin", async () => {
    const [cardId] = await proposeCards();
    const v = await currentVersionId(cardId!);
    await approveVersion(s.manager, v, { usageClassification: "internal_operational", contentType: "commercial_message" });
    await getDb().insert(userPermissionGrants).values({ userId: s.manager2.userId, permission: "commercial_approve" });
    const [u] = await getDb().select().from(users).where(eq(users.id, s.manager2.userId));
    const compliance = (await loadActorByAuthUserId(u!.authUserId))!;
    expect(compliance.grants).toEqual(["commercial_approve"]);
    await authorizeCommercial(compliance, v, { confirm: true });
  });

  it("una ficha vencida no aparece en consultas oficiales y conserva su historial; revalidar la restituye", async () => {
    const [cardId] = await proposeCards();
    const v = await currentVersionId(cardId!);
    const { expiresAt } = await approveVersion(s.manager, v, { usageClassification: "internal_operational", contentType: "sop" });
    // SOP policy: 12 months.
    const months = (expiresAt.getUTCFullYear() - new Date().getUTCFullYear()) * 12 + expiresAt.getUTCMonth() - new Date().getUTCMonth();
    expect(months).toBe(12);
    await drainJobs();
    expect(await search()).toHaveLength(1);

    // Simulate the passage of time.
    // 1 h in the past (not 1 s): robust to small clock drift between Node and the DB container.
    await getDb().update(knowledgeCardVersions).set({ expiresAt: new Date(Date.now() - 3_600_000) }).where(eq(knowledgeCardVersions.id, v));
    expect(await search()).toEqual([]);
    expect(await listCards(s.rep, { productId: s.product.id, marketId: s.mx.id })).toHaveLength(0);
    await expect(getCardDetail(s.rep, cardId!)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const managerView = await listCards(s.manager, { productId: s.product.id, marketId: s.mx.id, validity: "expired" });
    expect(managerView).toHaveLength(1);
    // History and evidence remain.
    const detail = await getCardDetail(s.manager, cardId!);
    expect(detail.versions[0]!.evidence).toHaveLength(1);
    expect(detail.history.length).toBeGreaterThan(0);

    // The approver can revalidate (they are not the author of an AI proposal).
    await revalidateVersion(s.manager2, v, {});
    expect(await search()).toHaveLength(1);
  });

  it("precios exigen vencimiento explícito y la política no puede excederse", async () => {
    const [cardId] = await proposeCards();
    const v = await currentVersionId(cardId!);
    await expect(
      approveVersion(s.manager, v, { usageClassification: "internal_operational", contentType: "pricing" }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    const tooFar = new Date(Date.now() + 400 * 86_400_000);
    await expect(
      approveVersion(s.manager, v, { usageClassification: "internal_operational", contentType: "sop", expiresAt: tooFar }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    const explicit = new Date(Date.now() + 30 * 86_400_000);
    const { expiresAt } = await approveVersion(s.manager, v, {
      usageClassification: "internal_operational",
      contentType: "pricing",
      expiresAt: explicit,
    });
    expect(expiresAt.getTime()).toBe(explicit.getTime());
  });

  it("invalidación anticipada por cambio crítico: sale de la búsqueda al instante y queda auditada", async () => {
    const [cardId] = await proposeCards();
    const v = await currentVersionId(cardId!);
    await approveVersion(s.manager, v, { usageClassification: "internal_operational", contentType: "sop" });
    await drainJobs();
    expect(await search()).toHaveLength(1);
    await invalidateVersion(s.manager2, v, "El laboratorio cambió el procedimiento de envío.");
    expect(await search()).toEqual([]);
    await expect(revalidateVersion(s.manager, v, {})).rejects.toMatchObject({ code: "INVALID_STATE" });
    const [row] = await getDb().select().from(knowledgeCardVersions).where(eq(knowledgeCardVersions.id, v));
    expect(row).toMatchObject({ status: "approved", invalidatedById: s.manager2.userId });
    const audits = await getDb().select().from(auditLogs).where(eq(auditLogs.action, "card.invalidated"));
    expect(audits).toHaveLength(1);
  });

  it("la base de datos impide aprobar sin revisor o con clasificación comercial sin autorización", async () => {
    const [cardId] = await proposeCards();
    const v = await currentVersionId(cardId!);
    await expect(
      getDb().update(knowledgeCardVersions).set({ status: "approved" }).where(eq(knowledgeCardVersions.id, v)),
    ).rejects.toThrow();
    await expect(
      getDb()
        .update(knowledgeCardVersions)
        .set({ usageClassification: "commercial_authorized" })
        .where(eq(knowledgeCardVersions.id, v)),
    ).rejects.toThrow();
  });

  it("archivar retira la ficha de las búsquedas oficiales", async () => {
    const [cardId] = await proposeCards();
    await approveVersion(s.manager, await currentVersionId(cardId!), { usageClassification: "internal_operational", contentType: "sop" });
    await drainJobs();
    expect(await search()).toHaveLength(1);
    await archiveCard(s.manager, cardId!, "Contenido reemplazado por nueva guía.");
    expect(await search()).toEqual([]);
  });

  it("los resultados se limitan a embeddings del modelo configurado", async () => {
    const [cardId] = await proposeCards();
    await approveVersion(s.manager, await currentVersionId(cardId!), { usageClassification: "internal_operational", contentType: "sop" });
    await drainJobs();
    setAiProvidersForTests({ chat: null, embedding: new FakeEmbeddingProvider("otro-modelo") });
    expect(await search()).toEqual([]);
  });

  it("sin proveedor de embeddings la búsqueda informa que no está disponible", async () => {
    setAiProvidersForTests({ chat: null, embedding: null });
    await expect(search()).rejects.toMatchObject({ code: "AI_UNAVAILABLE" });
  });
});

describe("resolución de usuarios", () => {
  it("un usuario de Auth sin perfil activo no obtiene acceso", async () => {
    const [u] = await getDb().select().from(users).where(eq(users.id, s.rep.userId));
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, s.rep.userId));
    expect(await loadActorByAuthUserId(u!.authUserId)).toBeNull();
    expect(await loadActorByAuthUserId("00000000-0000-0000-0000-000000000000")).toBeNull();
  });
});
