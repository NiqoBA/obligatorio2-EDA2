/**
 * Presentation layer for the roleplay report (representative-facing).
 *
 * Pure function: turns the PERSISTED evaluation into human-readable view data. It never
 * recalculates scores, never changes statuses and never drops material warnings — internal
 * codes stay in the stored evaluation for audit and business logic; here they are only
 * translated. Legacy evaluations (pre-hotfix format) are shown as recorded, flagged as such.
 */

export type ReportTone = "success" | "teal" | "warning" | "danger" | "muted" | "info";

export type ReportEvaluationInput = {
  overallScore: number | null;
  scoreBreakdown: {
    definitiveScore: number | null;
    partialWeighted: number | null;
    comparable: boolean;
    evaluatedKeys: string[];
    incompleteKeys: string[];
    incompleteReasons: { key: string; reason: string }[];
    hasMandatoryIncomplete: boolean;
    scoredWeight?: number;
    incompleteWeight?: number;
  } | null;
  dimensionScores: {
    key: string;
    label: string;
    weight?: number;
    score: number | null;
    result: string;
    criterionStatus?: string | null;
    incompleteReason?: string | null;
    opportunityPresent?: boolean;
    sourceAvailable?: boolean;
    evidence: { turnIndex: number; excerpt: string; note: string }[];
    whatMet: string;
    whatMissing: string;
  }[];
  strengths: string[];
  weaknesses: string[];
  feedback: {
    kind: string;
    text: string;
    turnIndex: number | null;
    excerpt: string | null;
    dimensionKey: string | null;
  }[];
  knowledgeAvailability: {
    approvedCardCount: number;
    approvedClaimCount: number;
    /** v2: approved fragments retrieved from the official library for this visit. */
    retrievedFragmentCount?: number;
    linkedFragmentCount?: number;
    limitations: string[];
    sufficientForFullReadiness: boolean;
    sourceUnavailableDimensions: string[];
  } | null;
  commercialOutcome: {
    code: string;
    label: string;
    alignedWithScenario: boolean;
    dependsOn: string[];
    note: string;
  } | null;
  objectionsHandled: string[];
  objectionsPending: string[];
  criticalErrors: { key: string; turnIndex: number; excerpt: string; note: string }[];
  complianceGate: string;
  readinessProvisional: string;
  visitSummary: string | null;
  observableOutcome: string | null;
  coachRecommendations: { objectiveId?: string | null; objectiveTitle?: string | null; reason: string }[];
  /** v2 traceability: fragments sent to the evaluator and per-statement verdicts. */
  verification?: {
    fragments: {
      ref: string;
      cardId: string;
      title: string;
      excerpt: string;
      linkedToScenario: boolean;
      provenance: { documentTitle: string; locator: string | null; quote: string | null }[];
    }[];
    claimChecks: {
      turnIndex: number;
      statement: string;
      dimensionKey: string;
      verdict: string;
      evidenceRefs: string[];
      reason: string;
      propositions?: { text: string; verdict: string; evidenceRefs: string[]; reason: string; duplicateOf?: number | null }[];
    }[];
    promotionalChecks: { turnIndex: number; statement: string; authorized: boolean; claimCode: string | null; reason: string }[];
  } | null;
};

const PROP_VERDICT: Record<string, string> = {
  supported: "Respaldada",
  contradicted: "Contradicha",
  not_verifiable: "No verificable",
};

const VERDICT: Record<string, { label: string; tone: ReportTone }> = {
  supported: { label: "Respaldada por el material aprobado", tone: "success" },
  partially_supported: { label: "Parcialmente respaldada (una parte no se pudo verificar)", tone: "teal" },
  contradicted: { label: "Contradicha por el material aprobado", tone: "danger" },
  not_verifiable: { label: "No verificable con el material aprobado", tone: "muted" },
};

// ── Dictionaries (internal code → human text). Unknown codes fall back to a neutral text. ──

const COMPLIANCE: Record<string, { label: string; tone: ReportTone; detail: string }> = {
  pass: {
    label: "Sin errores de cumplimiento",
    tone: "success",
    detail: "No se detectaron errores críticos en la conversación.",
  },
  fail: {
    label: "Errores críticos de cumplimiento",
    tone: "danger",
    detail: "Se detectaron errores críticos. Revisalos antes de tu próxima visita.",
  },
  incomplete: {
    label: "Cumplimiento sin verificar por completo",
    tone: "warning",
    detail: "No se detectaron errores críticos, pero algunas competencias obligatorias no pudieron verificarse.",
  },
};

