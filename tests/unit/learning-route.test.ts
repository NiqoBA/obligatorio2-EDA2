import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LearningRoute, type RouteObjective, type RoutePhase } from "@/components/learning/learning-route";

const PHASES: RoutePhase[] = [0, 1, 2, 3, 4, 5].map((i) => ({ orderIndex: i, code: `fase-${i}`, title: `Título ${i}` }));

/** 20 objectives spread over 6 phases (3,5,4,3,4,1), like the HER2DX draft. */
function objectives(currentIndex: number): RouteObjective[] {
  const perPhase = [3, 5, 4, 3, 4, 1];
  const out: RouteObjective[] = [];
  perPhase.forEach((n, phase) => {
    for (let k = 0; k < n; k++) {
      const idx = out.length;
      out.push({
        id: `o${idx}`,
        code: `F${phase}-0${k + 1}`,
        title: `Objetivo ${idx}`,
        state: idx < currentIndex ? "completed" : idx === currentIndex ? "in_progress" : "pending",
        phaseOrder: phase,
        phaseTitle: `Título ${phase}`,
      });
    }
  });
  return out;
}

const render = (current: number) =>
  renderToStaticMarkup(
    createElement(LearningRoute, { phases: PHASES, objectives: objectives(current), currentObjectiveId: `o${current}` }),
  );

describe("Mi ruta de aprendizaje (acordeón por fases)", () => {
  it("muestra las 6 fases y solo despliega la del objetivo actual", () => {
    const html = render(9); // o9 = 2nd objective of phase 2 (3 + 5 + 1)
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(1);
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(5);
    for (const i of [0, 1, 2, 3, 4, 5]) expect(html).toContain(`Fase ${i}: Título ${i}`);
    // Only the 4 objectives of the open phase are rendered (not the 20).
    expect(html.match(/Objetivo \d+/g)).toHaveLength(4);
    expect(html).toContain('aria-current="step"');
    expect(html).toContain("Actual");
  });

  it("muestra el progreso por fase y total", () => {
    const html = render(9);
    expect(html).toContain("9/20 completados");
    expect(html).toContain(">3/3<"); // phase 0 done
    expect(html).toContain(">5/5<"); // phase 1 done
    expect(html).toContain(">1/4<"); // phase 2: 1 completed
    expect(html).toContain(">0/1<");
  });

  it("botones accesibles: aria-controls apunta al panel desplegado", () => {
    const html = render(0);
    const controls = /aria-expanded="true" aria-controls="([^"]+)"/.exec(html)?.[1];
    expect(controls).toBeTruthy();
    expect(html).toContain(`id="${controls}"`);
    expect(html.match(/<button type="button"/g)).toHaveLength(6);
  });

  it("estados legibles en texto, no solo color", () => {
    const html = renderToStaticMarkup(
      createElement(LearningRoute, {
        phases: PHASES.slice(0, 1),
        objectives: [
          { id: "a", code: "A", title: "Hecho", state: "completed", phaseOrder: 0, phaseTitle: "T" },
          { id: "b", code: "B", title: "Verificado", state: "skipped_check", phaseOrder: 0, phaseTitle: "T" },
          { id: "c", code: "C", title: "Siguiente", state: "pending", phaseOrder: 0, phaseTitle: "T" },
        ],
        currentObjectiveId: "c",
      }),
    );
    expect(html).toContain("Completado");
    expect(html).toContain("Verificado");
    expect(html).toContain("Actual");
  });

  it("si no hay objetivo actual, abre la primera fase con pendientes", () => {
    const html = renderToStaticMarkup(
      createElement(LearningRoute, { phases: PHASES, objectives: objectives(4), currentObjectiveId: null }),
    );
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(1);
    expect(html).toContain("Objetivo 4");
  });
});
