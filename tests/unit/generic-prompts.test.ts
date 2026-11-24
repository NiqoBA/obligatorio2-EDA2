import { describe, expect, it } from "vitest";
import { spokenLanguage, withLanguage } from "@/lib/latam";
import { ASSISTANT_SYSTEM } from "@/modules/assistant/prompt";
import { EXTRACTION_SYSTEM_PROMPT } from "@/modules/extraction/prompt";
import { COACH_SYSTEM } from "@/modules/learning/coach-service";
import { CONSULT_SYSTEM } from "@/modules/learning/coach-consult";
import { VOICE_RULES } from "@/modules/roleplay/voice/instructions";

/** Any industry: no pharma / HER2DX / clinical assumptions in the AI instructions. */
const DOMAIN = /médic|clínic|científic|HER2|oncolog|paciente|pacient|terapéut|regulatori|bibliogr/i;

describe("prompts generales (cualquier rubro)", () => {
  it.each([
    ["extracción", EXTRACTION_SYSTEM_PROMPT],
    ["asistente", ASSISTANT_SYSTEM],
    ["coach", COACH_SYSTEM],
    ["consulta", CONSULT_SYSTEM],
    ["voz", VOICE_RULES],
  ])("%s sin supuestos de dominio", (_name, prompt) => {
    expect(prompt).not.toMatch(DOMAIN);
  });

  it("el idioma sale del mercado (México queda igual que antes)", () => {
    expect(spokenLanguage("es-MX")).toBe("español de México");
    expect(spokenLanguage("es-UY")).toBe("español de Uruguay");
    expect(spokenLanguage("pt-BR")).toBe("portugués de Brasil");
    expect(spokenLanguage("es-ES")).toBe("español de España");
    expect(spokenLanguage(null)).toBe("español");
    expect(withLanguage(COACH_SYSTEM, "es-AR")).toMatch(/\(español de Argentina\)/);
    expect(withLanguage(COACH_SYSTEM, "es-AR")).not.toContain("{{IDIOMA}}");
  });
});
