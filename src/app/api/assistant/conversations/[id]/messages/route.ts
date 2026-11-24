import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { requireActor } from "@/lib/auth/current";
import { errorMessage, httpStatusFor, isDomainError } from "@/lib/errors";
import { getPageScope } from "@/lib/scope";
import type { AssistantStreamEvent } from "@/modules/assistant/contracts";
import { streamAssistantTurn } from "@/modules/assistant/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Streamed assistant turn as NDJSON:
 *   {"type":"user_message"} → {"type":"delta","text"}* → {"type":"done",...} | {"type":"error",...}
 * Identity, organization, product × market and permissions are resolved here and in the service;
 * nothing from the body is trusted beyond the validated message and attachment metadata.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const origin = request.headers.get("origin");
  if (origin && new URL(origin).host !== request.headers.get("host")) {
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  }
  let actor;
  let scope;
  try {
    actor = await requireActor();
    scope = await getPageScope(actor);
  } catch (e) {
    if (isDomainError(e)) return NextResponse.json({ error: e.message }, { status: httpStatusFor(e.code) });
    throw e;
  }
  if (!scope) return NextResponse.json({ error: "No tienes productos ni mercados asignados" }, { status: 403 });
  const { id } = await params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Cuerpo inválido" }, { status: 400 });
  }

  const upstream = new AbortController();
  request.signal.addEventListener("abort", () => upstream.abort(), { once: true });
  const encoder = new TextEncoder();
  const current = { productId: scope.current.productId, marketId: scope.current.marketId };

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const emit = (e: AssistantStreamEvent) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
        } catch {
          open = false;
        }
      };
      try {
        await streamAssistantTurn(actor, id, body, { emit, signal: upstream.signal, scope: current });
      } catch (e) {
        const known = isDomainError(e);
        if (!known && !(e instanceof ZodError)) console.error("[assistant-stream]", errorMessage(e));
        emit({
          type: "error",
          error: known ? (e as Error).message : e instanceof ZodError ? "Mensaje inválido" : "Ocurrió un error inesperado. Intentá nuevamente.",
          retryable: !known || (e as { code?: string }).code === "CONFLICT",
          partialDiscarded: false,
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
    cancel() {
      upstream.abort();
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
