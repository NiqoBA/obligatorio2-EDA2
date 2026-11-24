/**
 * Pure chat state for the streamed coach (no React, no I/O) — unit-testable.
 *
 * Message lifecycle:
 *  user:  sending → sent (server ack) | failed (error; keeps text, offers retry)
 *  coach: pending bubble "pending:<clientId>" → streaming (deltas) → replaced by the persisted,
 *         validated message on "done". On error the partial text is DISCARDED (never shown as a
 *         final answer); the user message is marked failed and can be retried with the same id.
 */
export type ChatMessage = {
  id: string;
  role: string;
  content: string;
  action?: unknown;
  citations?: unknown;
  createdAt?: string | Date;
  status: "sent" | "sending" | "failed" | "streaming";
  error?: string;
  retryable?: boolean;
  /** For failed user messages: the partial reply was discarded. */
  partialDiscarded?: boolean;
};

export type ChatState = { messages: ChatMessage[]; inFlight: string | null };

export type ChatEvent =
  | { type: "send"; clientId: string; text: string }
  | { type: "ack"; clientId: string }
  | { type: "delta"; clientId: string; text: string }
  | { type: "done"; clientId: string; message: Omit<ChatMessage, "status"> }
  | { type: "error"; clientId: string; error: string; retryable: boolean; partialDiscarded?: boolean }
  | { type: "retry"; clientId: string }
  | { type: "sync"; server: Omit<ChatMessage, "status">[] };

export const pendingId = (clientId: string) => `pending:${clientId}`;

export function initChat(server: Omit<ChatMessage, "status">[]): ChatState {
  return { messages: server.map((m) => ({ ...m, status: "sent" })), inFlight: null };
}

export function chatReducer(state: ChatState, e: ChatEvent): ChatState {
  switch (e.type) {
    case "send": {
      if (state.inFlight) return state; // no concurrent sends (double click / repeated Enter)
      return {
        inFlight: e.clientId,
        messages: [
          ...state.messages,
          { id: e.clientId, role: "user", content: e.text, status: "sending", createdAt: new Date() },
          { id: pendingId(e.clientId), role: "coach", content: "", status: "streaming" },
        ],
      };
    }
    case "retry": {
      if (state.inFlight) return state;
      const target = state.messages.find((m) => m.id === e.clientId && m.status === "failed");
      if (!target) return state;
      return {
        inFlight: e.clientId,
        messages: [
          ...state.messages.map((m) =>
            m.id === e.clientId ? { ...m, status: "sending" as const, error: undefined, partialDiscarded: undefined } : m,
          ),
          { id: pendingId(e.clientId), role: "coach", content: "", status: "streaming" },
        ],
      };
    }
    case "ack":
      return {
        ...state,
        messages: state.messages.map((m) => (m.id === e.clientId ? { ...m, status: "sent" as const } : m)),
      };
    case "delta":
      return {
        ...state,
        messages: state.messages.map((m) =>
          m.id === pendingId(e.clientId) ? { ...m, content: m.content + e.text } : m,
        ),
      };
    case "done": {
      const withoutPending = state.messages.filter((m) => m.id !== pendingId(e.clientId) && m.id !== e.message.id);
      return {
        inFlight: state.inFlight === e.clientId ? null : state.inFlight,
        messages: [
          ...withoutPending.map((m) => (m.id === e.clientId ? { ...m, status: "sent" as const } : m)),
          { ...e.message, status: "sent" },
        ],
      };
    }
    case "error":
      return {
        inFlight: state.inFlight === e.clientId ? null : state.inFlight,
        messages: state.messages
          .filter((m) => m.id !== pendingId(e.clientId))
          .map((m) =>
            m.id === e.clientId
              ? { ...m, status: "failed" as const, error: e.error, retryable: e.retryable, partialDiscarded: e.partialDiscarded }
              : m,
          ),
      };
    case "sync": {
      // Server data is authoritative; keep only local items the server does not know yet.
      // A user message is persisted even when its reply failed: keep its local failed/sending
      // state (and the retry affordance) instead of overwriting it with "sent".
      const serverIds = new Set(e.server.map((m) => m.id));
      const localById = new Map(state.messages.map((m) => [m.id, m]));
      const merged = e.server.map((m) => {
        const local = localById.get(m.id);
        return local && (local.status === "failed" || local.status === "sending")
          ? { ...m, status: local.status, error: local.error, retryable: local.retryable, partialDiscarded: local.partialDiscarded }
          : { ...m, status: "sent" as const };
      });
      const localOnly = state.messages.filter((m) => !serverIds.has(m.id) && m.status !== "sent");
      return { ...state, messages: [...merged, ...localOnly] };
    }
  }
}

/** Parse an NDJSON stream body incrementally into events (handles lines split across chunks). */
export function createNdjsonParser(onEvent: (e: Record<string, unknown>) => void) {
  let buffer = "";
  return {
    push(text: string) {
      buffer += text;
      let nl = buffer.indexOf("\n");
      while (nl >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) onEvent(JSON.parse(line) as Record<string, unknown>);
        nl = buffer.indexOf("\n");
      }
    },
    end() {
      const line = buffer.trim();
      buffer = "";
      if (line) onEvent(JSON.parse(line) as Record<string, unknown>);
    },
  };
}
