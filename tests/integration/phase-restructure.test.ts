import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { seedPedagogy } from "@/db/seed-pedagogy";
import { curriculumProposals, knowledgeCards, learningObjectives, learningPhases, learningPrograms } from "@/db/schema";
import { proposePhaseRestructure } from "@/modules/learning/curriculum-service";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

let s: Scenario;
let programId: string;

beforeEach(async () => {
  await resetDatabase();
  s = await createScenario();
  await seedPedagogy(getDb(), { organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, actorId: s.admin.userId });
  const [p] = await getDb().select().from(learningPrograms).where(eq(learningPrograms.organizationId, s.org.id));
  programId = p!.id;
});
afterAll(closeDb);

describe("propuesta curricular en borrador que reestructura una fase", () => {
  it("cambia solo la Fase 0, copia el resto tal cual y no toca la versión publicada", async () => {
    const [prog] = await getDb().select().from(learningPrograms).where(eq(learningPrograms.id, programId));
    const publishedBefore = prog!.publishedVersionId;
    const [card] = await getDb().insert(knowledgeCards).values({ organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id }).returning();
    const r = await proposePhaseRestructure(s.manager, {
      programId,
      phaseOrder: 0,
      objectives: [
        { code: "F0-01", title: "Qué es HER2 positivo y qué es HER2DX", description: "Definiciones básicas.", competencyKey: "", difficulty: "basic", cardIds: [card!.id] },
        { code: "F0-02", title: "Cómo interpretar los biomarcadores y sus límites", description: "Interpretación.", competencyKey: "", difficulty: "basic", cardIds: [] },
      ],
      gaps: ["Falta fuente sobre X."],
      sequenceNotes: "Primero definiciones, después interpretación.",
    });
    const [row] = await getDb().select().from(curriculumProposals).where(eq(curriculumProposals.id, r.proposalId));
    expect(row!.status).toBe("draft");
    const objs = (row!.proposal as { objectives: { phaseCode: string; code: string; title: string; cardIds: string[] }[] }).objectives;
    const phase0 = objs.filter((o) => o.phaseCode === "fase-0");
    expect(phase0.map((o) => o.title)).toEqual(["Qué es HER2 positivo y qué es HER2DX", "Cómo interpretar los biomarcadores y sus límites"]);
    expect(phase0[0]!.cardIds).toEqual([card!.id]);
    // Other phases copied from the published version.
    const phases = await getDb().select().from(learningPhases).where(eq(learningPhases.programVersionId, publishedBefore!));
    const published = await getDb().select().from(learningObjectives);
    const otherPublished = published.filter((o) => phases.find((p) => p.id === o.phaseId && p.orderIndex !== 0));
    expect(objs.filter((o) => o.phaseCode !== "fase-0").map((o) => o.code).sort()).toEqual(otherPublished.map((o) => o.code).sort());
    expect(row!.gaps).toEqual(["Falta fuente sobre X."]);
    const [after] = await getDb().select().from(learningPrograms).where(eq(learningPrograms.id, programId));
    expect(after!.publishedVersionId).toBe(publishedBefore);
  });

  it("valida en el servidor: fichas de otro mercado, permisos y fase inexistente", async () => {
    const [foreign] = await getDb().insert(knowledgeCards).values({ organizationId: s.org.id, productId: s.product.id, marketId: s.co.id }).returning();
    const obj = { code: "F0-01", title: "T", description: "", competencyKey: "", difficulty: "basic" as const, cardIds: [foreign!.id] };
    await expect(proposePhaseRestructure(s.manager, { programId, phaseOrder: 0, objectives: [obj], gaps: [], sequenceNotes: "" })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(proposePhaseRestructure(s.rep, { programId, phaseOrder: 0, objectives: [], gaps: [], sequenceNotes: "" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(proposePhaseRestructure(s.manager, { programId, phaseOrder: 9, objectives: [], gaps: [], sequenceNotes: "" })).rejects.toMatchObject({ code: "VALIDATION" });
  });
});
