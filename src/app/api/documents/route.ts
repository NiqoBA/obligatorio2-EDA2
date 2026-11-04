import { after, NextResponse } from "next/server";
import { clientIp, requireActor } from "@/lib/auth/current";
import { getEnv } from "@/lib/env";
import { errorMessage, httpStatusFor, isDomainError } from "@/lib/errors";
import { uploadDocument, uploadNewVersion } from "@/modules/documents/service";
import { kickJobs } from "@/modules/processing/runner";
import { ZodError } from "zod";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Multipart upload of a document (or of a new version when `documentId` is set).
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

    const documentId = form.get("documentId");
    const result =
      typeof documentId === "string" && documentId
        ? await uploadNewVersion(actor, documentId, upload, meta)
        : await uploadDocument(
            actor,
            {
              productId: String(form.get("productId") ?? ""),
              marketId: String(form.get("marketId") ?? ""),
              title: String(form.get("title") ?? ""),
              documentType: String(form.get("documentType") ?? "") as never,
              confidentiality: String(form.get("confidentiality") ?? "") as never,
              description: String(form.get("description") ?? ""),
            },
            upload,
            meta,
          );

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
