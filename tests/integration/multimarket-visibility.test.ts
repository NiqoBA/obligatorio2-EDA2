import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import { approvalRecords, importBatches, learningObjectives, learningPhases, learningPlans, learningPrograms, learningProgramVersions, objectiveCardLinks, assessmentAttempts, assessmentBlueprints, assessmentBlueprintVersions, assessmentItems, bibliographicReferences, commercialClaims, competencies, documents, documentVersions, knowledgeCards, knowledgeCardVersions, roleplayScenarios, roleplayScenarioVersions } from "@/db/schema";
import { contentAvailability } from "@/modules/catalog/availability";
import { coversAudience, overlapsAudience, sameAudience } from "@/modules/catalog/audience";
import { cancelImportBatch, getImportBatchDetail, listImportBatches } from "@/modules/import/batch-service";
import { recentDecisions } from "@/modules/supervision/service";
import { authorizeBatchExternalAi, enqueueBatchAiReprocess, estimateBatchAiReprocess } from "@/modules/import/ai-reprocess";
import { approveClaim, listClaimsForManager } from "@/modules/claims/service";
import { listPublishedDiagnostic, startOrResumeDiagnostic } from "@/modules/assessment/diagnostic-service";
import { createLearningPlan } from "@/modules/learning/plan-service";
import { getProgramDetail, listPrograms, publishProgramVersion } from "@/modules/learning/program-service";
import { getStudyProgram } from "@/modules/learning/study-service";
import { archiveCard, getCardDetail, listCards, listHomeCards } from "@/modules/cards/service";
import { getDocumentDetail, listDocuments } from "@/modules/documents/service";
import { listReferences, markReferenceVerified } from "@/modules/references/service";
import { DEFAULT_CRITICAL_ERROR_KEYS, DEFAULT_RUBRIC_DIMENSIONS } from "@/modules/roleplay/rubric";
import { archiveScenario, getScenarioForManager, listPublishedScenarios, listScenariosForManager, loadPublishedVersionForAttempt } from "@/modules/roleplay/scenario-service";
import { resetDatabase } from "../support/db";
import { createMultiMarketOrgs, type MultiMarket, tag } from "../support/multimarket";

/**
 * Multi-market visibility (stage 2), on the A/B fixture only.
 * Every module gets the same matrix: base + UY + AR + UY∧AR content in org A, UY content in org B.
 *  - rep UY sees base, UY, UY∧AR — never AR, never B.
 *  - rep AR sees base, AR, UY∧AR — never UY, never B.
 *  - org B never sees anything of A (and vice versa).
 */
let mm: MultiMarket;
beforeEach(async () => {
  await resetDatabase();
  mm = await createMultiMarketOrgs();
});
afterAll(closeDb);

type Org = MultiMarket["A"] | MultiMarket["B"];
type Aud = "base" | "UY" | "AR" | "UYAR";
const AUDS: Aud[] = ["base", "UY", "AR", "UYAR"];

/** Approved, in-force, published card with an explicit audience. */
async function card(o: Org, label: "A" | "B", aud: Aud) {
  const db = getDb();
  const [c] = await db
    .insert(knowledgeCards)
    .values({ organizationId: o.org.id, productId: o.product.id, ...o.aud[aud] })
    .returning();
  const title = `Ficha ${tag(label, aud)}`;
  const [v] = await db
    .insert(knowledgeCardVersions)
    .values({
      cardId: c!.id,
      versionNumber: 1,
      status: "approved",
      origin: "manual",
      title,
      mainConcept: title,
      introExplanation: title,
      advancedExplanation: "",
      difficulty: "basic",
      contentType: "product_information",
      usageClassification: "scientific_educational",
      reviewerId: (label === "A" ? mm.A.admin : mm.B.admin).userId,
      reviewedAt: new Date(),
      expiresAt: new Date(Date.now() + 86_400_000 * 300),
    })
    .returning();
  await db.update(knowledgeCards).set({ currentVersionId: v!.id, publishedVersionId: v!.id }).where(eq(knowledgeCards.id, c!.id));
  return c!.id;
}

