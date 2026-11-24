import "server-only";

import { z } from "zod";
import { generateStructured } from "@/modules/ai/registry";
import type { DocumentClassificationProposal } from "@/db/schema/import";

const classificationSchema = z.object({
  documentType: z.string().nullable(),
  productHint: z.string().nullable(),
  marketOriginHint: z.string().nullable(),
  language: z.string().nullable(),
  authorInstitution: z.string().nullable(),
  publishedOn: z.string().nullable(),
  apparentVersion: z.string().nullable(),
  mainTopic: z.string().nullable(),
  audience: z.string().nullable(),
  suggestedConfidentiality: z.enum(["public", "internal", "confidential"]).nullable(),
  category: z.enum(["scientific", "commercial", "operational", "mixed", "unknown"]).nullable(),
  relevanceToProduct: z.enum(["high", "medium", "low", "unknown"]).nullable(),
  needsExtraReview: z.boolean(),
  missingMetadata: z.array(z.string()),
  rationale: z.string(),
});

const SYSTEM = `Sos un clasificador documental para la capacitación de equipos comerciales (cualquier rubro).
Proponés metadatos; NUNCA aprobás contenido ni autorizás uso comercial.
category: scientific = conocimiento del producto o servicio (qué es, cómo funciona, datos y respaldo); commercial = material de venta; operational = procesos y operación; mixed = varios; unknown = no se puede determinar.
suggestedTypes: publication = publicación o informe; scientific_presentation = presentación del producto; product_manual = manual; commercial_guide = guía comercial; sop = procedimiento; faq = preguntas frecuentes; partner_material = material de un socio o proveedor; other = otro.
Si un dato no aparece en el texto, usá null y listalo en missingMetadata.
Un documento de otro país NO implica aprobación para el mercado destino.
Si marketOriginHint sugiere un país distinto al mercado de la tarea, needsExtraReview=true y explicálo en rationale.
Material comercial, mailing, fuerza de ventas o decks de otro mercado: category commercial o mixed y needsExtraReview=true.
Respondé solo con el esquema estructurado.`;

export async function classifyDocumentText(input: {
  organizationId: string;
  productName: string;
  marketName: string;
  filename: string;
  excerpt: string;
  processingJobId?: string;
}): Promise<DocumentClassificationProposal> {
  const { data } = await generateStructured(
    {
      system: SYSTEM,
      user: JSON.stringify({
        product: input.productName,
        market: input.marketName,
        filename: input.filename,
        excerpt: input.excerpt.slice(0, 12000),
        suggestedTypes: [
          "publication",
          "scientific_presentation",
          "product_manual",
          "commercial_guide",
          "sop",
          "faq",
          "partner_material",
          "other",
        ],
      }),
      schema: classificationSchema,
    },
    {
      purpose: "document_classification",
      organizationId: input.organizationId,
      processingJobId: input.processingJobId,
    },
  );
  return data;
}
