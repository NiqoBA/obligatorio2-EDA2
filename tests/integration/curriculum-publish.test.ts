import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { seedPedagogy } from "@/db/seed-pedagogy";
import {
  curriculumProposals,
  knowledgeCardVersions,
  knowledgeCards,
  learningObjectives,
  learningPhases,
  learningPlans,
  learningProgramVersions,
  learningPrograms,
  objectiveCardLinks,
  objectivePrerequisites,
  objectiveProgress,
} from "@/db/schema";
import { createLearningPlan, getPlan } from "@/modules/learning/plan-service";
import { previewCurriculumPublication, publishCurriculumProposal } from "@/modules/learning/program-service";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

describe("Programa · publicar una propuesta de currículo", () => {
  let s: Scenario;

  beforeEach(async () => {
    await resetDatabase();
    s = await createScenario();
    await seedPedagogy(getDb(), { organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, actorId: s.admin.userId });
  });

  afterAll(async () => {
    await closeDb();
  });

  async function card(title: string, opts: { approved?: boolean; marketId?: string } = {}) {
    const db = getDb();
    const approved = opts.approved ?? true;
    const [c] = await db
      .insert(knowledgeCards)
      .values({ organizationId: s.org.id, productId: s.product.id, marketId: opts.marketId ?? s.mx.id })
      .returning();
    const [v] = await db
      .insert(knowledgeCardVersions)
      .values({
        cardId: c!.id,
        versionNumber: 1,
        status: approved ? "approved" : "pending_review",
        origin: "manual",
        title,
        mainConcept: title,
        introExplanation: title,
        advancedExplanation: "",
        difficulty: "basic",
        contentType: "scientific_evidence",
        usageClassification: approved ? "scientific_educational" : "pending_review",
        ...(approved ? { reviewerId: s.manager2.userId, reviewedAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000 * 300) } : {}),
      })
      .returning();
    await db
      .update(knowledgeCards)
      .set({ currentVersionId: v!.id, publishedVersionId: approved ? v!.id : null })
      .where(eq(knowledgeCards.id, c!.id));
    return { cardId: c!.id, versionId: v!.id };
  }

  async function setup() {
    const db = getDb();
    const [prog] = await db.select().from(learningPrograms).where(eq(learningPrograms.productId, s.product.id));
    const ok = await card("Aprobada");
    const ok2 = await card("Aprobada 2");
    const pending = await card("Pendiente", { approved: false });
    const otherMarket = await card("Colombia", { marketId: s.co.id });
    const objective = (phaseCode: string, code: string, cardIds: string[], prerequisiteCodes: string[] = []) => ({
      phaseCode,
      code,
      title: `Objetivo ${code}`,
      description: "desc",
      competencyKey: "biomarcadores",
      difficulty: "basic",
      prerequisiteCodes,
      cardIds,
      suggestedExercises: [],
    });
    const [p] = await db
      .insert(curriculumProposals)
      .values({
        organizationId: s.org.id,
        productId: s.product.id,
        marketId: s.mx.id,
        programId: prog!.id,
        status: "draft",
        proposal: {
          sequenceNotes: "n",
          gaps: [],
          objectives: [
            objective("fase-0", "F0-01", [ok.cardId]),
            objective("fase-1", "F1-01", [ok2.cardId, pending.cardId, otherMarket.cardId], ["F0-01"]),
            objective("fase-1", "F1-02", [pending.cardId]),
          ],
        },
        createdById: s.manager.userId,
      })
      .returning();
    return { prog: prog!, proposal: p!, ok, ok2, pending, otherMarket };
  }

  it("vista previa: versión siguiente, fichas vinculables y planes afectados", async () => {
    const { proposal } = await setup();
    await createLearningPlan(s.rep, { productId: s.product.id, marketId: s.mx.id, route: "from_scratch" });
    const p = await previewCurriculumPublication(s.manager, proposal.id);
    expect(p).toMatchObject({
      canPublish: true,
      objectives: 3,
      cardsInProposal: 4,
      linkableCards: 2,
      nextVersionNumber: 2,
      currentVersionNumber: 1,
      activePlansOnCurrentVersion: 1,
      publishedAs: null,
    });
  });

  it("exige confirmación y permiso de publicación", async () => {
    const { proposal } = await setup();
    await expect(publishCurriculumProposal(s.manager, proposal.id, { confirm: false })).rejects.toThrow(/Confirmá/);
    await expect(publishCurriculumProposal(s.rep, proposal.id, { confirm: true })).rejects.toThrow();
  });

  it("publica como nueva versión, archiva la anterior y conserva planes y progreso", async () => {
    const { prog, proposal, ok, ok2 } = await setup();
    const db = getDb();
    const oldPlan = await createLearningPlan(s.rep, { productId: s.product.id, marketId: s.mx.id, route: "from_scratch" });
    const [oldPlanRow] = await db.select().from(learningPlans).where(eq(learningPlans.id, oldPlan.id));
    const oldProgress = await db.select().from(objectiveProgress).where(eq(objectiveProgress.planId, oldPlan.id));
    const cardsBefore = JSON.stringify(await db.select().from(knowledgeCardVersions));

    const r = await publishCurriculumProposal(s.manager, proposal.id, { confirm: true, changelog: "Programa HER2DX v2" });
    expect(r).toMatchObject({ versionNumber: 2, objectives: 3, links: 2, prerequisites: 1, skippedObjectives: 0 });

    const versions = await db.select().from(learningProgramVersions).where(eq(learningProgramVersions.programId, prog.id));
    const byNumber = new Map(versions.map((v) => [v.versionNumber, v]));
    expect(byNumber.get(1)!.status).toBe("archived");
    expect(byNumber.get(2)!.status).toBe("published");
    expect(byNumber.get(2)!.changelog).toMatch(/Programa HER2DX v2/);
    const [progAfter] = await db.select().from(learningPrograms).where(eq(learningPrograms.id, prog.id));
    expect(progAfter!.publishedVersionId).toBe(byNumber.get(2)!.id);

    // Version 1 keeps its phases and objectives (history).
    const v1Phases = await db.select().from(learningPhases).where(eq(learningPhases.programVersionId, byNumber.get(1)!.id));
    expect(v1Phases.length).toBeGreaterThan(0);
    const v2Phases = await db.select().from(learningPhases).where(eq(learningPhases.programVersionId, byNumber.get(2)!.id));
    const v2Objectives = await db
      .select()
      .from(learningObjectives)
      .where(inArray(learningObjectives.phaseId, v2Phases.map((p) => p.id)));
    expect(v2Objectives.map((o) => o.code).sort()).toEqual(["F0-01", "F1-01", "F1-02"]);
    const f102 = v2Objectives.find((o) => o.code === "F1-02")!;
    expect(f102.contentBacked).toBe(false); // only a pending card → not backed
    const links = await db
      .select()
      .from(objectiveCardLinks)
      .where(inArray(objectiveCardLinks.objectiveId, v2Objectives.map((o) => o.id)));
    expect(links.map((l) => l.cardId).sort()).toEqual([ok.cardId, ok2.cardId].sort());
    const prereq = await db.select().from(objectivePrerequisites);
    expect(prereq).toHaveLength(1);

    // Existing plan and progress untouched; it is told a newer version exists.
    const [planAfter] = await db.select().from(learningPlans).where(eq(learningPlans.id, oldPlan.id));
    expect(planAfter!.programVersionId).toBe(oldPlanRow!.programVersionId);
    expect(planAfter!.status).toBe("active");
    expect(await db.select().from(objectiveProgress).where(eq(objectiveProgress.planId, oldPlan.id))).toEqual(oldProgress);
    expect((await getPlan(s.rep, oldPlan.id)).newerProgramVersionAvailable).toBe(true);

    // A new plan uses the new version.
    const newPlan = await createLearningPlan(s.rep, { productId: s.product.id, marketId: s.mx.id, route: "from_scratch" });
    const [newPlanRow] = await db.select().from(learningPlans).where(eq(learningPlans.id, newPlan.id));
    expect(newPlanRow!.programVersionId).toBe(byNumber.get(2)!.id);
    expect(newPlan.newerProgramVersionAvailable).toBe(false);
    // Read-only phase projection used by «Mi ruta de aprendizaje».
    expect(newPlan.phases.map((p) => p.orderIndex)).toEqual([...newPlan.phases.map((p) => p.orderIndex)].sort((a, b) => a - b));
    expect(newPlan.phases.length).toBeGreaterThanOrEqual(2);
    expect(newPlan.objectives.every((o) => o.phaseOrder != null && o.phaseTitle)).toBe(true);

    // Cards untouched; proposal marked as published (accepted), content unchanged.
    expect(JSON.stringify(await db.select().from(knowledgeCardVersions))).toBe(cardsBefore);
    const [propAfter] = await db.select().from(curriculumProposals).where(eq(curriculumProposals.id, proposal.id));
    expect(propAfter!.status).toBe("accepted");
    expect(propAfter!.proposal).toEqual(proposal.proposal);
    const preview = await previewCurriculumPublication(s.manager, proposal.id);
    expect(preview.publishedAs?.versionNumber).toBe(2);
    expect(preview.canPublish).toBe(false);
  });

  it("no se puede publicar dos veces la misma propuesta", async () => {
    const { proposal } = await setup();
    await publishCurriculumProposal(s.manager, proposal.id, { confirm: true });
    await expect(publishCurriculumProposal(s.manager, proposal.id, { confirm: true })).rejects.toThrow(/ya fue publicada/);
    const versions = await getDb()
      .select()
      .from(learningProgramVersions)
      .where(and(eq(learningProgramVersions.status, "published")));
    expect(versions).toHaveLength(1);
  });
});
