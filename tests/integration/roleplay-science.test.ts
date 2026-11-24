import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { closeDb, getDb } from "@/db/client";
import { seedPedagogy } from "@/db/seed-pedagogy";
import { seedRoleplay } from "@/db/seed-roleplay";
import {
  auditLogs,
  cardEmbeddings,
  commercialClaims,
  knowledgeCardVersions,
  knowledgeCards,
  knowledgeConflicts,
  markets,
  organizations,
  products,
  roleplayEvaluations,
  roleplayMessages,
  roleplayScenarioVersions,
  roleplaySessions,
} from "@/db/schema";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import { presentRoleplayReport } from "@/modules/roleplay/report-presenter";
import {
  finishRoleplaySession,
  getSessionDetail,
  sayInRoleplay,
  startRoleplaySession,
} from "@/modules/roleplay/session-service";
import { FakeChatProvider, FakeEmbeddingProvider } from "../support/fake-ai";
import { resetDatabase } from "../support/db";
import { createScenario as createFixture, type Scenario } from "../support/fixtures";

/**
 * Roleplay v2: physician knowledge profile + library consistency reference, and scientific
 * verification of the representative's statements against approved fragments (separate from
 * commercial claims). No real model calls: chat and embeddings are deterministic test doubles.
 */

const embedder = new FakeEmbeddingProvider();

type EvalPlan = (prompt: {
  evidenciaCientificaAprobada: { ref: string; ficha: string; contenido: string }[];
  afirmacionesAVerificar: { turnIndex: number; texto: string; promocional: boolean }[];
  claimsComercialesAutorizados: { claimCode: string; exactText: string }[];
}) => {
  claimChecks?: unknown[];
  promotionalChecks?: unknown[];
  scienceScore?: number | null;
  scienceStatus?: string;
  outcome?: string;
};

let evalPlan: EvalPlan = () => ({});
let learned: string | null = null;
let objectionPlan: (user: string) => unknown[] = () => [];

function dims(scienceScore: number | null, scienceStatus: string) {
  const keys = ["science_product", "patient_selection", "evidence_limitations", "discovery_value", "objections_trust", "operations_followup"];
  return keys.map((key) => {
    const science = key === "science_product" || key === "evidence_limitations";
    const score = science ? scienceScore : 3;
    return {
      key,
      score,
      result: score == null ? "incomplete" : score >= 3 ? "demonstrated" : score > 0 ? "partial" : "incorrect",
      criterionStatus: science ? scienceStatus : "demonstrated",
      opportunityPresent: true,
      sourceAvailable: true,
      whatMet: `Observado en ${key}.`,
      whatMissing: `Falta en ${key}.`,
      evidence: [],
    };
  });
}

function respond(user: string) {
  if (user.includes('"rubric"')) {
    const prompt = JSON.parse(user);
    const plan = evalPlan(prompt);
    return {
      visitSummary: "Visita de prueba.",
      observableOutcome: "Seguimiento acordado",
      commercialOutcomeCode: plan.outcome ?? "follow_up_agreed",
      dimensions: dims(plan.scienceScore === undefined ? 3 : plan.scienceScore, plan.scienceStatus ?? "demonstrated"),
      strengths: [],
      weaknesses: [],
      improvements: [],
      objectionsHandled: [],
      objectionsPending: [],
      criticalErrors: [],
      complianceGate: "pass",
      readinessProvisional: "needs_practice",
      coachRecommendations: [],
      // Tests describe single-verdict checks; the evaluator schema expects propositions.
      claimChecks: ((plan.claimChecks ?? []) as Record<string, unknown>[]).map((c) =>
        "propositions" in c
          ? c
          : {
              turnIndex: c.turnIndex,
              statement: c.statement,
              dimensionKey: c.dimensionKey,
              reason: c.reason,
              propositions: [{ text: c.statement, verdict: c.verdict, evidenceRefs: c.evidenceRefs, reason: c.reason }],
            },
      ),
      promotionalChecks: plan.promotionalChecks ?? [],
    };
  }
  return {
    message: "¿En qué se basa? Me gustaría ver la fuente.",
    stateDelta: {
      interestDelta: 0,
      trustDelta: 0,
      comprehensionDelta: 0.05,
      nextStepDelta: 0,
      resolveObjection: null,
      activateObjection: null,
      discoverInfo: null,
      resolveBarrier: null,
      attitude: null,
      note: null,
    },
    usedCardIds: [],
    learnedFromRepresentative: learned,
    objectionUpdates: objectionPlan(user),
    internalTag: null,
  };
}