/** Published scenario row (status only; enough for counts and lists that join no version). */
async function scenarioRow(o: Org, label: "A" | "B", aud: Aud) {
  const [s] = await getDb()
    .insert(roleplayScenarios)
    .values({ organizationId: o.org.id, productId: o.product.id, ...o.aud[aud], slug: `esc-${randomUUID().slice(0, 8)}`, title: `Escenario ${tag(label, aud)}`, status: "published" })
    .returning();
  return s!.id;
}

describe("Módulo 1 · disponibilidad de contenido (contadores)", () => {
  it("cuenta base + su mercado + compartido; nunca otro país ni otra organización", async () => {
    for (const a of AUDS) {
      await card(mm.A, "A", a);
      await scenarioRow(mm.A, "A", a);
    }
    await card(mm.B, "B", "UY");
    await scenarioRow(mm.B, "B", "UY");

    expect(await contentAvailability(mm.A.repUY, mm.A.scope("UY"))).toMatchObject({ cards: 3, scenarios: 3 });
    expect(await contentAvailability(mm.A.repAR, mm.A.scope("AR"))).toMatchObject({ cards: 3, scenarios: 3 });
    expect(await contentAvailability(mm.B.repUY, mm.B.scope("UY"))).toMatchObject({ cards: 1, scenarios: 1 });
    // A rep never gets counts of a market that is not theirs.
    await expect(contentAvailability(mm.A.repUY, mm.A.scope("AR"))).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

async function claim(o: Org, label: "A" | "B", aud: Aud) {
  const [c] = await getDb()
    .insert(commercialClaims)
    .values({ organizationId: o.org.id, productId: o.product.id, ...o.aud[aud], locale: "es-UY", claimCode: `C-${label}-${aud}`, exactText: `Mensaje ${tag(label, aud)}` })
    .returning();
  return c!;
}
const texts = (rows: { exactText?: string; title?: string }[]) => rows.map((r) => r.exactText ?? r.title ?? "").sort();

describe("Módulo 2 · mensajes autorizados (vista del gerente y aprobación)", () => {
  it("el gerente ve base + el mercado del alcance; nunca otro país ni otra organización", async () => {
    const created = Object.fromEntries(await Promise.all(AUDS.map(async (a) => [a, await claim(mm.A, "A", a)] as const)));
    await claim(mm.B, "B", "UY");
    expect(texts(await listClaimsForManager(mm.A.managerAll, mm.A.scope("UY")))).toEqual(
      [`Mensaje ${tag("A", "UY")}`, `Mensaje ${tag("A", "UYAR")}`, `Mensaje ${tag("A", "base")}`].sort(),
    );
    expect(texts(await listClaimsForManager(mm.A.managerAll, mm.A.scope("AR")))).toEqual(
      [`Mensaje ${tag("A", "AR")}`, `Mensaje ${tag("A", "UYAR")}`, `Mensaje ${tag("A", "base")}`].sort(),
    );
    expect(texts(await listClaimsForManager(mm.B.admin, mm.B.scope("UY")))).toEqual([`Mensaje ${tag("B", "UY")}`]);

    // Approval is for administrators only (claims:manage); an admin approves base and shared messages.
    await expect(approveClaim(mm.A.managerAll, created.base!.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await approveClaim(mm.A.admin, created.base!.id)).status).toBe("approved");
    expect((await approveClaim(mm.A.admin, created.UYAR!.id)).status).toBe("approved");
    await expect(approveClaim(mm.B.admin, created.UY!.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

/** Document + one version + one extracted reference, with an explicit audience. */
async function documentRow(o: Org, label: "A" | "B", aud: Aud) {
  const db = getDb();
  const by = (label === "A" ? mm.A.admin : mm.B.admin).userId;
  const [d] = await db
    .insert(documents)
    .values({ organizationId: o.org.id, productId: o.product.id, ...o.aud[aud], title: `Documento ${tag(label, aud)}`, documentType: "publication", createdById: by })
    .returning();
  const [v] = await db
    .insert(documentVersions)
    .values({ documentId: d!.id, versionNumber: 1, storageKey: `k/${d!.id}`, originalFilename: "a.pdf", mimeType: "application/pdf", sizeBytes: 1, sha256: randomUUID(), uploadedById: by })
    .returning();
  await db.update(documents).set({ currentVersionId: v!.id }).where(eq(documents.id, d!.id));
  const [r] = await db
    .insert(bibliographicReferences)
    .values({ organizationId: o.org.id, origin: "extracted_from_document", citationText: `Referencia ${tag(label, aud)}`, documentVersionId: v!.id })
    .returning();
  return { documentId: d!.id, referenceId: r!.id };
}

describe("Módulo 3 · documentos y referencias", () => {
  it("listas por alcance, detalle con acceso por audiencia y verificación como escritura", async () => {
    const A = Object.fromEntries(await Promise.all(AUDS.map(async (a) => [a, await documentRow(mm.A, "A", a)] as const)));
    const B = await documentRow(mm.B, "B", "UY");
    const expectUY = [tag("A", "UY"), tag("A", "UYAR"), tag("A", "base")];
    const expectAR = [tag("A", "AR"), tag("A", "UYAR"), tag("A", "base")];
    const tags = (xs: string[]) => xs.map((x) => x.match(/\[[AB]:\w+\]/)![0]).sort();

    expect(tags((await listDocuments(mm.A.managerAll, mm.A.scope("UY"))).map((d) => d.title))).toEqual(expectUY.sort());
    expect(tags((await listDocuments(mm.A.managerAll, mm.A.scope("AR"))).map((d) => d.title))).toEqual(expectAR.sort());
    expect(tags((await listDocuments(mm.B.admin, mm.B.scope("UY"))).map((d) => d.title))).toEqual([tag("B", "UY")]);
    expect(tags((await listReferences(mm.A.managerAll, mm.A.scope("UY"))).map((r) => r.reference.citationText))).toEqual(expectUY.sort());
    expect(tags((await listReferences(mm.A.managerAll, mm.A.scope("AR"))).map((r) => r.reference.citationText))).toEqual(expectAR.sort());

    // Detail: a UY-only manager opens base, UY and shared documents, never AR nor another org.
    for (const a of ["base", "UY", "UYAR"] as const) await expect(getDocumentDetail(mm.A.managerUY, A[a]!.documentId)).resolves.toBeTruthy();
    await expect(getDocumentDetail(mm.A.managerUY, A.AR!.documentId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getDocumentDetail(mm.B.admin, A.base!.documentId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getDocumentDetail(mm.A.admin, B.documentId)).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Verifying a reference is a write: base or shared content needs the whole audience.
    await expect(markReferenceVerified(mm.A.managerUY, A.base!.referenceId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(markReferenceVerified(mm.A.managerUY, A.UYAR!.referenceId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(markReferenceVerified(mm.A.managerUY, A.UY!.referenceId)).resolves.toBeUndefined();
    await expect(markReferenceVerified(mm.A.managerAll, A.base!.referenceId)).resolves.toBeUndefined();
  });
});

describe("Módulo 4 · fichas", () => {
  it("lista, inicio y detalle por audiencia; archivar exige toda la audiencia", async () => {
    const A = Object.fromEntries(await Promise.all(AUDS.map(async (a) => [a, await card(mm.A, "A", a)] as const)));
    const B = await card(mm.B, "B", "UY");
    const tags = (xs: { title?: string | null }[]) => xs.map((x) => x.title!.match(/\[[AB]:\w+\]/)![0]).sort();
    const UY = [tag("A", "UY"), tag("A", "UYAR"), tag("A", "base")].sort();
    const AR = [tag("A", "AR"), tag("A", "UYAR"), tag("A", "base")].sort();

    // Manager list (working versions) and representative list (published only).
    expect(tags(await listCards(mm.A.managerAll, mm.A.scope("UY")))).toEqual(UY);
    expect(tags(await listCards(mm.A.managerAll, mm.A.scope("AR")))).toEqual(AR);
    expect(tags(await listCards(mm.A.repUY, mm.A.scope("UY")))).toEqual(UY);
    expect(tags(await listCards(mm.A.repAR, mm.A.scope("AR")))).toEqual(AR);
    expect(tags(await listCards(mm.B.repUY, mm.B.scope("UY")))).toEqual([tag("B", "UY")]);
    expect(tags((await listHomeCards(mm.A.repUY, mm.A.scope("UY"), 50)).items)).toEqual(UY);
    expect(tags((await listHomeCards(mm.A.repAR, mm.A.scope("AR"), 50)).items)).toEqual(AR);

    // Detail: visible in one of the actor's markets.
    for (const a of ["base", "UY", "UYAR"] as const) await expect(getCardDetail(mm.A.repUY, A[a]!)).resolves.toBeTruthy();
    await expect(getCardDetail(mm.A.repUY, A.AR!)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getCardDetail(mm.A.repAR, A.UY!)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getCardDetail(mm.B.repUY, A.base!)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getCardDetail(mm.A.admin, B)).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Archive = write.
    const why = "Motivo de prueba suficiente";
    await expect(archiveCard(mm.A.managerUY, A.base!, why)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(archiveCard(mm.A.managerUY, A.UYAR!, why)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await archiveCard(mm.A.managerUY, A.UY!, why);
    await archiveCard(mm.A.managerAll, A.base!, why);
    await archiveCard(mm.A.managerAll, A.UYAR!, why);
  });
});

const PUBLIC_CONFIG = {
  specialty: "Ventas",
  physicianDisplayName: "Cliente ficticio",
  physicianInitials: "CF",
  personalitySummary: "x",
  consultationContext: "x",
  priorProductKnowledge: "x",
  initialAttitude: "neutral" as const,
  explicitNeeds: [],
  visitObjective: "x",
  estimatedMinutes: 10,
  barriersVisible: [],
};
const HIDDEN_CONFIG = {
  personalityInternal: "x",
  hiddenNeeds: [],
  hiddenObjections: [],
  adoptionBarriers: [],
  knowledgeLimits: [],
  acceptableOutcomes: [],
  systemGuardrails: [],
};

/** Published scenario with a published version. */
async function publishedScenario(o: Org, label: "A" | "B", aud: Aud) {
  const db = getDb();
  const id = await scenarioRow(o, label, aud);
  const [v] = await db
    .insert(roleplayScenarioVersions)
    .values({
      scenarioId: id,
      versionNumber: 1,
      status: "published",
      mode: "practice",
      difficulty: "basic",
      publicConfig: PUBLIC_CONFIG,
      hiddenConfig: HIDDEN_CONFIG,
      rubric: { dimensions: DEFAULT_RUBRIC_DIMENSIONS, criticalErrorKeys: [...DEFAULT_CRITICAL_ERROR_KEYS] },
      publishedAt: new Date(),
    })
    .returning();
  await db.update(roleplayScenarios).set({ publishedVersionId: v!.id }).where(eq(roleplayScenarios.id, id));
  return id;
}

describe("Módulo 5 · escenarios (gestión)", () => {
  it("lista y detalle del gerente por audiencia; cambios exigen toda la audiencia; el representante ve lo visible en el mercado de la visita", async () => {
    const A = Object.fromEntries(await Promise.all(AUDS.map(async (a) => [a, await publishedScenario(mm.A, "A", a)] as const)));
    const B = await publishedScenario(mm.B, "B", "UY");
    const tags = (xs: { title: string }[]) => xs.map((x) => x.title.match(/\[[AB]:\w+\]/)![0]).sort();

    expect(tags(await listScenariosForManager(mm.A.managerAll, mm.A.scope("UY")))).toEqual([tag("A", "UY"), tag("A", "UYAR"), tag("A", "base")].sort());
    expect(tags(await listScenariosForManager(mm.A.managerAll, mm.A.scope("AR")))).toEqual([tag("A", "AR"), tag("A", "UYAR"), tag("A", "base")].sort());
    expect(tags(await listScenariosForManager(mm.B.admin, mm.B.scope("UY")))).toEqual([tag("B", "UY")]);

    for (const a of ["base", "UY", "UYAR"] as const) await expect(getScenarioForManager(mm.A.managerUY, A[a]!)).resolves.toBeTruthy();
    await expect(getScenarioForManager(mm.A.managerUY, A.AR!)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getScenarioForManager(mm.B.admin, A.base!)).rejects.toMatchObject({ code: "NOT_FOUND" });

    await expect(archiveScenario(mm.A.managerUY, A.base!)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(archiveScenario(mm.A.managerUY, A.UYAR!)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await archiveScenario(mm.A.managerUY, A.UY!);
    await archiveScenario(mm.A.managerAll, A.base!);

    // Representative side (stage 4): scenarios visible in the visit market (base and UY were archived above).
    expect(tags(await listPublishedScenarios(mm.A.repUY, mm.A.scope("UY")))).toEqual([tag("A", "UYAR")]);
    expect(tags(await listPublishedScenarios(mm.A.repAR, mm.A.scope("AR")))).toEqual([tag("A", "AR"), tag("A", "UYAR")].sort());
    expect(tags(await listPublishedScenarios(mm.B.repUY, mm.B.scope("UY")))).toEqual([tag("B", "UY")]);
    await expect(loadPublishedVersionForAttempt(mm.A.repAR, A.UYAR!, mm.A.m.AR!)).resolves.toBeTruthy();
    await expect(loadPublishedVersionForAttempt(mm.A.repAR, A.AR!, mm.A.m.UY!)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(loadPublishedVersionForAttempt(mm.A.repUY, A.AR!, mm.A.m.UY!)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(loadPublishedVersionForAttempt(mm.B.repUY, A.UYAR!, mm.B.m.UY!)).rejects.toMatchObject({ code: "NOT_FOUND" });
    void B;
  });
});

/** Published diagnostic (blueprint + version + one item) with an explicit audience. */
async function diagnostic(o: Org, label: "A" | "B", aud: Aud) {
  const db = getDb();
  const [comp] = await db.insert(competencies).values({ organizationId: o.org.id, key: `c-${randomUUID().slice(0, 6)}`, label: "Producto", kind: "scientific" }).returning();
  const [bp] = await db
    .insert(assessmentBlueprints)
    .values({ organizationId: o.org.id, productId: o.product.id, ...o.aud[aud], slug: `diag-${randomUUID().slice(0, 8)}`, title: `Diagnóstico ${tag(label, aud)}`, kind: "diagnostic", status: "published" })
    .returning();
  const [v] = await db.insert(assessmentBlueprintVersions).values({ blueprintId: bp!.id, versionNumber: 1, status: "published", publishedAt: new Date() }).returning();
  await db.insert(assessmentItems).values({
    blueprintVersionId: v!.id,
    orderIndex: 0,
    competencyId: comp!.id,
    kind: "multiple_choice",
    prompt: "¿?",
    options: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
    scoring: { correctOptionIds: ["a"] },
  });
  await db.update(assessmentBlueprints).set({ publishedVersionId: v!.id }).where(eq(assessmentBlueprints.id, bp!.id));
  return bp!.id;
}

describe("Módulo 6 · diagnóstico", () => {
  it("cada mercado toma el suyo o, si no tiene, el base; el intento guarda el mercado de la visita", async () => {
    const base = await diagnostic(mm.A, "A", "base");
    const uy = await diagnostic(mm.A, "A", "UY");
    const b = await diagnostic(mm.B, "B", "UY");

    expect((await listPublishedDiagnostic(mm.A.repUY, mm.A.scope("UY")))?.id).toBe(uy); // own beats base
    expect((await listPublishedDiagnostic(mm.A.repAR, mm.A.scope("AR")))?.id).toBe(base); // AR has only base
    expect((await listPublishedDiagnostic(mm.B.repUY, mm.B.scope("UY")))?.id).toBe(b);

    await startOrResumeDiagnostic(mm.A.repAR, mm.A.scope("AR"));
    const [attempt] = await getDb().select().from(assessmentAttempts).where(eq(assessmentAttempts.userId, mm.A.repAR.userId));
    expect(attempt).toMatchObject({ marketId: mm.A.m.AR, productId: mm.A.product.id });
    await expect(startOrResumeDiagnostic(mm.A.repAR, mm.A.scope("UY"))).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

/** Published program (version, one phase, one objective) linking `cardIds`, with an explicit audience. */
async function program(o: Org, label: "A" | "B", aud: Aud, cardIds: string[] = []) {
  const db = getDb();
  const [p] = await db
    .insert(learningPrograms)
    .values({ organizationId: o.org.id, productId: o.product.id, ...o.aud[aud], slug: `prog-${randomUUID().slice(0, 8)}`, title: `Programa ${tag(label, aud)}`, status: "published" })
    .returning();
  const [v] = await db.insert(learningProgramVersions).values({ programId: p!.id, versionNumber: 1, status: "published", publishedAt: new Date() }).returning();
  const [ph] = await db.insert(learningPhases).values({ programVersionId: v!.id, orderIndex: 0, code: "fase-0", title: "Fase 0" }).returning();
  const [ob] = await db.insert(learningObjectives).values({ phaseId: ph!.id, orderIndex: 0, code: "0.1", title: "Objetivo" }).returning();
  for (const cardId of cardIds) await db.insert(objectiveCardLinks).values({ objectiveId: ob!.id, cardId });
  await db.update(learningPrograms).set({ publishedVersionId: v!.id }).where(eq(learningPrograms.id, p!.id));
  return { programId: p!.id, versionId: v!.id };
}

describe("Módulo 7 · programas, planes y estudio", () => {
  it("cada mercado toma su programa o el base; el estudio muestra solo fichas visibles en el mercado; editar exige toda la audiencia", async () => {
    const cards = Object.fromEntries(await Promise.all(AUDS.map(async (a) => [a, await card(mm.A, "A", a)] as const)));
    const base = await program(mm.A, "A", "base", [cards.base!, cards.UY!, cards.AR!, cards.UYAR!]);
    const uy = await program(mm.A, "A", "UY", [cards.base!, cards.UY!, cards.UYAR!]);
    await program(mm.B, "B", "UY");
    const tags = (xs: { title: string }[]) => xs.map((x) => x.title.match(/\[[AB]:\w+\]/)![0]).sort();

    // Manager: programs visible in the scope's market.
    expect(tags(await listPrograms(mm.A.managerAll, mm.A.scope("UY")))).toEqual([tag("A", "UY"), tag("A", "base")].sort());
    expect(tags(await listPrograms(mm.A.managerAll, mm.A.scope("AR")))).toEqual([tag("A", "base")]);
    await expect(getProgramDetail(mm.A.managerUY, base.programId)).resolves.toBeTruthy();
    await expect(getProgramDetail(mm.B.admin, base.programId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Publishing is a write: a UY-only manager cannot change the base program.
    await expect(publishProgramVersion(mm.A.managerUY, base.programId, base.versionId)).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Representatives: UY gets its own program (own beats base), AR the base one; plans record the visit market.
    await createLearningPlan(mm.A.repUY, { ...mm.A.scope("UY"), route: "from_scratch" });
    await createLearningPlan(mm.A.repAR, { ...mm.A.scope("AR"), route: "from_scratch" });
    const plans = await getDb().select().from(learningPlans).where(eq(learningPlans.organizationId, mm.A.org.id));
    const planOf = (u: { userId: string }) => plans.find((p) => p.userId === u.userId)!;
    expect(planOf(mm.A.repUY)).toMatchObject({ programVersionId: uy.versionId, marketId: mm.A.m.UY });
    expect(planOf(mm.A.repAR)).toMatchObject({ programVersionId: base.versionId, marketId: mm.A.m.AR });

    // Study view: only cards visible in the visit market. The base program links all four cards on
    // purpose (data the publication path would reject): the read filter still hides the UY card in AR.
    const totals = (x: unknown) => [...JSON.stringify(x).matchAll(/"cardsTotal":(\d+)/g)].reduce((a, m) => a + Number(m[1]), 0);
    expect(totals(await getStudyProgram(mm.A.repUY, { ...mm.A.scope("UY"), isDemo: false }))).toBe(3); // base, UY, UY∧AR
    expect(totals(await getStudyProgram(mm.A.repAR, { ...mm.A.scope("AR"), isDemo: false }))).toBe(3); // base, AR, UY∧AR — never UY
  });
});

describe("Módulo 7 · fichas que puede contener un contenido (coversAudience)", () => {
  it("base solo acepta base; un mercado acepta base y lo que lo incluye; compartido exige ambos", async () => {
    const cards = Object.fromEntries(await Promise.all(AUDS.map(async (a) => [a, await card(mm.A, "A", a)] as const)));
    const name = Object.fromEntries(Object.entries(cards).map(([k, v]) => [v, k]));
    const usable = async (target: { scope: "base" | "markets"; audienceMarketIds: string[] }) =>
      (await getDb().select({ id: knowledgeCards.id }).from(knowledgeCards).where(and(eq(knowledgeCards.organizationId, mm.A.org.id), coversAudience(knowledgeCards, target))))
        .map((r) => name[r.id])
        .sort();
    expect(await usable(mm.A.aud.base)).toEqual(["base"]);
    expect(await usable(mm.A.aud.UY)).toEqual(["UY", "UYAR", "base"]);
    expect(await usable(mm.A.aud.AR)).toEqual(["AR", "UYAR", "base"]);
    expect(await usable(mm.A.aud.UYAR)).toEqual(["UYAR", "base"]);
  });
});

async function batch(o: Org, label: "A" | "B", aud: Aud) {
  const [b] = await getDb()
    .insert(importBatches)
    .values({ organizationId: o.org.id, productId: o.product.id, ...o.aud[aud], title: `Lote ${tag(label, aud)}`, createdById: (label === "A" ? mm.A.admin : mm.B.admin).userId })
    .returning();
  return b!.id;
}

describe("Módulo 8 · importación (lotes) y criterios de fusión / contradicción", () => {
  it("lotes por audiencia; operar un lote exige toda su audiencia", async () => {
    const A = Object.fromEntries(await Promise.all(AUDS.map(async (a) => [a, await batch(mm.A, "A", a)] as const)));
    await batch(mm.B, "B", "UY");
    const tags = (xs: { title: string }[]) => xs.map((x) => x.title.match(/\[[AB]:\w+\]/)![0]).sort();
    expect(tags(await listImportBatches(mm.A.managerAll, mm.A.scope("UY")))).toEqual([tag("A", "UY"), tag("A", "UYAR"), tag("A", "base")].sort());
    expect(tags(await listImportBatches(mm.A.managerAll, mm.A.scope("AR")))).toEqual([tag("A", "AR"), tag("A", "UYAR"), tag("A", "base")].sort());
    expect(tags(await listImportBatches(mm.B.admin, mm.B.scope("UY")))).toEqual([tag("B", "UY")]);

    await expect(getImportBatchDetail(mm.A.managerUY, A.base!)).resolves.toBeTruthy();
    await expect(getImportBatchDetail(mm.A.managerUY, A.AR!)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getImportBatchDetail(mm.B.admin, A.base!)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(cancelImportBatch(mm.A.managerUY, A.base!)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(cancelImportBatch(mm.A.managerUY, A.UYAR!)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await cancelImportBatch(mm.A.managerUY, A.UY!);
    await cancelImportBatch(mm.A.managerAll, A.base!);
  });

  it("fusión solo con la misma audiencia; contradicciones con toda audiencia que se superpone", async () => {
    const cards = Object.fromEntries(await Promise.all(AUDS.map(async (a) => [a, await card(mm.A, "A", a)] as const)));
    const name = Object.fromEntries(Object.entries(cards).map(([k, v]) => [v, k]));
    const pick = async (cond: ReturnType<typeof sameAudience>) =>
      (await getDb().select({ id: knowledgeCards.id }).from(knowledgeCards).where(and(eq(knowledgeCards.organizationId, mm.A.org.id), cond)))
        .map((r) => name[r.id])
        .sort();
    // Merge candidates (consolidation): exactly the same audience.
    expect(await pick(sameAudience(knowledgeCards, mm.A.aud.base))).toEqual(["base"]);
    expect(await pick(sameAudience(knowledgeCards, mm.A.aud.UY))).toEqual(["UY"]);
    expect(await pick(sameAudience(knowledgeCards, mm.A.aud.UYAR))).toEqual(["UYAR"]);
    expect(await pick(sameAudience(knowledgeCards, { scope: "markets", audienceMarketIds: [mm.A.m.AR!, mm.A.m.UY!] }))).toEqual(["UYAR"]); // order-insensitive
    // Contradiction candidates: base vs country is still compared (until stage 3).
    expect(await pick(overlapsAudience(knowledgeCards, mm.A.aud.UY))).toEqual(["UY", "UYAR", "base"]);
    expect(await pick(overlapsAudience(knowledgeCards, mm.A.aud.AR))).toEqual(["AR", "UYAR", "base"]);
    expect(await pick(overlapsAudience(knowledgeCards, mm.A.aud.base))).toEqual(["AR", "UY", "UYAR", "base"]);
  });
});

describe("Módulo 9 · supervisión (decisiones recientes)", () => {
  it("decisiones sobre fichas visibles en el mercado del alcance; nunca otro país ni otra organización", async () => {
    const db = getDb();
    const decide = async (o: Org, label: "A" | "B", aud: Aud) => {
      const cardId = await card(o, label, aud);
      const [c] = await db.select().from(knowledgeCards).where(eq(knowledgeCards.id, cardId));
      await db.insert(approvalRecords).values({ cardVersionId: c!.publishedVersionId!, action: "approved", actorId: (label === "A" ? mm.A.admin : mm.B.admin).userId });
    };
    for (const a of AUDS) await decide(mm.A, "A", a);
    await decide(mm.B, "B", "UY");
    const tags = (xs: { title: string }[]) => xs.map((x) => x.title.match(/\[[AB]:\w+\]/)![0]).sort();
    expect(tags(await recentDecisions(mm.A.managerAll, mm.A.scope("UY"), 50))).toEqual([tag("A", "UY"), tag("A", "UYAR"), tag("A", "base")].sort());
    expect(tags(await recentDecisions(mm.A.managerAll, mm.A.scope("AR"), 50))).toEqual([tag("A", "AR"), tag("A", "UYAR"), tag("A", "base")].sort());
    expect(tags(await recentDecisions(mm.B.admin, mm.B.scope("UY"), 50))).toEqual([tag("B", "UY")]);
  });
});

describe("Reproceso con IA de un lote (hueco corregido)", () => {
  it("un gerente de otro mercado no puede estimar, autorizar ni encolar gasto de IA", async () => {
    const ar = await batch(mm.A, "A", "AR");
    const base = await batch(mm.A, "A", "base");
    const auth = (batchId: string) => ({ batchId, purpose: "Extraer fichas del lote de prueba", scope: "Solo los documentos de este lote", acknowledgeExternalTransfer: true as const });
    await expect(estimateBatchAiReprocess(mm.A.managerUY, ar)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(authorizeBatchExternalAi(mm.A.managerUY, auth(ar) as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(enqueueBatchAiReprocess(mm.A.managerUY, { batchId: ar, confirmEstimatedCostUsd: 0, confirmAiCost: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Base content: only with every market of the product.
    await expect(authorizeBatchExternalAi(mm.A.managerUY, auth(base) as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(estimateBatchAiReprocess(mm.A.managerAll, base)).resolves.toBeTruthy();
    await expect(estimateBatchAiReprocess(mm.B.admin, ar)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
