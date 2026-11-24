import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import { aiInvocations } from "@/db/schema";
import { embedTexts, flushInvocationLogs, setAiProvidersForTests } from "@/modules/ai/registry";
import { FakeEmbeddingProvider } from "../support/fake-ai";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

let s: Scenario;
beforeEach(async () => {
  await resetDatabase();
  s = await createScenario();
  setAiProvidersForTests({ chat: null, embedding: new FakeEmbeddingProvider() });
});
afterAll(closeDb);

describe("registro de invocaciones fuera del camino de la respuesta", () => {
  it("deferLog: devuelve el embedding y el consumo queda registrado igual", async () => {
    const r = await embedTexts(["pregunta del representante"], { purpose: "knowledge_search", organizationId: s.org.id }, { deferLog: true });
    expect(r.vectors).toHaveLength(1);
    await flushInvocationLogs();
    const rows = await getDb().select().from(aiInvocations).where(eq(aiInvocations.organizationId, s.org.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ purpose: "knowledge_search", status: "succeeded", model: "fake-embedding" });
  });

  it("sin deferLog el registro ya está escrito al volver", async () => {
    await embedTexts(["otra pregunta"], { purpose: "knowledge_search", organizationId: s.org.id });
    const rows = await getDb().select().from(aiInvocations).where(eq(aiInvocations.organizationId, s.org.id));
    expect(rows).toHaveLength(1);
  });
});
