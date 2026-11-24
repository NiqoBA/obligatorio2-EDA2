/**
 * Opt-in E2E with real OpenAI when OPENAI_API_KEY is present.
 * Uses synthetic scenario data only — does not validate HER2DX clinical claims.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import { seedPedagogy } from "@/db/seed-pedagogy";
import { seedRoleplay } from "@/db/seed-roleplay";
import { getEnv } from "@/lib/env";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import { finishRoleplaySession, sayInRoleplay, startRoleplaySession } from "@/modules/roleplay/session-service";
import { resetDatabase } from "../support/db";
import { createScenario } from "../support/fixtures";

const live = !!process.env.OPENAI_API_KEY && process.env.ROLEPLAY_E2E_LIVE === "1";

describe.runIf(live)("Sprint 3 E2E · LLM real + datos sintéticos", () => {
  let scenarioId: string;
  let rep: Awaited<ReturnType<typeof createScenario>>["rep"];
  let marketId: string;

  beforeAll(async () => {
    setAiProvidersForTests({}); // restore env providers
    // Clear overrides
    setAiProvidersForTests({ chat: undefined, embedding: undefined });
    await resetDatabase();
    const s = await createScenario();
    marketId = s.mx.id;
    rep = s.rep;
    await seedPedagogy(getDb(), {
      organizationId: s.org.id,
      productId: s.product.id,
      marketId: s.mx.id,
      actorId: s.admin.userId,
    });
    const rp = await seedRoleplay(getDb(), {
      organizationId: s.org.id,
      productId: s.product.id,
      marketId: s.mx.id,
      actorId: s.manager.userId,
    });
    scenarioId = rp.scenarioId;
    const env = getEnv();
    expect(env.OPENAI_API_KEY).toBeTruthy();
  }, 60_000);

  afterAll(async () => {
    await closeDb();
  });

  it(
    "visita sintética multi-turno + evaluación independiente",
    async () => {
      const t0 = Date.now();
      const session = await startRoleplaySession(rep, { scenarioId, marketId, isDemo: true });
      await sayInRoleplay(rep, session.id, {
        text: "Doctora, no tengo fichas aprobadas a mano; no inventaré eficacia ni precios. ¿Le interesa que le envíe el material oficial cuando esté disponible?",
      });
      await sayInRoleplay(rep, session.id, {
        text: "Entiendo su escepticismo. Tampoco corresponde forzar una solicitud hoy si aún no hay fuentes locales aprobadas.",
      });
      const done = await finishRoleplaySession(rep, session.id);
      const ms = Date.now() - t0;
      expect(done.status).toBe("completed");
      expect(done.evaluation).toBeTruthy();
      expect(done.evaluation!.visitSummary).toBeTruthy();
      expect(["pass", "fail", "incomplete"]).toContain(done.evaluation!.complianceGate);
      console.log(`[e2e-roleplay] latency_total_ms=${ms} overall=${done.evaluation!.overallScore} compliance=${done.evaluation!.complianceGate}`);
    },
    180_000,
  );
});

describe.runIf(!live)("Sprint 3 E2E · skipped sin ROLEPLAY_E2E_LIVE=1", () => {
  it("documenta cómo correr el flujo real", () => {
    expect(true).toBe(true);
  });
});
