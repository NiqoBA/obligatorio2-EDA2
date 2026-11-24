import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import {
  cardConsolidationGroups,
  cardConsolidationProposals,
  importBatches,
  knowledgeCardVersions,
  knowledgeCards,
  knowledgeConflicts,
} from "@/db/schema";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import { enqueueFailedConsolidationGroups, runBatchConsolidation } from "@/modules/import/consolidate";
import { FakeChatProvider } from "../support/fake-ai";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

async function seedCards(
  s: Scenario,
  batchId: string,
  n: number,
  concept = "respuesta pCR con HER2DX",
) {
  const db = getDb();
  const ids: { cardId: string; versionId: string }[] = [];
  for (let i = 0; i < n; i++) {
    const [card] = await db
      .insert(knowledgeCards)
      .values({
        organizationId: s.org.id,
        productId: s.product.id,
        marketId: s.mx.id,
      })
      .returning();
    void batchId;
    const [version] = await db
      .insert(knowledgeCardVersions)
      .values({
        cardId: card!.id,
        versionNumber: 1,
        status: "pending_review",
        origin: "ai_extraction",
        title: `Ficha ${i} ${concept}`,
        mainConcept: concept,
        introExplanation: `Intro ${i}`,
        advancedExplanation: `Advanced ${i}`,
        keyPoints: [`kp-${i}-a`, `kp-${i}-b`],
        limitations: [`lim-${i}`],
        difficulty: "intermediate",
        usageClassification: "pending_review",
        contentType: "scientific_evidence",
      })
      .returning();
    await db
      .update(knowledgeCards)
      .set({ currentVersionId: version!.id })
      .where(eq(knowledgeCards.id, card!.id));
    ids.push({ cardId: card!.id, versionId: version!.id });
  }
  return ids;
}

