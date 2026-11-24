import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import { auditLogs, organizations, users } from "@/db/schema";
import { brandFor } from "@/lib/brand";
import { loadActorByAuthUserId } from "@/modules/auth/service";
import { type LogoStore, ORG_LOGO_MAX_BYTES, setOrganizationLogo } from "@/modules/organizations/logo";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);

class FakeLogoStore implements LogoStore {
  bucketReady = 0;
  uploads: { key: string; contentType: string; bytes: number }[] = [];
  async ensureBucket() {
    this.bucketReady++;
  }
  async upload(key: string, data: Uint8Array, contentType: string) {
    this.uploads.push({ key, contentType, bytes: data.length });
    return `https://example.supabase.co/storage/v1/object/public/org-logos/${key}`;
  }
}

let s: Scenario;
let store: FakeLogoStore;
beforeEach(async () => {
  await resetDatabase();
  s = await createScenario();
  store = new FakeLogoStore();
});
afterAll(closeDb);

async function reload(actor = s.admin) {
  const [u] = await getDb().select().from(users).where(eq(users.id, actor.userId));
  return (await loadActorByAuthUserId(u!.authUserId))!;
}

describe("Logo de organización", () => {
  it("por defecto la organización no tiene logo y la marca sigue igual", async () => {
    expect(s.admin.organization).toEqual({ name: "Org Test", logoUrl: null });
    expect(brandFor(s.admin).key).toBe("southgenetics");
  });

  it("carga el logo: sube a <org>/logo-<hash>.png, guarda la URL y audita", async () => {
    const r = await setOrganizationLogo(s.org.slug, PNG, {
      store,
      source: "test",
    });
    expect(store.bucketReady).toBe(1);
    expect(store.uploads).toEqual([{ key: r.key, contentType: "image/png", bytes: PNG.length }]);
    expect(r.key).toMatch(new RegExp(`^${s.org.id}/logo-[0-9a-f]{12}\\.png$`));

    const [org] = await getDb().select().from(organizations).where(eq(organizations.id, s.org.id));
    expect(org!.logoUrl).toBe(r.url);
    const audit = await getDb()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.organizationId, s.org.id), eq(auditLogs.action, "organization.logo_updated")));
    expect(audit).toHaveLength(1);
    expect(audit[0]!.metadata).toMatchObject({
      bucket: "org-logos",
      key: r.key,
      contentType: "image/png",
      previousUrl: null,
    });

    // Every member of that organization (any role) now sees the organization brand.
    for (const a of [s.admin, s.rep]) {
      const actor = await reload(a);
      expect(actor.organization).toEqual({ name: "Org Test", logoUrl: r.url });
      expect(brandFor(actor)).toMatchObject({
        key: "organization",
        name: "Org Test",
        title: "Org Test",
        logoUrl: r.url,
      });
    }
  });

  it("no afecta a otras organizaciones", async () => {
    const other = await createScenario();
    await setOrganizationLogo(s.org.slug, PNG, { store });
    const actor = await reload(other.admin);
    expect(actor.organization?.logoUrl).toBeNull();
    expect(brandFor(actor).key).toBe("southgenetics");
  });

  it("rechaza SVG, archivos que no son imagen, vacíos y de más de 1 MB, sin subir nada", async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const big = new Uint8Array(ORG_LOGO_MAX_BYTES + 1);
    big.set(PNG);
    for (const bad of [svg, new TextEncoder().encode("hola"), new Uint8Array(), big]) {
      await expect(setOrganizationLogo(s.org.slug, bad, { store })).rejects.toThrow();
    }
    expect(store.uploads).toHaveLength(0);
    const [org] = await getDb().select().from(organizations).where(eq(organizations.id, s.org.id));
    expect(org!.logoUrl).toBeNull();
  });

  it("acepta JPEG y WebP por su contenido real", async () => {
    await setOrganizationLogo(s.org.slug, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]), { store });
    await setOrganizationLogo(
      s.org.slug,
      new Uint8Array([...new TextEncoder().encode("RIFF"), 0, 0, 0, 0, ...new TextEncoder().encode("WEBP")]),
      { store },
    );
    expect(store.uploads.map((u) => u.contentType)).toEqual(["image/jpeg", "image/webp"]);
  });

  it("organización inexistente", async () => {
    await expect(setOrganizationLogo("no-existe", PNG, { store })).rejects.toThrow(/No existe/);
  });
});
