/**
 * Resumable upload sessions for import batches.
 * Large files never go through a single Next.js multipart body.
 * Chunks are persisted on disk so transfers survive process hiccups.
 */
import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { getEnv } from "@/lib/env";
import { DomainError } from "@/lib/errors";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getStorage } from "@/modules/storage";
import { getImportUploadLimits } from "./limits";

export type UploadSessionMode = "signed" | "chunked";

export type UploadSession = {
  id: string;
  batchId: string;
  organizationId: string;
  filename: string;
  sizeBytes: number;
  contentType: string;
  storageKey: string;
  mode: UploadSessionMode;
  chunkSize: number;
  receivedChunks: Set<number>;
  createdAt: number;
  signedUrl?: string;
  token?: string;
  path?: string;
};

type SessionMeta = Omit<UploadSession, "receivedChunks" | "signedUrl" | "token" | "path"> & {
  receivedChunks: number[];
};

const sessions = new Map<string, UploadSession>();
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;

function purgeExpired() {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (now - s.createdAt > SESSION_TTL_MS) sessions.delete(id);
  }
}

function stagingRoot(): string {
  return path.resolve(getEnv().STORAGE_LOCAL_DIR, "_upload_sessions");
}

function chunkPath(sessionId: string, index: number): string {
  return path.join(stagingRoot(), sessionId, `part-${String(index).padStart(5, "0")}`);
}

function metaPath(sessionId: string): string {
  return path.join(stagingRoot(), sessionId, "meta.json");
}

function assertSafeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "archivo";
  return base.replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(0, 200) || "archivo";
}

