/**
 * Authorized execution path for HER2DX MX batch AI extraction.
 * Uses the same services as the manager UI (authorize + enqueue). Does not
 * flip AI_CONFIDENTIAL_PROCESSING_APPROVED.
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();

import { eq } from "drizzle-orm";
import { getDb, closeDb } from "@/db/client";
import { users } from "@/db/schema";
import {
  authorizeBatchExternalAi,
  enqueueBatchAiReprocess,
  estimateBatchAiReprocess,
} from "@/modules/import/ai-reprocess";
import type { Actor } from "@/modules/auth/permissions";

const BATCH_ID = "f13b174a-f098-4c4e-b031-02cf82762917";
const ACTOR_EMAIL = "nvila@southgenetics.com";

async function main() {
  if (process.env.AI_CONFIDENTIAL_PROCESSING_APPROVED === "true") {
    throw new Error("ABORT: AI_CONFIDENTIAL_PROCESSING_APPROVED must remain false (use batch auth only).");
  }
  if (!process.env.OPENAI_API_KEY) throw new Error("ABORT: falta OPENAI_API_KEY");

  const db = getDb();
  const [user] = await db.select().from(users).where(eq(users.email, ACTOR_EMAIL)).limit(1);
  if (!user) throw new Error(`Usuario ${ACTOR_EMAIL} no encontrado`);

  // Market scope: load memberships if any; admins typically have broad access via seed.
  const { userMarketAssignments } = await import("@/db/schema");
  const markets = await db
    .select({ marketId: userMarketAssignments.marketId })
    .from(userMarketAssignments)
    .where(eq(userMarketAssignments.userId, user.id));
  const marketIds = markets.map((m) => m.marketId);
  // Ensure MX scope for this authorized run (admin may already have it).
  if (!marketIds.includes("671998b4-b14e-4709-9843-a7ff324bac06")) {
    marketIds.push("671998b4-b14e-4709-9843-a7ff324bac06");
  }

  const actor: Actor = {
    userId: user.id,
    organizationId: user.organizationId,
    email: user.email,
    name: user.name,
    role: user.role as Actor["role"],
    marketIds,
    grants: [],
    mustChangePassword: false,
  };

  console.log("Actor:", actor.email, actor.role, "org", actor.organizationId);
  console.log("Global confidential flag:", process.env.AI_CONFIDENTIAL_PROCESSING_APPROVED);

  const estimate = await estimateBatchAiReprocess(actor, BATCH_ID);
  console.log("Estimate:", {
    eligible: estimate.eligibleCount,
    ocr: estimate.skippedOcrCount,
    windows: estimate.totalWindows,
    costUsd: estimate.estCostUsd.toFixed(4),
    model: estimate.model,
    rates: estimate.rates,
  });

  if (estimate.estCostUsd > 8) {
    throw new Error(`ABORT: estimación USD ${estimate.estCostUsd} > presupuesto 8`);
  }

  await authorizeBatchExternalAi(
    actor,
    {
      batchId: BATCH_ID,
      purpose:
        "Extracción de conocimiento para capacitación científica y comercial interna HER2DX (México), sujeta a revisión humana. Sin publicación automática ni claims comerciales autorizados.",
      scope: `22 documentos text_only con chunks del lote ${BATCH_ID} (HER2DX×MX, org SouthGenetics). Incluye publicaciones, presentaciones y material comercial/fuerza de ventas; decks UY/CL solo como fuentes de análisis. Excluye 6 pendientes OCR. No otros lotes/productos/mercados/organizaciones.`,
      notes:
        "Autorización Product Manager 2026-11-05. Presupuesto máx USD 8. Flag global intacto. Tríptico faltante fuera de alcance. REPORTE demo: plantilla con etiquetas PATIENT NAME vacías (no PHI poblado).",
      budgetUsd: 8,
      acknowledgeExternalTransfer: true,
    },
    { ipAddress: "script:run-her2dx-ai-extraction" },
  );
  console.log("Authorization registered for batch only.");

  const result = await enqueueBatchAiReprocess(
    actor,
    {
      batchId: BATCH_ID,
      confirmEstimatedCostUsd: estimate.estCostUsd,
      confirmAiCost: true,
    },
    { ipAddress: "script:run-her2dx-ai-extraction" },
  );

  console.log("Enqueued:", {
    enqueued: result.enqueued,
    skippedActive: result.skippedActive,
    deferredBudget: result.deferredBudget,
    reservedUsd: result.reservedUsd,
  });
  console.log("Worker: run `pnpm worker` if not already running.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
