/**
 * Fact detector of a test product built exactly like production (product name + distinctive
 * vocabulary of its approved cards), for pure unit tests that have no database.
 */
import { createFactDetector, productGlossary } from "@/modules/roleplay/statements-generic";

const CARD_TEXTS = [
  "HER2DX integra la expresión de genes del tumor con variables clínicas",
  "Puntaje de riesgo de recaída y probabilidad de respuesta patológica completa (pCR)",
  "IHC e ISH definen el estatus HER2 positivo; HER2DX no los reemplaza",
  "Información pronóstica dentro del grupo HER2 positivo temprano",
];

export const TEST_PRODUCT_DETECTOR = createFactDetector({ productNames: ["HER2DX"], glossary: productGlossary(CARD_TEXTS) });
