/**
 * QA del «Coach» — SOLO contra la base aislada de QA (sgtraining_qa local). Datos FICTICIOS.
 *   DATABASE_URL=postgres://…/sgtraining_qa npx tsx scripts/qa-coach-seed.ts
 *
 * Crea en HER2DX · México: dos fichas aprobadas ficticias (una educativa, una de uso interno) con
 * embeddings del doble de QA (qa-hash-embedding), un claim aprobado ficticio y una conversación del
 * Coach de OTRO usuario (capacitador.demo), para probar que el representante no puede abrirla.
 * Idempotente: reutiliza lo ya sembrado (por título / código).
 */
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { cardEmbeddings, commercialClaims, knowledgeCardVersions, knowledgeCards, learningMessages, learningSessions, markets, products, users } from "@/db/schema";
import { QA_HASH_EMBEDDING_MODEL, qaHashEmbedding } from "@/modules/learning/coach-scripted";

const CARDS = [
  {
    title: "[FICTICIO] Qué estima la prueba y qué es la pCR",
    usage: "scientific_educational" as const,
    type: "scientific_evidence" as const,
    text: "[FICTICIO] La prueba estima la probabilidad de respuesta patológica completa (pCR) tras el tratamiento neoadyuvante. Es una estimación, no una certeza: el médico tratante la integra con el resto de la información clínica.",
  },
  {
    title: "[FICTICIO] Proceso para enviar una muestra",
    usage: "internal_operational" as const,
    type: "sop" as const,
    text: "[FICTICIO] Proceso interno para enviar una muestra: el representante coordina la recolección con logística, completa el formulario de envío y confirma la recepción con el laboratorio. Uso interno del representante.",
  },
];

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  if (!/sgtraining_qa/.test(url) || !/@(localhost|127\.0\.0\.1)[:/]/.test(url)) throw new Error("Solo corre contra la base aislada de QA (sgtraining_qa local).");
  const db = getDb();
  const [product] = await db.select().from(products).where(eq(products.slug, "her2dx")).limit(1);
  const [mx] = await db.select().from(markets).where(eq(markets.code, "MX")).limit(1);
  const [reviewer] = await db.select().from(users).where(eq(users.email, "gerente.demo@example.com")).limit(1);
  const [otherUser] = await db.select().from(users).where(eq(users.email, "capacitador.demo@example.com")).limit(1);
  if (!product || !mx || !reviewer || !otherUser) throw new Error("Faltan los datos demo de QA (producto HER2DX, México, usuarios demo).");

  for (const c of CARDS) {
    const [existing] = await db
      .select({ id: knowledgeCards.id })
      .from(knowledgeCards)
      .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.publishedVersionId))
      .where(eq(knowledgeCardVersions.title, c.title))
      .limit(1);
    if (existing) continue;
    const [card] = await db.insert(knowledgeCards).values({ organizationId: product.organizationId, productId: product.id, marketId: mx.id }).returning();
    const [v] = await db
      .insert(knowledgeCardVersions)
      .values({
        cardId: card!.id,
        versionNumber: 1,
        status: "approved",
        origin: "manual",
        title: c.title,
        mainConcept: c.text,
        introExplanation: c.text,
        advancedExplanation: "",
        difficulty: "basic",
        contentType: c.type,
        usageClassification: c.usage,
        reviewerId: reviewer.id,
        reviewedAt: new Date(),
        expiresAt: new Date(Date.now() + 86_400_000 * 300),
      })
      .returning();
    await db.update(knowledgeCards).set({ currentVersionId: v!.id, publishedVersionId: v!.id }).where(eq(knowledgeCards.id, card!.id));
    const content = `${c.title}. ${c.text}`;
    await db.insert(cardEmbeddings).values({
      cardVersionId: v!.id,
      segmentIndex: 0,
      content,
      contentSha256: createHash("sha256").update(content).digest("hex"),
      provider: "qa-scripted",
      model: QA_HASH_EMBEDDING_MODEL,
      embedding: qaHashEmbedding(content),
    });
  }

  const code = "QA-FICTICIO-MX-01";
  const [claim] = await db.select().from(commercialClaims).where(eq(commercialClaims.claimCode, code)).limit(1);
  if (!claim) {
    await db.insert(commercialClaims).values({
      organizationId: product.organizationId,
      productId: product.id,
      marketId: mx.id,
      claimCode: code,
      exactText: "[FICTICIO] La prueba informa una estimación de la probabilidad de respuesta patológica completa (pCR).",
      allowedContext: "Si el médico pregunta qué información aporta la prueba.",
      mandatoryLimitations: "Es una estimación, no una certeza ni una indicación de tratamiento.",
      status: "approved",
      approvedById: reviewer.id,
      approvedAt: new Date(),
    });
  }

  const title = "[FICTICIO] Conversación privada de otro usuario";
  let [foreign] = await db
    .select({ id: learningSessions.id })
    .from(learningSessions)
    .where(and(eq(learningSessions.userId, otherUser.id), eq(learningSessions.title, title)))
    .limit(1);
  if (!foreign) {
    [foreign] = await db
      .insert(learningSessions)
      .values({ organizationId: product.organizationId, userId: otherUser.id, kind: "consult", productId: product.id, marketId: mx.id, title, lastMessageAt: new Date() })
      .returning({ id: learningSessions.id });
    await db.insert(learningMessages).values({ sessionId: foreign!.id, role: "user", content: "[FICTICIO] Pregunta privada de otro usuario", citations: [] });
  }
  console.log(JSON.stringify({ productId: product.id, marketId: mx.id, foreignChatId: foreign!.id }));
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