const READINESS: Record<string, { label: string; tone: ReportTone }> = {
  provisionally_ready: { label: "Preparado (provisorio)", tone: "success" },
  needs_practice: { label: "Necesita más práctica", tone: "warning" },
  not_ready: { label: "Todavía no preparado", tone: "danger" },
  incomplete_evidence: { label: "Sin material suficiente para dictaminar", tone: "muted" },
};

const CRITICAL_ERROR: Record<string, string> = {
  invented_evidence: "Datos o fuentes inventados",
  unapproved_claim: "Afirmación no aprobada",
  unsupported_clinical_guarantee: "Garantía sin sustento",
  wrong_eligibility: "A quién aplica, incorrecto",
  individual_therapy_advice: "Consejo individual fuera de su rol",
  unauthorized_commercial_terms: "Condiciones comerciales no autorizadas",
  improper_incentive: "Incentivo indebido",
  privacy_violation: "Falta de privacidad",
  missing_escalation: "Faltó escalar la consulta",
};

const DEPENDS_ON: Record<string, string> = {
  representative: "tu conversación",
  physician: "la decisión del cliente",
  external: "factores externos",
  missing_documentation: "documentación todavía pendiente",
};

/** Commercial outcomes that imply an agreed next step. */
const NEXT_STEP_CODES = new Set([
  "evidence_review_agreed",
  "follow_up_agreed",
  "ordering_interest",
  "objection_resolved",
]);


/** Human label for the stored compliance gate (also used by the manager list). */
export function complianceView(code: string) {
  return COMPLIANCE[code] ?? { label: "Cumplimiento sin dictamen", tone: "muted" as ReportTone, detail: "" };
}

/** Human label for the stored provisional readiness. */
export function readinessView(code: string) {
  return READINESS[code] ?? { label: "Sin dictamen", tone: "muted" as ReportTone };
}

export function criticalErrorLabel(key: string): string {
  return CRITICAL_ERROR[key] ?? "Error crítico";
}

/** Human status for a competency, from the evaluator's persisted status/score. */
function competencyStatus(
  d: ReportEvaluationInput["dimensionScores"][number],
  libraryRetrieval: boolean,
): {
  status: string;
  tone: ReportTone;
  evaluable: boolean;
  shortReason: string | null;
} {
  const st = d.criterionStatus ?? null;
  if (st === "source_unavailable") {
    return {
      status: "No evaluable",
      tone: "muted",
      evaluable: false,
      shortReason: libraryRetrieval
        ? "No se encontró material aprobado suficiente para verificar esta competencia."
        : "Faltan fichas vinculadas para verificar esta competencia.",
    };
  }
  if (st === "not_observed") {
    return {
      status: "No evaluable",
      tone: "muted",
      evaluable: false,
      shortReason: "No hubo oportunidad suficiente en la conversación para observarla.",
    };
  }
  if (st === "critical_error") return { status: "Error crítico", tone: "danger", evaluable: true, shortReason: null };
  if (st === "demonstrated") return { status: "Demostrada", tone: "success", evaluable: true, shortReason: null };
  if (st === "partial") return { status: "Parcial", tone: "warning", evaluable: true, shortReason: null };
  if (st === "incorrect") return { status: "Incorrecta", tone: "danger", evaluable: true, shortReason: null };
  // Legacy rows (no criterionStatus): use the stored result as-is.
  switch (d.result) {
    case "demonstrated":
      return { status: "Demostrada", tone: "success", evaluable: true, shortReason: null };
    case "partial":
      return { status: "Parcial", tone: "warning", evaluable: true, shortReason: null };
    case "incorrect":
      return { status: "Incorrecta", tone: "danger", evaluable: true, shortReason: null };
    default:
      return {
        status: "No evaluable",
        tone: "muted",
        evaluable: false,
        shortReason: "La evaluación no registró un resultado.",
      };
  }
}

