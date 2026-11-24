import { NextResponse } from "next/server";
import { requireActor } from "@/lib/auth/current";
import { errorMessage, httpStatusFor, isDomainError } from "@/lib/errors";
import { getArtifact } from "@/modules/assistant/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Current state of one assistant card (real batch progress / draft status), for polling. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireActor();
    const { id } = await params;
    return NextResponse.json(await getArtifact(actor, id), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    if (isDomainError(e)) return NextResponse.json({ error: e.message }, { status: httpStatusFor(e.code) });
    console.error("[assistant artifact]", errorMessage(e));
    return NextResponse.json({ error: "No se pudo consultar el estado" }, { status: 500 });
  }
}
