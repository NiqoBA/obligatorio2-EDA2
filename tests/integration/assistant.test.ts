import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import { closeDb, getDb } from "@/db/client";
import { assistantArtifacts, assistantMessages, auditLogs, importBatchItems, importBatches, roleplayScenarios } from "@/db/schema";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import type { ChatProvider, StructuredRequest } from "@/modules/ai/types";
import type { AssistantStreamEvent, ImportArtifactView, ScenarioArtifactView } from "@/modules/assistant/contracts";
import { ASSISTANT_SYSTEM } from "@/modules/assistant/prompt";
import { importGuidance } from "@/modules/assistant/import-guidance";
import { scriptedTurn } from "@/modules/assistant/scripted-model";
import {
  batchCreationKey,
  getArtifact,
  retryFailedImportItems,
  setAssistantFaultsForTests,
  getConversation,
  listConversations,
  markImportFile,
  prepareImportBatch,
  saveScenarioDraft,
  startImportFromAssistant,
  streamAssistantTurn,
  updateImportParams,
  updateScenarioProposal,
} from "@/modules/assistant/service";
import { addFilesToBatch, createImportBatch } from "@/modules/import/batch-service";
import { drainJobs as drainQueue, waitForJobsIdle } from "@/modules/processing/runner";

/** Let the background drain started by kickJobs finish, then process whatever is left. */
async function drainJobs() {
  await waitForJobsIdle();
  await drainQueue();
  await waitForJobsIdle();
}
import { getScenarioForManager, listScenariosForManager } from "@/modules/roleplay/scenario-service";
import type { Actor } from "@/modules/auth/permissions";
import { resetDatabase } from "../support/db";
import { fragmentsOf } from "../support/fake-ai";
import { createScenario, type Scenario } from "../support/fixtures";

/**
 * TEST DOUBLE of the conversational model + extraction model. The assistant turn is produced by
 * the same scripted logic used for browser QA (from the prompt's DATOS), streamed in chunks so
 * the NDJSON deltas are real; extraction answers the pipeline's prompt with a canned card.
 */
class AssistantFake implements ChatProvider {
  readonly name = "fake-assistant";
  readonly model = "fake";
  assistantCalls = 0;
  override: ((user: string) => unknown) | null = null;
  extractionOverride: ((user: string) => unknown) | null = null;

  private answer(request: StructuredRequest<z.ZodType>): unknown {
    if (request.system.startsWith(ASSISTANT_SYSTEM.slice(0, 30))) {
      this.assistantCalls++;
      if (this.override) return this.override(request.user);
      const data = JSON.parse(request.user.slice(request.user.indexOf('"""') + 3, request.user.lastIndexOf('"""')));
      const text = request.user.slice(request.user.indexOf("Mensaje del gerente: ") + 21);
      const current = data.propuestaDeEscenarioActual?.propuesta ?? null;
      return scriptedTurn({
        text: text === "(solo adjuntos)" ? "" : text,
        attachments: data.adjuntosDeEsteMensaje.map((a: { nombre: string }) => ({ name: a.nombre })),
        currentScenario: current,
        hasOpenImport: !!data.loteEnPreparacion && data.loteEnPreparacion.estado === "sin crear",
        productName: data.alcanceActivo?.producto ?? "HER2DX",
        marketName: "México",
      });
    }
    if (this.extractionOverride && fragmentsOf(request.user).length) return this.extractionOverride(request.user);
    const first = fragmentsOf(request.user)[0];
    if (!first) throw new Error("no es extracción");
    return {
      cards: [
        {
          title: "Qué es la prueba sintética",
          topic: "Fundamentos",
          main_concept: "Definición general según el documento sintético.",
          intro_explanation: "Introducción basada en el documento.",
          advanced_explanation: "Detalle técnico basado en el documento.",
          key_points: ["Documento sintético de QA"],
          learning_objectives: ["Describir la prueba"],
          prerequisites: [],
          limitations: ["Documento sintético"],
          difficulty: "basic",
          content_type: "product_information",
          evidence: [{ fragment_id: first.id, quote: first.content.split("\n")[0]!.slice(0, 80) }],
        },
      ],
      references: [],
      embedded_instructions_detected: false,
      notes: "",
    };
  }

