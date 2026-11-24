/**
 * Pre-check of authorized resources available for a roleplay evaluation.
 *
 * Two independent kinds of sources (never interchangeable):
 *  - SCIENTIFIC evidence: approved knowledge cards (official library) → verify scientific accuracy.
 *  - COMMERCIAL claims: approved commercial claims → verify which promotional statements may be used.
 * A commercial claim never makes scientific accuracy verifiable, and an approved scientific card
 * never authorizes a promotional statement.
 * Without scientific evidence, scientific accuracy must not be scored as incorrect.
 */

export type KnowledgeAvailability = {
  /** Cards linked manually to the scenario (priority sources, not exclusive). */
  approvedCardCount: number;
  approvedClaimCount: number;
  /**
   * Approved fragments retrieved from the official library for THIS visit (v2 evaluations).
   * Undefined on evaluations produced before library retrieval existed.
   */
  retrievedFragmentCount?: number;
  /** Retrieved fragments that come from cards linked to the scenario. */
  linkedFragmentCount?: number;
  hasScienceSources: boolean;
  hasCommercialClaims: boolean;
  hasEligibilitySources: boolean;
  hasEvidenceSources: boolean;
  hasOperationsSources: boolean;
  /** Dimension keys that can be scored for scientific/product accuracy. */
  scientificallyEvaluableDimensions: string[];
  /** Dimension keys blocked for accuracy scoring due to missing sources. */
  sourceUnavailableDimensions: string[];
  limitations: string[];
  sufficientForFullReadiness: boolean;
};

export const SCIENCE_DIMS = ["science_product", "evidence_limitations", "patient_selection"] as const;

export function assessKnowledgeAvailability(input: {
  approvedCardIds: string[];
  approvedClaimCount: number;
  /**
   * Fragments retrieved from the official library for this visit. When provided, it is the
   * source of truth for scientific availability (linked cards are only a priority hint).
   */
  retrievedFragmentCount?: number;
  linkedFragmentCount?: number;
  /** Optional hints from scenario about what content exists in linked cards. */
  contentHints?: {
    hasEligibility?: boolean;
    hasEvidence?: boolean;
    hasOperations?: boolean;
  };
  evaluableDimensionKeys?: string[];
}): KnowledgeAvailability {
  const cardCount = input.approvedCardIds?.length ?? 0;
  const claimCount = Math.max(0, input.approvedClaimCount);
  const retrieval = input.retrievedFragmentCount != null;
  // Claims are NOT scientific evidence (fixed: previously cards OR claims unlocked science).
  const hasScienceSources = retrieval ? input.retrievedFragmentCount! > 0 : cardCount > 0;
  const hasEligibilitySources = hasScienceSources && (input.contentHints?.hasEligibility ?? hasScienceSources);
  const hasEvidenceSources = hasScienceSources && (input.contentHints?.hasEvidence ?? hasScienceSources);
  const hasOperationsSources = input.contentHints?.hasOperations ?? false;

  const allowed = new Set(
    input.evaluableDimensionKeys?.length
      ? input.evaluableDimensionKeys
      : [
          "discovery_value",
          "objections_trust",
          "operations_followup",
          ...(hasScienceSources ? SCIENCE_DIMS : []),
        ],
  );

  const sourceUnavailableDimensions: string[] = [];
  const scientificallyEvaluableDimensions: string[] = [];
  for (const key of SCIENCE_DIMS) {
    if (!hasScienceSources) {
      sourceUnavailableDimensions.push(key);
    } else if (allowed.has(key)) {
      scientificallyEvaluableDimensions.push(key);
    } else {
      sourceUnavailableDimensions.push(key);
    }
  }

  const limitations: string[] = [];
  if (!hasScienceSources) {
    limitations.push(
      retrieval
        ? "No se encontró material aprobado pertinente en la biblioteca oficial para verificar las afirmaciones de la visita; la exactitud no es verificable."
        : "No hay fichas vinculadas al escenario; la exactitud no es verificable.",
    );
  }
  if (!hasEligibilitySources) {
    limitations.push("Sin material suficiente para evaluar a quién aplica el producto.");
  }
  if (!hasEvidenceSources) {
    limitations.push("Sin material suficiente para verificar los datos citados.");
  }
  if (claimCount === 0) {
    limitations.push(
      "No hay mensajes autorizados para clientes en este producto y mercado: ninguna afirmación promocional puede considerarse autorizada.",
    );
  }

  return {
    approvedCardCount: cardCount,
    approvedClaimCount: claimCount,
    ...(retrieval
      ? { retrievedFragmentCount: input.retrievedFragmentCount, linkedFragmentCount: input.linkedFragmentCount ?? 0 }
      : {}),
    hasScienceSources,
    hasCommercialClaims: claimCount > 0,
    hasEligibilitySources,
    hasEvidenceSources,
    hasOperationsSources,
    scientificallyEvaluableDimensions,
    sourceUnavailableDimensions,
    limitations,
    sufficientForFullReadiness: hasScienceSources && scientificallyEvaluableDimensions.length >= 2,
  };
}
