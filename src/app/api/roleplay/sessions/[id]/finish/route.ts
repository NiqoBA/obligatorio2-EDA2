import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { clientIp, requireActor } from "@/lib/auth/current";
import { errorMessage, httpStatusFor, isDomainError } from "@/lib/errors";
import { finishRoleplaySession } from "@/modules/roleplay/session-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Finish a roleplay visit and stream the REAL evaluation stages as NDJSON:
 *   {"type":"stage","stage":"preparing_evidence"}
 *   {"type":"stage","stage":"evaluating","fragments":n,"statements":n}
 *   {"type":"stage","stage":"generating_report"}
 *   {"type":"done"} | {"type":"error","error","retryable"}
 * No progress percentages are invented. If the client disconnects, the evaluation still completes
 * and persists (the report is there on the next load).
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const origin = request.headers.get("origin");
  if (origin && new URL(origin).host !== request.headers.get("host")) {
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  }
  let actor;
  try {
    actor = await requireActor();
  } catch (e) {
    if (isDomainError(e)) return NextResponse.json({ error: e.message }, { status: httpStatusFor(e.code) });
    throw e;
  }
  const { id: sessionId } = await params;
  const ipAddress = await clientIp();
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const emit = (e: Record<string, unknown>) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
        } catch {
          open = false;
        }
      };
      try {
        await finishRoleplaySession(actor, sessionId, { ipAddress }, { onStage: (s) => emit({ type: "stage", ...s }) });
        revalidatePath(`/roleplays/${sessionId}`);
        revalidatePath("/progreso");
        revalidatePath("/gerente/evaluaciones");
        emit({ type: "done" });
      } catch (e) {
        const known = isDomainError(e);
        if (!known) console.error("[roleplay-finish]", errorMessage(e));
        emit({
          type: "error",
          error: known ? (e as Error).message : "No se pudo completar la evaluación. Tu conversación está guardada; intentá nuevamente.",
          retryable: !known,
        });
      } finally {
        open = false;
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
