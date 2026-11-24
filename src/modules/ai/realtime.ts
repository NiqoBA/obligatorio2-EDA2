import "server-only";

import OpenAI from "openai";
import { getEnv } from "@/lib/env";
import { AiProviderError } from "./types";

/** Session the SERVER fixes for a voice call (the browser never chooses model, limits or prompt). */
export type RealtimeSessionConfig = {
  model: string;
  voice: string;
  instructions: string;
  tools: unknown[];
  transcription: { model: string; language: string; keywords?: string[]; prompt?: string };
  turnDetection: Record<string, unknown>;
  /** Caps that bound the cost of a single response. */
  maxOutputTokens: number;
  contextTokens: number;
};

/** Server-side control channel attached to a live call (OpenAI "sideband" WebSocket). */
export interface RealtimeSideband {
  onOpen(fn: () => void): void;
  onEvent(fn: (ev: { type: string; [k: string]: unknown }) => void): void;
  onClose(fn: (why: string) => void): void;
  send(ev: Record<string, unknown>): void;
  close(): void;
}

export interface RealtimeProvider {
  readonly name: string;
  /** Create the WebRTC call FROM THE SERVER with the browser's SDP offer. */
  createCall(sdpOffer: string, session: RealtimeSessionConfig): Promise<{ callId: string; answerSdp: string }>;
  /** Attach the server to that call to observe usage and control it. */
  connectSideband(callId: string): RealtimeSideband;
  /** End the call (works without the sideband channel). */
  hangup(callId: string): Promise<void>;
}

export function sessionPayload(c: RealtimeSessionConfig) {
  return {
    type: "realtime" as const,
    model: c.model,
    instructions: c.instructions,
    output_modalities: ["audio" as const],
    max_output_tokens: c.maxOutputTokens,
    // Bounds the input of every response: older context is dropped beyond this many tokens.
    truncation: { type: "retention_ratio" as const, retention_ratio: 0.8, token_limits: { post_instructions: c.contextTokens } },
    audio: {
      input: {
        noise_reduction: { type: "near_field" as const },
        transcription: c.transcription,
        turn_detection: c.turnDetection,
      },
      output: { voice: c.voice },
    },
    tools: c.tools,
    tool_choice: "auto" as const,
  };
}

/**
 * OpenAI Realtime (GA). The API key never leaves the server: the call is created here with the
 * browser's SDP offer (unified interface), the server attaches to it by call id (sideband) to
 * read every usage report, and can hang it up at any moment.
 */
export class OpenAIRealtimeProvider implements RealtimeProvider {
  readonly name = "openai";
  private readonly client: OpenAI;
  constructor(private readonly apiKey: string) {
    this.client = new OpenAI({ apiKey, maxRetries: 0, timeout: 15_000 });
  }

  async createCall(sdpOffer: string, session: RealtimeSessionConfig) {
    let res: Response;
    try {
      res = await this.client.realtime.calls.create({ sdp: sdpOffer, session: sessionPayload(session) as never });
    } catch (e) {
      throw new AiProviderError(`No se pudo abrir la llamada de voz: ${e instanceof Error ? e.message : String(e)}`, "failed");
    }
    const location = res.headers.get("location") ?? "";
    const callId = location.split("/").filter(Boolean).at(-1) ?? "";
    const answerSdp = await res.text();
    if (!callId || !answerSdp) {
      // Without a call id the server cannot control the call: never hand the answer to the browser.
      throw new AiProviderError("El proveedor no devolvió el identificador de la llamada; no se puede controlar el gasto.", "failed");
    }
    return { callId, answerSdp };
  }

