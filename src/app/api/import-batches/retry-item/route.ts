import { NextResponse } from "next/server";
import { clientIp, requireActor } from "@/lib/auth/current";
import { errorMessage, httpStatusFor, isDomainError } from "@/lib/errors";
import { retryBatchItem } from "@/modules/import/batch-service";

export const runtime = "nodejs";
export const maxDuration = 120;

/** Re-queue a single needs_attention / failed item (replacement files go through the Asistente). */
export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (origin && new URL(origin).host !== request.headers.get("host")) {
      return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
    }
    const actor = await requireActor();
    const form = await request.formData();
    const itemId = String(form.get("itemId") ?? "");
    if (!itemId) return NextResponse.json({ error: "Falta itemId" }, { status: 422 });

    // A NEW file is loaded through the Asistente with the batch as context; here an item is only re-queued.
    const fileValue = form.get("file");
    if (fileValue instanceof File && fileValue.size > 0) {
      return NextResponse.json(
        { error: "El archivo nuevo se carga desde el Asistente, con el lote como contexto." },
        { status: 410 },
      );
    }

    const detail = await retryBatchItem(actor, itemId, null, { ipAddress: await clientIp() });
    return NextResponse.json(detail);
  } catch (e) {
    if (isDomainError(e)) {
      return NextResponse.json({ error: e.message, details: e.details }, { status: httpStatusFor(e.code) });
    }
    console.error("[import-retry-item]", errorMessage(e));
    return NextResponse.json({ error: "No se pudo reintentar el ítem" }, { status: 500 });
  }
}