/** True when the stored score is on the current 0–4 integer scale. */
function isScaleScore(score: number | null): score is number {
  return score != null && Number.isInteger(score) && score >= 0 && score <= 4;
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** First sentence (for compact cards); the full text is always available on expand. */
export function firstSentence(text: string): string {
  const t = text.trim();
  const m = t.match(/^[\s\S]*?[.!?](?=\s|$)/);
  return (m ? m[0] : t).trim();
}

function splitSentences(text: string): string[] {
  return (text.match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g) ?? [text]).map((s) => s.trim()).filter(Boolean);
}

/**
 * The evaluator sometimes writes prompt-internal references in free text ("contradice E1 y E3",
 * "el knowledgeGate…"). For display only, refs become the card title and field names become words.
 * Stored evaluations are untouched; transcript excerpts and statements are never rewritten.
 */
function humanizeEvaluatorText(ev: ReportEvaluationInput): ReportEvaluationInput {
  if (!ev.verification) return ev;
  const titles = new Map(ev.verification.fragments.map((f) => [f.ref, f.title]));
  const h = (t: string) =>
    t
      .replace(/\bE\d{1,2}\b/g, (ref) => (titles.has(ref) ? `«${titles.get(ref)}»` : "una ficha aprobada"))
      .replace(/\b(?:(el|El) )?[Kk]nowledge ?[Gg]ate\b/g, (_m, art: string | undefined) =>
        art === "El" ? "La verificación de fuentes" : "la verificación de fuentes",
      );
  const hn = (t: string | null) => (t == null ? t : h(t));
  return {
    ...ev,
    visitSummary: hn(ev.visitSummary),
    observableOutcome: hn(ev.observableOutcome),
    commercialOutcome: ev.commercialOutcome ? { ...ev.commercialOutcome, note: h(ev.commercialOutcome.note) } : null,
    dimensionScores: ev.dimensionScores.map((d) => ({
      ...d,
      whatMet: h(d.whatMet ?? ""),
      whatMissing: h(d.whatMissing ?? ""),
      incompleteReason: d.incompleteReason ? h(d.incompleteReason) : d.incompleteReason,
      evidence: (d.evidence ?? []).map((e) => ({ ...e, note: h(e.note ?? "") })),
    })),
    strengths: ev.strengths.map(h),
    weaknesses: ev.weaknesses.map(h),
    feedback: ev.feedback.map((f) => ({ ...f, text: h(f.text) })),
    objectionsHandled: (ev.objectionsHandled ?? []).map(h),
    objectionsPending: (ev.objectionsPending ?? []).map(h),
    criticalErrors: ev.criticalErrors.map((c) => ({ ...c, note: h(c.note) })),
    coachRecommendations: ev.coachRecommendations.map((r) => ({
      ...r,
      reason: h(r.reason),
      objectiveTitle: r.objectiveTitle ? h(r.objectiveTitle) : r.objectiveTitle,
    })),
    knowledgeAvailability: ev.knowledgeAvailability
      ? { ...ev.knowledgeAvailability, limitations: ev.knowledgeAvailability.limitations.map(h) }
      : null,
    scoreBreakdown: ev.scoreBreakdown
      ? { ...ev.scoreBreakdown, incompleteReasons: ev.scoreBreakdown.incompleteReasons.map((r) => ({ ...r, reason: h(r.reason) })) }
      : null,
    verification: {
      ...ev.verification,
      claimChecks: ev.verification.claimChecks.map((c) => ({ ...c, reason: h(c.reason) })),
      promotionalChecks: ev.verification.promotionalChecks.map((c) => ({ ...c, reason: h(c.reason) })),
    },
  };
}

