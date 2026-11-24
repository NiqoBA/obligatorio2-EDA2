/**
 * QA DOUBLE of the conversational model — deterministic, no network, no tokens.
 *
 * Only active when ASSISTANT_SCRIPTED_MODEL=1 AND APP_ENV is not "production" (see service).
 * It lets the browser QA exercise the real services (drafts, batches, upload transport, queue)
 * without spending OpenAI tokens. It produces the SAME Structured Output the real model must
 * produce, and goes through the same validation.
 */
import { ATTITUDES, type AssistantTurn, type Confidentiality, emptyProposal, type PlanOpModel, type ScenarioProposal } from "./contracts";

export type ScriptedContext = {
  text: string;
  attachments: { name: string }[];
  currentScenario: ScenarioProposal | null;
  hasOpenImport: boolean;
  /** Any import card in the conversation (created batch or not). */
  hasImport?: boolean;
  productName: string;
  marketName: string;
  /** Plan-mode product: tags the scripted double may refer to (same as the real model sees). */
  plan?: { cardByTag: Map<string, string>; questionByTag: Map<string, { id: string; kind: "contradiction" | "restriction" }>; prompt: Record<string, unknown> } | null;
};

const planOp = (o: Partial<PlanOpModel> & { op: PlanOpModel["op"] }): PlanOpModel => ({
  phase: null,
  topic: null,
  card: null,
  slide: null,
  question: null,
  field: null,
  text: null,
  title: null,
  oldFact: null,
  newFact: null,
  statement: null,
  items: null,
  ...o,
});

/**
 * Plan-mode requests the double understands (Spanish, deterministic):
 *  «el reembolso es en 5 días, no en 72 horas» (data change) · «nunca prometer …» (restriction) ·
 *  «sin restricciones» · «cambiá el título de la fase 1 a …» · «ocultá la diapositiva C2:1» ·
 *  «agregá el tema … en la fase 1» · «agregá que …» (new information) · «vale …» (contradiction).
 */
function scriptedPlanTurn(t: string, plan: NonNullable<ScriptedContext["plan"]>): AssistantTurn | null {
  const base = { scopeKey: null, scenarioTarget: null, scenario: null, importDetails: null, intent: "plan" as const };
  const cards = ((plan.prompt.fichasDelConocimientoIntegrado as { ficha: string; titulo: string; concepto: string }[] | undefined) ?? []);
  const questionTag = (kind: "contradiction" | "restriction") => [...plan.questionByTag].find(([, q]) => q.kind === kind)?.[0] ?? null;
  const lower = t.toLowerCase();

  const fact = /\ben\s+([^,]+?),\s*no\s+en\s+([^.?!]+)/i.exec(t);
  if (fact) {
    const newFact = fact[1]!.trim();
    const oldFact = fact[2]!.trim();
    const card = cards.find((c) => c.concepto.toLowerCase().includes(oldFact.toLowerCase()))?.ficha ?? null;
    const contradiction = questionTag("contradiction");
    const ops = contradiction
      ? [planOp({ op: "answer_contradiction", question: contradiction, text: t, oldFact, newFact })]
      : [planOp({ op: "fact_change", card, oldFact, newFact, statement: t })];
    return { ...base, reply: `Corrijo el dato: «${oldFact}» pasa a «${newFact}».`, planOps: ops };
  }
  const never = /(?:nunca|no se puede|no pueden)\s+promet\w*\s+(.+)/i.exec(t);
  if (never) {
    const items = never[1]!.split(/\s*(?:;|\by\b(?=\s+(?:que|el|la|los|las|un|una)\b))\s*/).map((x) => `No prometer ${x.trim().replace(/[.]$/, "")}`).filter((x) => x.length > 12);
    return { ...base, reply: "Lo registro como algo que nunca se le promete a un cliente.", planOps: [planOp({ op: "add_restrictions", question: questionTag("restriction"), items })] };
  }
  if (/sin restricciones|no hay restricciones|nada que no se pueda prometer/.test(lower)) {
    const q = questionTag("restriction");
    return { ...base, reply: "Entendido: por ahora no hay restricciones.", planOps: q ? [planOp({ op: "no_restrictions", question: q })] : [] };
  }
  const rename = /t[ií]tulo de la fase\s+(\d+)\s+a\s+[«"]?([^»"]+)[»"]?/i.exec(t);
  if (rename) return { ...base, reply: "Cambio el título de la fase.", planOps: [planOp({ op: "rename_phase", phase: Number(rename[1]), title: rename[2]!.trim() })] };
  const hide = /ocult\w*\s+la diapositiva\s+(C\d+:\d+|O:[\w.]+)/i.exec(t);
  if (hide) return { ...base, reply: "Oculto esa diapositiva.", planOps: [planOp({ op: "hide_slide", slide: hide[1]! })] };
  const topic = /agreg\w*\s+(?:el|un)\s+tema\s+[«"]?(.+?)[»"]?\s+en la fase\s+(\d+)/i.exec(t);
  if (topic) return { ...base, reply: "Agrego el tema al plan.", planOps: [planOp({ op: "add_topic", phase: Number(topic[2]), title: topic[1]!.trim() })] };
  const info = /agreg\w*\s+que\s+(.+)/i.exec(t);
  if (info) {
    const text = info[1]!.trim();
    return { ...base, reply: "Sumo esa información al plan.", planOps: [planOp({ op: "add_info", text: text.charAt(0).toUpperCase() + text.slice(1), statement: t })] };
  }
  if (/plan|fase|diapositiva|tema/.test(lower)) return { ...base, reply: "Decime qué querés cambiar del plan: una fase, un tema, una diapositiva o un dato.", planOps: [] };
  return null;
}

