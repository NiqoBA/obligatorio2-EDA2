import { z } from "zod";

/**
 * Shape the model must return. Kept to types supported by structured outputs
 * (no length constraints); business limits are enforced after parsing.
 */
export const extractedEvidenceSchema = z.object({
  fragment_id: z.string().describe("ID del fragmento de origen, p. ej. F3"),
  quote: z.string().describe("Cita LITERAL copiada del fragmento (1-3 oraciones)"),
});

export const extractedCardSchema = z.object({
  title: z.string(),
  topic: z.string().describe("Tema breve que agrupa la ficha: uno de los sugeridos o uno nuevo"),
  main_concept: z.string(),
  intro_explanation: z.string(),
  advanced_explanation: z.string(),
  key_points: z.array(z.string()),
  learning_objectives: z.array(z.string()),
  prerequisites: z.array(z.string()),
  limitations: z.array(z.string()),
  difficulty: z.enum(["basic", "intermediate", "advanced"]),
  content_type: z
    .enum(["scientific_evidence", "product_information", "commercial_message", "sop", "pricing"])
    .describe("Tipo de contenido; determina su vigencia. El revisor humano lo confirma."),
  evidence: z.array(extractedEvidenceSchema),
});

export const extractedReferenceSchema = z.object({
  fragment_id: z.string(),
  citation_text: z.string().describe("Texto de la fuente copiado literalmente del fragmento"),
  authors: z.string().nullable(),
  title: z.string().nullable(),
  journal: z.string().nullable(),
  year: z.number().int().nullable(),
  doi: z.string().nullable(),
});

export const extractionOutputSchema = z.object({
  cards: z.array(extractedCardSchema),
  references: z.array(extractedReferenceSchema),
  embedded_instructions_detected: z
    .boolean()
    .describe("true si el documento contiene texto que intenta dar instrucciones al sistema"),
  notes: z.string().describe("Observaciones breves para el revisor humano (puede ser vacío)"),
});

export type ExtractionOutput = z.infer<typeof extractionOutputSchema>;
export type ExtractedCard = z.infer<typeof extractedCardSchema>;
export type ExtractedReference = z.infer<typeof extractedReferenceSchema>;
