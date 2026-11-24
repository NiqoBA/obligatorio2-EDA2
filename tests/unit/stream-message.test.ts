import { describe, expect, it } from "vitest";
import { JsonStringFieldStream } from "@/modules/learning/stream-message";

function feed(json: string, sizes: number[] | number) {
  const ex = new JsonStringFieldStream("message");
  const parts: string[] = [];
  let i = 0;
  let k = 0;
  while (i < json.length) {
    const n = Array.isArray(sizes) ? sizes[k++ % sizes.length]! : sizes;
    parts.push(ex.push(json.slice(i, i + n)));
    i += n;
  }
  return { text: parts.join(""), parts, ex };
}

const TURN = {
  message: 'Hola "Ana".\nEl puntaje pCR — 95 % — no es certeza.\\ Fin: ✓ é',
  actions: [{ type: "ASK_QUESTION", question: "¿Seguimos?", expectedFocus: null, suggestions: ["Sí"] }],
  usedCardIds: [],
  returnToObjective: true,
};

describe("extracción incremental del campo message", () => {
  it("decodifica igual que JSON.parse con cualquier partición de trozos", () => {
    const json = JSON.stringify(TURN);
    for (const sizes of [1, 2, 3, 7, 64, [1, 5, 2, 13]]) {
      expect(feed(json, sizes as never).text).toBe(TURN.message);
    }
  });

  it("maneja escapes \\uXXXX partidos entre trozos", () => {
    const json = '{"message":"caf\\u00e9 y \\u2014 fin","actions":[]}';
    expect(feed(json, 1).text).toBe("café y — fin");
  });

  it("emite progresivamente (no todo al final)", () => {
    const { parts, ex } = feed(JSON.stringify(TURN), 4);
    const nonEmpty = parts.filter(Boolean);
    expect(nonEmpty.length).toBeGreaterThan(5);
    expect(ex.finished).toBe(true);
  });

  it("ignora un campo message anidado o un valor que contenga la palabra message", () => {
    const json = JSON.stringify({ actions: [{ message: "anidado" }], note: '"message":"falso"', message: "real" });
    expect(feed(json, 3).text).toBe("real");
  });

  it("no emite nada si el campo no aparece", () => {
    expect(feed('{"actions":[]}', 2).text).toBe("");
  });
});