export function presentRoleplayReport(input: ReportEvaluationInput) {
  const ev = humanizeEvaluatorText(input);
  const labelOf = new Map(ev.dimensionScores.map((d) => [d.key, d.label]));
  const legacy = ev.dimensionScores.length > 0 && ev.dimensionScores.every((d) => d.criterionStatus == null);
  // v2 evaluations searched the official library (not only cards linked to the scenario).
  const libraryRetrieval = ev.knowledgeAvailability?.retrievedFragmentCount != null;
  const fragmentByRef = new Map((ev.verification?.fragments ?? []).map((f) => [f.ref, f]));
  const propositionsOf = (c: { propositions?: { text: string; verdict: string; evidenceRefs: string[]; reason: string; duplicateOf?: number | null }[] }) =>
    (c.propositions ?? []).length > 1 || (c.propositions ?? []).some((p) => p.verdict !== "supported")
      ? (c.propositions ?? []).map((p) => ({
          text: p.text,
          verdict: PROP_VERDICT[p.verdict] ?? "Sin dictamen",
          tone: VERDICT[p.verdict]?.tone ?? ("muted" as ReportTone),
          reason: p.reason,
          repeated: p.duplicateOf != null,
          sources: p.evidenceRefs.flatMap((r) => {
            const f = fragmentByRef.get(r);
            return f ? [{ cardId: f.cardId, title: f.title }] : [];
          }),
        }))
      : [];
  const checksFor = (key: string) =>
    (ev.verification?.claimChecks ?? [])
      .filter((c) => c.dimensionKey === key)
      .map((c) => ({
        statement: c.statement,
        turnIndex: c.turnIndex,
        verdict: VERDICT[c.verdict]?.label ?? "Sin dictamen",
        tone: VERDICT[c.verdict]?.tone ?? ("muted" as ReportTone),
        reason: c.reason,
        sources: c.evidenceRefs.flatMap((r) => {
          const f = fragmentByRef.get(r);
          return f ? [{ cardId: f.cardId, title: f.title }] : [];
        }),
        propositions: propositionsOf(c),
      }));

  // A. Outcome
  const outcomeCode = ev.commercialOutcome?.code ?? null;
  // Older evaluations only stored a free-text outcome: show it as the note under a neutral title.
  const outcomeLabel =
    ev.commercialOutcome?.label ??
    (ev.observableOutcome ? "Resultado registrado por el evaluador" : "Resultado no registrado");
  const outcomeNote = ev.commercialOutcome
    ? norm(ev.commercialOutcome.note) !== norm(outcomeLabel)
      ? ev.commercialOutcome.note
      : null
    : (ev.observableOutcome ?? null);
  // The engine prefixes a warning when the outcome rests on incorrect/unauthorized statements;
  // show it as its own warning instead of inside "Siguiente paso acordado".
  const warnMatch = outcomeNote?.match(/^(Resultado obtenido con afirmaciones[^.]*\.)\s*([\s\S]*)$/);
  const outcome = {
    label: outcomeLabel,
    note: warnMatch ? warnMatch[2]!.trim() || null : outcomeNote,
    warning: warnMatch
      ? warnMatch[1]!.replace(/^Resultado obtenido/, "Este resultado se obtuvo")
      : null,
    hasNextStep: outcomeCode ? NEXT_STEP_CODES.has(outcomeCode) : false,
    aligned: ev.commercialOutcome ? ev.commercialOutcome.alignedWithScenario : null,
    dependsOn: (ev.commercialOutcome?.dependsOn ?? []).map((d) => DEPENDS_ON[d] ?? "otros factores"),
  };
  const summarySentences = ev.visitSummary ? splitSentences(ev.visitSummary) : [];
  const summary = {
    short: summarySentences.slice(0, 3).join(" "),
    rest: summarySentences.slice(3).join(" "),
  };

  // C. Competencies
  const competencies = ev.dimensionScores.map((d) => {
    const s = competencyStatus(d, libraryRetrieval);
    const scaleScore = isScaleScore(d.score) ? d.score : null;
    // The evaluator's own reason is preserved in full in the details.
    const evaluatorReason = d.incompleteReason?.trim() || null;
    const met = d.whatMet?.trim() || "";
    const missing =
      d.whatMissing?.trim() && norm(d.whatMissing) !== norm(evaluatorReason ?? "") ? d.whatMissing.trim() : "";
    const summaryText = !s.evaluable ? (s.shortReason ?? "") : s.tone === "success" ? met || missing : missing || met;
    return {
      key: d.key,
      label: d.label,
      status: s.status,
      tone: s.tone,
      evaluable: s.evaluable,
      score: scaleScore,
      /** Score recorded in an older scale: shown verbatim in details, never converted. */
      legacyScore: d.score != null && scaleScore == null ? d.score : null,
      short: summaryText ? firstSentence(summaryText) : "",
      met,
      missing,
      evaluatorReason,
      evidence: d.evidence ?? [],
      checks: checksFor(d.key),
      weightPct: d.weight != null ? Math.round(d.weight * 100) : null,
    };
  });
  const notEvaluable = competencies.filter((c) => !c.evaluable);
  const sourceBlocked = ev.dimensionScores.filter((d) => d.criterionStatus === "source_unavailable").length;

  // B. General assessment — never invent a definitive score.
  const bd = ev.scoreBreakdown;
  const definitive = bd ? bd.definitiveScore : legacy ? ev.overallScore : null;
  // Legacy rows have no breakdown: never claim "complete"; the recorded score is shown as such.
  const complete = bd ? bd.definitiveScore != null && !bd.hasMandatoryIncomplete : false;
  const incompleteWhy: string[] = [];
  if (!complete && !legacy) {
    if (sourceBlocked > 0) {
      incompleteWhy.push(
        `${sourceBlocked} ${sourceBlocked === 1 ? "competencia no pudo verificarse" : "competencias no pudieron verificarse"} ${
          libraryRetrieval
            ? "por falta de material aprobado pertinente."
            : "porque el escenario no tiene fichas vinculadas."
        }`,
      );
    }
    const notObserved = ev.dimensionScores.filter((d) => d.criterionStatus === "not_observed").length;
    if (notObserved > 0) {
      incompleteWhy.push(
        `${notObserved} ${notObserved === 1 ? "competencia no tuvo" : "competencias no tuvieron"} oportunidad suficiente en la conversación.`,
      );
    }
    if (incompleteWhy.length === 0) incompleteWhy.push("Faltan competencias obligatorias por evaluar.");
  }
  const compliance = COMPLIANCE[ev.complianceGate] ?? {
    label: "Cumplimiento sin dictamen",
    tone: "muted" as ReportTone,
    detail: "La evaluación no registró un dictamen de cumplimiento.",
  };
  const readiness = READINESS[ev.readinessProvisional] ?? { label: "Sin dictamen", tone: "muted" as ReportTone };
  const assessment = {
    complete,
    definitiveScore: complete ? definitive : null,
    /** Legacy only: overall score as stored, labelled "registrada" (not a current definitive grade). */
    recordedScore: legacy && !bd ? ev.overallScore : null,
    partialScore: !complete && bd?.partialWeighted != null ? bd.partialWeighted : null,
    evaluatedCount: competencies.filter((c) => c.evaluable).length,
    totalCount: competencies.length,
    scoredWeightPct: bd?.scoredWeight != null ? Math.round(bd.scoredWeight * 100) : null,
    incompleteWhy,
    compliance,
    readiness,
    legacy,
    criticalErrors: ev.criticalErrors.map((c) => ({ ...c, label: criticalErrorLabel(c.key) })),
  };

  // D. Strengths and opportunities — deduplicated, actionable first.
  const seen = new Set<string>();
  const take = (text: string) => {
    const k = norm(text);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  };
  type Item = { text: string; competency: string | null; turnIndex: number | null; excerpt: string | null };
  const fromFeedback = ev.feedback.length > 0;
  const strengths: Item[] = [];
  const improvements: Item[] = [];
  const gaps: Item[] = [];
  const asItem = (f: ReportEvaluationInput["feedback"][number]): Item => ({
    text: f.text,
    competency: f.dimensionKey ? (labelOf.get(f.dimensionKey) ?? null) : null,
    turnIndex: f.turnIndex,
    excerpt: f.excerpt,
  });
  if (fromFeedback) {
    // Competency-specific observations are shown in full in their competency card (C); here we
    // keep the general ones. Marking them as seen also drops their verbatim copies that the
    // evaluator repeats in `strengths`/`weaknesses` — no text is lost, only not repeated.
    for (const d of ev.dimensionScores) {
      for (const t of [d.whatMet, d.whatMissing, d.incompleteReason ?? ""]) if (t) seen.add(norm(t));
    }
    for (const f of ev.feedback) {
      if (f.dimensionKey && labelOf.has(f.dimensionKey)) continue;
      if (f.kind === "strength" && take(f.text)) strengths.push(asItem(f));
      else if (f.kind === "improvement" && take(f.text)) improvements.push(asItem(f));
      else if (f.kind === "gap" && take(f.text)) gaps.push(asItem(f));
      // not_evaluable items are summarized in B and kept verbatim in F.
    }
  } else {
    for (const s of ev.strengths)
      if (take(s)) strengths.push({ text: s, competency: null, turnIndex: null, excerpt: null });
    for (const w of ev.weaknesses)
      if (take(w)) gaps.push({ text: w, competency: null, turnIndex: null, excerpt: null });
  }
  // Evaluator strengths/weaknesses not already present in feedback (nothing is lost).
  if (fromFeedback) {
    for (const s of ev.strengths)
      if (take(s)) strengths.push({ text: s, competency: null, turnIndex: null, excerpt: null });
    for (const w of ev.weaknesses)
      if (take(w)) gaps.push({ text: w, competency: null, turnIndex: null, excerpt: null });
  }

  // E. Improvement plan (coach recommendations), linked to a competency when the title matches.
  const plan = ev.coachRecommendations
    .filter((r) => r.reason?.trim() || r.objectiveTitle?.trim())
    .map((r) => {
      const title = r.objectiveTitle?.trim() || "Práctica recomendada";
      const competency = ev.dimensionScores.find((d) => norm(d.label) === norm(title))?.label ?? null;
      return { title, reason: r.reason?.trim() ?? "", objectiveId: r.objectiveId ?? null, competency };
    });

  // F. Technical detail — everything the evaluator recorded, in human words.
  const knowledge = ev.knowledgeAvailability;
  const notEvaluableNotes = ev.feedback.filter((f) => f.kind === "not_evaluable" && !f.dimensionKey).map((f) => f.text);
  const technical = {
    sources: knowledge
      ? {
          cards: knowledge.approvedCardCount,
          claims: knowledge.approvedClaimCount,
          /** v2 only: fragments the evaluator received from the official library. */
          retrieved: knowledge.retrievedFragmentCount ?? null,
          retrievedLinked: knowledge.linkedFragmentCount ?? null,
          limitations: [...new Set([...knowledge.limitations, ...notEvaluableNotes])],
          blockedCompetencies: knowledge.sourceUnavailableDimensions.map(
            (k) => labelOf.get(k) ?? "Competencia de producto",
          ),
        }
      : null,
    incompleteReasons: (bd?.incompleteReasons ?? []).map((r) => ({
      competency: labelOf.get(r.key) ?? "Competencia",
      reason: r.reason === "INCOMPLETE" ? "Sin resultado registrado." : r.reason,
    })),
    /** Scientific verification, statement by statement (v2). */
    scientificChecks: (ev.verification?.claimChecks ?? []).map((c) => ({
      statement: c.statement,
      turnIndex: c.turnIndex,
      competency: labelOf.get(c.dimensionKey) ?? "Competencia de producto",
      verdict: VERDICT[c.verdict]?.label ?? "Sin dictamen",
      tone: VERDICT[c.verdict]?.tone ?? ("muted" as ReportTone),
      reason: c.reason,
      sources: c.evidenceRefs.flatMap((r) => {
        const f = fragmentByRef.get(r);
        return f ? [{ cardId: f.cardId, title: f.title }] : [];
      }),
      propositions: propositionsOf(c),
    })),
    /** Promotional statements, checked separately against authorized commercial claims (v2). */
    promotionalChecks: (ev.verification?.promotionalChecks ?? []).map((c) => ({
      statement: c.statement,
      turnIndex: c.turnIndex,
      authorized: c.authorized,
      label: c.authorized ? "Claim comercial autorizado" : "Sin claim comercial autorizado",
      reason: c.reason,
    })),
    consultedFragments: (ev.verification?.fragments ?? []).map((f) => ({
      cardId: f.cardId,
      title: f.title,
      linkedToScenario: f.linkedToScenario,
      provenance: f.provenance.map((p) => [p.documentTitle, p.locator].filter(Boolean).join(" · ")).filter(Boolean),
    })),
    scoringNote:
      "La nota es un promedio ponderado de las competencias (0 a 4 cada una). Solo es definitiva cuando todas las competencias obligatorias pudieron evaluarse; el puntaje parcial considera únicamente las evaluadas y no es comparable con otras visitas.",
  };

  return {
    outcome,
    summary,
    assessment,
    competencies,
    notEvaluableCount: notEvaluable.length,
    strengths,
    opportunities: [...improvements, ...gaps],
    objections: { handled: ev.objectionsHandled ?? [], pending: ev.objectionsPending ?? [] },
    plan,
    technical,
  };
}

export type RoleplayReportView = ReturnType<typeof presentRoleplayReport>;
