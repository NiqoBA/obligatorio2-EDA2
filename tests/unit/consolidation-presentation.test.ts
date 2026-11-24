import { describe, expect, it } from "vitest";
import {
  ORIGINAL_REF_PENDING_LABEL,
  classifyDocumentTier,
  dedupeAndClassifyReferences,
  dedupeEvidence,
  looksLikeScientificClaim,
  mapClaimsToEvidence,
  originalReferencePending,
  resolveThemeFields,
  suggestThemeFromTitle,
} from "@/modules/import/consolidation-presentation";

describe("consolidation presentation quality", () => {
  it("distingue temática sugerida de afirmación científica", () => {
    const claim =
      "Las presentaciones reportan un RFI de 96.3% a 10 años para APT. El dato de ATEMPT, 98.3% a 5 años, corresponde a otro ensayo.";
    expect(looksLikeScientificClaim(claim)).toBe(true);
    expect(looksLikeScientificClaim("Ensayos APT / ATEMPT")).toBe(false);

    const fields = resolveThemeFields({
      title: "Propuesta educativa: RFI reportado en APT y contexto separado de ATEMPT",
      mainConcept: claim,
    });
    expect(fields.scientificClaim).toBe(claim);
    expect(fields.themeSuggested).toBe(true);
    expect(fields.theme).toMatch(/APT/);
    expect(fields.theme).toMatch(/ATEMPT|RFI/);
    expect(looksLikeScientificClaim(fields.theme)).toBe(false);
    expect(fields.theme).not.toMatch(/96\.3%/);
  });

  it("usa themeLabel explícito del revisor sin reescribir el claim", () => {
    const fields = resolveThemeFields({
      themeLabel: "Ensayos APT/ATEMPT",
      subthemeLabel: "RFI reportado",
      title: "Propuesta educativa: RFI reportado en APT y contexto separado de ATEMPT",
      mainConcept: "Las presentaciones reportan un RFI de 96.3% a 10 años para APT.",
    });
    expect(fields.theme).toBe("Ensayos APT/ATEMPT");
    expect(fields.subtheme).toBe("RFI reportado");
    expect(fields.themeSuggested).toBe(false);
    expect(fields.scientificClaim).toContain("96.3%");
  });

  it("suggestThemeFromTitle no inventa resultados", () => {
    expect(suggestThemeFromTitle("Propuesta educativa: población y desenlace principal del ensayo APT")).toBe("APT");
    expect(suggestThemeFromTitle("Propuesta educativa: RFI reportado en APT y contexto separado de ATEMPT")).toBe("RFI · APT · ATEMPT");
    // Any industry: names in the title, never a result sentence.
    expect(suggestThemeFromTitle("Propuesta educativa: descuentos del plan Gold-2 para agencias")).toBe("Gold-2");
  });

  it("deduplica citas idénticas conservando IDs de trazabilidad", () => {
    const deduped = dedupeEvidence([
      {
        id: "e1",
        cardVersionId: "v1",
        kind: "document_chunk",
        quote: "10-year RFI 96.3% (APT trial)",
        locator: "p. 36",
        chunkId: "c1",
        referenceId: null,
      },
      {
        id: "e2",
        cardVersionId: "v2",
        kind: "document_chunk",
        quote: "10-year RFI 96.3% (APT trial)",
        locator: "p. 36",
        chunkId: "c2",
        referenceId: null,
      },
      {
        id: "e3",
        cardVersionId: "v1",
        kind: "document_chunk",
        quote: "5-year RFI 98.3% (ATEMPT trial)",
        locator: "p. 36",
        chunkId: "c1",
        referenceId: null,
      },
    ]);
    expect(deduped).toHaveLength(2);
    const apt = deduped.find((e) => e.quote.includes("96.3"));
    expect(apt?.occurrenceCount).toBe(2);
    expect(apt?.evidenceIds).toEqual(["e1", "e2"]);
    expect(apt?.cardVersionIds).toEqual(["v1", "v2"]);
  });

  it("separa bibliografía vinculada de mencionada y deduplica", () => {
    const refs = dedupeAndClassifyReferences({
      references: [
        {
          id: "r1",
          citationText: "Tolaney et al. APT trial NEJM",
          doi: null,
          year: 2015,
          documentVersionId: "d1",
          isVerified: false,
        },
        {
          id: "r2",
          citationText: "Tolaney et al. APT trial NEJM",
          doi: null,
          year: 2015,
          documentVersionId: "d2",
          isVerified: false,
        },
        {
          id: "r3",
          citationText: "Cancer Genome Atlas Network Nature 2012",
          doi: null,
          year: 2012,
          documentVersionId: "d1",
          isVerified: false,
        },
      ],
      linkedReferenceIds: new Set(["r1"]),
      verifiedOriginalReferenceId: null,
    });
    expect(refs).toHaveLength(2);
    const linked = refs.find((r) => r.citationText.includes("Tolaney"));
    expect(linked?.role).toBe("linked_to_evidence");
    expect(linked?.occurrenceCount).toBe(2);
    expect(refs.find((r) => r.citationText.includes("Cancer Genome"))?.role).toBe("mentioned_only");
  });

  it("mapea afirmaciones a citas y marca presentaciones secundarias como pendientes", () => {
    const evidence = dedupeEvidence([
      {
        id: "e1",
        cardVersionId: "v1",
        kind: "document_chunk",
        quote: "10-year RFI 96.3% (APT trial)",
        locator: "p. 36",
        chunkId: "c1",
        referenceId: null,
      },
    ]);
    const support = mapClaimsToEvidence(
      [
        {
          text: "APT: RFI reportado de 96.3% a 10 años; 51% con tumores >1.0 cm.",
          kind: "key_point",
        },
        { text: "Afirmación sin respaldo textual en las fichas.", kind: "key_point" },
      ],
      evidence,
    );
    expect(support[0]!.supportStatus).not.toBe("unlinked");
    expect(support[0]!.supportingEvidenceKeys.length).toBeGreaterThan(0);
    expect(support[1]!.supportStatus).toBe("unlinked");

    expect(classifyDocumentTier("scientific_presentation")).toBe("secondary_presentation");
    expect(classifyDocumentTier("publication")).toBe("primary_publication");
    expect(
      originalReferencePending({
        documentTiers: ["secondary_presentation", "secondary_presentation"],
        linkedBibliographicCount: 0,
        verifiedOriginalReferenceId: null,
      }),
    ).toBe(true);
    expect(ORIGINAL_REF_PENDING_LABEL).toContain("pendiente de verificación");
    expect(
      originalReferencePending({
        documentTiers: ["secondary_presentation"],
        linkedBibliographicCount: 0,
        verifiedOriginalReferenceId: "ref-verified",
      }),
    ).toBe(false);
  });
});
