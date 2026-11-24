import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import { documents, documentVersions, knowledgeCards, knowledgeCardVersions, markets, productMarkets, products, roleplayScenarios, userMarketAssignments } from "@/db/schema";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import { loadActorByAuthUserId } from "@/modules/auth/service";
import { previewBulkApproval } from "@/modules/cards/bulk-approve";
import { listCards } from "@/modules/cards/service";
import { createProductInCountries } from "@/modules/catalog/countries";
import { listDocuments } from "@/modules/documents/service";
import { addFilesToBatch, createImportBatch, startImportBatch } from "@/modules/import/batch-service";
import { drainJobs } from "@/modules/processing/runner";
import { createScenario, listScenariosForManager } from "@/modules/roleplay/scenario-service";
import { resetDatabase } from "../support/db";
import { FakeChatProvider, fragmentsOf } from "../support/fake-ai";
import { createMultiMarketOrgs, type MultiMarket } from "../support/multimarket";

/** Stage 5 (minimal): authoring with an audience, inheritance, product in several countries. */
let mm: MultiMarket;
beforeEach(async () => {
  await resetDatabase();
  mm = await createMultiMarketOrgs();
});
afterAll(async () => {
  setAiProvidersForTests({ chat: undefined, embedding: undefined });
  await closeDb();
});

const reload = async (userId: string) => {
  const [u] = await getDb().select().from(userMarketAssignments).where(eq(userMarketAssignments.userId, userId)).limit(1);
  void u;
  const { users } = await import("@/db/schema");
  const [row] = await getDb().select().from(users).where(eq(users.id, userId));
  return (await loadActorByAuthUserId(row!.authUserId))!;
};

