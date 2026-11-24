/**
 * QA DOUBLE of the conversational model — deterministic, no network, no tokens.
 *
 * Only active when ASSISTANT_SCRIPTED_MODEL=1 AND APP_ENV is not "production" (see service).
 * It lets the browser QA exercise the real services (drafts, batches, upload transport, queue)
 * without spending OpenAI tokens. It produces the SAME Structured Output the real model must
 * produce, and goes through the same validation.
 */
import { ATTITUDES, type AssistantTurn, type Confidentiality, emptyProposal, type ScenarioProposal } from "./contracts";

export type ScriptedContext = {
  text: string;
  attachments: { name: string }[];
  currentScenario: ScenarioProposal | null;
  hasOpenImport: boolean;
  /** Any import card in the conversation (created batch or not). */
  hasImport?: boolean;
  productName: string;
  marketName: string;
};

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
  const base = { scopeKey: null, scenarioTarget: null, scenario: null, importDetails: null } as const;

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