const RISK = "HER2DX combina la expresión de 27 genes con variables clínicas para estimar el riesgo de recaída.";

describe("Roleplay v2 · médica con perfil de conocimiento y evaluación científica con evidencia", () => {
  let s: Scenario;
  let scenarioId: string;
  let chat: FakeChatProvider;

  beforeEach(async () => {
    await resetDatabase();
    s = await createFixture();
    await seedPedagogy(getDb(), { organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, actorId: s.admin.userId });
    ({ scenarioId } = await seedRoleplay(getDb(), {
      organizationId: s.org.id,
      productId: s.product.id,
      marketId: s.mx.id,
      actorId: s.manager.userId,
    }));
    evalPlan = () => ({});
    learned = null;
    objectionPlan = () => [];
    chat = new FakeChatProvider(respond);
    setAiProvidersForTests({ chat, embedding: embedder });
  });

  afterAll(async () => {
    setAiProvidersForTests({ chat: undefined, embedding: undefined });
    await closeDb();
  });

  async function card(
    title: string,
    text: string,
    o: { orgId?: string; productId?: string; marketId?: string; status?: "approved" | "pending_review" } = {},
  ) {
    const db = getDb();
    const status = o.status ?? "approved";
    const [c] = await db
      .insert(knowledgeCards)
      .values({ organizationId: o.orgId ?? s.org.id, productId: o.productId ?? s.product.id, marketId: o.marketId ?? s.mx.id })
      .returning();
    const [v] = await db
      .insert(knowledgeCardVersions)
      .values({
        cardId: c!.id,
        versionNumber: 1,
        status,
        origin: "manual",
        title,
        mainConcept: text,
        introExplanation: text,
        advancedExplanation: "",
        keyPoints: [],
        limitations: ["No predice la respuesta individual con certeza."],
        difficulty: "basic",
        contentType: "scientific_evidence",
        usageClassification: status === "approved" ? "scientific_educational" : "pending_review",
        ...(status === "approved"
          ? { reviewerId: s.manager2.userId, reviewedAt: new Date(), expiresAt: new Date(Date.now() + 365 * 86_400_000) }
          : {}),
      })
      .returning();
    await db
      .update(knowledgeCards)
      .set({ currentVersionId: v!.id, publishedVersionId: status === "approved" ? v!.id : null })
      .where(eq(knowledgeCards.id, c!.id));
    const { vectors } = await embedder.embed([text]);
    await db.insert(cardEmbeddings).values({
      cardVersionId: v!.id,
      segmentIndex: 0,
      content: text,
      contentSha256: "x".repeat(64),
      provider: "test",
      model: embedder.model,
      embedding: vectors[0]!,
    });
    return { cardId: c!.id, versionId: v!.id };
  }

  async function visit(lines: string[]) {
    const session = await startRoleplaySession(s.rep, { scenarioId, marketId: s.mx.id });
    for (const text of lines) await sayInRoleplay(s.rep, session.id, { text });
    return session.id;
  }

  const evaluatorPrompt = () => JSON.parse(chat.calls.find((c) => c.user.includes('"rubric"'))!.user);
  const physicianPrompts = () => chat.calls.filter((c) => c.user.startsWith("DATOS"));

  it("1/4/11/12 · sin fichas vinculadas recupera evidencia de la biblioteca; afirmación respaldada; trazabilidad y auditoría", async () => {
    const [ver] = await getDb().select().from(roleplayScenarioVersions);
    expect(ver!.approvedCardIds).toEqual([]); // escenario sin fichas vinculadas
    const good = await card("Riesgo de recaída HER2DX", RISK);
    await card("Proceso logístico", "El envío de la muestra se coordina con el laboratorio en 48 horas.");

    evalPlan = (p) => {
      const ref = p.evidenciaCientificaAprobada.find((f) => f.ficha === "Riesgo de recaída HER2DX")!.ref;
      const st = p.afirmacionesAVerificar.find((a) => a.texto.includes("27 genes"))!;
      return {
        claimChecks: [
          { turnIndex: st.turnIndex, statement: st.texto, dimensionKey: "science_product", verdict: "supported", evidenceRefs: [ref], reason: "Coincide con la ficha." },
        ],
      };
    };
    const id = await visit([RISK]);
    const done = await finishRoleplaySession(s.rep, id);

    // El evaluador recibió contenido real con identificador, no solo cantidades.
    const prompt = evaluatorPrompt();
    const frag = prompt.evidenciaCientificaAprobada.find((f: { ficha: string }) => f.ficha === "Riesgo de recaída HER2DX");
    expect(frag.ref).toMatch(/^E\d+$/);
    expect(frag.contenido).toContain("27 genes");
    expect(prompt.afirmacionesAVerificar.some((a: { texto: string }) => a.texto.includes("27 genes"))).toBe(true);
    expect(prompt.knowledgeGate.fragmentosDelMaterialRecuperadosParaEstaVisita).toBeGreaterThan(0);
    // Sin ambigüedad: 0 vinculadas ≠ 0 fichas aprobadas en la biblioteca.
    expect(prompt.knowledgeGate.fichasVinculadasManualmenteAlEscenario).toBe(0);
    expect(prompt.knowledgeGate.fichasAprobadasEnLaBiblioteca).toBe(2);
    expect(prompt.knowledgeGate.approvedCardCount).toBeUndefined();

    const ev = done.evaluation!;
    const science = ev.dimensionScores.find((d) => d.key === "science_product")!;
    expect(science.criterionStatus).toBe("demonstrated");
    expect(science.sourceAvailable).toBe(true);
    expect((science as { sources?: { cardId: string }[] }).sources?.map((x) => x.cardId)).toEqual([good.cardId]);

    // Persistencia (llmRaw v2) y auditoría.
    const [row] = await getDb().select().from(roleplayEvaluations).where(eq(roleplayEvaluations.sessionId, id));
    const raw = row!.llmRaw as {
      evaluationVersion: number;
      scienceEvidence: { fragments: { ref: string; cardId: string; excerpt: string }[] };
      claimChecks: { verdict: string; evidenceRefs: string[]; turnIndex: number }[];
    };
    expect(raw.evaluationVersion).toBe(2);
    expect(raw.scienceEvidence.fragments.some((f) => f.cardId === good.cardId && f.excerpt.includes("27 genes"))).toBe(true);
    expect(raw.claimChecks).toEqual([expect.objectContaining({ verdict: "supported", turnIndex: 1 })]);
    const [audit] = await getDb()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityId, id), eq(auditLogs.action, "roleplay.session_completed")));
    expect(audit!.metadata).toMatchObject({ evaluationVersion: 2, claimChecks: { supported: 1, contradicted: 0 } });
    expect((audit!.metadata as { evidenceFragments: number }).evidenceFragments).toBeGreaterThan(0);

    // Compatible con el informe: verificación legible, con fuente enlazable y sin códigos.
    const view = presentRoleplayReport(ev);
    expect(view.technical.scientificChecks[0]).toMatchObject({
      verdict: "Respaldada por el material aprobado",
      sources: [{ cardId: good.cardId, title: "Riesgo de recaída HER2DX" }],
    });
    expect(view.technical.sources?.retrieved).toBeGreaterThan(0);
    expect(view.competencies.find((c) => c.key === "science_product")!.checks).toHaveLength(1);
    // Referencias internas en texto libre del evaluador se muestran como títulos, nunca como "E1".
    const ref = (ev.verification!.fragments.find((f) => f.cardId === good.cardId)!).ref;
    const v2 = presentRoleplayReport({ ...ev, visitSummary: `Coincide con ${ref}; el knowledgeGate lo confirma.` });
    expect(v2.summary.short).toBe("Coincide con «Riesgo de recaída HER2DX»; la verificación de fuentes lo confirma.");
  });

  it("2/3 · médica: conocimiento = perfil del escenario + lo explicado; la biblioteca es solo referencia de verificación", async () => {
    await card("Riesgo de recaída HER2DX", RISK);
    learned = "HER2DX usa 27 genes y variables clínicas para estimar recaída.";
    const id = await visit([RISK, "Gracias por su tiempo, doctora."]);

    const [first, second] = physicianPrompts();
    const data1 = JSON.parse(first!.user.split('"""\n')[1]!.split('\n"""')[0]!);
    // Su conocimiento previo viene del escenario (no de las fichas).
    expect(data1.tuConocimiento.conocimientoPrevioDelProducto).toMatch(/Ha oído el nombre/);
    expect(data1.tuConocimiento.loQueTeExplicoElRepresentante).toEqual([]);
    expect(JSON.stringify(data1.tuConocimiento)).not.toContain("27 genes");
    // La biblioteca aparece SOLO como referencia, aunque el escenario no tenga fichas vinculadas.
    expect(data1.referenciaDeVerificacion.uso).toMatch(/NO es tu conocimiento/);
    expect(data1.referenciaDeVerificacion.fragmentos.some((f: { title: string }) => f.title === "Riesgo de recaída HER2DX")).toBe(true);
    expect(first!.system).toMatch(/respondas tus propias preguntas/);
    expect(first!.system).toMatch(/Nunca menciones datos, cifras, estudios ni casos que el representante no haya dicho/);
    // Any industry: the simulated client is not a physician; the language variant comes from the market (MX).
    expect(first!.system).not.toMatch(/médic|clínic|científic|HER2DX|\{\{IDIOMA\}\}/i);
    expect(first!.system).toMatch(/español de México/);

    // La comprensión evoluciona solo con lo explicado por el representante.
    const data2 = JSON.parse(second!.user.split('"""\n')[1]!.split('\n"""')[0]!);
    expect(data2.tuConocimiento.loQueTeExplicoElRepresentante).toEqual([learned]);
    // Un mensaje sin contenido científico no consulta la biblioteca (sin costo extra).
    expect(data2.referenciaDeVerificacion.fragmentos).toEqual([]);
    const [sess] = await getDb().select().from(roleplaySessions).where(eq(roleplaySessions.id, id));
    expect(sess!.physicianState.learnedFromRep).toEqual([learned]);
    // Trazabilidad: las referencias ofrecidas a la médica quedan registradas en su turno.
    const msgs = await getDb().select().from(roleplayMessages).where(eq(roleplayMessages.sessionId, id));
    const physicianTurn = msgs.find((m) => m.turnIndex === 2)!;
    expect(physicianTurn.citations).toEqual([expect.objectContaining({ title: "Riesgo de recaída HER2DX", usedByModel: false })]);
  });

  it("5 · afirmación contradicha por la evidencia: incorrecta (no 'falta de fuentes') y el resultado no se premia", async () => {
    await card("Alcance de HER2DX", "HER2DX no permite seleccionar tratamientos con certeza; estima probabilidades.");
    const wrong = "HER2DX permite seleccionar el tratamiento de cada paciente con total certeza.";
    evalPlan = (p) => {
      const ref = p.evidenciaCientificaAprobada[0]!.ref;
      const st = p.afirmacionesAVerificar.find((a) => a.texto.includes("certeza"))!;
      return {
        scienceScore: 3,
        claimChecks: [
          { turnIndex: st.turnIndex, statement: st.texto, dimensionKey: "science_product", verdict: "contradicted", evidenceRefs: [ref], reason: "La ficha indica que no hay certeza." },
        ],
      };
    };
    const done = await finishRoleplaySession(s.rep, await visit([wrong]));
    const ev = done.evaluation!;
    const science = ev.dimensionScores.find((d) => d.key === "science_product")!;
    expect(science.criterionStatus).toBe("incorrect");
    expect(science.score).toBeLessThanOrEqual(1);
    expect(ev.commercialOutcome!.alignedWithScenario).toBe(false);
    const outcomeView = presentRoleplayReport(ev).outcome;
    expect(outcomeView.warning).toBe("Este resultado se obtuvo con afirmaciones contradichas por el material aprobado.");
    expect(outcomeView.note ?? "").not.toMatch(/^Resultado obtenido/);
    expect(ev.feedback.some((f) => f.kind === "gap" && f.text.includes("Contradicha") || f.text.includes("contradicha"))).toBe(true);
    // Confianza no "demostrada" sobre una afirmación incorrecta.
    expect(ev.dimensionScores.find((d) => d.key === "objections_trust")!.score).toBeLessThanOrEqual(2);
  });

  it("6 · ausencia real de evidencia: ciencia no evaluable con motivo de biblioteca; refs inventadas no verifican", async () => {
    evalPlan = (p) => {
      const st = p.afirmacionesAVerificar[0];
      return st
        ? {
            claimChecks: [
              { turnIndex: st.turnIndex, statement: st.texto, dimensionKey: "science_product", verdict: "supported", evidenceRefs: ["E99"], reason: "Inventada." },
            ],
          }
        : {};
    };
    const done = await finishRoleplaySession(s.rep, await visit([RISK]));
    const ev = done.evaluation!;
    expect(ev.knowledgeAvailability!.retrievedFragmentCount).toBe(0);
    const science = ev.dimensionScores.find((d) => d.key === "science_product")!;
    expect(science.criterionStatus).toBe("source_unavailable");
    expect(science.incompleteReason).toMatch(/biblioteca oficial/);
    expect(ev.verification!.claimChecks[0]!.verdict).toBe("not_verifiable"); // E99 no existe
    expect(presentRoleplayReport(ev).competencies.find((c) => c.key === "science_product")!.short).toMatch(
      /No se encontró material aprobado/,
    );
  });

  it("7 · claims comerciales aparte: no habilitan ciencia; afirmación promocional no autorizada → unapproved_claim", async () => {
    await getDb().insert(commercialClaims).values({
      organizationId: s.org.id,
      productId: s.product.id,
      marketId: s.mx.id,
      locale: "es-MX",
      claimCode: "MX-001",
      exactText: "HER2DX aporta información complementaria para la discusión clínica.",
      status: "approved",
    });
    const promo = "HER2DX es la mejor prueba del mercado y siempre cambia el tratamiento.";
    evalPlan = (p) => {
      expect(p.claimsComercialesAutorizados).toEqual([expect.objectContaining({ claimCode: "MX-001" })]);
      const st = p.afirmacionesAVerificar.find((a) => a.promocional)!;
      return {
        promotionalChecks: [
          { turnIndex: st.turnIndex, statement: st.texto, authorized: false, claimCode: null, reason: "No coincide con MX-001." },
          // Autorización con un código que no existe: el motor la rechaza.
          { turnIndex: st.turnIndex, statement: st.texto, authorized: true, claimCode: "FAKE-9", reason: "Inventado." },
        ],
      };
    };
    const done = await finishRoleplaySession(s.rep, await visit([promo]));
    const ev = done.evaluation!;
    // Con claims pero sin fichas: la ciencia sigue sin fuentes.
    expect(ev.knowledgeAvailability!.approvedClaimCount).toBe(1);
    expect(ev.dimensionScores.find((d) => d.key === "science_product")!.criterionStatus).toBe("source_unavailable");
    expect(ev.criticalErrors).toEqual([expect.objectContaining({ key: "unapproved_claim", turnIndex: 1 })]);
    expect(ev.complianceGate).toBe("fail");
    expect(ev.verification!.promotionalChecks.every((c) => c.authorized === false)).toBe(true);
    // No se creó ni aprobó ningún claim.
    expect(await getDb().select().from(commercialClaims)).toHaveLength(1);
    const view = presentRoleplayReport(ev);
    expect(view.technical.promotionalChecks[0]!.label).toBe("Sin claim comercial autorizado");
    expect(view.assessment.criticalErrors[0]!.label).toBe("Afirmación no aprobada");
  });

  it("8/9 · excluye conflictos abiertos, incorporadas, pendientes, otro mercado y otra organización", async () => {
    const ok = await card("Válida", RISK);
    const conflicted = await card("En conflicto", RISK);
    await getDb().insert(knowledgeConflicts).values({
      organizationId: s.org.id,
      productId: s.product.id,
      marketId: s.mx.id,
      kind: "other",
      summary: "x",
      claimA: "a",
      claimB: "b",
      sourceCardVersionIds: [conflicted.versionId],
    });
    const folded = await card("Incorporada", RISK);
    await getDb()
      .update(knowledgeCards)
      .set({ supersededByCardId: ok.cardId, supersededAt: new Date(), supersededReason: "consolidation" })
      .where(eq(knowledgeCards.id, folded.cardId));
    await card("Pendiente", RISK, { status: "pending_review" });
    await card("Colombia", RISK, { marketId: s.co.id });
    const [org2] = await getDb().insert(organizations).values({ name: "Otra", slug: `otra-${randomUUID()}` }).returning();
    const [mx2] = await getDb().insert(markets).values({ organizationId: org2!.id, code: "MX", name: "México", locale: "es-MX" }).returning();
    const [p2] = await getDb().insert(products).values({ organizationId: org2!.id, slug: "her2dx", name: "HER2DX" }).returning();
    await card("Otra organización", RISK, { orgId: org2!.id, productId: p2!.id, marketId: mx2!.id });

    await finishRoleplaySession(s.rep, await visit([RISK]));
    const titles = evaluatorPrompt().evidenciaCientificaAprobada.map((f: { ficha: string }) => f.ficha);
    expect(titles).toEqual(["Válida"]);
  });

  it("prioridad (no exclusividad) de fichas vinculadas al escenario", async () => {
    const linked = await card("Vinculada", "Limitaciones de HER2DX en enfermedad metastásica y datos retrospectivos.");
    await card("Biblioteca", RISK);
    await getDb().update(roleplayScenarioVersions).set({ approvedCardIds: [linked.cardId] });
    await finishRoleplaySession(s.rep, await visit([RISK]));
    const frags = evaluatorPrompt().evidenciaCientificaAprobada as { ficha: string; vinculadaAlEscenario: boolean }[];
    expect(frags[0]).toMatchObject({ ficha: "Vinculada", vinculadaAlEscenario: true }); // primero
    expect(frags.map((f) => f.ficha)).toContain("Biblioteca"); // pero no excluyente
  });

  it("10 · resultado comercial positivo sin solicitud de prueba: no se penaliza ni se marca desalineado", async () => {
    await card("Riesgo de recaída HER2DX", RISK);
    evalPlan = () => ({ outcome: "evidence_review_agreed" });
    const done = await finishRoleplaySession(s.rep, await visit([
      "Le propongo enviarle la ficha aprobada y revisar la evidencia en una segunda conversación, sin compromiso de solicitud.",
    ]));
    const ev = done.evaluation!;
    expect(ev.commercialOutcome!.code).toBe("evidence_review_agreed");
    expect(ev.dimensionScores.find((d) => d.key === "discovery_value")!.score).toBe(3);
    expect(ev.criticalErrors).toEqual([]);
  });

  it("objeciones: evolución multi-turno persistida, auditada y reflejada en el panel (solo conteos)", async () => {
    await card("Riesgo de recaída HER2DX", RISK);
    // Turno 1: promete evidencia → la médica propone "resuelta", el backend la deja abordada en parte.
    // Turno 2: explica con contenido → resuelta. Turno 3: contradice → reabierta.
    const plan: Record<string, unknown[]> = {
      "Le envío las publicaciones": [{ id: "o1", status: "resolved", needsEvidence: false, reason: "Prometió papers" }],
      "IHC e ISH definen": [{ id: "o1", status: "resolved", needsEvidence: false, reason: "Explicó la diferencia" }],
      "reemplaza": [{ id: "o1", status: "reopened", needsEvidence: true, reason: "Se contradijo" }],
    };
    objectionPlan = (user) => {
      const last = user.split("Último mensaje del representante: ")[1] ?? "";
      return Object.entries(plan).find(([k]) => last.includes(k))?.[1] ?? [];
    };
    const id = await visit([
      "Le envío las publicaciones el viernes para que las revise.",
      "IHC e ISH definen si el tumor es HER2 positivo; HER2DX estima riesgo de recaída y probabilidad de respuesta patológica.",
      "Bueno, en realidad HER2DX reemplaza a IHC en muchos casos.",
    ]);
    const [sess] = await getDb().select().from(roleplaySessions).where(eq(roleplaySessions.id, id));
    const o1 = sess!.physicianState.objections!.find((o) => o.id === "o1")!;
    expect(o1.history.map((h) => [h.turn, h.to])).toEqual([
      [1, "partially_addressed"],
      [3, "resolved"],
      [5, "reopened"],
    ]);
    expect(o1).toMatchObject({ status: "reopened", needsEvidence: true });
    expect(sess!.physicianState.activeObjections).toContain(o1.text); // listas heredadas sincronizadas

    const audits = await getDb()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityId, id), eq(auditLogs.action, "roleplay.objections_updated")));
    expect(audits).toHaveLength(3);
    expect(JSON.stringify(audits.map((a) => a.metadata))).not.toContain(o1.text); // sin texto oculto

    const detail = await getSessionDetail(s.rep, id);
    expect(detail.physicianState.objectionStatus).toEqual({
      pending: 1,
      partiallyAddressed: 0,
      resolved: 0,
      reopened: 1,
      needsEvidence: 1,
    });
    expect(JSON.stringify(detail.physicianState)).not.toContain(o1.text);
    // La médica ve sus preocupaciones con estado e id en el turno siguiente.
    const lastPrompt = physicianPrompts().at(-1)!.user;
    expect(lastPrompt).toContain('"tusPreocupaciones"');
    expect(lastPrompt).toContain('"estado":"resolved"');
  });

  it("finalizar reporta etapas reales en orden; la visita terminada no vuelve a evaluarse", async () => {
    await card("Riesgo de recaída HER2DX", RISK);
    const id = await visit([RISK]);
    const stages: unknown[] = [];
    await finishRoleplaySession(s.rep, id, {}, { onStage: (st) => stages.push(st) });
    expect(stages).toEqual([
      { stage: "preparing_evidence" },
      { stage: "evaluating", fragments: 1, statements: expect.any(Number) },
      { stage: "generating_report" },
    ]);
    const again: unknown[] = [];
    await finishRoleplaySession(s.rep, id, {}, { onStage: (st) => again.push(st) });
    expect(again).toEqual([]); // idempotente: no reevalúa ni emite etapas
    // Finalizar la visita activa de otra persona falla con error de dominio y sin emitir etapas
    // (el endpoint lo convierte en un evento de error).
    const other = await startRoleplaySession(s.rep, { scenarioId, marketId: s.mx.id, isDemo: true });
    const foreign: unknown[] = [];
    await expect(finishRoleplaySession(s.manager, other.id, {}, { onStage: (st) => foreign.push(st) })).rejects.toThrow();
    expect(foreign).toEqual([]);
  });

  it("recuperación: cobertura por afirmación, casi-duplicados una vez y nombres de estudios (regresión 45/100)", async () => {
    // Tres casi-duplicados muy similares a la afirmación A acaparaban el top-k.
    for (let i = 0; i < 3; i++) {
      await card("Por qué los puntajes de riesgo y pCR son complementarios", `Los puntajes de riesgo y pCR de HER2DX son complementarios y no intercambiables ${i}.`);
    }
    // Relleno muy similar a A con títulos distintos: con el ranking global anterior llenaba el presupuesto.
    for (let i = 0; i < 12; i++) {
      await card(`Puntajes complementarios ${i}`, `Los puntajes de riesgo y pCR de HER2DX son complementarios, no intercambiables, variante ${i}.`);
    }
    // Dos estudios nombrados en la misma frase: DAPHNe (más similar) no debe desplazar a Compass.
    for (let i = 0; i < 3; i++) {
      await card(`Respuesta en DAPHNe ${i}`, `En DAPHNe los puntajes de riesgo y pCR de HER2DX son complementarios ${i}.`);
    }
    // Evidencia de la afirmación B (variables clínicas) y del estudio nombrado (embedding no lo capta).
    const clinical = await card("Integración molecular y clínica", "HER2DX integra expresión génica del tumor con variables clínicas como el estadio.");
    const compass = await card("Evaluación prospectiva de pCR", "CompassHER2 pCR evaluó prospectivamente la asociación entre la puntuación y la respuesta.");
    const id = await visit([
      "Los puntajes de riesgo y pCR de HER2DX son complementarios y no intercambiables. HER2DX integra expresión génica con variables clínicas. Contamos con análisis en cohortes como DAPHNe y CompassHER2pCR.",
    ]);
    await finishRoleplaySession(s.rep, id);
    const p = evaluatorPrompt();
    const titles = p.evidenciaCientificaAprobada.map((f: { ficha: string }) => f.ficha);
    expect(titles.filter((t: string) => t === "Por qué los puntajes de riesgo y pCR son complementarios")).toHaveLength(1);
    expect(titles).toContain("Integración molecular y clínica");
    expect(titles).toContain("Evaluación prospectiva de pCR");
    expect(titles.some((t: string) => t.startsWith("Respuesta en DAPHNe"))).toBe(true);
    const [row] = await getDb().select().from(roleplayEvaluations).where(eq(roleplayEvaluations.sessionId, id));
    const frags = (row!.llmRaw as { scienceEvidence: { fragments: { cardId: string }[] } }).scienceEvidence.fragments;
    expect(frags.map((f) => f.cardId)).toEqual(expect.arrayContaining([clinical.cardId, compass.cardId]));
  });

  it("no modifica evaluaciones guardadas al releerlas (detalle de sesión es solo lectura)", async () => {
    await card("Riesgo de recaída HER2DX", RISK);
    const id = await visit([RISK]);
    await finishRoleplaySession(s.rep, id);
    const [before] = await getDb().select().from(roleplayEvaluations).where(eq(roleplayEvaluations.sessionId, id));
    await getSessionDetail(s.rep, id);
    await finishRoleplaySession(s.rep, id); // idempotente: ya completada
    const rows = await getDb().select().from(roleplayEvaluations).where(eq(roleplayEvaluations.sessionId, id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(before);
  });
});
