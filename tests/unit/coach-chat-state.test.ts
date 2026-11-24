import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { chatReducer, createNdjsonParser, initChat, pendingId } from "@/components/learning/coach-chat-state";
import { Markdown } from "@/components/learning/markdown";

const base = initChat([{ id: "m1", role: "coach", content: "Hola" }]);

describe("estado del chat del coach (optimista + streaming)", () => {
  it("muestra el mensaje del usuario al instante y una burbuja de generación", () => {
    const s = chatReducer(base, { type: "send", clientId: "c1", text: "¿Qué es el pCR?" });
    expect(s.messages.at(-2)).toMatchObject({ id: "c1", role: "user", content: "¿Qué es el pCR?", status: "sending" });
    expect(s.messages.at(-1)).toMatchObject({ id: pendingId("c1"), role: "coach", content: "", status: "streaming" });
    expect(s.inFlight).toBe("c1");
  });

  it("evita envíos duplicados por doble clic o Enter repetido", () => {
    const s1 = chatReducer(base, { type: "send", clientId: "c1", text: "a" });
    const s2 = chatReducer(s1, { type: "send", clientId: "c2", text: "a" });
    expect(s2).toBe(s1);
  });

  it("agrega los fragmentos progresivamente a una única burbuja", () => {
    let s = chatReducer(base, { type: "send", clientId: "c1", text: "a" });
    s = chatReducer(s, { type: "ack", clientId: "c1" });
    for (const t of ["El ", "puntaje ", "pCR…"]) s = chatReducer(s, { type: "delta", clientId: "c1", text: t });
    const bubbles = s.messages.filter((m) => m.role === "coach" && m.status === "streaming");
    expect(bubbles).toHaveLength(1);
    expect(bubbles[0]!.content).toBe("El puntaje pCR…");
    expect(s.messages.find((m) => m.id === "c1")!.status).toBe("sent");
  });

  it("al finalizar reemplaza la burbuja por el mensaje persistido (con citas) sin duplicar", () => {
    let s = chatReducer(base, { type: "send", clientId: "c1", text: "a" });
    s = chatReducer(s, { type: "delta", clientId: "c1", text: "parcial" });
    s = chatReducer(s, {
      type: "done",
      clientId: "c1",
      message: { id: "srv-1", role: "coach", content: "Respuesta validada", citations: [{ title: "Ficha" }] },
    });
    expect(s.messages.map((m) => m.id)).toEqual(["m1", "c1", "srv-1"]);
    expect(s.messages.at(-1)).toMatchObject({ content: "Respuesta validada", status: "sent", citations: [{ title: "Ficha" }] });
    expect(s.inFlight).toBeNull();
    // Server refresh with the same messages does not duplicate them.
    const synced = chatReducer(s, {
      type: "sync",
      server: [
        { id: "m1", role: "coach", content: "Hola" },
        { id: "c1", role: "user", content: "a" },
        { id: "srv-1", role: "coach", content: "Respuesta validada" },
      ],
    });
    expect(synced.messages.map((m) => m.id)).toEqual(["m1", "c1", "srv-1"]);
  });

  it("error durante el streaming: descarta el texto parcial, conserva el mensaje y ofrece reintentar", () => {
    let s = chatReducer(base, { type: "send", clientId: "c1", text: "a" });
    s = chatReducer(s, { type: "delta", clientId: "c1", text: "texto a medias" });
    s = chatReducer(s, { type: "error", clientId: "c1", error: "Se cortó", retryable: true, partialDiscarded: true });
    expect(s.messages.some((m) => m.content === "texto a medias")).toBe(false);
    expect(s.messages.at(-1)).toMatchObject({ id: "c1", status: "failed", retryable: true, partialDiscarded: true });
    expect(s.inFlight).toBeNull();
    // A server refresh (user message is persisted) keeps the failed state and the retry.
    const synced = chatReducer(s, { type: "sync", server: [...base.messages, { id: "c1", role: "user", content: "a" }] });
    expect(synced.messages.find((m) => m.id === "c1")!.status).toBe("failed");
  });

  it("reintentar reutiliza el mismo id (sin duplicar el mensaje del usuario)", () => {
    let s = chatReducer(base, { type: "send", clientId: "c1", text: "a" });
    s = chatReducer(s, { type: "error", clientId: "c1", error: "x", retryable: true });
    s = chatReducer(s, { type: "retry", clientId: "c1" });
    expect(s.messages.filter((m) => m.id === "c1")).toHaveLength(1);
    expect(s.messages.find((m) => m.id === "c1")!.status).toBe("sending");
    expect(s.messages.at(-1)!.id).toBe(pendingId("c1"));
    expect(s.inFlight).toBe("c1");
  });

  it("parser NDJSON tolera líneas partidas entre trozos", () => {
    const events: unknown[] = [];
    const p = createNdjsonParser((e) => events.push(e));
    p.push('{"type":"user_mes');
    p.push('sage","id":"c1"}\n{"type":"delta","text":"Ho');
    p.push('la"}\n{"type":"do');
    p.push('ne"}');
    p.end();
    expect(events).toEqual([{ type: "user_message", id: "c1" }, { type: "delta", text: "Hola" }, { type: "done" }]);
  });
});

describe("Markdown seguro", () => {
  it("renderiza formato básico y listas", () => {
    const html = renderToStaticMarkup(createElement(Markdown, { text: "**Clave**: el *pCR*.\n\n- uno\n- dos\n\n1. a\n2. b" }));
    expect(html).toContain("<strong>Clave</strong>");
    expect(html).toContain("<em>pCR</em>");
    expect(html).toContain("<ul");
    expect(html).toContain("<ol");
  });

  it("no inyecta HTML del modelo", () => {
    const html = renderToStaticMarkup(createElement(Markdown, { text: '<img src=x onerror="alert(1)"> **ok**' }));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("texto parcial durante el streaming no rompe el render", () => {
    expect(() => renderToStaticMarkup(createElement(Markdown, { text: "Texto con **negrita sin cerrar" }))).not.toThrow();
  });
});