describe("Alta de producto en varios países", () => {
  it("crea los países nuevos y asigna a quien crea; no duplica; idioma base del primero con aviso", async () => {
    const r = await createProductInCountries(mm.A.managerUY, { name: "Seguro Joven", countryCodes: ["UY", "PE", "BR"] });
    expect(r.markets.map((m) => [m.code, m.created])).toEqual([["UY", false], ["PE", true], ["BR", true]]);
    expect(r.baseLocale).toBe("es-UY");
    expect(r.otherLanguageMarkets).toEqual(["Brasil"]);
    const pm = await getDb().select().from(productMarkets).where(eq(productMarkets.productId, r.product.id));
    expect(pm).toHaveLength(3);
    // The creator now works in the new countries (and only those were assigned).
    const fresh = await reload(mm.A.managerUY.userId);
    expect(fresh.marketIds.sort()).toEqual([mm.A.m.UY!, ...r.markets.filter((m) => m.created).map((m) => m.id)].sort());
    // Nothing new → conflict; never a second product row.
    await expect(createProductInCountries(fresh, { name: "seguro joven", countryCodes: ["PE"] })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await getDb().select().from(products).where(and(eq(products.organizationId, mm.A.org.id), eq(products.slug, "seguro-joven")))).toHaveLength(1);
  });

  it("un país existente que el gerente no tiene asignado: prohibido (un administrador sí se asigna)", async () => {
    await expect(createProductInCountries(mm.A.managerUY, { name: "Seguro Senior", countryCodes: ["UY", "AR"] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const r = await createProductInCountries(mm.A.admin, { name: "Seguro Senior", countryCodes: ["AR", "CL"] });
    expect(r.markets.map((m) => m.code)).toEqual(["AR", "CL"]);
    // Countries of another organization are never touched: B keeps only UY.
    expect(await getDb().select().from(markets).where(eq(markets.organizationId, mm.B.org.id))).toHaveLength(1);
  });
});

describe("Elegir Base o países al crear contenido", () => {
  it("base solo para administradores o gerentes con todos los países; países fuera del producto rechazados", async () => {
    const batch = (actor: typeof mm.A.admin, audience: { scope: "base" | "markets"; marketIds: string[] }) =>
      createImportBatch(actor, { productId: mm.A.product.id, marketId: mm.A.m.UY!, title: "Lote de prueba", defaultConfidentiality: "internal", audience });
    await expect(batch(mm.A.managerUY, { scope: "base", marketIds: [] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(batch(mm.A.managerUY, { scope: "markets", marketIds: [mm.A.m.UY!, mm.A.m.AR!] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(batch(mm.A.admin, { scope: "markets", marketIds: [mm.A.m.CL!] })).rejects.toMatchObject({ code: "VALIDATION" }); // product not in CL
    expect(await batch(mm.A.managerAll, { scope: "base", marketIds: [] })).toMatchObject({ scope: "base", audienceMarketIds: [] });
    expect(await batch(mm.A.managerAll, { scope: "markets", marketIds: [mm.A.m.AR!, mm.A.m.UY!] })).toMatchObject({
      scope: "markets",
      audienceMarketIds: [mm.A.m.AR!, mm.A.m.UY!].sort(),
    });
    // Without a choice: only the working market (as before).
    expect(await createImportBatch(mm.A.managerUY, { productId: mm.A.product.id, marketId: mm.A.m.UY!, title: "Lote UY" })).toMatchObject({
      scope: "markets",
      audienceMarketIds: [mm.A.m.UY!],
    });
  });

  it("escenarios: base o países al crearlos, visibles según su audiencia", async () => {
    const input = (audience: { scope: "base" | "markets"; marketIds: string[] } | null) => ({
      productId: mm.A.product.id,
      marketId: mm.A.m.UY!,
      slug: `esc-${randomUUID().slice(0, 8)}`,
      title: "Visita de prueba",
      publicConfig: {
        specialty: "Ventas",
        physicianDisplayName: "Cliente",
        physicianInitials: "CL",
        personalitySummary: "x",
        consultationContext: "x",
        priorProductKnowledge: "x",
        initialAttitude: "neutral" as const,
        explicitNeeds: [],
        visitObjective: "x",
        estimatedMinutes: 10,
        barriersVisible: [],
      },
      hiddenConfig: { personalityInternal: "x", hiddenNeeds: [], hiddenObjections: [], adoptionBarriers: [], knowledgeLimits: [], acceptableOutcomes: [], systemGuardrails: [] },
      audience,
    });
    await expect(createScenario(mm.A.managerUY, input({ scope: "base", marketIds: [] }))).rejects.toMatchObject({ code: "FORBIDDEN" });
    const { scenario } = await createScenario(mm.A.managerAll, input({ scope: "base", marketIds: [] }));
    expect(scenario).toMatchObject({ scope: "base", audienceMarketIds: [] });
    expect((await listScenariosForManager(mm.A.managerAll, { productId: mm.A.product.id, marketId: mm.A.m.AR! })).map((s) => s.id)).toContain(scenario.id);
    const db = getDb();
    expect(await db.select().from(roleplayScenarios).where(eq(roleplayScenarios.organizationId, mm.B.org.id))).toHaveLength(0);
  });
});

describe("Las fichas creadas desde un lote heredan su alcance", () => {
  it("lote base → documento base → fichas base (visibles en UY y en AR)", async () => {
    setAiProvidersForTests({
      chat: new FakeChatProvider((user) => {
        const f = fragmentsOf(user)[0]!;
        return {
          cards: [
            {
              title: "Cobertura de equipaje",
              topic: "Fundamentos",
              main_concept: "Cobertura según el documento.",
              intro_explanation: "Introducción basada en el documento.",
              advanced_explanation: "Detalle basado en el documento.",
              key_points: ["Cubre pérdida de equipaje"],
              learning_objectives: [],
              prerequisites: [],
              limitations: [],
              difficulty: "basic",
              content_type: "product_information",
              evidence: [{ fragment_id: f.id, quote: f.content.slice(0, 40) }],
            },
          ],
          references: [],
          embedded_instructions_detected: false,
          notes: "",
        };
      }),
      embedding: null,
    });
    const batch = await createImportBatch(mm.A.managerAll, {
      productId: mm.A.product.id,
      marketId: mm.A.m.UY!,
      title: "Condiciones generales",
      defaultConfidentiality: "internal",
      audience: { scope: "base", marketIds: [] },
    });
    const added = await addFilesToBatch(mm.A.managerAll, batch.id, [
      { filename: "condiciones.txt", data: Buffer.from("La póliza cubre la pérdida de equipaje durante el viaje según las condiciones generales.", "utf8") },
    ]);
    expect(added.results.every((r) => r.ok)).toBe(true);
    await startImportBatch(mm.A.managerAll, batch.id, { confirmAiCost: true });
    // startImportBatch kicks the worker in the background: wait until the version is processed.
    const db = getDb();
    for (let i = 0; i < 100; i++) {
      await drainJobs();
      const vs = await db.select({ s: documentVersions.status }).from(documentVersions);
      if (vs.length && vs.every((v) => !["uploaded", "processing"].includes(v.s))) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const docs = await db.select().from(documents).where(eq(documents.organizationId, mm.A.org.id));
    expect(docs.map((d) => [d.scope, d.audienceMarketIds])).toEqual([["base", []]]);
    const cards = await db.select().from(knowledgeCards).where(inArray(knowledgeCards.originDocumentVersionId, docs.map((d) => d.currentVersionId!)));
    const vstat = await db.select({ s: documentVersions.status, d: documentVersions.statusDetail }).from(documentVersions);
    expect(cards.length, JSON.stringify(vstat)).toBeGreaterThan(0);
    expect(cards.every((c) => c.scope === "base" && c.audienceMarketIds.length === 0)).toBe(true);
    // Visible to managers of both countries (pending review).
    expect((await listCards(mm.A.managerAll, { productId: mm.A.product.id, marketId: mm.A.m.AR! })).length).toBe(cards.length);
    expect((await listDocuments(mm.A.managerUY, { productId: mm.A.product.id, marketId: mm.A.m.UY! })).map((d) => d.id)).toEqual(docs.map((d) => d.id));

    // Bulk approval: a UY-only manager cannot approve base cards → excluded with its reason.
    const previewUY = await previewBulkApproval(mm.A.managerUY, { productId: mm.A.product.id, marketId: mm.A.m.UY! });
    expect(previewUY.eligible).toHaveLength(0);
    expect(previewUY.excluded.every((e) => e.reason === "audience_not_writable")).toBe(true);
    const previewAll = await previewBulkApproval(mm.A.managerAll, { productId: mm.A.product.id, marketId: mm.A.m.UY! });
    expect(previewAll.excluded.some((e) => e.reason === "audience_not_writable")).toBe(false);
    void knowledgeCardVersions;
  });
});

describe("Filtro del gerente: Todos / Base / País", () => {
  it("todos = sus países; base = solo base; país = solo lo específico del mercado", async () => {
    const db = getDb();
    const mk = async (aud: "base" | "UY" | "AR" | "UYAR") => {
      const [c] = await db.insert(knowledgeCards).values({ organizationId: mm.A.org.id, productId: mm.A.product.id, ...mm.A.aud[aud] }).returning();
      const [v] = await db
        .insert(knowledgeCardVersions)
        .values({ cardId: c!.id, versionNumber: 1, status: "draft", origin: "manual", title: aud, mainConcept: aud, introExplanation: aud, advancedExplanation: "", difficulty: "basic" })
        .returning();
      await db.update(knowledgeCards).set({ currentVersionId: v!.id }).where(eq(knowledgeCards.id, c!.id));
    };
    for (const a of ["base", "UY", "AR", "UYAR"] as const) await mk(a);
    const titles = async (actor: typeof mm.A.admin, audience?: "todos" | "base" | "pais") =>
      (await listCards(actor, { productId: mm.A.product.id, marketId: mm.A.m.UY!, audience })).map((c) => c.title).sort();
    expect(await titles(mm.A.managerAll, "todos")).toEqual(["AR", "UY", "UYAR", "base"]);
    expect(await titles(mm.A.managerUY, "todos")).toEqual(["UY", "UYAR", "base"]); // never a country that is not theirs
    expect(await titles(mm.A.managerAll, "base")).toEqual(["base"]);
    expect(await titles(mm.A.managerAll, "pais")).toEqual(["UY", "UYAR"]);
    expect(await titles(mm.A.managerAll)).toEqual(["UY", "UYAR", "base"]); // default: visible in the market (as before)
  });
});
