import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, count, eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import {
  assistantArtifacts,
  assistantConversations,
  auditLogs,
  importBatches,
  productMarkets,
  products,
  roleplayScenarios,
} from "@/db/schema";
import type { Actor } from "@/modules/auth/permissions";
import type { ProductArtifactView, ImportArtifactView } from "@/modules/assistant/contracts";
import { assistantTaskHref } from "@/modules/assistant/contracts";
import { createImportFromTask, createProductFromTask, resolveAssistantTask } from "@/modules/assistant/service";
import { listAccessibleScopes } from "@/modules/catalog/service";
import { createImportBatch, listBatchCardIds } from "@/modules/import/batch-service";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

const authState: { actor: Actor | null } = { actor: null };
vi.mock("@/lib/auth/current", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/current")>()),
  requireActor: async () => authState.actor!,
  getCurrentActor: async () => authState.actor,
  clientIp: async () => null,
}));

let s: Scenario;
beforeEach(async () => {
  await resetDatabase();
  s = await createScenario();
});
afterAll(closeDb);

const mx = () => ({ productId: s.product.id, marketId: s.mx.id });
const scopeOf = async (actor: Actor) => (await listAccessibleScopes(actor)).find((x) => x.productId === s.product.id && x.marketId === s.mx.id)!;
const file = (name = "guia.pdf") => ({ localId: randomUUID(), name, size: 1234, type: "application/pdf" });

async function counts() {
  const db = getDb();
  const one = async (t: typeof products | typeof importBatches | typeof assistantConversations | typeof assistantArtifacts | typeof roleplayScenarios) =>
    Number((await db.select({ n: count() }).from(t))[0]!.n);
  return {
    products: await one(products),
    batches: await one(importBatches),
    conversations: await one(assistantConversations),
    artifacts: await one(assistantArtifacts),
    scenarios: await one(roleplayScenarios),
  };
}

