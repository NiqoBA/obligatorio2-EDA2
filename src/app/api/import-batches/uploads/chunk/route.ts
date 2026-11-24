import { NextResponse } from "next/server";
import { requireActor } from "@/lib/auth/current";
import { getEnv } from "@/lib/env";
import { errorMessage, httpStatusFor, isDomainError } from "@/lib/errors";
import { writeUploadChunk } from "@/modules/import/upload-session";

export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * Append one chunk to a resumable upload session.
 * Body is raw binary; query: uploadId, index.
 */
export async function PUT(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (origin && new URL(origin).host !== request.headers.get("host")) {
      return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
    }
    await requireActor();
    const url = new URL(request.url);
    const uploadId = url.searchParams.get("uploadId");
    const index = Number(url.searchParams.get("index"));
    if (!uploadId || !Number.isInteger(index) || index < 0) {
      return NextResponse.json({ error: "Faltan uploadId o index" }, { status: 422 });
    }

    const contentLength = Number(request.headers.get("content-length") ?? 0);
    const maxChunk = (getEnv().IMPORT_BATCH_CHUNK_MB + 1) * 1024 * 1024;
    if (contentLength > maxChunk) {
      return NextResponse.json({ error: "Chunk demasiado grande" }, { status: 413 });
    }

    const data = Buffer.from(await request.arrayBuffer());
    const progress = await writeUploadChunk(uploadId, index, data);
    return NextResponse.json(progress);
  } catch (e) {
    if (isDomainError(e)) {
      return NextResponse.json({ error: e.message, details: e.details }, { status: httpStatusFor(e.code) });
    }
    console.error("[import-upload chunk]", errorMessage(e));
    return NextResponse.json({ error: "No se pudo guardar el chunk" }, { status: 500 });
  }
}
