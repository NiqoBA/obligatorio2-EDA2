import "server-only";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { organizations } from "@/db/schema";
import { getEnv } from "@/lib/env";
import { DomainError } from "@/lib/errors";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { recordAudit } from "@/modules/audit/service";

/**
 * Organization logos: one PUBLIC Storage bucket used only for logos (the documents bucket stays
 * private and is never touched here). Logos are loaded by script; there is no admin screen yet.
 */

export const ORG_LOGO_BUCKET = "org-logos";
export const ORG_LOGO_MAX_BYTES = 1024 * 1024;
/** No SVG: a public SVG can run script when opened directly. */
export const ORG_LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
type LogoType = (typeof ORG_LOGO_TYPES)[number];

/** Detects the real image type from the file's bytes (never from its name). */
export function detectLogoType(data: Uint8Array): {
  mime: LogoType;
  ext: string;
} {
  const b = (i: number) => data[i];
  if (
    data.length >= 8 &&
    b(0) === 0x89 &&
    b(1) === 0x50 &&
    b(2) === 0x4e &&
    b(3) === 0x47 &&
    b(4) === 0x0d &&
    b(5) === 0x0a &&
    b(6) === 0x1a &&
    b(7) === 0x0a
  ) {
    return { mime: "image/png", ext: "png" };
  }
  if (data.length >= 3 && b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  const ascii = (from: number, to: number) => String.fromCharCode(...data.subarray(from, to));
  if (data.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { mime: "image/webp", ext: "webp" };
  throw new DomainError("VALIDATION", "El logo debe ser una imagen PNG, JPEG o WebP");
}

/** Storage port for logos (Supabase in the app, a fake in tests). */
export interface LogoStore {
  ensureBucket(): Promise<void>;
  /** Uploads (replacing the same key) and returns the public URL. */
  upload(key: string, data: Uint8Array, contentType: string): Promise<string>;
}

class SupabaseLogoStore implements LogoStore {
  async ensureBucket() {
    if (getEnv().SUPABASE_STORAGE_BUCKET === ORG_LOGO_BUCKET) {
      throw new Error("El bucket de logos no puede ser el mismo que el de documentos");
    }
    const client = getSupabaseAdmin();
    const options = {
      public: true,
      fileSizeLimit: ORG_LOGO_MAX_BYTES,
      allowedMimeTypes: [...ORG_LOGO_TYPES],
    };
    const { data } = await client.storage.getBucket(ORG_LOGO_BUCKET);
    const { error } = data
      ? await client.storage.updateBucket(ORG_LOGO_BUCKET, options)
      : await client.storage.createBucket(ORG_LOGO_BUCKET, options);
    if (error) throw new Error(`No se pudo preparar el bucket de logos: ${error.message}`);
  }
  async upload(key: string, data: Uint8Array, contentType: string) {
    const client = getSupabaseAdmin();
    const { error } = await client.storage.from(ORG_LOGO_BUCKET).upload(key, data, {
      contentType,
      upsert: true,
      cacheControl: "31536000",
    });
    if (error) throw new Error(`No se pudo subir el logo: ${error.message}`);
    return client.storage.from(ORG_LOGO_BUCKET).getPublicUrl(key).data.publicUrl;
  }
}

/**
 * Validates the image, uploads it to `<org id>/logo-<hash>.<ext>` and stores its public URL in
 * `organizations.logo_url` (with an audit record in the same transaction).
 */
export async function setOrganizationLogo(
  orgSlug: string,
  data: Uint8Array,
  opts: {
    store?: LogoStore;
    db?: ReturnType<typeof getDb>;
    source?: string;
  } = {},
): Promise<{ organizationId: string; key: string; url: string }> {
  if (data.length === 0) throw new DomainError("VALIDATION", "El archivo del logo está vacío");
  if (data.length > ORG_LOGO_MAX_BYTES) throw new DomainError("VALIDATION", "El logo no puede superar 1 MB");
  const type = detectLogoType(data);
  const db = opts.db ?? getDb();
  const [org] = await db.select().from(organizations).where(eq(organizations.slug, orgSlug)).limit(1);
  if (!org) throw new DomainError("NOT_FOUND", `No existe la organización «${orgSlug}»`);

  const store = opts.store ?? new SupabaseLogoStore();
  await store.ensureBucket();
  const hash = createHash("sha256").update(data).digest("hex").slice(0, 12);
  const key = `${org.id}/logo-${hash}.${type.ext}`;
  const url = await store.upload(key, data, type.mime);

  await db.transaction(async (tx) => {
    await tx.update(organizations).set({ logoUrl: url, updatedAt: new Date() }).where(eq(organizations.id, org.id));
    await recordAudit(tx, {
      organizationId: org.id,
      actorId: null,
      action: "organization.logo_updated",
      entityType: "organization",
      entityId: org.id,
      metadata: {
        bucket: ORG_LOGO_BUCKET,
        key,
        contentType: type.mime,
        bytes: data.length,
        previousUrl: org.logoUrl ?? null,
      },
      ipAddress: opts.source ?? null,
    });
  });
  return { organizationId: org.id, key, url };
}
