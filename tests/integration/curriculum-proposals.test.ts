import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { curriculumProposals, knowledgeCardVersions, knowledgeCards } from "@/db/schema";
import { getCurriculumProposalDetail, listCurriculumProposals } from "@/modules/learning/curriculum-service";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

describe("Programa · borradores de propuesta de currículo", () => {
  let s: Scenario;

  beforeEach(async () => {
    await resetDatabase();
    s = await createScenario();
  });

  afterAll(async () => {
    await closeDb();
  });

  async function cardWithTitle(title: string) {
    const db = getDb();
    const [c] = await db
      .insert(knowledgeCards)
      .values({ organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id })
      .returning();
    const [v] = await db
      .insert(knowledgeCardVersions)
      .values({
        cardId: c!.id,
        versionNumber: 1,
        status: "pending_review",
        origin: "manual",
        title,
        mainConcept: "c",
        introExplanation: "i",
        advancedExplanation: "a",
        difficulty: "basic",
      })
      .returning();
    await db.update(knowledgeCards).set({ currentVersionId: v!.id }).where(eq(knowledgeCards.id, c!.id));
    return c!.id;
  }

  async function draft(createdAt: Date, objectives: unknown[], gaps: string[] = []) {
    const [row] = await getDb()
      .insert(curriculumProposals)
      .values({
        organizationId: s.org.id,
        productId: s.product.id,
        marketId: s.mx.id,
        status: "draft",
        proposal: { objectives, gaps, sequenceNotes: "Notas" },
        createdById: s.manager.userId,
        createdAt,
      })
      .returning();
    return row!;
  }

  it("lista los borradores del más reciente al más antiguo", async () => {
    const old = await draft(new Date("2026-11-04T00:00:00Z"), []);
    const recent = await draft(new Date("2026-11-10T00:00:00Z"), []);
    const list = await listCurriculumProposals(s.manager, { productId: s.product.id, marketId: s.mx.id });
    expect(list.map((p) => p.id)).toEqual([recent.id, old.id]);
  });

  it("detalle de solo lectura: objetivos por fase, fichas vinculadas y vacíos", async () => {
    const cardA = await cardWithTitle("Ficha A");
    const p = await draft(
      new Date(),
      [
        { phaseCode: "fase-2", code: "F2.1", title: "Obj 2", description: "d", competencyKey: "k", difficulty: "basic", prerequisiteCodes: [], cardIds: [], suggestedExercises: [] },
        { phaseCode: "fase-1", code: "F1.1", title: "Obj 1", description: "d", competencyKey: "k", difficulty: "intermediate", prerequisiteCodes: [], cardIds: [cardA], suggestedExercises: ["Ej"] },
      ],
      ["Falta contenido X"],
    );
    const before = JSON.stringify((await getDb().select().from(curriculumProposals).where(eq(curriculumProposals.id, p.id)))[0]);
    const d = await getCurriculumProposalDetail(s.manager, p.id);
    expect(d.phases.map((ph) => ph.code)).toEqual(["fase-1", "fase-2"]);
    expect(d.phases[0]!.objectives[0]!.cards).toEqual([expect.objectContaining({ cardId: cardA, title: "Ficha A" })]);
    expect(d.objectiveCount).toBe(2);
    expect(d.cardCount).toBe(1);
    expect(d.unbackedCount).toBe(1);
    expect(d.gaps).toEqual(["Falta contenido X"]);
    expect(d.authorName).toBe("manager");
    const after = JSON.stringify((await getDb().select().from(curriculumProposals).where(eq(curriculumProposals.id, p.id)))[0]);
    expect(after).toBe(before);
  });

  it("respeta permisos y mercado", async () => {
    const p = await draft(new Date(), []);
    await expect(getCurriculumProposalDetail(s.rep, p.id)).rejects.toThrow();
    await expect(getCurriculumProposalDetail(s.managerCo, p.id)).rejects.toThrow();
  });
});