async function persistMeta(s: UploadSession): Promise<void> {
  const meta: SessionMeta = {
    id: s.id,
    batchId: s.batchId,
    organizationId: s.organizationId,
    filename: s.filename,
    sizeBytes: s.sizeBytes,
    contentType: s.contentType,
    storageKey: s.storageKey,
    mode: s.mode,
    chunkSize: s.chunkSize,
    createdAt: s.createdAt,
    receivedChunks: [...s.receivedChunks].sort((a, b) => a - b),
  };
  await mkdir(path.join(stagingRoot(), s.id), { recursive: true });
  const tmp = `${metaPath(s.id)}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(meta), { mode: 0o600 });
  await rename(tmp, metaPath(s.id));
}

async function hydrateReceivedFromDisk(sessionId: string): Promise<Set<number>> {
  const dir = path.join(stagingRoot(), sessionId);
  try {
    const names = await readdir(dir);
    const set = new Set<number>();
    for (const n of names) {
      const m = /^part-(\d+)$/.exec(n);
      if (m) set.add(Number(m[1]));
    }
    return set;
  } catch {
    return new Set();
  }
}

async function loadSession(uploadId: string): Promise<UploadSession | undefined> {
  purgeExpired();
  const cached = sessions.get(uploadId);
  if (cached) {
    // Re-scan disk in case another worker wrote chunks.
    const disk = await hydrateReceivedFromDisk(uploadId);
    for (const i of disk) cached.receivedChunks.add(i);
    return cached;
  }
  try {
    const raw = await readFile(metaPath(uploadId), "utf8");
    const meta = JSON.parse(raw) as SessionMeta;
    if (Date.now() - meta.createdAt > SESSION_TTL_MS) {
      await rm(path.join(stagingRoot(), uploadId), { recursive: true, force: true }).catch(() => undefined);
      return undefined;
    }
    const received = await hydrateReceivedFromDisk(uploadId);
    for (const i of meta.receivedChunks ?? []) received.add(i);
    const session: UploadSession = {
      ...meta,
      receivedChunks: received,
    };
    sessions.set(uploadId, session);
    return session;
  } catch {
    return undefined;
  }
}

export async function createUploadSession(input: {
  batchId: string;
  organizationId: string;
  filename: string;
  sizeBytes: number;
  contentType?: string;
  /** Resume an existing chunked session when fingerprint matches. */
  resumeUploadId?: string;
}): Promise<UploadSession & { limits: ReturnType<typeof getImportUploadLimits>; resumed: boolean }> {
  purgeExpired();
  const limits = getImportUploadLimits();
  const filename = assertSafeFilename(input.filename);
  const lower = filename.toLowerCase();
  const isZip = lower.endsWith(".zip");
  const maxBytes = isZip ? limits.maxZipBytes : limits.maxFileBytes;

  if (input.sizeBytes <= 0) throw new DomainError("VALIDATION", "Archivo vacío");
  if (input.sizeBytes > maxBytes) {
    throw new DomainError(
      "VALIDATION",
      isZip
        ? `El ZIP supera el máximo configurado (${limits.maxZipMb} MB).`
        : `El archivo supera el máximo por documento (${limits.maxFileMb} MB).`,
      { maxBytes, sizeBytes: input.sizeBytes, kind: isZip ? "zip" : "file" },
    );
  }

  if (input.resumeUploadId) {
    const existing = await loadSession(input.resumeUploadId);
    if (
      existing &&
      existing.batchId === input.batchId &&
      existing.organizationId === input.organizationId &&
      existing.filename === filename &&
      existing.sizeBytes === input.sizeBytes &&
      existing.mode === "chunked"
    ) {
      return { ...existing, limits, resumed: true };
    }
  }

  const id = randomUUID();
  const storageKey = `staging/${input.organizationId}/${input.batchId}/${id}/${filename}`;
  const chunkSize = getEnv().IMPORT_BATCH_CHUNK_MB * 1024 * 1024;
  const contentType = input.contentType || (isZip ? "application/zip" : "application/octet-stream");

  // ZIPs and large files always use chunked (never store whole ZIP in documents bucket).
  let mode: UploadSessionMode = "chunked";
  let signedUrl: string | undefined;
  let token: string | undefined;
  let pathName: string | undefined;

  const preferSigned =
    getEnv().STORAGE_DRIVER === "supabase" &&
    !isZip &&
    input.sizeBytes > limits.useDirectUploadAboveBytes &&
    input.sizeBytes <= limits.maxFileBytes;

  if (preferSigned) {
    try {
      const client = getSupabaseAdmin();
      const { data, error } = await client.storage
        .from(getEnv().SUPABASE_STORAGE_BUCKET)
        .createSignedUploadUrl(storageKey);
      if (!error && data) {
        mode = "signed";
        signedUrl = data.signedUrl;
        token = data.token;
        pathName = data.path;
      }
    } catch {
      mode = "chunked";
    }
  }

  const session: UploadSession = {
    id,
    batchId: input.batchId,
    organizationId: input.organizationId,
    filename,
    sizeBytes: input.sizeBytes,
    contentType,
    storageKey,
    mode,
    chunkSize,
    receivedChunks: new Set(),
    createdAt: Date.now(),
    signedUrl,
    token,
    path: pathName,
  };
  sessions.set(id, session);
  if (mode === "chunked") await persistMeta(session);

  return { ...session, limits, resumed: false };
}

export async function getUploadSession(uploadId: string): Promise<UploadSession> {
  const s = await loadSession(uploadId);
  if (!s) throw new DomainError("NOT_FOUND", "Sesión de carga expirada o inexistente. Reintentá la subida.");
  return s;
}

export async function getUploadProgress(uploadId: string): Promise<{
  uploadId: string;
  filename: string;
  sizeBytes: number;
  chunkSize: number;
  mode: UploadSessionMode;
  received: number[];
  expected: number;
  nextMissing: number | null;
}> {
  const s = await getUploadSession(uploadId);
  const expected = Math.ceil(s.sizeBytes / s.chunkSize);
  const received = [...s.receivedChunks].sort((a, b) => a - b);
  let nextMissing: number | null = null;
  for (let i = 0; i < expected; i++) {
    if (!s.receivedChunks.has(i)) {
      nextMissing = i;
      break;
    }
  }
  return {
    uploadId: s.id,
    filename: s.filename,
    sizeBytes: s.sizeBytes,
    chunkSize: s.chunkSize,
    mode: s.mode,
    received,
    expected,
    nextMissing,
  };
}

export async function writeUploadChunk(
  uploadId: string,
  index: number,
  data: Buffer,
): Promise<{ received: number; expected: number; nextMissing: number | null }> {
  const s = await getUploadSession(uploadId);
  if (s.mode !== "chunked") throw new DomainError("INVALID_STATE", "Esta sesión espera carga directa a Storage");
  if (index < 0 || !Number.isInteger(index)) throw new DomainError("VALIDATION", "Índice de chunk inválido");
  if (data.length === 0) throw new DomainError("VALIDATION", "Chunk vacío");
  if (data.length > s.chunkSize + 1024) {
    throw new DomainError("VALIDATION", `Chunk supera el tamaño máximo (${Math.round(s.chunkSize / 1024 / 1024)} MB)`);
  }
  const expectedChunks = Math.ceil(s.sizeBytes / s.chunkSize);
  if (index >= expectedChunks) throw new DomainError("VALIDATION", "Índice de chunk fuera de rango");

  // Idempotent: re-writing the same chunk is OK (resume / retry).
  const full = chunkPath(uploadId, index);
  await mkdir(path.dirname(full), { recursive: true });
  const tmp = `${full}.${randomUUID()}.tmp`;
  await writeFile(tmp, data, { mode: 0o600 });
  await rename(tmp, full);
  s.receivedChunks.add(index);
  await persistMeta(s);

  let nextMissing: number | null = null;
  for (let i = 0; i < expectedChunks; i++) {
    if (!s.receivedChunks.has(i)) {
      nextMissing = i;
      break;
    }
  }
  return { received: s.receivedChunks.size, expected: expectedChunks, nextMissing };
}

/** Assemble chunked parts or verify signed upload, return file buffer + sha256. */
export async function finalizeUploadSession(uploadId: string): Promise<{
  filename: string;
  data: Buffer;
  sha256: string;
  storageKey: string;
  sizeBytes: number;
}> {
  const s = await getUploadSession(uploadId);
  let data: Buffer;

  if (s.mode === "chunked") {
    const expectedChunks = Math.ceil(s.sizeBytes / s.chunkSize);
    for (let i = 0; i < expectedChunks; i++) {
      if (!s.receivedChunks.has(i)) {
        throw new DomainError("VALIDATION", `Falta el chunk ${i}. Reanudá la carga desde ahí.`, {
          missingChunk: i,
          received: [...s.receivedChunks].sort((a, b) => a - b),
        });
      }
    }
    const parts: Buffer[] = [];
    let total = 0;
    for (let i = 0; i < expectedChunks; i++) {
      const part = await readFile(chunkPath(uploadId, i));
      total += part.length;
      if (total > s.sizeBytes + s.chunkSize) {
        throw new DomainError("VALIDATION", "Tamaño ensamblado inconsistente con la sesión");
      }
      parts.push(part);
    }
    data = Buffer.concat(parts);
    if (data.length !== s.sizeBytes) {
      throw new DomainError(
        "VALIDATION",
        `Tamaño recibido (${data.length}) no coincide con el declarado (${s.sizeBytes})`,
      );
    }
    if (!s.filename.toLowerCase().endsWith(".zip")) {
      await getStorage().put(s.storageKey, data, s.contentType);
    }
  } else {
    data = await getStorage().get(s.storageKey);
    if (data.length !== s.sizeBytes) {
      throw new DomainError(
        "VALIDATION",
        `Tamaño en Storage (${data.length}) no coincide con el declarado (${s.sizeBytes})`,
      );
    }
  }

  const sha256 = createHash("sha256").update(data).digest("hex");
  sessions.delete(uploadId);
  await rm(path.join(stagingRoot(), uploadId), { recursive: true, force: true }).catch(() => undefined);

  return { filename: s.filename, data, sha256, storageKey: s.storageKey, sizeBytes: data.length };
}

export async function abortUploadSession(uploadId: string): Promise<void> {
  const s = sessions.get(uploadId) ?? (await loadSession(uploadId).catch(() => undefined));
  sessions.delete(uploadId);
  await rm(path.join(stagingRoot(), uploadId), { recursive: true, force: true }).catch(() => undefined);
  if (!s) return;
  try {
    await getStorage().delete(s.storageKey);
  } catch {
    /* staging key may not exist yet */
  }
}
