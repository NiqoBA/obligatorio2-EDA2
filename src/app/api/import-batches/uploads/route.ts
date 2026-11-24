import { NextResponse } from "next/server";
import { clientIp, requireActor } from "@/lib/auth/current";
import { errorMessage, httpStatusFor, isDomainError } from "@/lib/errors";
import { addUploadedBufferToBatch, getImportBatchDetail } from "@/modules/import/batch-service";
import { getImportUploadLimits } from "@/modules/import/limits";
import {
  abortUploadSession,
  createUploadSession,
  finalizeUploadSession,
  getUploadProgress,
} from "@/modules/import/upload-session";
import { ZodError, z } from "zod";

export const runtime = "nodejs";
export const maxDuration = 300;

const initSchema = z.object({
  batchId: z.string().uuid(),
  filename: z.string().min(1).max(260),
  sizeBytes: z.number().int().positive(),
  contentType: z.string().max(120).optional(),
  resumeUploadId: z.string().uuid().optional(),
});

/** Limits (no uploadId) or progress for a session (?uploadId=). */
export async function GET(request: Request) {
  try {
    await requireActor();
    const uploadId = new URL(request.url).searchParams.get("uploadId");
    if (uploadId) {
      const progress = await getUploadProgress(uploadId);
      return NextResponse.json(progress);
    }
    return NextResponse.json(getImportUploadLimits());
  } catch (e) {
    if (isDomainError(e)) return NextResponse.json({ error: e.message }, { status: httpStatusFor(e.code) });
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }
}

/** Start or resume an upload session. */
export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (origin && new URL(origin).host !== request.headers.get("host")) {
      return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
    }
    const actor = await requireActor();
    const body = initSchema.parse(await request.json());
    const detail = await getImportBatchDetail(actor, body.batchId);
    if (!["draft", "uploading"].includes(detail.batch.status)) {
      return NextResponse.json({ error: "El lote ya no acepta archivos nuevos" }, { status: 409 });
    }

    const session = await createUploadSession({
      batchId: body.batchId,
      organizationId: actor.organizationId,
      filename: body.filename,
      sizeBytes: body.sizeBytes,
      contentType: body.contentType,
      resumeUploadId: body.resumeUploadId,
    });

    const expected = Math.ceil(session.sizeBytes / session.chunkSize);
    const received = [...session.receivedChunks].sort((a, b) => a - b);
    let nextMissing: number | null = null;
    for (let i = 0; i < expected; i++) {
      if (!session.receivedChunks.has(i)) {
        nextMissing = i;
        break;
      }
    }

    return NextResponse.json(
      {
        uploadId: session.id,
        mode: session.mode,
        chunkSize: session.chunkSize,
        storageKey: session.storageKey,
        signedUrl: session.signedUrl,
        token: session.token,
        path: session.path,
        limits: session.limits,
        resumed: session.resumed,
        received,
        expected,
        nextMissing,
      },
      { status: session.resumed ? 200 : 201 },
    );
  } catch (e) {
    if (isDomainError(e)) {
      return NextResponse.json({ error: e.message, details: e.details }, { status: httpStatusFor(e.code) });
    }
    if (e instanceof ZodError) {
      return NextResponse.json({ error: e.issues.map((i) => i.message).join(" · ") }, { status: 422 });
    }
    console.error("[import-upload init]", errorMessage(e));
    return NextResponse.json({ error: "No se pudo iniciar la carga" }, { status: 500 });
  }
}

const completeSchema = z.object({
  uploadId: z.string().uuid(),
  batchId: z.string().uuid(),
});

/** Finalize session → expand ZIP / register documents (no AI). */
export async function PUT(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (origin && new URL(origin).host !== request.headers.get("host")) {
      return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
    }
    const actor = await requireActor();
    const body = completeSchema.parse(await request.json());
    const finalized = await finalizeUploadSession(body.uploadId);
    const result = await addUploadedBufferToBatch(
      actor,
      body.batchId,
      { filename: finalized.filename, data: finalized.data },
      { ipAddress: await clientIp() },
    );
    return NextResponse.json({
      ...result,
      sha256: finalized.sha256,
      sizeBytes: finalized.sizeBytes,
      storageKey: finalized.storageKey,
    });
  } catch (e) {
    if (isDomainError(e)) {
      return NextResponse.json({ error: e.message, details: e.details }, { status: httpStatusFor(e.code) });
    }
    if (e instanceof ZodError) {
      return NextResponse.json({ error: e.issues.map((i) => i.message).join(" · ") }, { status: 422 });
    }
    console.error("[import-upload complete]", errorMessage(e));
    return NextResponse.json({ error: "No se pudo finalizar la carga" }, { status: 500 });
  }
}

/** Abort a pending upload session. */
export async function DELETE(request: Request) {
  try {
    await requireActor();
    const url = new URL(request.url);
    const uploadId = url.searchParams.get("uploadId");
    if (!uploadId) return NextResponse.json({ error: "Falta uploadId" }, { status: 422 });
    await abortUploadSession(uploadId);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (isDomainError(e)) return NextResponse.json({ error: e.message }, { status: httpStatusFor(e.code) });
    return NextResponse.json({ error: "No se pudo cancelar" }, { status: 500 });
  }
}
