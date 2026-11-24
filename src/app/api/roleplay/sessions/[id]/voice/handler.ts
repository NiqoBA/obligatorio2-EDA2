import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { clientIp, requireActor } from "@/lib/auth/current";
import { errorMessage, httpStatusFor, isDomainError } from "@/lib/errors";
import type { Actor } from "@/modules/auth/permissions";

/**
 * Shared JSON handler for the voice endpoints: same-origin only, authenticated actor, domain
 * errors mapped to statuses, invalid payloads → 422. Never echoes provider internals.
 */
export async function voiceRoute(
  request: Request,
  params: Promise<{ id: string }>,
  fn: (actor: Actor, sessionId: string, body: unknown, meta: { ipAddress: string | null }) => Promise<unknown>,
) {
  const origin = request.headers.get("origin");
  if (origin && new URL(origin).host !== request.headers.get("host")) {
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  }
  try {
    const actor = await requireActor();
    const { id } = await params;
    const body = await request.json().catch(() => ({}));
    const ipAddress = await clientIp();
    const result = await fn(actor, id, body, { ipAddress });
    return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    if (isDomainError(e)) return NextResponse.json({ error: e.message, code: e.code }, { status: httpStatusFor(e.code) });
    if (e instanceof ZodError) return NextResponse.json({ error: "Datos de voz inválidos" }, { status: 422 });
    console.error("[roleplay-voice]", errorMessage(e));
    return NextResponse.json({ error: "No se pudo completar la operación de voz." }, { status: 500 });
  }
}
