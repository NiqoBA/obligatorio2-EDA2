import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { seedPedagogy } from "@/db/seed-pedagogy";
import { competencyMastery, learningSessions } from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import {
  answerDiagnosticItem,
  finishDiagnostic,
  getAttemptDetail,
  startOrResumeDiagnostic,
} from "@/modules/assessment/diagnostic-service";
import { coachActionSchema } from "@/modules/learning/coach-actions";
import { endCoachSession, replyInSession, startCoachSession } from "@/modules/learning/coach-service";
import { createLearningPlan } from "@/modules/learning/plan-service";
import { FakeChatProvider, FakeEmbeddingProvider } from "../support/fake-ai";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

describe("Sprint 2 · diagnóstico y coach", () => {
  let s: Scenario;

  beforeEach(async () => {
    await resetDatabase();
    s = await createScenario();
    await seedPedagogy(getDb(), {
      organizationId: s.org.id,
      productId: s.product.id,
      marketId: s.mx.id,
      actorId: s.admin.userId,
    });
    setAiProvidersForTests({
      chat: new FakeChatProvider((user) => {
        // Session summary prompt embeds { messages, objective }
        if (user.includes('"messages"') && !user.includes("DATOS")) {
          return { concepts: ["HER2"], difficulties: [], nextObjective: null };
        }
        return {
          message: "Retomemos el objetivo. ¿Qué es HER2?",
          actions: [
            {
              type: "PROVIDE_FEEDBACK",
              tone: "partial",
              text: "Bien, sigamos.",
              proposedEvidenceResult: "partial",
            },
            { type: "ASK_QUESTION", question: "¿Qué es HER2?", expectedFocus: null, suggestions: [] },
          ],
          usedCardIds: [],
          returnToObjective: true,
        };
      }),
      embedding: new FakeEmbeddingProvider(),
    });
  });

  afterAll(async () => {
    await closeDb();
  });

  it("diagnóstico completo, reanudación, omitidos y puntuación por competencia", async () => {
    const a1 = await startOrResumeDiagnostic(s.rep, {
      productId: s.product.id,
      marketId: s.mx.id,
    });
    const a2 = await startOrResumeDiagnostic(s.rep, {
      productId: s.product.id,
      marketId: s.mx.id,
    });
    expect(a2.attemptId).toBe(a1.attemptId);

    const first = a1.questions[0]!;
    await answerDiagnosticItem(s.rep, a1.attemptId, {
      itemId: first.id,
      selectedOptionIds: [first.options[1]!.id],
    });
    const second = a1.questions[1]!;
    await answerDiagnosticItem(s.rep, a1.attemptId, {
      itemId: second.id,
      selectedOptionIds: [],
      skip: true,
    });
    for (const q of a1.questions.slice(2)) {
      await answerDiagnosticItem(s.rep, a1.attemptId, {
        itemId: q.id,
        selectedOptionIds: q.options[0] ? [q.options[0].id] : [],
      });
    }
    const done = await finishDiagnostic(s.rep, a1.attemptId);
    expect(done.status).toBe("completed");
    expect(done.results).toBeTruthy();
    expect(done.results!.byCompetency.some((c) => c.itemsUnanswered > 0)).toBe(true);
    for (const c of done.results!.byCompetency) {
      if (c.itemsAsked === c.itemsUnanswered) expect(c.score).toBeNull();
    }
  });

  it("ruta personalizada y desde cero; desde cero no borra diagnóstico", async () => {
    const attempt = await startOrResumeDiagnostic(s.rep, {
      productId: s.product.id,
      marketId: s.mx.id,
    });
    for (const q of attempt.questions) {
      await answerDiagnosticItem(s.rep, attempt.attemptId, {
        itemId: q.id,
        selectedOptionIds: [q.options.find((o) => o.id === "b")?.id ?? q.options[0]!.id],
      });
    }
    await finishDiagnostic(s.rep, attempt.attemptId);

    const personalized = await createLearningPlan(s.rep, {
      productId: s.product.id,
      marketId: s.mx.id,
      route: "personalized",
      diagnosticAttemptId: attempt.attemptId,
    });
    expect(personalized.route).toBe("personalized");
    expect(personalized.objectives.length).toBeGreaterThan(0);

    await createLearningPlan(s.rep, {
      productId: s.product.id,
      marketId: s.mx.id,
      route: "from_scratch",
      diagnosticAttemptId: attempt.attemptId,
    });
    const after = await getAttemptDetail(s.rep, attempt.attemptId);
    expect(after.status).toBe("completed");
    expect(after.results).toBeTruthy();
  });

  it("sesión coach reanudable; PII bloqueado; demo no escribe mastery oficial de evidencia demo", async () => {
    const attempt = await startOrResumeDiagnostic(s.rep, {
      productId: s.product.id,
      marketId: s.mx.id,
    });
    for (const q of attempt.questions) {
      await answerDiagnosticItem(s.rep, attempt.attemptId, {
        itemId: q.id,
        selectedOptionIds: [q.options[0]!.id],
      });
    }
    await finishDiagnostic(s.rep, attempt.attemptId);
    const plan = await createLearningPlan(s.rep, {
      productId: s.product.id,
      marketId: s.mx.id,
      route: "from_scratch",
    });
    const session = await startCoachSession(s.rep, { planId: plan.id });
    const again = await startCoachSession(s.rep, { planId: plan.id });
    expect(again.id).toBe(session.id);

    await expect(replyInSession(s.rep, session.id, { text: "paciente Ana Gómez Ruiz" })).rejects.toBeInstanceOf(
      DomainError,
    );

    const turn = await replyInSession(s.rep, session.id, { text: "HER2 es un receptor" });
    expect(turn.messages.some((m) => m.role === "coach")).toBe(true);
    const lastCoach = turn.messages.filter((m) => m.role === "coach").at(-1)!;
    if (lastCoach.action) expect(() => coachActionSchema.parse(lastCoach.action)).not.toThrow();

    await endCoachSession(s.rep, session.id);
    const ended = await getDb().select().from(learningSessions).where(eq(learningSessions.id, session.id));
    expect(ended[0]!.status).toBe("completed");
    expect(ended[0]!.summary).toBeTruthy();

    const demoPlan = await createLearningPlan(s.rep, {
      productId: s.product.id,
      marketId: s.mx.id,
      route: "from_scratch",
      isDemo: true,
    });
    expect(demoPlan.isDemo).toBe(true);
    const demoSession = await startCoachSession(s.rep, { planId: demoPlan.id, isDemo: true });
    await replyInSession(s.rep, demoSession.id, { text: "Explicame HER2" });
    const demoMastery = await getDb()
      .select()
      .from(competencyMastery)
      .where(and(eq(competencyMastery.userId, s.rep.userId), eq(competencyMastery.isDemo, true)));
    expect(demoMastery.length).toBe(0);
  });
});
