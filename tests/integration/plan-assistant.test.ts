import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import { curriculumProposals, knowledgeCardVersions, knowledgeCards, planQuestions, products } from "@/db/schema";
import type { AssistantStreamEvent, PlanArtifactView } from "@/modules/assistant/contracts";
import { confirmPlanChangeFromCard, openPlanFromTask, resolveAssistantTask, streamAssistantTurn } from "@/modules/assistant/service";
import type { PlanDraft } from "@/modules/plan/draft";
import { activeRestrictions } from "@/modules/plan/restrictions";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

/**
 * The manager works on the PLAN through the Asistente (scripted double of the model, same
 * structured output and validation as the real one): data changes go down to the cards, the other
 * cards with the same fact wait for confirmation, «what must never be promised» becomes a
 * restriction, and questions are asked in the conversation.
 */
let s: Scenario;
const prevEnv = process.env.ASSISTANT_SCRIPTED_MODEL;
beforeEach(async () => {
  process.env.ASSISTANT_SCRIPTED_MODEL = "1";
  await resetDatabase();
  s = await createScenario();
  await getDb().update(products).set({ authoringMode: "plan" }).where(eq(products.id, s.product.id));
});
afterEach(() => {
  process.env.ASSISTANT_SCRIPTED_MODEL = prevEnv;
});
afterAll(closeDb);

const scope = () => ({ productId: s.product.id, marketId: s.mx.id });

async function pendingCard(title: string, mainConcept: string) {
  const db = getDb();
  const [c] = await db.insert(knowledgeCards).values({ organizationId: s.org.id, ...scope() }).returning();
  const [v] = await db
    .insert(knowledgeCardVersions)
    .values({ cardId: c!.id, versionNumber: 1, status: "pending_review", origin: "ai_extraction", title, mainConcept, introExplanation: mainConcept, advancedExplanation: "Detalle.", difficulty: "basic", contentType: "sop", usageClassification: "pending_review" })
    .returning();
  await db.update(knowledgeCards).set({ currentVersionId: v!.id }).where(eq(knowledgeCards.id, c!.id));
  return c!.id;
}

async function seedPlan() {
  const a = await pendingCard("Plazo de reintegro", "El reintegro se acredita en 72 horas.");
  const b = await pendingCard("Reclamos", "Un reclamo aprobado se paga en 72 horas.");
  const plan: PlanDraft = {
    mode: "plan",
    revision: 1,
    phases: [
      { order: 0, title: "Conocé el producto", description: "" },
      { order: 1, title: "Operación", description: "" },
    ],
    objectives: [{ phaseCode: "fase-0", code: "0.1", title: "Reintegros", description: "", competencyKey: "", difficulty: "basic", prerequisiteCodes: [], cardIds: [a] }],
    complementaryCardIds: [b],
    sequenceNotes: "",
    gaps: [],
    basedOnVersionId: null,
    slideEdits: {},
    extraSlides: [],
  };
  const db = getDb();
  await db.insert(curriculumProposals).values({ organizationId: s.org.id, ...scope(), status: "draft", proposal: plan as unknown as Record<string, unknown>, createdById: s.manager.userId });
  await db.insert(planQuestions).values({ organizationId: s.org.id, ...scope(), kind: "restriction", question: "¿Hay algo que tus vendedores nunca deben prometerle a un cliente?" });
  return { a, b };
}

async function turn(conversationId: string, text: string) {
  const events: AssistantStreamEvent[] = [];
  await streamAssistantTurn(s.manager, conversationId, { clientMessageId: randomUUID(), text, attachments: [] }, { emit: (e) => events.push(e), scope: scope() });
  const done = events.find((e) => e.type === "done") as Extract<AssistantStreamEvent, { type: "done" }> | undefined;
  if (!done) throw new Error(JSON.stringify(events.filter((e) => e.type === "error")));
  return done;
}

