import "server-only";

import { getEnv } from "@/lib/env";

/** Configurable import limits exposed to the UI before a manager starts a large upload. */
export function getImportUploadLimits() {
  const env = getEnv();
  return {
    maxFileMb: env.IMPORT_BATCH_MAX_FILE_MB,
    maxZipMb: env.IMPORT_BATCH_MAX_ZIP_MB,
    maxUncompressedMb: env.IMPORT_BATCH_MAX_UNCOMPRESSED_MB,
    maxZipEntries: env.IMPORT_BATCH_MAX_ZIP_ENTRIES,
    maxFiles: env.IMPORT_BATCH_MAX_FILES,
    proxyMb: env.IMPORT_BATCH_PROXY_MB,
    chunkMb: env.IMPORT_BATCH_CHUNK_MB,
    storageDriver: env.STORAGE_DRIVER,
    /** Prefer direct/chunked when file would exceed the Next.js proxy budget. */
    useDirectUploadAboveBytes: env.IMPORT_BATCH_PROXY_MB * 1024 * 1024,
    maxFileBytes: env.IMPORT_BATCH_MAX_FILE_MB * 1024 * 1024,
    maxZipBytes: env.IMPORT_BATCH_MAX_ZIP_MB * 1024 * 1024,
  };
}

/** Bucket file-size ceiling must cover ZIP containers and large single docs. */
export function storageBucketFileSizeLimitMb(): number {
  const env = getEnv();
  return Math.max(env.MAX_UPLOAD_MB, env.IMPORT_BATCH_MAX_FILE_MB, env.IMPORT_BATCH_MAX_ZIP_MB);
}
