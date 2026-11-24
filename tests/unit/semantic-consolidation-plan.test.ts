import { describe, expect, it } from "vitest";
import {
  EMBEDDING_CALIBRATION,
  THRESHOLDS,
  projectEmbeddingSimilarity,
  type ConsolidatedTargetInput,
  type SemanticCardInput,
  assessPair,
  extractFeatures,
  planSemanticConsolidation,
  semanticKey,
  usageSuggestionFor,
} from "@/modules/import/semantic-consolidation-plan";

const MX = "mx";
let seq = 0;
function card(title: string, mainConcept: string, over: Partial<SemanticCardInput> = {}): SemanticCardInput {
  seq += 1;
  return {
    cardId: `c${seq}`,
    versionId: `v${seq}`,
    marketId: MX,
    title,
    mainConcept,
    introExplanation: "",
    keyPoints: [],
    limitations: [],
    contentType: "scientific_evidence",
    documentType: "publication",
    documentTitle: "Paper",
    hasOpenConflict: false,
    inOpenProposal: false,
    ...over,
  };
}

/** Unrelated cards so TF-IDF has a realistic vocabulary (idf) to work with. */
const FILLER = [
  card("Ki67 y variabilidad entre observadores", "Ki67 aporta información pero con alta variabilidad interobservador."),
  card("Cardiotoxicidad con antraciclinas", "Los esquemas con antraciclinas muestran deterioro de la función ventricular."),
  card("Circuito logístico de envío de muestras", "La muestra se envía en bloque de parafina al laboratorio central.", { contentType: "sop" }),
  card("Precio de referencia del ensayo", "El precio de lista se comunica por el área comercial.", { contentType: "pricing" }),
  card("Genes del amplicón HER2", "El amplicón incluye genes adyacentes a ERBB2 con expresión correlacionada."),
  card("TILs como biomarcador", "Los linfocitos infiltrantes del tumor tienen valor pronóstico en HER2 positivo."),
  card("Calidad de vida en el seguimiento", "Se describen cuestionarios de calidad de vida durante el seguimiento."),
  card("Historia del desarrollo del ensayo", "El ensayo se desarrolló a partir de cohortes retrospectivas europeas."),
];
const plan = (independents: SemanticCardInput[], consolidated: ConsolidatedTargetInput[] = [], opts = {}, marketName = "México") =>
  planSemanticConsolidation({ independents: [...independents, ...FILLER], consolidated, marketId: MX, marketName, options: opts });
const together = (p: ReturnType<typeof plan>, a: SemanticCardInput, b: SemanticCardInput) =>
  p.candidates.some((c) => c.cardIds.includes(a.cardId) && c.cardIds.includes(b.cardId));

