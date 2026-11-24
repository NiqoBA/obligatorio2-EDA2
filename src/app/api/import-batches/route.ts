import { after, NextResponse } from "next/server";
import { clientIp, requireActor } from "@/lib/auth/current";
import { getEnv } from "@/lib/env";
import { errorMessage, httpStatusFor, isDomainError } from "@/lib/errors";
import { addFilesToBatch } from "@/modules/import/batch-service";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Creating a batch is an Asistente task («Cargar material» / «Generar fichas»): the endpoint that
 * created one directly is retired. Adding files to an existing batch (PUT) stays: it is the
 * transport the Asistente card uses.
 */
export async function POST() {
  return NextResponse.json(
    { error: "Los lotes nuevos se crean desde el Asistente (Cargar material).", assistant: "/gerente/asistente/tarea?tipo=material" },
    { status: 410 },
  );
}

/** Multipart: add one or more files to an existing batch (?batchId=). */
export async function PUT(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (origin && new URL(origin).host !== request.headers.get("host")) {
      return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
    }
    const actor = await requireActor();
    const url = new URL(request.url);
    const batchId = url.searchParams.get("batchId");
    if (!batchId) return NextResponse.json({ error: "Falta batchId" }, { status: 422 });

    const env = getEnv();
    const contentLength = Number(request.headers.get("content-length") ?? 0);
    // Small files only: large ZIPs/docs must use /api/import-batches/uploads (direct/chunked).
    const proxyMax = (env.IMPORT_BATCH_PROXY_MB + 1) * 1024 * 1024;
    if (contentLength > proxyMax) {
      // Client should have used resumable upload; keep a machine code, friendly message.
      return NextResponse.json(
        {
          error: "El archivo es demasiado grande para esta transferencia. Reintentá la carga.",
          code: "USE_DIRECT_UPLOAD",
          limits: {
            proxyMb: env.IMPORT_BATCH_PROXY_MB,
            maxZipMb: env.IMPORT_BATCH_MAX_ZIP_MB,
            maxFileMb: env.IMPORT_BATCH_MAX_FILE_MB,
          },
        },
        { status: 413 },
      );
    }

    const form = await request.formData();
    const files: { filename: string; data: Buffer }[] = [];
    for (const [key, value] of form.entries()) {
      if (key === "files" || key === "file") {
        if (value instanceof File) {
          files.push({ filename: value.name, data: Buffer.from(await value.arrayBuffer()) });
        }
      }
    }
    if (files.length === 0) return NextResponse.json({ error: "Selecciona al menos un archivo" }, { status: 422 });

    // Reject oversized individuals early with a clear message (rest of batch via other requests).
    for (const f of files) {
      const isZip = f.filename.toLowerCase().endsWith(".zip");
      const max = (isZip ? env.IMPORT_BATCH_MAX_ZIP_MB : env.IMPORT_BATCH_MAX_FILE_MB) * 1024 * 1024;
      if (f.data.length > max) {
        return NextResponse.json(
          {
            error: isZip
              ? `El ZIP supera el máximo configurado (${env.IMPORT_BATCH_MAX_ZIP_MB} MB)`
              : `${f.filename} supera el máximo por documento (${env.IMPORT_BATCH_MAX_FILE_MB} MB)`,
            code: "FILE_TOO_LARGE",
            limits: {
              maxZipMb: env.IMPORT_BATCH_MAX_ZIP_MB,
              maxFileMb: env.IMPORT_BATCH_MAX_FILE_MB,
            },
          },
          { status: 413 },
        );
      }
    }

    const result = await addFilesToBatch(actor, batchId, files, { ipAddress: await clientIp() });
    after(() => undefined);
    return NextResponse.json(result, { status: 200 });
  } catch (e) {
    if (isDomainError(e)) return NextResponse.json({ error: e.message, details: e.details }, { status: httpStatusFor(e.code) });
    console.error("[import-batches upload]", errorMessage(e));
    return NextResponse.json({ error: "No se pudieron cargar los archivos" }, { status: 500 });
  }
}