  /**
   * The call becomes attachable only once the browser's WebRTC connection is up, so a first
   * attempt can be refused: retry every 700 ms until it opens (the monitor's connect timeout decides
   * when to give up and hang up). After it opened, a close is reported (fail-closed).
   */
  connectSideband(callId: string): RealtimeSideband {
    const handlers = { open: [] as (() => void)[], event: [] as ((e: { type: string }) => void)[], close: [] as ((w: string) => void)[] };
    let ws: WebSocket | null = null;
    let opened = false;
    let stopped = false;
    let attempts = 0;
    const connect = () => {
      if (stopped) return;
      attempts++;
      // Attaching to an existing call requires the Authorization HEADER (verified: the
      // subprotocol credential is rejected with 401 missing_authorization). Node's WebSocket
      // accepts headers in its init object.
      const sock = new (WebSocket as unknown as new (url: string, init: { protocols: string[]; headers: Record<string, string> }) => WebSocket)(
        `wss://api.openai.com/v1/realtime?call_id=${encodeURIComponent(callId)}`,
        // No subprotocol: a WebSocket client aborts when it requested one and the 101 does not
        // echo it. The HTTPS replay of this handshake returns 101 with the header alone.
        { protocols: [], headers: { Authorization: `Bearer ${this.apiKey}` } },
      );
      ws = sock;
      sock.addEventListener("open", () => {
        opened = true;
        handlers.open.forEach((f) => f());
      });
      sock.addEventListener("message", (m) => {
        try {
          const ev = JSON.parse(String(m.data));
          handlers.event.forEach((f) => f(ev));
        } catch {
          /* ignore non-JSON */
        }
      });
      sock.addEventListener("close", (c) => {
        if (stopped) return;
        if (!opened) {
          if (attempts === 1 || attempts === 5) void this.diagnoseHandshake(callId, attempts);
          setTimeout(connect, 700); // not attachable yet: try again
          return;
        }
        handlers.close.forEach((f) => f(`closed:${c.code}:${c.reason || ""}:attempts=${attempts}`));
      });
    };
    connect();
    return {
      onOpen: (f) => handlers.open.push(f),
      onEvent: (f) => handlers.event.push(f as never),
      onClose: (f) => handlers.close.push(f),
      send: (ev) => {
        if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(ev));
      },
      close: () => {
        stopped = true;
        try {
          ws?.close();
        } catch {
          /* ignore */
        }
      },
    };
  }

  /** The WebSocket API hides why a handshake failed: replay it over HTTPS and log status + body. */
  private async diagnoseHandshake(callId: string, attempt: number) {
    const https = await import("node:https");
    const crypto = await import("node:crypto");
    await new Promise<void>((done) => {
      const req = https.request({
        host: "api.openai.com",
        path: `/v1/realtime?call_id=${encodeURIComponent(callId)}`,
        headers: {
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": crypto.randomBytes(16).toString("base64"),
          Authorization: `Bearer ${this.apiKey}`,
        },
      });
      req.on("upgrade", (res, sock) => {
        console.error(
          `[voice-sideband] intento ${attempt}: el handshake HTTPS SÍ abre (${res.statusCode}) para ${callId} · protocolo=${res.headers["sec-websocket-protocol"] ?? "(ninguno)"} · extensiones=${res.headers["sec-websocket-extensions"] ?? "(ninguna)"}`,
        );
        sock.destroy();
        done();
      });
      req.on("response", (res) => {
        let b = "";
        res.on("data", (d) => (b += d));
        res.on("end", () => {
          console.error(`[voice-sideband] intento ${attempt}: handshake rechazado ${res.statusCode} ${b.replace(/\s+/g, " ").slice(0, 400)}`);
          done();
        });
      });
      req.on("error", (e) => {
        console.error(`[voice-sideband] intento ${attempt}: error de red ${e.message}`);
        done();
      });
      req.end();
    });
  }

  async hangup(callId: string) {
    await this.client.realtime.calls.hangup(callId);
  }
}

let override: RealtimeProvider | null | undefined;

/** Null when voice is switched off or no provider credentials exist. */
export function getRealtimeProvider(): RealtimeProvider | null {
  if (override !== undefined) return override;
  const env = getEnv();
  if (!env.ROLEPLAY_VOICE_ENABLED || !env.OPENAI_API_KEY) return null;
  return new OpenAIRealtimeProvider(env.OPENAI_API_KEY);
}

/** Test-only injection of a realtime double. `undefined` restores env-based resolution. */
export function setRealtimeProviderForTests(p: RealtimeProvider | null | undefined): void {
  override = p;
}