describe("Sprint 3.5 hotfix · consolidación incremental", () => {
  let s: Scenario;

  beforeEach(async () => {
    await resetDatabase();
    s = await createScenario();
    setAiProvidersForTests({
      chat: new FakeChatProvider((userMessage) => {
        const parsed = JSON.parse(userMessage) as {
          cards: { cardId: string }[];
        };
        const ids = parsed.cards.map((c) => c.cardId);
        return {
          title: "Propuesta sintética",
          mainConcept: "concepto consolidado",
          sourceCardIds: ids.slice(0, Math.max(2, ids.length)),
          introExplanation: "intro",
          advancedExplanation: "advanced",
          keyPoints: ["a"],
          learningObjectives: ["o"],
          limitations: ["lim"],
          populationsStudied: ["HER2+"],
          resultsBySource: ids.slice(0, 2).map((cardId) => ({ cardId, summary: "ok" })),
          differences: [],
          warnings: [],
          contradictory: false,
        };
      }),
      embedding: null,
    });
  });

  afterAll(async () => {
    setAiProvidersForTests({ chat: undefined, embedding: undefined });
    await closeDb();
  });

  it("persiste propuestas por grupo y reanuda sin duplicar", async () => {
    const db = getDb();
    const [batch] = await db
      .insert(importBatches)
      .values({
        organizationId: s.org.id,
        productId: s.product.id,
        marketId: s.mx.id,
        title: "Lote consolidación",
        status: "ready_for_consolidation",
        createdById: s.manager.userId,
        aiBudgetUsd: 50,
      })
      .returning();

    await seedCards(s, batch!.id, 6);

    const result = await runBatchConsolidation({
      id: "00000000-0000-4000-8000-000000000001",
      organizationId: s.org.id,
      result: { batchId: batch!.id, mode: "incremental" },
    });

    expect(result.synthesized).toBeGreaterThan(0);
    const proposals = await db
      .select()
      .from(cardConsolidationProposals)
      .where(eq(cardConsolidationProposals.batchId, batch!.id));
    expect(proposals.length).toBeGreaterThan(0);
    expect(proposals.every((p) => p.status === "proposed")).toBe(true);

    const groupsBefore = await db
      .select()
      .from(cardConsolidationGroups)
      .where(eq(cardConsolidationGroups.batchId, batch!.id));
    const completed = groupsBefore.filter((g) => g.status === "completed").length;

    // Second run: idempotent — no duplicate proposals for completed groups
    const again = await runBatchConsolidation({
      id: "00000000-0000-4000-8000-000000000002",
      organizationId: s.org.id,
      result: { batchId: batch!.id, mode: "incremental" },
    });
    const proposalsAfter = await db
      .select()
      .from(cardConsolidationProposals)
      .where(eq(cardConsolidationProposals.batchId, batch!.id));
    expect(proposalsAfter.length).toBe(proposals.length);
    expect(again.synthesized).toBe(0);

    const [updatedBatch] = await db.select().from(importBatches).where(eq(importBatches.id, batch!.id));
    expect(updatedBatch!.status).toBe("pending_review");
    expect(completed).toBeGreaterThan(0);
  });

  it("re-planificar con otra clave temática no duplica consolidaciones de las mismas fichas", async () => {
    const db = getDb();
    const [batch] = await db
      .insert(importBatches)
      .values({
        organizationId: s.org.id,
        productId: s.product.id,
        marketId: s.mx.id,
        title: "Lote re-plan",
        status: "ready_for_consolidation",
        createdById: s.manager.userId,
        aiBudgetUsd: 50,
      })
      .returning();
    const cards = await seedCards(s, batch!.id, 4);
    await runBatchConsolidation({
      id: "00000000-0000-4000-8000-000000000011",
      organizationId: s.org.id,
      result: { batchId: batch!.id, mode: "incremental" },
    });
    const before = await db
      .select()
      .from(cardConsolidationProposals)
      .where(eq(cardConsolidationProposals.batchId, batch!.id));
    expect(before.length).toBeGreaterThan(0);

    // Cambia el concepto → cambia themeKey (causa raíz de los duplicados APT/ATEMPT y pCR).
    for (const c of cards) {
      await db
        .update(knowledgeCardVersions)
        .set({ mainConcept: "concepto reformulado totalmente distinto" })
        .where(eq(knowledgeCardVersions.id, c.versionId));
    }
    const again = await runBatchConsolidation({
      id: "00000000-0000-4000-8000-000000000012",
      organizationId: s.org.id,
      result: { batchId: batch!.id, mode: "incremental" },
    });
    expect(again.synthesized).toBe(0);
    const after = await db
      .select()
      .from(cardConsolidationProposals)
      .where(eq(cardConsolidationProposals.batchId, batch!.id));
    expect(after.length).toBe(before.length);
    const keys = after.map((p) => [...p.sourceCardIds].sort().join(","));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("conserva conflictos y los relaciona con grupos", async () => {
    const db = getDb();
    const [batch] = await db
      .insert(importBatches)
      .values({
        organizationId: s.org.id,
        productId: s.product.id,
        marketId: s.mx.id,
        title: "Lote conflictos",
        status: "ready_for_consolidation",
        createdById: s.manager.userId,
        aiBudgetUsd: 50,
      })
      .returning();
    const cards = await seedCards(s, batch!.id, 4);
    const [conflict] = await db
      .insert(knowledgeConflicts)
      .values({
        organizationId: s.org.id,
        batchId: batch!.id,
        productId: s.product.id,
        marketId: s.mx.id,
        kind: "different_figures",
        summary: "Cifras distintas",
        explanation: "test",
        claimA: "A",
        claimB: "B",
        sourceCardVersionIds: [cards[0]!.versionId, cards[1]!.versionId],
        status: "open",
      })
      .returning();

    await runBatchConsolidation({
      id: "00000000-0000-4000-8000-000000000003",
      organizationId: s.org.id,
      result: { batchId: batch!.id, mode: "incremental" },
    });

    const [c] = await db.select().from(knowledgeConflicts).where(eq(knowledgeConflicts.id, conflict!.id));
    expect(c!.status).toBe("open");
    expect((c!.relatedGroupIds as string[]).length).toBeGreaterThan(0);
  });

  it("respeta presupuesto y marca deferred_budget", async () => {
    const db = getDb();
    const [batch] = await db
      .insert(importBatches)
      .values({
        organizationId: s.org.id,
        productId: s.product.id,
        marketId: s.mx.id,
        title: "Lote budget",
        status: "ready_for_consolidation",
        createdById: s.manager.userId,
        aiBudgetUsd: 0.00001,
      })
      .returning();
    await seedCards(s, batch!.id, 4);
    const result = await runBatchConsolidation({
      id: "00000000-0000-4000-8000-000000000004",
      organizationId: s.org.id,
      result: { batchId: batch!.id, mode: "incremental" },
    });
    expect(Number(result.deferred)).toBeGreaterThan(0);
    const deferred = await db
      .select()
      .from(cardConsolidationGroups)
      .where(eq(cardConsolidationGroups.batchId, batch!.id));
    expect(deferred.some((g) => g.status === "deferred_budget")).toBe(true);
  });

  it("reintenta solo grupos fallidos", async () => {
    const db = getDb();
    const [batch] = await db
      .insert(importBatches)
      .values({
        organizationId: s.org.id,
        productId: s.product.id,
        marketId: s.mx.id,
        title: "Lote retry",
        status: "pending_review",
        createdById: s.manager.userId,
        aiBudgetUsd: 50,
      })
      .returning();
    await seedCards(s, batch!.id, 4);
    await runBatchConsolidation({
      id: "00000000-0000-4000-8000-000000000005",
      organizationId: s.org.id,
      result: { batchId: batch!.id, mode: "incremental" },
    });
    const [g] = await db
      .select()
      .from(cardConsolidationGroups)
      .where(eq(cardConsolidationGroups.batchId, batch!.id))
      .limit(1);
    await db
      .update(cardConsolidationGroups)
      .set({ status: "failed", lastError: "boom", proposalId: null })
      .where(eq(cardConsolidationGroups.id, g!.id));
    await db.delete(cardConsolidationProposals).where(eq(cardConsolidationProposals.batchId, batch!.id));

    const result = await runBatchConsolidation({
      id: "00000000-0000-4000-8000-000000000006",
      organizationId: s.org.id,
      result: { batchId: batch!.id, mode: "incremental", failedOnly: true },
    });
    expect(Number(result.synthesized) + Number(result.processed)).toBeGreaterThan(0);

    // Smoke: enqueue helper is available for the UI retry button.
    const queued = await enqueueFailedConsolidationGroups(s.manager, batch!.id);
    expect(queued.jobId).toBeTruthy();
  });
});
