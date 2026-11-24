import { and, eq, isNotNull } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import { knowledgeCardVersions, knowledgeCards, knowledgeCategories } from "@/db/schema";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import { uploadDocument } from "@/modules/documents/service";
import { drainJobs } from "@/modules/processing/runner";
import { resetDatabase } from "../support/db";
import { FakeChatProvider, fragmentsOf } from "../support/fake-ai";
import { makeDocx } from "../support/files";
import { createScenario, type Scenario } from "../support/fixtures";

/**
 * Any industry, no predefined categories: the AI proposes topics, ingestion normalizes and reuses
 * them per product, and no card is lost for lack of a category.
 */
const SENTENCES = [
  "Los cambios de fecha se aceptan hasta 48 horas antes de la salida.",
  "La cobertura de equipaje incluye pérdida y demora en aeropuertos.",
  "Las cancelaciones con más de 30 días de anticipación tienen reintegro total.",
];

/** Fragment id and literal sentence of the prompt that starts with `start`. */
function cite(user: string, start: string) {
  for (const f of fragmentsOf(user)) {
    const hit = f.content.split(/\n|(?<=\.)\s+/).find((x) => x.trim().startsWith(start));
    if (hit) return { fragment_id: f.id, quote: hit.trim() };
  }
  throw new Error(`sin fragmento para ${start}`);
}

function card(title: string, topic: string, evidence: { fragment_id: string; quote: string }) {
  return {
    title,
    topic,
    main_concept: `${title}: concepto principal.`,
    intro_explanation: "Explicación introductoria fiel al documento.",
    advanced_explanation: "Explicación avanzada fiel al documento.",
    key_points: [],
    learning_objectives: [],
    prerequisites: [],
    limitations: [],
    difficulty: "basic",
    content_type: "sop",
    evidence: [evidence],
  };
}

let s: Scenario;
beforeEach(async () => {
  await resetDatabase();
  s = await createScenario();
  // A new organization of another industry: no categories at all.
  await getDb().delete(knowledgeCategories).where(eq(knowledgeCategories.organizationId, s.org.id));
});
afterAll(closeDb);

async function ingest(title: string, respond: (user: string) => unknown) {
  const chat = new FakeChatProvider(respond);
  setAiProvidersForTests({ chat, embedding: null });
  await uploadDocument(
    s.manager,
    { productId: s.product.id, marketId: s.mx.id, title, documentType: "product_manual", confidentiality: "internal" },
    { filename: `${title}.docx`, data: await makeDocx([{ heading: title, paragraphs: SENTENCES }]) },
  );
  await drainJobs();
  return chat;
}

describe("temas libres por producto", () => {
  it("sin categorías: crea los temas propuestos, unifica variantes y no descarta fichas", async () => {
    await ingest("manual", (user) => {
      const q = (start: string) => cite(user, start);
      return {
        cards: [
          card("Cambios de fecha", "Políticas de cambio", q("Los cambios")),
          card("Cancelaciones", "politica de cambios", q("Las cancelaciones")),
          card("Equipaje", "Coberturas", q("La cobertura")),
          card("Sin tema", "", q("La cobertura")),
        ],
        references: [],
        embedded_instructions_detected: false,
        notes: "",
      };
    });

    const db = getDb();
    const topics = await db.select().from(knowledgeCategories).where(eq(knowledgeCategories.organizationId, s.org.id));
    expect(topics.map((t) => t.name).sort()).toEqual(["Coberturas", "Políticas de cambio"]);
    expect(topics.every((t) => t.productId === s.product.id)).toBe(true);

    const versions = await db
      .select({ title: knowledgeCardVersions.title, categoryId: knowledgeCardVersions.categoryId })
      .from(knowledgeCardVersions)
      .innerJoin(knowledgeCards, eq(knowledgeCards.id, knowledgeCardVersions.cardId))
      .where(eq(knowledgeCards.organizationId, s.org.id));
    expect(versions).toHaveLength(4);
    const byTitle = new Map(versions.map((v) => [v.title, v.categoryId]));
    expect(byTitle.get("Cambios de fecha")).toBe(byTitle.get("Cancelaciones"));
    expect(byTitle.get("Equipaje")).not.toBe(byTitle.get("Cambios de fecha"));
    expect(byTitle.get("Sin tema")).toBeNull();
  });

  it("el segundo documento recibe los temas existentes como sugerencia y los reutiliza", async () => {
    const one = (topic: string) => (user: string) => ({
      cards: [card("Cambios", topic, cite(user, "Los cambios"))],
      references: [],
      embedded_instructions_detected: false,
      notes: "",
    });
    await ingest("primero", one("Políticas de cambio"));
    const chat = await ingest("segundo", one("POLITICAS DE CAMBIOS"));

    expect(chat.calls[0]!.user).toContain("- Políticas de cambio");
    expect(chat.calls[0]!.system).not.toMatch(/slugs? proporcionados/);
    const topics = await getDb()
      .select()
      .from(knowledgeCategories)
      .where(and(eq(knowledgeCategories.organizationId, s.org.id), isNotNull(knowledgeCategories.productId)));
    expect(topics).toHaveLength(1);
  });

  it("los temas de un producto no se ofrecen en otro; los de toda la organización sí", async () => {
    const db = getDb();
    await db.insert(knowledgeCategories).values({ organizationId: s.org.id, slug: "general", name: "General" });
    const { productTopics } = await import("@/modules/catalog/topics");
    const [other] = await db
      .insert((await import("@/db/schema")).products)
      .values({ organizationId: s.org.id, slug: "otro", name: "Otro producto" })
      .returning();
    await db.insert(knowledgeCategories).values({ organizationId: s.org.id, productId: other!.id, slug: "solo-otro", name: "Solo otro" });

    const names = (await productTopics(db, s.org.id, s.product.id)).map((t) => t.name);
    expect(names).toContain("General");
    expect(names).not.toContain("Solo otro");
  });
});
