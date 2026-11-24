import { describe, expect, it } from "vitest";
import {
  assistantTurnSchema,
  emptyProposal,
  initialsOf,
  missingImportFields,
  missingScenarioFields,
  normalizeProposal,
  scenarioSlug,
  sendMessageSchema,
  toScenarioServiceInput,
} from "@/modules/assistant/contracts";
import { scriptedTurn } from "@/modules/assistant/scripted-model";
import { createScenarioSchema } from "@/modules/roleplay/scenario-service";
import { JsonStringFieldStream } from "@/modules/learning/stream-message";

const filled = () => ({
  ...emptyProposal(),
  title: "Primera visita",
  specialty: "Oncología médica",
  physicianDisplayName: "Dra. Laura Méndez",
  physicianInitials: "",
  personalitySummary: "Directa",
  consultationContext: "Consultorio",
  visitObjective: "Acordar un seguimiento",
  personalityInternal: "Pide evidencia",
});

describe("contratos del asistente", () => {
  it("campos obligatorios: lo vacío se pregunta, nunca se inventa", () => {
    expect(missingScenarioFields(emptyProposal())).toContain("visitObjective");
    const p = normalizeProposal(filled());
    expect(p.physicianInitials).toBe("LM");
    expect(missingScenarioFields(p)).toEqual([]);
    expect(missingImportFields({ title: "Lote", confidentiality: null })).toEqual(["confidentiality"]);
    expect(missingImportFields({ title: "  ", confidentiality: "internal" })).toEqual(["title"]);
  });

  it("la propuesta completa produce exactamente la entrada del servicio de escenarios (mismo esquema que el formulario)", () => {
    const p = normalizeProposal({ ...filled(), hiddenObjections: [" ¿Evidencia? ", "¿Evidencia?"] });
    const input = { productId: crypto.randomUUID(), marketId: crypto.randomUUID(), slug: scenarioSlug(p.title, crypto.randomUUID()), ...toScenarioServiceInput(p) };
    const parsed = createScenarioSchema.parse(input);
    expect(parsed.hiddenConfig.hiddenObjections).toEqual(["¿Evidencia?"]);
    expect(parsed.publicConfig.visitObjective).toBe("Acordar un seguimiento");
  });

  it("slug determinista y válido (un reintento encuentra el mismo escenario)", () => {
    const id = "0f6ecb7b-03fe-4676-9b53-5136cb7ae5a7";
    expect(scenarioSlug("Primera visita · Oncóloga ESCÉPTICA", id)).toBe("primera-visita-oncologa-esceptica-0f6ecb7b");
    expect(scenarioSlug("Primera visita · Oncóloga ESCÉPTICA", id)).toBe(scenarioSlug("Primera visita · Oncóloga ESCÉPTICA", id));
    expect(scenarioSlug("¡¡!!", id)).toMatch(/^escenario-[a-z0-9]{8}$/);
    expect(initialsOf("Dra. Ana María López")).toBe("AML");
  });

  it("la salida del modelo es estricta: valores fuera del contrato se rechazan", () => {
    const base = scriptedTurn({ text: "Creá una visita con una oncóloga escéptica", attachments: [], currentScenario: null, hasOpenImport: false, productName: "P", marketName: "M" });
    expect(assistantTurnSchema.parse(base).intent).toBe("scenario");
    expect(() => assistantTurnSchema.parse({ ...base, intent: "publish" })).toThrow();
    expect(() => assistantTurnSchema.parse({ ...base, importDetails: { title: "x", confidentiality: "secreto" } })).toThrow();
    expect(() => sendMessageSchema.parse({ clientMessageId: "x", text: "hola" })).toThrow();
  });

  it("la respuesta (primer campo) se puede transmitir mientras se genera el resto", () => {
    const turn = scriptedTurn({ text: "hola", attachments: [], currentScenario: null, hasOpenImport: false, productName: "P", marketName: "M" });
    const json = JSON.stringify(turn);
    const ex = new JsonStringFieldStream("reply");
    let out = "";
    for (let i = 0; i < json.length; i += 5) out += ex.push(json.slice(i, i + 5));
    expect(out).toBe(turn.reply);
  });

  it("doble guionado: no asume confidencialidad y ajusta la propuesta existente", () => {
    const imp = scriptedTurn({ text: "Procesá estos archivos", attachments: [{ name: "a.pdf" }], currentScenario: null, hasOpenImport: false, productName: "P", marketName: "M" });
    expect(imp.importDetails?.confidentiality).toBeNull();
    const soft = scriptedTurn({
      text: "hacela menos confrontativa",
      attachments: [],
      currentScenario: { ...filled(), initialAttitude: "resistant" },
      hasOpenImport: false,
      productName: "P",
      marketName: "M",
    });
    expect(soft.scenarioTarget).toBe("current");
    expect(soft.scenario?.initialAttitude).toBe("skeptical");
    expect(soft.scenario?.hiddenObjections).toEqual([]);
  });
});