const currentText = async (cardId: string) => {
  const db = getDb();
  const [c] = await db.select().from(knowledgeCards).where(eq(knowledgeCards.id, cardId));
  const [v] = await db.select().from(knowledgeCardVersions).where(eq(knowledgeCardVersions.id, c!.currentVersionId!));
  return v!.mainConcept;
};

describe("Asistente · plan de capacitación", () => {
  it("la tarea «plan» abre la tarjeta del plan y hace la pregunta pendiente en la conversación", async () => {
    await seedPlan();
    const task = await resolveAssistantTask(s.manager, { ...scope(), productName: "HER2DX", marketName: "México", marketCode: "MX" } as never, { tarea: "plan" });
    expect(task).toMatchObject({ kind: "plan", allowed: true, planMode: true, hasPlan: true });

    const conv = randomUUID();
    const r = await openPlanFromTask(s.manager, conv, scope(), { clientMessageId: randomUUID() });
    const card = r.artifacts[0] as PlanArtifactView;
    expect(card).toMatchObject({ kind: "plan", status: "draft" });
    expect(card.phases.map((p) => p.title)).toEqual(["Conocé el producto", "Operación"]);
    expect(card.complementary.count).toBe(1);
    expect(r.messages[1]!.content).toMatch(/nunca deben prometerle/);
  });

  it("«el reintegro es en 5 días hábiles, no en 72 horas»: corrige la ficha y pide confirmar las demás", async () => {
    const { a, b } = await seedPlan();
    const conv = randomUUID();
    await openPlanFromTask(s.manager, conv, scope(), { clientMessageId: randomUUID() });
    const done = await turn(conv, "El reintegro es en 5 días hábiles, no en 72 horas.");
    expect(await currentText(a)).toBe("El reintegro se acredita en 5 días hábiles.");
    expect(await currentText(b)).toBe("Un reclamo aprobado se paga en 72 horas.");
    expect(done.message.content).toMatch(/Esto también cambia/);
    const card = done.artifacts.find((x) => x.kind === "plan") as PlanArtifactView;
    expect(card.pendingChanges[0]!.cards.map((c) => c.cardId)).toEqual([b]);
    expect(card.canPublish).toBe(false); // a change waits for confirmation

    const after = (await confirmPlanChangeFromCard(s.manager, card.id, card.pendingChanges[0]!.id, [b])) as PlanArtifactView;
    expect(await currentText(b)).toBe("Un reclamo aprobado se paga en 5 días hábiles.");
    expect(after.pendingChanges).toEqual([]);
  });

  it("«nunca prometer…» se registra como restricción y cierra la pregunta; renombrar una fase", async () => {
    await seedPlan();
    const conv = randomUUID();
    await openPlanFromTask(s.manager, conv, scope(), { clientMessageId: randomUUID() });
    await turn(conv, "Nunca prometer reintegros en el día");
    expect((await activeRestrictions({ organizationId: s.org.id, ...scope() })).map((r) => r.text)).toEqual(["No prometer reintegros en el día"]);
    const [q] = await getDb().select().from(planQuestions);
    expect(q!.status).toBe("answered");

    const done = await turn(conv, "Cambiá el título de la fase 1 a «Gestión de reclamos»");
    const card = done.artifacts.find((x) => x.kind === "plan") as PlanArtifactView;
    expect(card.phases[1]!.title).toBe("Gestión de reclamos");
    expect(card.restrictions).toEqual(["No prometer reintegros en el día"]);
  });

  it("un producto por fichas no ofrece el plan", async () => {
    await getDb().update(products).set({ authoringMode: "cards" }).where(eq(products.id, s.product.id));
    const task = await resolveAssistantTask(s.manager, { ...scope(), productName: "HER2DX", marketName: "México", marketCode: "MX" } as never, { tarea: "plan" });
    expect(task).toMatchObject({ kind: "plan", planMode: false, hasPlan: false });
  });
});
