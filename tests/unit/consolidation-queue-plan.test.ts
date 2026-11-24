import { describe, expect, it } from "vitest";
import {
  type QueueConsolidatedInput,
  type QueueOriginalInput,
  type QueueProposalInput,
  describeConsolidationEffect,
  planConsolidationQueue,
  sourceSetKey,
} from "@/modules/import/consolidation-queue-plan";

const t0 = new Date("2026-11-05T00:00:00Z");
const later = new Date("2026-11-06T00:00:00Z");

function original(id: string, over: Partial<QueueOriginalInput> = {}): QueueOriginalInput {
  return {
    cardId: id,
    title: `Original ${id}`,
    currentVersionId: `v-${id}`,
    status: "pending_review",
    publishedVersionId: null,
    archivedAt: null,
    supersededByCardId: null,
    hasOpenConflict: false,
    manuallyRestored: false,
    ...over,
  };
}
function consolidated(id: string, over: Partial<QueueConsolidatedInput> = {}): QueueConsolidatedInput {
  return {
    cardId: id,
    title: `Consolidada ${id}`,
    status: "pending_review",
    publishedVersionId: null,
    archivedAt: null,
    supersededByCardId: null,
    manuallyRestored: false,
    ...over,
  };
}
function proposal(id: string, cards: string[], over: Partial<QueueProposalInput> = {}): QueueProposalInput {
  return {
    id,
    status: "accepted",
    sourceCardIds: cards,
    sourceVersionIds: cards.map((c) => `v-${c}`),
    resultingCardId: `C-${id}`,
    createdAt: t0,
    ...over,
  };
}
const decision = (plan: ReturnType<typeof planConsolidationQueue>, id: string) =>
  plan.originals.find((o) => o.cardId === id)?.decision;

