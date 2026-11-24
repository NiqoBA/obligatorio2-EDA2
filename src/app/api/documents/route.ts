import { after, NextResponse } from "next/server";
import { clientIp, requireActor } from "@/lib/auth/current";
import { getEnv } from "@/lib/env";
import { errorMessage, httpStatusFor, isDomainError } from "@/lib/errors";
import { uploadNewVersion } from "@/modules/documents/service";
import { kickJobs } from "@/modules/processing/runner";
import { ZodError } from "zod";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Multipart upload of a new version of an existing document (`documentId`).
 * Uses a Route Handler instead of a Server Action to support files above 1 MB.
 */
export async function POST(request: Request) {
  try {
    // Reject cross-site requests (defense in depth on top of SameSite cookies).
    const origin = request.headers.get("origin");
    if (origin && new URL(origin).host !== request.headers.get("host")) {
      return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
    }
    const actor = await requireActor();
    const contentLength = Number(request.headers.get("content-length") ?? 0);
    if (contentLength > (getEnv().MAX_UPLOAD_MB + 1) * 1024 * 1024) {
      return NextResponse.json({ error: `El archivo supera el máximo permitido (${getEnv().MAX_UPLOAD_MB} MB)` }, { status: 413 });
    }
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "Selecciona un archivo" }, { status: 422 });
    const upload = { filename: file.name, data: Buffer.from(await file.arrayBuffer()) };
    const meta = { ipAddress: await clientIp() };

    // New material is loaded through the Asistente («Cargar material»); this endpoint only takes a
    // new version of an EXISTING document (its detail page).
    const documentId = form.get("documentId");
    if (typeof documentId !== "string" || !documentId) {
      return NextResponse.json(
        { error: "El material nuevo se carga desde el Asistente (Cargar material).", assistant: "/gerente/asistente/tarea?tipo=material" },
        { status: 410 },
      );
    }
    const result = await uploadNewVersion(actor, documentId, upload, meta);

    // Start processing after the response is sent; `pnpm worker` covers restarts.
    after(() => kickJobs());
    return NextResponse.json(result, { status: 201 });
  } catch (e) {
    if (isDomainError(e)) return NextResponse.json({ error: e.message }, { status: httpStatusFor(e.code) });
    if (e instanceof ZodError) return NextResponse.json({ error: e.issues.map((i) => i.message).join(" · ") }, { status: 422 });
    console.error("[upload] error inesperado:", errorMessage(e));
    return NextResponse.json({ error: "No se pudo cargar el documento" }, { status: 500 });
  }
}
