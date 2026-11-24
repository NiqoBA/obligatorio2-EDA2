/**
 * DEMO SEED — creates the minimal, clearly-identified demonstration data for the
 * POC (organization, market MX, product HER2DX, thematic categories and demo
 * users). It does NOT load any scientific content, claims, prices or messages:
 * all knowledge must come from uploaded documents and human review.
 *
 * Demo users are created ONLY with SEED_DEMO_USERS=true and never when
 * APP_ENV=production. Real users are created from Administración → Usuarios.
 *
 * Idempotent: safe to run multiple times.
 */
import "dotenv/config";
import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getEnv } from "@/lib/env";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { DEFAULT_VALIDITY_POLICIES } from "@/modules/cards/validity";
import { ensureSupabaseBucket } from "@/modules/storage";
import { closeDb, getDb } from "./client";
import {
  contentValidityPolicies,
  knowledgeCategories,
  markets,
  organizations,
  productCategories,
  productMarkets,
  products,
  userMarketAssignments,
  users,
} from "./schema";

const DEMO_TAG = "[DEMO]";

const CATEGORIES = [
  { slug: "fundamentos", name: "Fundamentos científicos", description: "Biología y conceptos base necesarios para entender el producto." },
  { slug: "evidencia-clinica", name: "Evidencia clínica", description: "Estudios, validaciones y resultados publicados." },
  { slug: "uso-e-interpretacion", name: "Uso e interpretación", description: "Para qué sirve la prueba, cómo se lee el informe, limitaciones." },
  { slug: "proceso-operativo", name: "Proceso operativo", description: "Toma y envío de muestras, logística, tiempos, SOP." },
  { slug: "mensajes-comerciales", name: "Mensajes comerciales", description: "Solo contenido con autorización comercial explícita." },
  { slug: "preguntas-frecuentes", name: "Preguntas frecuentes", description: "Dudas habituales de médicos y pacientes." },
];

const DEMO_USERS = [
  { email: "admin.demo@example.com", name: `Admin Demo ${DEMO_TAG}`, role: "admin" as const },
  { email: "gerente.demo@example.com", name: `Gerente Demo ${DEMO_TAG}`, role: "manager" as const },
  { email: "capacitador.demo@example.com", name: `Capacitador Demo ${DEMO_TAG}`, role: "manager" as const },
  { email: "representante.demo@example.com", name: `Representante Demo ${DEMO_TAG}`, role: "representative" as const },
];

async function upsertOne<T>(find: () => Promise<T | undefined>, create: () => Promise<T>): Promise<T> {
  return (await find()) ?? (await create());
}

async function findAuthUserId(email: string): Promise<string | null> {
  const admin = getSupabaseAdmin();
  for (let page = 1; page < 50; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`No se pudo listar usuarios de Supabase Auth: ${error.message}`);
    const found = data.users.find((u) => u.email?.toLowerCase() === email);
    if (found) return found.id;
    if (data.users.length < 200) return null;
  }
  return null;
}

