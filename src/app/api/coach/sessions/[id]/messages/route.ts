import { NextResponse } from "next/server";
import { clientIp, requireActor } from "@/lib/auth/current";
import { errorMessage, httpStatusFor, isDomainError } from "@/lib/errors";
import { isDemoSessionPreferred } from "@/lib/demo-session";
import { getPageScope } from "@/lib/scope";
import { findOwnConsultChat } from "@/modules/learning/coach-consult";
import { type CoachStreamEvent, streamCoachTurn } from "@/modules/learning/coach-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Streamed coach turn as NDJSON (one JSON event per line):
 *   {"type":"user_message","id"} → {"type":"delta","text"}* → {"type":"done","message"} | {"type":"error",...}
 * Deltas are forwarded as the model generates them (no buffering). If the client disconnects,
 * the upstream OpenAI request is aborted and nothing partial is persisted.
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
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Cuerpo inválido" }, { status: 400 });
  }

  // After the session check (actor), the two reads that depend only on the actor run together:
  // the «Coach» conversation (owner/org-filtered) and, for a new chat, the page's authorized
  // product × market. Nothing is written until the service re-checks market access.
  let newChatScope = null;
  let newTrainingScope: { productId: string; marketId: string; isDemo: boolean } | null = null;
  let meta: { ipAddress: string | null } | undefined;
  let chat: Awaited<ReturnType<typeof findOwnConsultChat>>;
  try {
    if ((body as { newConsult?: unknown } | null)?.newConsult === true) {
      let page;
      [chat, page, meta] = await Promise.all([
        findOwnConsultChat(actor, sessionId),
        getPageScope(actor),
        clientIp().then((ipAddress) => ({ ipAddress })),
      ]);
      const s = page?.current;
      newChatScope = s ? { productId: s.productId, marketId: s.marketId, productName: s.productName, marketName: s.marketName } : null;
      if (!newChatScope) return NextResponse.json({ error: "No tenés un producto y mercado asignados." }, { status: 403 });
    } else if ((body as { newTraining?: unknown } | null)?.newTraining === true) {
      // Presentation panel: a training chat created by this same request, on the page's scope.
      let page;
      let isDemo;
      [chat, page, meta, isDemo] = await Promise.all([
        findOwnConsultChat(actor, sessionId),
        getPageScope(actor),
        clientIp().then((ipAddress) => ({ ipAddress })),
        isDemoSessionPreferred(),
      ]);
      const s = page?.current;
      newTrainingScope = s ? { productId: s.productId, marketId: s.marketId, isDemo } : null;
      if (!newTrainingScope) return NextResponse.json({ error: "No tenés un producto y mercado asignados." }, { status: 403 });
    } else {
      chat = await findOwnConsultChat(actor, sessionId);
    }
  } catch (e) {
    if (isDomainError(e)) return NextResponse.json({ error: e.message }, { status: httpStatusFor(e.code) });
    throw e;
  }

  const upstream = new AbortController();
  request.signal.addEventListener("abort", () => upstream.abort(), { once: true });
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const emit = (e: CoachStreamEvent) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
        } catch {
          open = false;
        }
      };
      try {
        await streamCoachTurn(actor, sessionId, body as never, { emit, signal: upstream.signal, newChatScope, newTrainingScope, meta, consultChat: chat });
      } catch (e) {
        const known = isDomainError(e);
        if (!known) console.error("[coach-stream]", errorMessage(e));
        emit({
          type: "error",
          error: known ? (e as Error).message : "Ocurrió un error inesperado. Intentá nuevamente.",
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