describe("segunda pasada semántica · planificador", () => {
  it("agrupa conceptos equivalentes con títulos diferentes", () => {
    const a = card("Puntaje pCR: finalidad, escala y categorías", "El puntaje pCR estima la probabilidad de respuesta patológica completa con terapia neoadyuvante anti-HER2.");
    const b = card("Escala y categorías de la puntuación HER2DX pCR", "La puntuación pCR estima la probabilidad de pCR tras tratamiento neoadyuvante con anti-HER2.");
    const p = plan([a, b]);
    expect(together(p, a, b)).toBe(true);
    expect(p.candidates[0]!.mode).toBe("new");
  });

  it("no fusiona falsos positivos léxicos: subgrupos distintos (riesgo alto vs riesgo bajo)", () => {
    const a = card("Reintegro para clientes de riesgo alto", "El reintegro de la póliza se calcula con la tarifa para clientes de riesgo alto.");
    const b = card("Reintegro para clientes de riesgo bajo", "El reintegro de la póliza se calcula con la tarifa para clientes de riesgo bajo.");
    const p = plan([a, b]);
    expect(together(p, a, b)).toBe(false);
    const g = p.thematicGroups.find((t) => t.cardIds.includes(a.cardId) && t.cardIds.includes(b.cardId));
    expect(g?.reasons.join(" ")).toMatch(/Subgrupos distintos/);
  });

  it("fuentes con nombre en cualquier rubro: plan distinto → advertencia; mismo plan con otra cifra → contradicción", () => {
    const gold = extractFeatures(card("Descuento del plan Gold", "En el plan Gold el descuento anual es 15%."));
    const silver = extractFeatures(card("Descuento del plan Silver", "En el plan Silver el descuento anual es 10%."));
    const gold2 = extractFeatures(card("Descuento anual del plan Gold", "En el plan Gold el descuento anual es 20%."));
    expect(gold.trials).toEqual(new Set(["GOLD"]));
    const distinct = assessPair({ features: gold, contentType: "pricing" }, { features: silver, contentType: "pricing" }, 0.9, "lexical_tfidf");
    expect(distinct.relation).toBe("complementary");
    expect(distinct.warnings.join()).toMatch(/no combinar/);
    const same = assessPair({ features: gold, contentType: "pricing" }, { features: gold2, contentType: "pricing" }, 0.9, "lexical_tfidf");
    expect(same.relation).toBe("contradictory");
    expect(same.reasons.join()).toMatch(/descuento/);
  });

  it("no mezcla hipótesis con conclusiones demostradas", () => {
    const fa = extractFeatures(card("Uso en metastásico", "HER2DX podría orientar decisiones; requiere validación."));
    const fb = extractFeatures(card("Uso en metastásico validado", "HER2DX se asoció de manera significativa con el desenlace."));
    expect(assessPair({ features: fa, contentType: "x" }, { features: fb, contentType: "x" }, 0.9, "lexical_tfidf").relation).toBe(
      "related_distinct",
    );
  });

  it("subgrupos y casos numerados distintos no se fusionan", () => {
    const s1 = extractFeatures(card("Doble bloqueo en el subgrupo pCR alto", "Resultados en pCR-high."));
    const s2 = extractFeatures(card("Quimioterapia en el grupo pCR medio", "Resultados en pCR medio."));
    expect(assessPair({ features: s1, contentType: "x" }, { features: s2, contentType: "x" }, 0.9, "lexical_tfidf").reasons.join()).toMatch(/Subgrupos/);
    const c1 = extractFeatures(card("Caso 3: evolución clínica", "Evolución del caso 3."));
    const c2 = extractFeatures(card("Caso 5: evolución clínica", "Evolución del caso 5."));
    expect(assessPair({ features: c1, contentType: "x" }, { features: c2, contentType: "x" }, 0.9, "lexical_tfidf").reasons.join()).toMatch(/Casos distintos/);
  });

  it("detecta resultados contradictorios del mismo estudio y no los agrupa", () => {
    const a = card("RFI en APT a 10 años", "En el ensayo APT el RFI a 10 años fue 96.3%.");
    const b = card("RFI del ensayo APT a diez años", "En el ensayo APT el RFI a 10 años fue 91.3%.");
    const p = plan([a, b]);
    expect(together(p, a, b)).toBe(false);
    expect(p.contradictions).toEqual([
      expect.objectContaining({ cardIds: expect.arrayContaining([a.cardId, b.cardId]), reason: expect.stringMatching(/rfi/) }),
    ]);
  });

  it("resultados de estudios distintos: complementarias con advertencia de no combinar", () => {
    const fa = extractFeatures(card("pCR en NeoSphere", "En NeoSphere la pCR fue 45.8%."));
    const fb = extractFeatures(card("pCR en TRAIN-2", "En TRAIN-2 la pCR fue 68%."));
    const r = assessPair({ features: fa, contentType: "x" }, { features: fb, contentType: "x" }, 0.9, "lexical_tfidf");
    expect(r.relation).toBe("complementary");
    expect(r.warnings.join()).toMatch(/no combinar/);
  });

  it("evita encadenamiento: A~B y B~C no unen A con C si A y C son incompatibles", () => {
    const a = card("Puntaje y supervivencia en riesgo alto", "El puntaje se asoció con supervivencia en pacientes de riesgo alto HER2 positivo.");
    const b = card("Puntaje y supervivencia", "El puntaje se asoció con supervivencia en pacientes HER2 positivo.");
    const c = card("Puntaje y supervivencia en riesgo bajo", "El puntaje se asoció con supervivencia en pacientes de riesgo bajo HER2 positivo.");
    const p = plan([a, b, c]);
    expect(p.candidates.some((x) => x.cardIds.includes(a.cardId) && x.cardIds.includes(c.cardId))).toBe(false);
  });

  it("ejecución repetida: no re-propone un conjunto ya propuesto", () => {
    const a = card("Componentes biológicos de HER2DX", "HER2DX integra firmas de inmunidad, luminal, proliferación y amplicón HER2.");
    const b = card("Firmas biológicas que componen HER2DX", "HER2DX combina firmas de inmunidad, diferenciación luminal, proliferación y amplicón HER2.");
    const first = plan([a, b]);
    expect(first.candidates).toHaveLength(1);
    const again = plan([a, b], [], { existingProposalKeys: new Set([semanticKey([b.cardId, a.cardId])]) });
    expect(again.candidates).toHaveLength(0);
  });

  it("no vuelve a proponer fichas que la IA ya juzgó no consolidables juntas", () => {
    const a = card("Componentes biológicos de HER2DX", "HER2DX integra firmas de inmunidad, luminal, proliferación y amplicón HER2.");
    const b = card("Firmas biológicas que componen HER2DX", "HER2DX combina firmas de inmunidad, diferenciación luminal, proliferación y amplicón HER2.");
    expect(plan([a, b]).candidates).toHaveLength(1);
    expect(plan([a, b], [], { rejectedSets: [[a.cardId, b.cardId, "otra"]] }).candidates).toHaveLength(0);
  });

  it("propone ampliar una consolidada existente compatible en lugar de crear otra", () => {
    const src = card("Firmas de HER2DX", "HER2DX integra firmas de inmunidad, luminal, proliferación y amplicón HER2.");
    const target: ConsolidatedTargetInput = {
      cardId: "T1",
      versionId: "TV1",
      marketId: MX,
      title: "Propuesta educativa: firmas biológicas de HER2DX",
      mainConcept: "HER2DX integra firmas de inmunidad, diferenciación luminal, proliferación y amplicón HER2.",
      introExplanation: "",
      keyPoints: [],
      contentType: "scientific_evidence",
      sources: [src],
    };
    const nuevo = card("Las cuatro firmas biológicas de HER2DX", "HER2DX integra cuatro firmas: inmunidad, luminal, proliferación y amplicón HER2.");
    const p = plan([nuevo], [target]);
    expect(p.candidates).toEqual([expect.objectContaining({ mode: "extend", extendsCardId: "T1", cardIds: [nuevo.cardId] })]);
  });

  it("no amplía una consolidada si la ficha es incompatible con sus fuentes", () => {
    const src = card("Supervivencia en riesgo alto", "El puntaje se asoció con supervivencia en el grupo de riesgo alto HER2 positivo.");
    const target: ConsolidatedTargetInput = {
      cardId: "T2", versionId: "TV2", marketId: MX,
      title: "Puntaje de riesgo y supervivencia", mainConcept: "El puntaje de riesgo se asoció con supervivencia.",
      introExplanation: "", keyPoints: [], contentType: "scientific_evidence", sources: [src],
    };
    const meta = card("Supervivencia en riesgo bajo", "El puntaje se asoció con supervivencia en el grupo de riesgo bajo HER2 positivo.");
    expect(plan([meta], [target]).candidates.some((c) => c.mode === "extend")).toBe(false);
  });

  it("aísla mercados: nunca usa fichas ni consolidadas de otro mercado", () => {
    const a = card("Componentes de HER2DX", "HER2DX integra 27 genes y variables clínicas.");
    const b = card("Genes y variables de HER2DX", "HER2DX integra 27 genes con variables clínicas.", { marketId: "co" });
    const p = plan([a, b]);
    expect(p.candidates.flatMap((c) => c.cardIds)).not.toContain(b.cardId);
    expect(p.summary.independentAnalyzed).toBe(1 + FILLER.length);
  });

  it("excluye conflictos abiertos, propuestas abiertas y material comercial de otro país", () => {
    const a = card("A", "x", { hasOpenConflict: true });
    const b = card("B", "y", { inOpenProposal: true });
    const c = card("Mensaje comercial", "z", { documentType: "commercial_guide", documentTitle: "Guía comercial Chile" });
    const p = plan([a, b, c]);
    expect(p.excluded.map((e) => e.cardId).sort()).toEqual([a.cardId, b.cardId, c.cardId].sort());
    expect(p.excluded.find((e) => e.cardId === c.cardId)!.reason).toMatch(/otro país/);
  });

  it("«otro país» se define por el mercado del lote, no por un mercado fijo", () => {
    const co = card("Mensaje comercial", "z", { documentType: "commercial_guide", documentTitle: "Guía comercial Colombia" });
    const mx = card("Mensaje comercial", "z", { documentType: "commercial_guide", documentTitle: "Guía comercial México" });
    // Lote de Colombia: su propio material comercial entra; el de México queda fuera.
    const pCo = plan([co, mx], [], {}, "Colombia");
    expect(pCo.excluded.map((e) => e.cardId)).toEqual([mx.cardId]);
    expect(pCo.excluded[0]!.reason).toMatch(/mexic.*Colombia/);
    // Lote de México: al revés.
    const pMx = plan([co, mx], [], {}, "México");
    expect(pMx.excluded.map((e) => e.cardId)).toEqual([co.cardId]);
  });

  it("híbrido: embeddings detectan paráfrasis con poco solapamiento léxico", () => {
    const a = card("Riesgo de recaída tras cirugía", "La herramienta estima la probabilidad de que el tumor vuelva después de operar.");
    const b = card("Pronóstico postoperatorio", "El modelo calcula cuán probable es que la enfermedad reaparezca luego de la intervención.");
    expect(together(plan([a, b]), a, b)).toBe(false); // solo léxico: no lo detecta
    const emb = new Map([
      [a.cardId, [1, 0.05, 0]],
      [b.cardId, [1, 0.0, 0.05]],
    ]);
    const p = plan([a, b], [], { embeddings: emb });
    expect(p.summary.vectorSource).toBe("hybrid_embeddings");
    expect(p.summary.embeddingCoverage.withEmbeddings).toBe(2);
    expect(together(p, a, b)).toBe(true);
  });

  it("híbrido: una similitud de embeddings alta no fusiona subgrupos distintos", () => {
    const a = card("Puntaje en riesgo alto", "El puntaje se asoció con supervivencia en el grupo de riesgo alto.");
    const b = card("Puntaje en riesgo bajo", "El puntaje se asoció con supervivencia en el grupo de riesgo bajo.");
    const emb = new Map([
      [a.cardId, [1, 0, 0]],
      [b.cardId, [1, 0, 0]],
    ]);
    const p = plan([a, b], [], { embeddings: emb });
    expect(together(p, a, b)).toBe(false);
    expect(p.thematicGroups.some((g) => g.cardIds.includes(a.cardId) && g.cardIds.includes(b.cardId))).toBe(true);
  });

  it("híbrido: los pares sin embedding siguen usando la similitud léxica", () => {
    const a = card("Componentes biológicos de HER2DX", "HER2DX integra firmas de inmunidad, luminal, proliferación y amplicón HER2.");
    const b = card("Firmas biológicas que componen HER2DX", "HER2DX combina firmas de inmunidad, diferenciación luminal, proliferación y amplicón HER2.");
    const other = card("Otra ficha", "texto");
    const p = plan([a, b, other], [], { embeddings: new Map([[other.cardId, [0, 1, 0]]]) });
    expect(p.summary.vectorSource).toBe("hybrid_embeddings");
    expect(together(p, a, b)).toBe(true);
  });

  it("proyección de embeddings: umbrales calibrados mapean al umbral léxico", () => {
    expect(projectEmbeddingSimilarity(EMBEDDING_CALIBRATION.candidate)).toBeCloseTo(THRESHOLDS.lexical_tfidf.candidate);
    expect(projectEmbeddingSimilarity(EMBEDDING_CALIBRATION.equivalent)).toBeCloseTo(THRESHOLDS.lexical_tfidf.equivalent);
    expect(projectEmbeddingSimilarity(0.5)).toBe(0);
  });

  it("prioriza equivalentes y luego mayor similitud (orden de proceso con presupuesto corto)", () => {
    const a = card("Muestras TCGA en la biología del puntaje pCR", "Se usaron muestras TCGA para explorar la biología del puntaje pCR.");
    const b = card("Muestras de TCGA en la exploración biológica del puntaje pCR", "Se usaron muestras de TCGA para explorar la biología del puntaje pCR.");
    const c = card("Componentes biológicos de HER2DX", "HER2DX integra firmas de inmunidad, luminal, proliferación y amplicón HER2.");
    const d = card("Firmas biológicas que componen HER2DX", "HER2DX combina firmas de inmunidad, diferenciación luminal, proliferación y amplicón HER2.");
    const p = plan([c, d, a, b]);
    const rank = p.candidates.map((x) => (x.relation === "equivalent" ? 1 : 0));
    expect([...rank].sort((x, y) => y - x)).toEqual(rank);
  });

  it("sugiere clasificación de uso sin autorizar uso comercial", () => {
    expect(usageSuggestionFor(card("a", "b"))).toBe("scientific_educational");
    expect(usageSuggestionFor(card("a", "b", { contentType: "sop" }))).toBe("internal_operational");
    expect(usageSuggestionFor(card("a", "b", { documentType: "commercial_guide" }))).toBe("commercial_pending_authorization");
    expect(usageSuggestionFor(card("a", "b", { documentType: "other" }))).toBe("pending_classification");
  });

  it("estima costo y reducción de cola", () => {
    const a = card("Componentes biológicos de HER2DX", "HER2DX integra firmas de inmunidad, luminal, proliferación y amplicón HER2.");
    const b = card("Firmas biológicas que componen HER2DX", "HER2DX combina firmas de inmunidad, diferenciación luminal, proliferación y amplicón HER2.");
    const p = plan([a, b], [], { queueNow: 50 });
    expect(p.summary.estimatedInputTokens).toBeGreaterThan(1000);
    expect(p.summary.estimatedOutputTokens).toBeGreaterThan(0);
    expect(p.summary.queueAfterIfAllAccepted).toBe(49);
  });
});