describe("Asistente · tareas abiertas desde Escenarios y Conocimiento", () => {
  it("abrir cualquier tarea no crea ningún registro y respeta permisos", async () => {
    const before = await counts();
    const scope = await scopeOf(s.manager);
    for (const tarea of ["escenario", "producto", "material", "fichas"]) {
      const t = await resolveAssistantTask(s.manager, scope, { tarea });
      expect(t).toMatchObject({ kind: tarea, allowed: true });
    }
    expect(await counts()).toEqual(before);
    // A representative never gets an allowed task (and cannot use the Asistente).
    const repScope = await scopeOf(s.rep);
    for (const tarea of ["escenario", "producto", "material", "fichas"]) {
      expect(await resolveAssistantTask(s.rep, repScope, { tarea })).toMatchObject({ allowed: false });
    }
    expect(await resolveAssistantTask(s.manager, scope, { tarea: "otra" })).toBeNull();
    expect(assistantTaskHref("material", { producto: "p", mercado: "m" })).toBe("/gerente/asistente/tarea?tipo=material&producto=p&mercado=m");
  });

  it("agregar producto: solo en mercados propios, nombre nuevo, auditado e idempotente", async () => {
    const scope = await scopeOf(s.manager);
    const task = await resolveAssistantTask(s.manager, scope, { tarea: "producto", mercado: s.co.id });
    // The manager only works in MX: CO is never offered nor accepted.
    expect(task).toMatchObject({ kind: "producto", defaultMarketId: s.mx.id });
    expect((task as { markets: { id: string }[] }).markets.map((m) => m.id)).toEqual([s.mx.id]);
    const conv = randomUUID();
    await expect(
      createProductFromTask(s.manager, conv, mx(), { clientMessageId: randomUUID(), name: "Producto CO", countryCodes: ["CO"] }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      createProductFromTask(s.rep, conv, mx(), { clientMessageId: randomUUID(), name: "Producto rep", countryCodes: ["MX"] }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const clientMessageId = randomUUID();
    const input = { clientMessageId, name: "  Prueba  genómica X ", internalDescription: "Uso interno.", countryCodes: ["MX"] };
    const r = await createProductFromTask(s.manager, conv, mx(), input);
    const card = r.artifacts[0] as ProductArtifactView;
    expect(card).toMatchObject({ kind: "product", product: { name: "Prueba genómica X" }, market: { id: s.mx.id, code: "MX" } });
    expect(card.links.material).toBe(`/gerente/asistente/tarea?tipo=material&producto=${card.product.id}&mercado=${s.mx.id}`);
    expect(card.links.knowledge).toContain(`producto=${card.product.id}`);
    expect(r.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    const [p] = await getDb().select().from(products).where(eq(products.id, card.product.id));
    expect(p).toMatchObject({ slug: "prueba-genomica-x", organizationId: s.org.id, internalDescription: "Uso interno." });
    expect(await getDb().select().from(productMarkets).where(eq(productMarkets.productId, p!.id))).toHaveLength(1);
    expect(await getDb().select().from(auditLogs).where(and(eq(auditLogs.action, "catalog.product_created"), eq(auditLogs.entityId, p!.id)))).toHaveLength(1);
    // Available to the market's representatives right away (no content yet).
    expect((await listAccessibleScopes(s.rep)).some((x) => x.productId === p!.id)).toBe(true);

    // Retry of the same confirmation: same result, nothing duplicated.
    const again = await createProductFromTask(s.manager, conv, mx(), input);
    expect(again.messages[1]!.id).toBe(r.messages[1]!.id);
    // The stored reply keeps the result links (it survives reloads).
    expect(again.messages[1]!.content).toContain(`[Cargar material](${card.links.material})`);
    expect(await getDb().select().from(assistantArtifacts)).toHaveLength(0);
    expect(await getDb().select().from(products).where(eq(products.slug, "prueba-genomica-x"))).toHaveLength(1);
    // Same name as a new task: rejected.
    await expect(
      createProductFromTask(s.manager, conv, mx(), { clientMessageId: randomUUID(), name: "prueba genómica x", countryCodes: ["MX"] }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("cargar material: crea el lote al confirmar (sin iniciar el procesamiento) y es idempotente", async () => {
    const before = await counts();
    const scope = await scopeOf(s.manager);
    const task = await resolveAssistantTask(s.manager, scope, { tarea: "material" });
    expect(task).toMatchObject({ kind: "material", allowed: true, sourceBatch: null });
    expect(await counts()).toEqual(before);

    const conv = randomUUID();
    const input = { clientMessageId: randomUUID(), title: "Material sintético", confidentiality: "internal", files: [file(), file("faq.docx")] };
    const r = await createImportFromTask(s.manager, conv, mx(), input);
    const card = r.artifacts[0] as ImportArtifactView;
    expect(card.kind).toBe("import");
    expect(card.batch).toMatchObject({ title: "Material sintético", status: "draft", acceptsFiles: true, href: `/gerente/conocimiento/importar/${card.batch!.id}` });
    expect(card.files.map((f) => f.uploaded)).toEqual([false, false]);
    const again = await createImportFromTask(s.manager, conv, mx(), input);
    expect(again.artifacts[0]!.id).toBe(card.id);
    const after = await counts();
    expect(after.batches - before.batches).toBe(1);
    expect(after.artifacts - before.artifacts).toBe(1);
    // Validation before anything is created.
    await expect(
      createImportFromTask(s.manager, conv, mx(), { clientMessageId: randomUUID(), title: "x", confidentiality: "internal", files: [file()] }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(
      createImportFromTask(s.rep, conv, mx(), { clientMessageId: randomUUID(), title: "Material", confidentiality: "internal", files: [file()] }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("con lote de origen: lo usa mientras acepta archivos; si no, crea uno nuevo; otro mercado no", async () => {
    const draft = await createImportBatch(s.manager, { ...mx(), title: "Lote borrador", defaultConfidentiality: "internal" });
    const scope = await scopeOf(s.manager);
    const t = await resolveAssistantTask(s.manager, scope, { tarea: "fichas", lote: draft.id });
    expect(t).toMatchObject({ kind: "fichas", sourceBatch: { id: draft.id, acceptsFiles: true }, suggestedTitle: "Lote borrador" });

    const before = await counts();
    const r = await createImportFromTask(s.manager, randomUUID(), mx(), {
      clientMessageId: randomUUID(),
      title: "ignorado",
      confidentiality: null,
      files: [file()],
      sourceBatchId: draft.id,
    });
    expect((r.artifacts[0] as ImportArtifactView).batch).toMatchObject({ id: draft.id, title: "Lote borrador" });
    expect((await counts()).batches).toBe(before.batches);

    // A batch that no longer accepts files: the new files go to a new batch.
    await getDb().update(importBatches).set({ status: "processing" }).where(eq(importBatches.id, draft.id));
    const t2 = await resolveAssistantTask(s.manager, scope, { tarea: "material", lote: draft.id });
    expect(t2).toMatchObject({ sourceBatch: { acceptsFiles: false }, suggestedTitle: "Lote borrador · archivos nuevos" });
    const r2 = await createImportFromTask(s.manager, randomUUID(), mx(), {
      clientMessageId: randomUUID(),
      title: "Lote borrador · archivos nuevos",
      confidentiality: "internal",
      files: [file()],
      sourceBatchId: draft.id,
    });
    expect((r2.artifacts[0] as ImportArtifactView).batch!.id).not.toBe(draft.id);

    // A batch of another market is neither offered nor accepted.
    const co = await createImportBatch(s.admin, { productId: s.product.id, marketId: s.co.id, title: "Lote CO", defaultConfidentiality: "internal" });
    expect(await resolveAssistantTask(s.manager, scope, { tarea: "material", lote: co.id })).toMatchObject({ sourceBatch: null });
    await expect(
      createImportFromTask(s.manager, randomUUID(), mx(), { clientMessageId: randomUUID(), title: "Otro", confidentiality: "internal", files: [file()], sourceBatchId: co.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(listBatchCardIds(s.manager, co.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await listBatchCardIds(s.manager, draft.id)).cardIds.size).toBe(0);
  });

  it("las vías anteriores de creación ya no crean nada (lotes y documentos nuevos)", async () => {
    authState.actor = s.manager;
    const before = await counts();
    const batches = await import("@/app/api/import-batches/route");
    const res = await batches.POST();
    expect(res.status).toBe(410);

    const docs = await import("@/app/api/documents/route");
    const fd = new FormData();
    fd.set("file", new File(["hola"], "nuevo.txt", { type: "text/plain" }));
    fd.set("productId", s.product.id);
    fd.set("marketId", s.mx.id);
    fd.set("title", "Documento nuevo");
    const res2 = await docs.POST(new Request("http://localhost/api/documents", { method: "POST", body: fd }));
    expect(res2.status).toBe(410);

    const retry = await import("@/app/api/import-batches/retry-item/route");
    const fd2 = new FormData();
    fd2.set("itemId", randomUUID());
    fd2.set("file", new File(["x"], "reemplazo.pdf"));
    const res3 = await retry.POST(new Request("http://localhost/api/import-batches/retry-item", { method: "POST", body: fd2 }));
    expect(res3.status).toBe(410);
    expect(await counts()).toEqual(before);
  });

  it("entrada /gerente/asistente/tarea: valida el lote o el producto y mercado antes de usarlos", async () => {
    authState.actor = s.manager;
    const { GET } = await import("@/app/(app)/gerente/asistente/tarea/route");
    const draft = await createImportBatch(s.manager, { ...mx(), title: "Lote", defaultConfidentiality: "internal" });
    const ok = await GET(new Request(`http://localhost/gerente/asistente/tarea?tipo=fichas&lote=${draft.id}`));
    expect(ok.headers.get("location")).toBe(`http://localhost/gerente/asistente?tarea=fichas&lote=${draft.id}`);
    expect(ok.headers.get("set-cookie")).toContain(`sg_scope=${s.product.id}%3A${s.mx.id}`);

    const co = await createImportBatch(s.admin, { productId: s.product.id, marketId: s.co.id, title: "Lote CO", defaultConfidentiality: "internal" });
    const denied = await GET(new Request(`http://localhost/gerente/asistente/tarea?tipo=material&lote=${co.id}&producto=${s.product.id}&mercado=${s.co.id}`));
    expect(denied.headers.get("location")).toBe("http://localhost/gerente/asistente?tarea=material");
    expect(denied.headers.get("set-cookie")).toBeNull();

    const jump = await GET(new Request(`http://localhost/gerente/asistente/tarea?tipo=ir&producto=${s.product.id}&mercado=${s.mx.id}&a=https://evil.example`));
    expect(jump.headers.get("location")).toBe("http://localhost/gerente");

    authState.actor = s.rep;
    const rep = await GET(new Request("http://localhost/gerente/asistente/tarea?tipo=escenario"));
    expect(rep.headers.get("location")).toBe("http://localhost/gerente/asistente");
  });
});