  async generateStructured<S extends z.ZodType>(request: StructuredRequest<S>) {
    const data = request.schema.parse(this.answer(request)) as z.infer<S>;
    return { data, usage: { inputTokens: 1, outputTokens: 1 }, provider: this.name, model: this.model };
  }

  async streamStructured<S extends z.ZodType>(
    request: StructuredRequest<S>,
    _ctx: unknown,
    opts: { onTextDelta: (d: string) => void },
  ) {
    const json = JSON.stringify(this.answer(request));
    for (let i = 0; i < json.length; i += 9) {
      opts.onTextDelta(json.slice(i, i + 9));
      await new Promise((r) => setTimeout(r, 0));
    }
    const data = request.schema.parse(JSON.parse(json)) as z.infer<S>;
    return { data, usage: { inputTokens: 1, outputTokens: 1 }, provider: this.name, model: this.model };
  }
}

let s: Scenario;
let fake: AssistantFake;

beforeEach(async () => {
  setAssistantFaultsForTests({});
  await resetDatabase();
  s = await createScenario();
  fake = new AssistantFake();
  setAiProvidersForTests({ chat: fake, embedding: null });
});
afterAll(closeDb);

async function turn(actor: Actor, conversationId: string, text: string, extra: Partial<{ clientMessageId: string; attachments: unknown[] }> = {}) {
  const events: AssistantStreamEvent[] = [];
  await streamAssistantTurn(
    actor,
    conversationId,
    { clientMessageId: extra.clientMessageId ?? randomUUID(), text, attachments: extra.attachments ?? [] },
    { emit: (e) => events.push(e), scope: { productId: s.product.id, marketId: s.mx.id } },
  );
  const done = events.find((e) => e.type === "done") as Extract<AssistantStreamEvent, { type: "done" }> | undefined;
  return { events, done };
}

const att = (name: string, size = 120) => ({ localId: randomUUID(), name, size, type: "text/plain" });