describe("planConsolidationQueue", () => {
  it("consolidación parcial: retira solo las cubiertas y deja independientes", () => {
    const plan = planConsolidationQueue({
      originals: ["a", "b", "c", "d"].map((x) => original(x)),
      proposals: [proposal("p1", ["a", "b"])],
      consolidated: [consolidated("C-p1")],
    });
    expect(decision(plan, "a")).toBe("retire");
    expect(decision(plan, "b")).toBe("retire");
    expect(decision(plan, "c")).toBe("independent");
    expect(plan.originals.find((o) => o.cardId === "a")!.targetCardId).toBe("C-p1");
    expect(plan.summary).toMatchObject({
      originalsTotal: 4,
      consolidatedCards: 1,
      consolidatedPending: 1,
      originalsIncorporated: 2,
      independentPending: 2,
      queueBefore: 5,
      queueAfter: 3,
    });
  });

  it("consolidación total: la cola queda solo con las consolidadas", () => {
    const plan = planConsolidationQueue({
      originals: ["a", "b", "c", "d"].map((x) => original(x)),
      proposals: [proposal("p1", ["a", "b"]), proposal("p2", ["c", "d"])],
      consolidated: [consolidated("C-p1"), consolidated("C-p2")],
    });
    expect(plan.summary.originalsIncorporated).toBe(4);
    expect(plan.summary.independentPending).toBe(0);
    expect(plan.summary.queueAfter).toBe(2);
  });

  it("no retira fichas con conflictos abiertos", () => {
    const plan = planConsolidationQueue({
      originals: [original("a", { hasOpenConflict: true }), original("b")],
      proposals: [proposal("p1", ["a", "b"])],
      consolidated: [consolidated("C-p1")],
    });
    expect(decision(plan, "a")).toBe("keep_conflict");
    expect(decision(plan, "b")).toBe("retire");
    expect(plan.summary.keptByConflict).toBe(1);
  });

  it("no toca fichas aprobadas, publicadas, rechazadas o archivadas", () => {
    const plan = planConsolidationQueue({
      originals: [
        original("a", { status: "approved", publishedVersionId: "v-a" }),
        original("b", { status: "rejected" }),
        original("c", { archivedAt: t0 }),
        original("d"),
      ],
      proposals: [proposal("p1", ["a", "b", "c", "d"])],
      consolidated: [consolidated("C-p1")],
    });
    expect(["a", "b", "c"].map((x) => decision(plan, x))).toEqual(["keep_reviewed", "keep_reviewed", "keep_reviewed"]);
    expect(decision(plan, "d")).toBe("retire");
    expect(plan.summary.reviewedUntouched).toBe(3);
  });

  it("mantiene en cola si la ficha aún está en una propuesta abierta", () => {
    const plan = planConsolidationQueue({
      originals: [original("a"), original("b")],
      proposals: [proposal("p1", ["a", "b"]), proposal("p2", ["a"], { status: "proposed", resultingCardId: null })],
      consolidated: [consolidated("C-p1")],
    });
    expect(decision(plan, "a")).toBe("keep_open_proposal");
    expect(decision(plan, "b")).toBe("retire");
  });

  it("una propuesta abierta idéntica a una aceptada no bloquea el retiro", () => {
    const plan = planConsolidationQueue({
      originals: [original("a"), original("b")],
      proposals: [proposal("p1", ["a", "b"]), proposal("p2", ["b", "a"], { status: "proposed", resultingCardId: null })],
      consolidated: [consolidated("C-p1")],
    });
    expect(decision(plan, "a")).toBe("retire");
  });

  it("mantiene en cola si la original fue editada después de consolidar (versión distinta)", () => {
    const plan = planConsolidationQueue({
      originals: [original("a", { currentVersionId: "v-a-2" }), original("b")],
      proposals: [proposal("p1", ["a", "b"])],
      consolidated: [consolidated("C-p1")],
    });
    expect(decision(plan, "a")).toBe("keep_changed_after_consolidation");
  });

  it("si la consolidada fue rechazada, las originales siguen pendientes", () => {
    const plan = planConsolidationQueue({
      originals: [original("a"), original("b")],
      proposals: [proposal("p1", ["a", "b"])],
      consolidated: [consolidated("C-p1", { status: "rejected" })],
    });
    expect(decision(plan, "a")).toBe("keep_consolidated_inactive");
    expect(plan.summary.consolidatedCards).toBe(0);
    expect(plan.summary.independentPending).toBe(2);
  });

  it("respeta una devolución manual a la cola", () => {
    const plan = planConsolidationQueue({
      originals: [original("a", { manuallyRestored: true }), original("b")],
      proposals: [proposal("p1", ["a", "b"])],
      consolidated: [consolidated("C-p1")],
    });
    expect(decision(plan, "a")).toBe("keep_manually_restored");
    expect(decision(plan, "b")).toBe("retire");
  });

  it("detecta consolidaciones duplicadas y conserva la más antigua como canónica", () => {
    const plan = planConsolidationQueue({
      originals: [original("a"), original("b")],
      proposals: [proposal("p1", ["a", "b"]), proposal("p2", ["b", "a"], { createdAt: later })],
      consolidated: [consolidated("C-p1"), consolidated("C-p2")],
    });
    expect(plan.duplicates).toEqual([
      expect.objectContaining({ cardId: "C-p2", canonicalCardId: "C-p1", decision: "retire" }),
    ]);
    expect(plan.originals.every((o) => o.targetCardId === "C-p1")).toBe(true);
    expect(plan.summary.consolidatedCards).toBe(1);
    expect(plan.summary.consolidatedPending).toBe(1);
    expect(plan.summary.queueAfter).toBe(1);
  });

  it("entre duplicadas prefiere la ya aprobada y nunca retira una aprobada", () => {
    const plan = planConsolidationQueue({
      originals: [original("a"), original("b")],
      proposals: [proposal("p1", ["a", "b"]), proposal("p2", ["a", "b"], { createdAt: later })],
      consolidated: [consolidated("C-p1"), consolidated("C-p2", { status: "approved", publishedVersionId: "x" })],
    });
    expect(plan.duplicates[0]).toMatchObject({ cardId: "C-p1", canonicalCardId: "C-p2", decision: "retire" });
  });

  it("ejecución repetida: lo ya retirado no se vuelve a planificar", () => {
    const plan = planConsolidationQueue({
      originals: [original("a", { supersededByCardId: "C-p1" }), original("b", { supersededByCardId: "C-p1" })],
      proposals: [proposal("p1", ["a", "b"])],
      consolidated: [consolidated("C-p1")],
    });
    expect(plan.summary.originalsToRetire).toBe(0);
    expect(plan.summary.originalsIncorporated).toBe(2);
    expect(plan.summary.queueBefore).toBe(plan.summary.queueAfter);
  });

  it("sourceSetKey ignora orden y repetidos", () => {
    expect(sourceSetKey(["b", "a", "a"])).toBe(sourceSetKey(["a", "b"]));
  });

  it("describe el efecto con cantidades reales", () => {
    const plan = planConsolidationQueue({
      originals: ["a", "b", "c"].map((x) => original(x)),
      proposals: [proposal("p1", ["a", "b"])],
      consolidated: [consolidated("C-p1")],
    });
    expect(describeConsolidationEffect(plan.summary)).toBe(
      "1 fichas consolidadas creadas. 2 fichas originales incorporadas. 1 fichas originales pendientes de revisión individual.",
    );
  });
});