const has = (t: string, re: RegExp) => re.test(t.toLowerCase());

function confidentialityOf(t: string): Confidentiality | null {
  if (has(t, /\bconfidencial/)) return "confidential";
  if (has(t, /\binterno|\binterna\b/)) return "internal";
  if (has(t, /\bp[uú]blic/)) return "public";
  return null;
}

/** Client role named in the request («con una oncóloga escéptica», «a un gerente de compras»); "" if none. */
function roleOf(t: string): string {
  const m = t.match(/\b(?:con|a|para)\s+(?:un|una|el|la)\s+([\p{L}]+(?:\s+de\s+[\p{L}]+)?)/iu);
  const role = m?.[1]?.replace(/\s+(esc[eé]ptic\p{L}*|nuev\p{L}*|ocupad\p{L}*)$/u, "");
  if (!role || /^(primera|segunda|visita|reuni[oó]n|cliente)$/.test(role)) return "";
  return role.charAt(0).toUpperCase() + role.slice(1);
}

function objectiveOf(t: string): string {
  const m = t.match(/objetivo(?:\s+(?:a|es|sea|de|:))?\s*[:]?\s*(.+?)(?:[.\n]|$)/i);
  return m?.[1]?.trim().replace(/^a\s+/i, "") ?? "";
}