async function main() {
  const env = getEnv();
  const db = getDb();

  const org = await upsertOne(
    async () => (await db.select().from(organizations).where(eq(organizations.slug, "southgenetics")))[0],
    async () => (await db.insert(organizations).values({ name: "SouthGenetics", slug: "southgenetics" }).returning())[0]!,
  );

  const mx = await upsertOne(
    async () => (await db.select().from(markets).where(and(eq(markets.organizationId, org.id), eq(markets.code, "MX"))))[0],
    async () =>
      (await db.insert(markets).values({ organizationId: org.id, code: "MX", name: "México", locale: "es-MX" }).returning())[0]!,
  );

  const category = await upsertOne(
    async () =>
      (
        await db
          .select()
          .from(productCategories)
          .where(and(eq(productCategories.organizationId, org.id), eq(productCategories.slug, "oncologia-genomica")))
      )[0],
    async () =>
      (
        await db
          .insert(productCategories)
          .values({ organizationId: org.id, slug: "oncologia-genomica", name: "Pruebas genómicas en oncología" })
          .returning()
      )[0]!,
  );

  const her2dx = await upsertOne(
    async () => (await db.select().from(products).where(and(eq(products.organizationId, org.id), eq(products.slug, "her2dx"))))[0],
    async () =>
      (
        await db
          .insert(products)
          .values({
            organizationId: org.id,
            categoryId: category.id,
            slug: "her2dx",
            name: "HER2DX",
            internalDescription:
              "Producto de la prueba de concepto. Sin contenido científico precargado: el conocimiento se construye a partir de documentación cargada y revisada.",
          })
          .returning()
      )[0]!,
  );

  await db.insert(productMarkets).values({ productId: her2dx.id, marketId: mx.id }).onConflictDoNothing();

  for (const c of CATEGORIES) {
    await db
      .insert(knowledgeCategories)
      .values({ organizationId: org.id, ...c })
      .onConflictDoNothing();
  }

  for (const p of DEFAULT_VALIDITY_POLICIES) {
    await db
      .insert(contentValidityPolicies)
      .values({ organizationId: org.id, ...p })
      .onConflictDoNothing();
  }

  if (env.STORAGE_DRIVER === "supabase") {
    await ensureSupabaseBucket();
    console.log(`✓ Bucket privado "${env.SUPABASE_STORAGE_BUCKET}" listo en Supabase Storage`);
  }

  const wantDemoUsers = process.env.SEED_DEMO_USERS === "true";
  if (wantDemoUsers && env.APP_ENV === "production") {
    throw new Error("SEED_DEMO_USERS no está permitido con APP_ENV=production");
  }
  console.log(`✓ Datos base listos: organización SouthGenetics, mercado MX, producto HER2DX, ${CATEGORIES.length} categorías, ${DEFAULT_VALIDITY_POLICIES.length} políticas de vigencia`);

  const { seedPedagogy } = await import("./seed-pedagogy");
  await seedPedagogy(db, {
    organizationId: org.id,
    productId: her2dx.id,
    marketId: mx.id,
    actorId: null,
  });
  console.log("✓ Programa pedagógico plantilla (diagnóstico + fases)");

  const { seedRoleplay } = await import("./seed-roleplay");
  const rp = await seedRoleplay(db, {
    organizationId: org.id,
    productId: her2dx.id,
    marketId: mx.id,
    actorId: null,
  });
  console.log(`✓ Escenario roleplay sintético publicado (${rp.scenarioId})`);

  if (!wantDemoUsers) {
    console.log("· Usuarios demo omitidos (usa SEED_DEMO_USERS=true en desarrollo).");
    return;
  }

  const created: { email: string; password: string }[] = [];
  const admin = getSupabaseAdmin();
  for (const u of DEMO_USERS) {
    let authUserId = await findAuthUserId(u.email);
    if (!authUserId) {
      const password = process.env.SEED_DEMO_PASSWORD || randomBytes(12).toString("base64url");
      const { data, error } = await admin.auth.admin.createUser({
        email: u.email,
        password,
        email_confirm: true,
        user_metadata: { demo: true, name: u.name },
      });
      if (error || !data.user) throw new Error(`No se pudo crear ${u.email} en Supabase Auth: ${error?.message}`);
      authUserId = data.user.id;
      created.push({ email: u.email, password });
    }
    const [appUser] = await db
      .insert(users)
      .values({ authUserId, organizationId: org.id, email: u.email, name: u.name, role: u.role })
      .onConflictDoUpdate({ target: users.email, set: { authUserId, name: u.name, role: u.role } })
      .returning();
    await db.insert(userMarketAssignments).values({ userId: appUser!.id, marketId: mx.id }).onConflictDoNothing();
  }

  if (created.length > 0) {
    console.log("\nUsuarios demo creados (guarda estas contraseñas; no se vuelven a mostrar):");
    for (const c of created) console.log(`  ${c.email}  ${c.password}`);
  } else {
    console.log("✓ Usuarios demo ya existían en Supabase Auth (contraseñas sin cambios)");
  }
}

main()
  .then(() => closeDb())
  .catch(async (e) => {
    console.error("✗ Error en el seed:", e instanceof Error ? e.message : e);
    await closeDb();
    process.exit(1);
  });