describe("Asistente · escenarios", () => {
  it("convierte el pedido en una propuesta, pregunta lo que falta, la ajusta y guarda UN borrador con el servicio actual", async () => {
    const conv = randomUUID();
    const first = await turn(s.manager, conv, "Creá una primera visita con una oncóloga escéptica que pide evidencia antes de avanzar");
    // Streaming: the reply arrives in several deltas before "done".
    const deltas = first.events.filter((e) => e.type === "delta");
    expect(deltas.length).toBeGreaterThan(2);
    expect(first.done!.message.content).toMatch(/objetivo de la visita/i);
    const card = first.done!.artifacts[0] as ScenarioArtifactView;
    expect(card.kind).toBe("scenario");
    expect(card.proposal.initialAttitude).toBe("skeptical");
    expect(card.proposal.hiddenObjections.length).toBeGreaterThan(0);
    expect(card.missing).toContain("objetivo de la visita");
    await expect(saveScenarioDraft(s.manager, card.id)).rejects.toMatchObject({ code: "VALIDATION" });

    // Adjustments update the SAME proposal.
    const second = await turn(s.manager, conv, "Cambiá el objetivo a acordar un seguimiento.");
    const updated = second.done!.artifacts[0] as ScenarioArtifactView;
    expect(updated.id).toBe(card.id);
    expect(updated.proposal.visitObjective).toBe("acordar un seguimiento");
    expect(updated.missing).toEqual([]);
    const third = await turn(s.manager, conv, "Hacela menos confrontativa");
    const softer = third.done!.artifacts[0] as ScenarioArtifactView;
    expect(softer.id).toBe(card.id);
    expect(softer.proposal.initialAttitude).toBe("neutral");
    expect(softer.revision).toBe(3);

    // Double click / concurrent save → exactly one scenario.
    const [a, b] = await Promise.allSettled([saveScenarioDraft(s.manager, card.id), saveScenarioDraft(s.manager, card.id)]);
    const ok = [a, b].filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<ScenarioArtifactView>[];
    expect(ok.length).toBeGreaterThanOrEqual(1);
    const again = await saveScenarioDraft(s.manager, card.id);
    expect(again.saved?.scenarioId).toBeTruthy();
    const rows = await getDb().select().from(roleplayScenarios).where(eq(roleplayScenarios.organizationId, s.org.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("draft");
    expect(rows[0]!.marketId).toBe(s.mx.id);

    // It is a normal scenario: listed in Escenarios and opened by the current editor service.
    const list = await listScenariosForManager(s.manager, { productId: s.product.id, marketId: s.mx.id });
    expect(list.map((x) => x.id)).toEqual([again.saved!.scenarioId]);
    const detail = await getScenarioForManager(s.manager, again.saved!.scenarioId);
    expect(detail.versions[0]!.status).toBe("draft");
    expect(detail.versions[0]!.publicConfig.visitObjective).toBe("acordar un seguimiento");
    expect(detail.versions[0]!.hiddenConfig.hiddenObjections.length).toBeGreaterThan(0);
    expect(again.saved!.href).toBe(`/gerente/escenarios/${again.saved!.scenarioId}`);
    const audits = await getDb().select().from(auditLogs).where(eq(auditLogs.action, "assistant.scenario_draft_saved"));
    expect(audits).toHaveLength(1);

    // A later adjustment marks it dirty and "Guardar cambios" updates the same draft version.
    await turn(s.manager, conv, "Cambiá el objetivo a obtener una primera solicitud.");
    const dirty = (await getArtifact(s.manager, card.id)) as ScenarioArtifactView;
    expect(dirty.saved?.dirty).toBe(true);
    const resaved = await saveScenarioDraft(s.manager, card.id);
    expect(resaved.saved?.dirty).toBe(false);
    const after = await getScenarioForManager(s.manager, again.saved!.scenarioId);
    expect(after.versions).toHaveLength(1);
    expect(after.versions[0]!.publicConfig.visitObjective).toBe("obtener una primera solicitud");
    expect(await getDb().select().from(roleplayScenarios)).toHaveLength(1);
  });

  it("recarga: la conversación conserva mensajes y la misma tarjeta; un reintento del mismo mensaje no duplica", async () => {
    const conv = randomUUID();
    const clientMessageId = randomUUID();
    const r1 = await turn(s.manager, conv, "Creá una visita con una oncóloga escéptica, objetivo acordar un seguimiento", { clientMessageId });
    const r2 = await turn(s.manager, conv, "Creá una visita con una oncóloga escéptica, objetivo acordar un seguimiento", { clientMessageId });
    expect(r2.done!.replayed).toBe(true);
    expect(r2.done!.message.id).toBe(r1.done!.message.id);
    expect(fake.assistantCalls).toBe(1);
    expect(await getDb().select().from(assistantArtifacts)).toHaveLength(1);
    expect(await getDb().select().from(assistantMessages)).toHaveLength(2);

    const reloaded = await getConversation(s.manager, conv);
    expect(reloaded.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(reloaded.artifacts.map((a) => a.id)).toEqual(r1.done!.message.artifactIds);
    expect((await listConversations(s.manager)).map((c) => c.id)).toEqual([conv]);
  });

  it("edición desde la tarjeta con control de revisión", async () => {
    const conv = randomUUID();
    const { done } = await turn(s.manager, conv, "Creá una visita con una oncóloga escéptica, objetivo acordar un seguimiento");
    const card = done!.artifacts[0] as ScenarioArtifactView;
    const edited = await updateScenarioProposal(s.manager, card.id, { ...card.proposal, title: "Visita editada" }, card.revision);
    expect((edited as ScenarioArtifactView).proposal.title).toBe("Visita editada");
    await expect(
      updateScenarioProposal(s.manager, card.id, { ...card.proposal, title: "Pisada" }, card.revision),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(updateScenarioProposal(s.manager, card.id, { ...card.proposal, initialAttitude: "furiosa" }, 2)).rejects.toThrow();
  });
});

describe("Asistente · importación con el pipeline existente", () => {
  it("adjuntos → datos faltantes → lote real (una sola vez) → transporte → inicio idempotente → fichas del pipeline", async () => {
    const conv = randomUUID();
    const files = [att("guia-sintetica.txt"), att("faq-sintetica.txt")];
    const r = await turn(s.manager, conv, "Procesá estos archivos para HER2DX México", { attachments: files });
    const card = r.done!.artifacts[0] as ImportArtifactView;
    expect(card.kind).toBe("import");
    expect(card.files.map((f) => f.name)).toEqual(["guia-sintetica.txt", "faq-sintetica.txt"]);
    expect(card.missing).toEqual(["confidencialidad"]); // asked, never assumed
    expect(r.done!.message.content).toMatch(/confidencialidad/i);
    await expect(prepareImportBatch(s.manager, card.id)).rejects.toMatchObject({ code: "VALIDATION" });

    // The manager answers in the chat → same card updated.
    const r2 = await turn(s.manager, conv, "Son de uso interno");
    expect(r2.done!.artifacts[0]!.id).toBe(card.id);
    expect((r2.done!.artifacts[0] as ImportArtifactView).params.confidentiality).toBe("internal");
    await updateImportParams(s.manager, card.id, { title: "Lote sintético QA" });

    // Double click on "Transferir" → one batch.
    const [p1, p2] = await Promise.allSettled([prepareImportBatch(s.manager, card.id), prepareImportBatch(s.manager, card.id)]);
    expect([p1, p2].some((x) => x.status === "fulfilled")).toBe(true);
    const ready = (await prepareImportBatch(s.manager, card.id)) as ImportArtifactView;
    expect(ready.batch?.status).toBe("draft");
    expect(await getDb().select().from(importBatches)).toHaveLength(1);
    const [batchRow] = await getDb().select().from(importBatches);
    expect(batchRow).toMatchObject({ productId: s.product.id, marketId: s.mx.id, defaultConfidentiality: "internal", title: "Lote sintético QA" });

    // Start is refused while files are pending.
    await expect(startImportFromAssistant(s.manager, card.id, { confirmAiCost: false })).rejects.toMatchObject({ code: "VALIDATION" });

    // Files travel through Trainer's transport (same service the upload routes call).
    await addFilesToBatch(s.manager, ready.batch!.id, [
      { filename: "guia-sintetica.txt", data: Buffer.from("Guía sintética PRODUCTOX para QA del asistente.\nSin datos reales.", "utf8") },
      { filename: "faq-sintetica.txt", data: Buffer.from("Preguntas frecuentes sintéticas.\nDocumento de prueba.", "utf8") },
    ]);
    for (const f of files) await markImportFile(s.manager, card.id, f.localId, "uploaded");

    const started = (await startImportFromAssistant(s.manager, card.id, { confirmAiCost: false })) as ImportArtifactView;
    const twice = (await startImportFromAssistant(s.manager, card.id, { confirmAiCost: false })) as ImportArtifactView;
    expect(started.batch?.status).toBe("processing");
    expect(twice.batch?.status).toBe("processing");
    const audits = await getDb().select().from(auditLogs).where(eq(auditLogs.action, "import_batch.started"));
    expect(audits).toHaveLength(1);

    // The worker (existing queue) creates the cards; the card reports what the system reports.
    await drainJobs();
    const final = (await getArtifact(s.manager, card.id)) as ImportArtifactView;
    expect(final.batch?.status).toBe("ready_for_consolidation");
    expect(final.batch?.cardsGenerated).toBe(2);
    // Each produced card opens from the chat in its usual review state.
    expect(final.batch?.cards).toHaveLength(2);
    expect(final.batch?.cards.every((c) => c.status === "pending_review" && c.href.startsWith("/gerente/fichas?"))).toBe(true);
    expect(final.batch?.items.every((i) => i.stage === "ready_for_consolidation")).toBe(true);
    expect(final.batch?.href).toBe(`/gerente/conocimiento/importar/${ready.batch!.id}`);

    // Reload: same batch, no duplicates.
    const reloaded = await getConversation(s.manager, conv);
    expect(reloaded.artifacts).toHaveLength(1);
    expect((reloaded.artifacts[0] as ImportArtifactView).batch?.id).toBe(ready.batch!.id);
  });

  it("confidencial sin autorización: el pipeline no envía a OpenAI y no genera fichas", async () => {
    const conv = randomUUID();
    const f = att("confidencial-sintetico.txt");
    const r = await turn(s.manager, conv, "Generá fichas con estos documentos, son confidenciales", { attachments: [f] });
    const card = r.done!.artifacts[0] as ImportArtifactView;
    expect(card.params.confidentiality).toBe("confidential");
    await updateImportParams(s.manager, card.id, { title: "Lote confidencial sintético" });
    const ready = (await prepareImportBatch(s.manager, card.id)) as ImportArtifactView;
    await addFilesToBatch(s.manager, ready.batch!.id, [{ filename: f.name, data: Buffer.from("Contenido confidencial sintético.", "utf8") }]);
    await markImportFile(s.manager, card.id, f.localId, "uploaded");
    await startImportFromAssistant(s.manager, card.id, {});
    await drainJobs();
    const final = (await getArtifact(s.manager, card.id)) as ImportArtifactView;
    expect(final.batch?.aiAuthorized).toBe(false);
    expect(final.batch?.cardsGenerated).toBe(0);
    expect(final.batch?.items[0]?.stage).toBe("needs_attention");
  });
});

describe("Asistente · permisos y aislamiento", () => {
  it("representante: sin acceso al asistente ni a sus acciones", async () => {
    await expect(turn(s.rep, randomUUID(), "Creá un escenario")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(listConversations(s.rep)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("otro gerente (misma org) y un gerente de otro mercado no ven ni operan la conversación ni sus tarjetas", async () => {
    const conv = randomUUID();
    const { done } = await turn(s.manager, conv, "Creá una visita con una oncóloga escéptica, objetivo acordar un seguimiento");
    const id = done!.artifacts[0]!.id;
    for (const other of [s.manager2, s.managerCo]) {
      await expect(getConversation(other, conv)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(getArtifact(other, id)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(saveScenarioDraft(other, id)).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await listConversations(other)).toEqual([]);
    }
    // Posting into someone else's conversation id never reveals or appends to it.
    await expect(turn(s.manager2, conv, "hola")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await getDb().select().from(assistantMessages).where(eq(assistantMessages.conversationId, conv))).toHaveLength(2);
    expect(await getDb().select().from(roleplayScenarios)).toHaveLength(0);
  });

  it("los identificadores sugeridos por el modelo se validan: un alcance sin acceso se ignora", async () => {
    fake.override = () => ({
      reply: "Preparé el lote.",
      intent: "import",
      scopeKey: "S9", // not in the manager's list (MX only)
      scenarioTarget: null,
      scenario: null,
      importDetails: { title: "Lote", confidentiality: "internal" },
      planOps: null,
    });
    const { done } = await turn(s.manager, randomUUID(), "Procesá esto para Colombia", { attachments: [att("a.txt")] });
    const [row] = await getDb().select().from(assistantArtifacts).where(eq(assistantArtifacts.id, done!.artifacts[0]!.id));
    expect(row!.marketId).toBe(s.mx.id);
  });

  it("las acciones validan en el servidor el tipo de tarjeta (un id de escenario no opera un lote)", async () => {
    const conv = randomUUID();
    const { done } = await turn(s.manager, conv, "Creá una visita con una oncóloga escéptica, objetivo acordar un seguimiento");
    const scenarioCard = done!.artifacts[0]!.id;
    // A scenario artifact cannot be driven through the import actions (kind checked on the server).
    await expect(prepareImportBatch(s.manager, scenarioCard)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("Asistente · corte entre crear el lote y vincularlo a la tarjeta", () => {
  async function cardWithFiles(actor: Actor, conv: string, names: string[]) {
    const files = names.map((n) => att(n, 64));
    const r = await turn(actor, conv, "[QA sintético] Generá fichas con este material, es de uso interno", { attachments: files });
    const card = r.done!.artifacts[0] as ImportArtifactView;
    await updateImportParams(actor, card.id, { title: "[QA sintético] Lote de corte" });
    return { card, files };
  }
  /** Synthetic 64-byte body (ASCII, so the declared size equals the bytes the transport registers). */
  const body = (n: string) => Buffer.from(`[QA SINTETICO] ${n} contenido ficticio de prueba`.slice(0, 64).padEnd(64, "."), "utf8");

  it("atómico: si falla tras escribir el lote, no queda lote huérfano y el reintento crea uno solo", async () => {
    const { card } = await cardWithFiles(s.manager, randomUUID(), ["corte-atomico.txt"]);
    setAssistantFaultsForTests({ afterBatchCreated: () => { throw new Error("corte simulado"); } });
    await expect(prepareImportBatch(s.manager, card.id)).rejects.toThrow("corte simulado");
    expect(await getDb().select().from(importBatches)).toHaveLength(0);
    const [row] = await getDb().select().from(assistantArtifacts).where(eq(assistantArtifacts.id, card.id));
    expect(row).toMatchObject({ status: "collecting", batchId: null });

    setAssistantFaultsForTests({});
    const ok = (await prepareImportBatch(s.manager, card.id)) as ImportArtifactView;
    const batches = await getDb().select().from(importBatches);
    expect(batches).toHaveLength(1);
    expect(batches[0]!.creationKey).toBe(batchCreationKey(card.id));
    expect(ok.batch!.id).toBe(batches[0]!.id);
  });

  it("lote persistido pero sin vincular: recargar + reintentar muestra el MISMO lote con sus archivos ya registrados", async () => {
    const conv = randomUUID();
    const { card, files } = await cardWithFiles(s.manager, conv, ["corte-guia-sintetica.txt", "corte-faq-sintetica.txt"]);

    // Exactly the cut: the server claimed the card and wrote the batch (with the operation key),
    // the transport even registered the files, but the process died before linking the card.
    await getDb().update(assistantArtifacts).set({ status: "creating", updatedAt: new Date() }).where(eq(assistantArtifacts.id, card.id));
    const orphan = await createImportBatch(
      s.manager,
      { productId: s.product.id, marketId: s.mx.id, title: "[QA sintético] Lote de corte", defaultConfidentiality: "internal" },
      {},
      { creationKey: batchCreationKey(card.id) },
    );
    await addFilesToBatch(s.manager, orphan.id, files.map((f) => ({ filename: f.name, data: body(f.name) })));

    // Reload: the card is not linked yet.
    const before = await getConversation(s.manager, conv);
    expect((before.artifacts[0] as ImportArtifactView).batch).toBeNull();

    // Retry (the card's "Transferir archivos"): same batch, same id, files recognized as registered.
    const retried = (await prepareImportBatch(s.manager, card.id)) as ImportArtifactView;
    expect(retried.batch!.id).toBe(orphan.id);
    expect(retried.files.every((f) => f.uploaded)).toBe(true);
    expect(retried.batch!.itemCount).toBe(2);
    expect(await getDb().select().from(importBatches)).toHaveLength(1);

    const after = await getConversation(s.manager, conv);
    const view = after.artifacts[0] as ImportArtifactView;
    expect(view.batch!.id).toBe(orphan.id);
    expect(view.files.map((f) => f.uploaded)).toEqual([true, true]);
    const relinked = await getDb().select().from(auditLogs).where(eq(auditLogs.action, "assistant.import_batch_relinked"));
    expect(relinked).toHaveLength(1);

    // Nothing left to transfer: start goes straight through the existing flow.
    const started = (await startImportFromAssistant(s.manager, card.id, {})) as ImportArtifactView;
    expect(started.batch!.status).toBe("processing");

    // A second, deliberate request in the same conversation creates ANOTHER batch.
    const second = await turn(s.manager, conv, "[QA sintético] Generá fichas también con este otro, uso interno", {
      attachments: [att("segundo-pedido.txt", 64)],
    });
    const card2 = second.done!.artifacts[0] as ImportArtifactView;
    expect(card2.id).not.toBe(card.id);
    await updateImportParams(s.manager, card2.id, { title: "[QA sintético] Segundo lote" });
    const b2 = (await prepareImportBatch(s.manager, card2.id)) as ImportArtifactView;
    expect(b2.batch!.id).not.toBe(orphan.id);
    expect(await getDb().select().from(importBatches)).toHaveLength(2);
  });

  it("otra cuenta no puede recuperar el lote de la primera", async () => {
    const { card } = await cardWithFiles(s.manager, randomUUID(), ["ajeno.txt"]);
    await getDb().update(assistantArtifacts).set({ status: "creating" }).where(eq(assistantArtifacts.id, card.id));
    const orphan = await createImportBatch(
      s.manager,
      { productId: s.product.id, marketId: s.mx.id, title: "[QA sintético] Lote ajeno", defaultConfidentiality: "internal" },
      {},
      { creationKey: batchCreationKey(card.id) },
    );
    for (const other of [s.manager2, s.managerCo, s.rep]) {
      await expect(prepareImportBatch(other, card.id)).rejects.toMatchObject({ code: expect.stringMatching(/NOT_FOUND|FORBIDDEN/) });
      await expect(getArtifact(other, card.id)).rejects.toMatchObject({ code: expect.stringMatching(/NOT_FOUND|FORBIDDEN/) });
    }
    // manager2's own card gets its own batch; the first one stays linked to nobody but its owner.
    const mine = await cardWithFiles(s.manager2, randomUUID(), ["propio.txt"]);
    const own = (await prepareImportBatch(s.manager2, mine.card.id)) as ImportArtifactView;
    expect(own.batch!.id).not.toBe(orphan.id);
    const linkedToOrphan = await getDb().select().from(assistantArtifacts).where(eq(assistantArtifacts.batchId, orphan.id));
    expect(linkedToOrphan).toHaveLength(0);
    // The owner still recovers it.
    expect(((await prepareImportBatch(s.manager, card.id)) as ImportArtifactView).batch!.id).toBe(orphan.id);
  });
});

describe("Asistente · la guía del chat coincide con la tarjeta del lote", () => {
  const sayStart = (intent: "import" | "chat", confidentiality: "internal" | null = "internal") => () => ({
    reply: "Listo, preparé todo. Tocá **Iniciar procesamiento** para comenzar.",
    intent,
    scopeKey: null,
    scenarioTarget: null,
    scenario: null,
    importDetails: intent === "import" ? { title: "[QA sintético] Lote guía", confidentiality } : null,
    planOps: null,
  });
  const txt = (n: string) => Buffer.from(`[QA SINTETICO] ${n} procedimiento administrativo ficticio.`, "utf8");

  it("REGRESIÓN: con archivos pendientes el chat no indica «Iniciar procesamiento»; indica «Transferir archivos»", async () => {
    fake.override = sayStart("import");
    const conv = randomUUID();
    const r = await turn(s.manager, conv, "Generá fichas con este material, es interno", { attachments: [att("guia.txt")] });
    const card = r.done!.artifacts[0] as ImportArtifactView;
    const g = importGuidance(card);
    expect(g.step).toBe("transfer");
    expect(r.done!.message.content).not.toMatch(/Iniciar procesamiento/);
    expect(r.done!.message.content).toContain("Transferir archivos");
    expect(r.done!.message.content).toContain(`**Siguiente paso:** ${g.message}`);

    // Interrupted transfer (batch created, file still pending) + reload: chat and card say «Reanudar transferencia».
    await prepareImportBatch(s.manager, card.id);
    const again = await turn(s.manager, conv, "¿Y ahora qué hago?", {});
    expect(again.done!.message.content).not.toMatch(/Iniciar procesamiento/);
    expect(again.done!.message.content).toContain("Reanudar transferencia");
    const reloaded = await getConversation(s.manager, conv);
    const after = importGuidance(reloaded.artifacts.find((a) => a.kind === "import") as ImportArtifactView);
    expect(after.step).toBe("resume_transfer");
    expect(after.primary?.label).toBe("Reanudar transferencia");

    // A generic question while the card is in progress also ends with the card's step.
    fake.override = () => ({ reply: "Claro, te ayudo.", intent: "chat", scopeKey: null, scenarioTarget: null, scenario: null, importDetails: null, planOps: null });
    const generic = await turn(s.manager, conv, "¿Y ahora qué hago?");
    expect(generic.done!.message.content).toContain(`**Siguiente paso:** ${after.message}`);
  });

  it("transferencia completa: recién ahí el chat y la tarjeta ofrecen «Iniciar procesamiento»", async () => {
    fake.override = sayStart("import");
    const conv = randomUUID();
    const f = att("lista.txt", txt("lista").length);
    const r = await turn(s.manager, conv, "Generá fichas con este material, es interno", { attachments: [f] });
    const card = r.done!.artifacts[0] as ImportArtifactView;
    const ready = (await prepareImportBatch(s.manager, card.id)) as ImportArtifactView;
    await addFilesToBatch(s.manager, ready.batch!.id, [{ filename: f.name, data: txt("lista") }]);
    await markImportFile(s.manager, card.id, f.localId, "uploaded");
    fake.override = sayStart("chat");
    const next = await turn(s.manager, conv, "¿Ya puedo empezar?");
    expect(next.done!.message.content).toContain("Iniciar procesamiento");
    expect(importGuidance((await getArtifact(s.manager, card.id)) as ImportArtifactView).primary?.label).toBe("Iniciar procesamiento");
  });

  it("cero fichas: muestra «Procesamiento finalizado · 0 fichas generadas» y el motivo que registró el pipeline", async () => {
    fake.override = sayStart("import");
    fake.extractionOverride = () => ({
      cards: [],
      references: [],
      embedded_instructions_detected: false,
      notes: "No se proponen fichas: el documento declara que no debe usarse para capacitar.",
    });
    const f = att("cero.txt", txt("cero").length);
    const r = await turn(s.manager, randomUUID(), "Generá fichas con este material, es interno", { attachments: [f] });
    const card = r.done!.artifacts[0] as ImportArtifactView;
    const ready = (await prepareImportBatch(s.manager, card.id)) as ImportArtifactView;
    await addFilesToBatch(s.manager, ready.batch!.id, [{ filename: f.name, data: txt("cero") }]);
    await markImportFile(s.manager, card.id, f.localId, "uploaded");
    await startImportFromAssistant(s.manager, card.id, {});
    await drainJobs();
    const g = importGuidance((await getArtifact(s.manager, card.id)) as ImportArtifactView);
    expect(g.step).toBe("done_zero");
    expect(g.title).toBe("Procesamiento finalizado · 0 fichas generadas");
    expect(g.message).toMatch(/no debe usarse para capacitar/);
  });

  it("procesamiento fallido: muestra el error y «Reintentar procesamiento» re-encola con el flujo actual", async () => {
    fake.override = sayStart("import");
    const f = att("falla.txt", txt("falla").length);
    const r = await turn(s.manager, randomUUID(), "Generá fichas con este material, es interno", { attachments: [f] });
    const card = r.done!.artifacts[0] as ImportArtifactView;
    const ready = (await prepareImportBatch(s.manager, card.id)) as ImportArtifactView;
    await addFilesToBatch(s.manager, ready.batch!.id, [{ filename: f.name, data: txt("falla") }]);
    await markImportFile(s.manager, card.id, f.localId, "uploaded");
    await startImportFromAssistant(s.manager, card.id, {});
    await drainJobs();
    // The worker reports a permanent failure (as the pipeline records it).
    await getDb().update(importBatchItems).set({ stage: "failed", statusDetail: "Respuesta incompleta del modelo" }).where(eq(importBatchItems.batchId, ready.batch!.id));
    await getDb().update(importBatches).set({ status: "failed" }).where(eq(importBatches.id, ready.batch!.id));
    const failed = importGuidance((await getArtifact(s.manager, card.id)) as ImportArtifactView);
    expect(failed.step).toBe("failed");
    expect(failed.reasons).toEqual(["Respuesta incompleta del modelo"]);
    expect(failed.primary?.label).toBe("Reintentar procesamiento");

    const retried = (await retryFailedImportItems(s.manager, card.id)) as ImportArtifactView;
    expect(retried.batch!.status).toBe("processing");
    await drainJobs();
    const done = importGuidance((await getArtifact(s.manager, card.id)) as ImportArtifactView);
    expect(done.step).toBe("done_cards");
    await expect(retryFailedImportItems(s.manager2, card.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
