/**
 * QA DOUBLE of the «Coach» model — deterministic, no network, no tokens.
 *
 * Only active when COACH_SCRIPTED_MODEL=1 AND APP_ENV is not "production" (see coach-consult).
 * It lets the browser QA exercise the real Coach (conversations, privacy, retrieval filters,
 * approved-claim rules, streaming UI) without spending OpenAI tokens. Its output goes through the
 * same schema and the same server rules as the real model. Retrieval uses a bag-of-words hash
 * embedding, so QA cards must be embedded with the same function (scripts/qa-coach-seed.ts).
 */
import { createHash } from "node:crypto";
import { EMBEDDING_DIMENSIONS } from "@/db/schema";
import type { ConsultTurn } from "./coach-consult";

export const QA_HASH_EMBEDDING_MODEL = "qa-hash-embedding";

/** Deterministic bag-of-words hashing embedding: texts sharing words are closer. */
export function qaHashEmbedding(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  for (const word of text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").match(/[\p{L}\p{N}]{4,}/gu) ?? []) {
    const h = createHash("md5").update(word).digest();
    v[h.readUInt32BE(0) % EMBEDDING_DIMENSIONS]! += 1;
  }
  const norm = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
  return v.map((x) => x / norm);
}

type Data = {
  scope: { product: string; market: string };
  approvedKnowledge: { cardId: string; title: string; excerpt: string }[];
  evidenceSufficient: boolean;
  approvedCommercialClaims: { claimCode: string; exactText: string }[];
};

const has = (t: string, re: RegExp) => re.test(t.toLowerCase());

export function scriptedConsultData(text: string, data: Data): ConsultTurn {
  const where = `${data.scope.product} · ${data.scope.market}`;
  if (has(text, /\bmi (paciente|cliente)\b|\b(paciente|cliente) (de|con) \d|\bdebería (indicar|pedir)|\bqué hago con (la|el) (paciente|cliente)/)) {
    return {
      intent: "patient_case",
      backedByData: false,
      message: "**El Coach no resuelve casos individuales.** Esa decisión corresponde a quien tiene la responsabilidad profesional.\n\n- Puedo darte la información general aprobada del producto.\n- No compartas datos personales de terceros.",
      shareClaimCodes: [],
      followUps: ["¿Qué mide la prueba?"],
      usedCardIds: [],
    };
  }
  const top = data.evidenceSufficient ? data.approvedKnowledge.slice(0, 2) : [];
  if (has(text, /qu[eé] le (puedo )?dec|decirle|qu[eé] le digo|mensaje para (la|el) (doctora|m[eé]dic)/)) {
    const claim = data.approvedCommercialClaims[0];
    return {
      intent: "what_to_say",
      backedByData: !!claim || top.length > 0,
      message: claim
        ? `**Uso interno:** usalo solo si el cliente pregunta por este punto y respetá las limitaciones obligatorias. (respuesta de prueba)`
        : top.length
          ? `**Uso interno:** ${top[0]!.title}. ${top[0]!.excerpt.slice(0, 160)} (respuesta de prueba)`
          : `No hay respaldo aprobado en ${where} para explicar este punto. Consultalo con tu gerente. (respuesta de prueba)`,
      shareClaimCodes: claim ? [claim.claimCode] : [],
      followUps: ["¿Qué limitaciones tengo que mencionar?"],
      usedCardIds: top.map((k) => k.cardId),
    };
  }
  if (top.length === 0) {
    return {
      intent: "product_question",
      backedByData: false,
      message: `No hay respaldo aprobado para responder esto en ${where}. Consultalo con tu gerente antes de responderle al cliente. (respuesta de prueba)`,
      shareClaimCodes: [],
      followUps: [],
      usedCardIds: [],
    };
  }
  return {
    intent: "product_question",
    backedByData: true,
    message: `**${top[0]!.title}.** ${top[0]!.excerpt.slice(0, 220)}\n\n- Fuente: ficha aprobada de ${where}. (respuesta de prueba)`,
    shareClaimCodes: [],
    followUps: ["¿Qué le puedo decir a la doctora sobre este punto?", "¿Qué limitaciones tiene?"],
    usedCardIds: top.map((k) => k.cardId),
  };
}

/** Streams the scripted turn's JSON in small chunks (same extractor path as the real model). */
export async function scriptedConsultTurn(
  text: string,
  data: Data,
  opts: { onTextDelta: (d: string) => void; signal?: AbortSignal },
): Promise<ConsultTurn> {
  const turn = scriptedConsultData(text, data);
  const json = JSON.stringify(turn);
  for (let i = 0; i < json.length; i += 12) {
    if (opts.signal?.aborted) throw new Error("aborted");
    opts.onTextDelta(json.slice(i, i + 12));
    await new Promise((r) => setTimeout(r, 15));
  }
  return turn;
}