export function scriptedTurn(ctx: ScriptedContext): AssistantTurn {
  const t = ctx.text;
  const base = { scopeKey: null, scenarioTarget: null, scenario: null, importDetails: null, planOps: null } as const;
  if (ctx.plan && ctx.attachments.length === 0) {
    const planTurn = scriptedPlanTurn(t, ctx.plan);
    if (planTurn) return planTurn;
  }

  if (ctx.hasImport && ctx.attachments.length === 0 && has(t, /qu[eé] hago|puedo (iniciar|empezar|procesar)|siguiente paso|y ahora/)) {
    return { ...base, intent: "import", reply: "Te indico el estado del lote según la tarjeta.", importDetails: null };
  }
  const answersImport = ctx.hasOpenImport && confidentialityOf(t) != null && !has(t, /escenario|visita/);
  if (ctx.attachments.length > 0 || answersImport || (has(t, /proces|import|gener[aá] fichas|cargar documentos/) && !has(t, /escenario/))) {
    const confidentiality = confidentialityOf(t);
    if (ctx.attachments.length === 0 && !ctx.hasOpenImport && !ctx.hasImport) {
      return {
        ...base,
        intent: "import",
        reply: "Adjuntá los documentos con el clip (podés elegir varios archivos o un ZIP) y te preparo el lote.",
        importDetails: { title: null, confidentiality },
      };
    }
    const n = ctx.attachments.length;
    return {
      ...base,
      intent: "import",
      reply:
        (n > 0 ? `Preparé un lote con ${n === 1 ? "1 archivo" : `${n} archivos`} para ${ctx.productName} · ${ctx.marketName}. ` : "Actualicé el lote. ") +
        (confidentiality
          ? "Revisá el nombre del lote en la tarjeta."
          : "¿Qué confidencialidad tienen: **pública**, **interna** o **confidencial**? Los confidenciales no se envían a OpenAI sin una autorización registrada para el lote."),
      importDetails: { title: `Documentación ${ctx.productName} ${ctx.marketName}`, confidentiality },
    };
  }

  if (ctx.currentScenario && has(t, /menos confrontativ|m[aá]s amable|m[aá]s receptiv/)) {
    const p = { ...ctx.currentScenario };
    const i = ATTITUDES.indexOf(p.initialAttitude);
    p.initialAttitude = ATTITUDES[Math.max(0, i - 1)]!;
    p.personalitySummary = `${p.personalitySummary.replace(/confrontativ\w*/gi, "exigente")} Escucha con respeto y da espacio a la conversación.`.trim();
    p.personalityInternal = `${p.personalityInternal} Tono colaborativo: no interrumpe ni descalifica; sigue pidiendo evidencia.`.trim();
    return { ...base, intent: "scenario", scenarioTarget: "current", scenario: p, reply: "Listo: bajé el tono a una actitud menos confrontativa y mantuve las objeciones. Revisá la tarjeta." };
  }

  if (ctx.currentScenario && has(t, /cambi[aá] el objetivo|objetivo a /)) {
    const p = { ...ctx.currentScenario, visitObjective: objectiveOf(t) || ctx.currentScenario.visitObjective };
    if (!p.successConditions.includes(p.visitObjective)) p.successConditions = [p.visitObjective, ...p.successConditions].slice(0, 8);
    return { ...base, intent: "scenario", scenarioTarget: "current", scenario: p, reply: `Cambié el objetivo a «${p.visitObjective}». La tarjeta muestra la propuesta actualizada.` };
  }

  if (has(t, /escenario|visita|reuni[oó]n|cliente/)) {
    const p = emptyProposal();
    const skeptical = has(t, /esc[eé]ptic/);
    p.title = skeptical ? "Primera reunión · cliente escéptica" : "Primera reunión";
    p.specialty = roleOf(t);
    p.physicianDisplayName = "Laura Méndez (ficticia)";
    p.physicianInitials = "LM";
    p.initialAttitude = skeptical ? "skeptical" : "neutral";
    p.difficulty = skeptical ? "intermediate" : "basic";
    p.personalitySummary = skeptical
      ? "Clienta con agenda ajustada, directa y escéptica frente a productos nuevos; pide datos concretos antes de avanzar."
      : "Clienta ocupada y cordial, abierta a escuchar si la conversación es concreta.";
    p.consultationContext = `Primera reunión. El representante presenta ${ctx.productName}; la clienta no lo conoce en detalle. Tiene 15 minutos.`;
    p.visitObjective = objectiveOf(t);
    p.explicitNeeds = ["Entender qué le aporta el producto"];
    p.barriersVisible = ["Poco tiempo disponible"];
    p.personalityInternal = skeptical
      ? "No avanza sin datos que lo respalden. Si el representante responde con generalidades, se vuelve más escéptica; si cita el material con precisión y reconoce limitaciones, se abre."
      : "Valora la claridad y la honestidad sobre limitaciones.";
    p.hiddenObjections = skeptical
      ? ["¿Qué datos respaldan lo que me dice?", "No quiero cambiar lo que ya uso por algo que no sé evaluar"]
      : ["No sé si me cambia algo"];
    p.acceptableOutcomes = ["Acordar una segunda reunión para revisar el material", "Aceptar material aprobado"];
    p.successConditions = p.visitObjective ? [p.visitObjective] : [];
    p.systemGuardrails = ["No aceptar afirmaciones sin respaldo", "No adelantar decisiones que no le corresponden"];
    return {
      ...base,
      intent: "scenario",
      scenarioTarget: "new",
      scenario: p,
      reply: p.visitObjective
        ? "Preparé la propuesta del escenario. Revisala en la tarjeta: podés editarla o pedirme ajustes antes de guardar el borrador."
        : "Preparé la propuesta. Me falta un dato: **¿cuál es el objetivo de la visita?** (por ejemplo, acordar un seguimiento o conseguir una primera solicitud).",
    };
  }

  return { ...base, intent: "chat", reply: "Puedo ayudarte a **crear un escenario** de roleplay o a **cargar documentos** para que el pipeline genere fichas. ¿Qué preferís?" };
}
