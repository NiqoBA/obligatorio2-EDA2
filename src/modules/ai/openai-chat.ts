import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import type { z } from "zod";
import {
  AiProviderError,
  type ChatProvider,
  type StreamOptions,
  type StructuredRequest,
  type StructuredResult,
} from "./types";

export type Effort = "low" | "medium" | "high" | "xhigh";

/**
 * OpenAI adapter (Responses API) with Structured Outputs: the model output is
 * constrained to the JSON Schema derived from the Zod schema and parsed back.
 */
export class OpenAIChatProvider implements ChatProvider {
  readonly name = "openai";
  private readonly client: OpenAI;

  constructor(
    apiKey: string,
    readonly model: string,
    private readonly effort: Effort,
  ) {
    // Defaults unchanged (10 min, 2 retries); long-running batch operations can bound them via env.
    const timeout = Number(process.env.AI_CHAT_TIMEOUT_MS ?? 10 * 60_000);
    const maxRetries = Number(process.env.AI_CHAT_MAX_RETRIES ?? 2);
    this.client = new OpenAI({ apiKey, maxRetries, timeout });
  }

  async generateStructured<S extends z.ZodType>(
    request: StructuredRequest<S>,
  ): Promise<StructuredResult<z.infer<S>>> {
    let response;
    try {
      response = await this.client.responses.parse({
        model: this.model,
        instructions: request.system,
        input: [{ role: "user", content: request.user }],
        max_output_tokens: request.maxTokens ?? 16000,
        reasoning: { effort: request.effort ?? this.effort },
        store: false,
        text: { format: zodTextFormat(request.schema, "structured_output") },
      });
    } catch (e) {
      throw mapOpenAiError(e);
    }
    return finalizeParsed(response, this.name) as StructuredResult<z.infer<S>>;
  }

  /** Real streaming: forwards `response.output_text.delta` events as they arrive. */
  async streamStructured<S extends z.ZodType>(
    request: StructuredRequest<S>,
    _ctx: unknown,
    opts: StreamOptions,
  ): Promise<StructuredResult<z.infer<S>>> {
    let response;
    try {
      const stream = this.client.responses.stream(
        {
          model: this.model,
          instructions: request.system,
          input: [{ role: "user", content: request.user }],
          max_output_tokens: request.maxTokens ?? 16000,
          reasoning: { effort: request.effort ?? this.effort },
          store: false,
          text: { format: zodTextFormat(request.schema, "structured_output") },
        },
        { signal: opts.signal },
      );
      for await (const event of stream) {
        if (event.type === "response.output_text.delta")
          opts.onTextDelta(event.delta);
      }
      response = await stream.finalResponse();
    } catch (e) {
      if (opts.signal?.aborted)
        throw new AiProviderError("Generación cancelada", "failed");
      throw mapOpenAiError(e);
    }
    return finalizeParsed(response, this.name) as StructuredResult<z.infer<S>>;
  }
}

function mapOpenAiError(e: unknown): AiProviderError {
  if (e instanceof AiProviderError) return e;
  if (e instanceof OpenAI.AuthenticationError)
    return new AiProviderError("Credenciales de OpenAI inválidas", "failed");
  if (e instanceof OpenAI.RateLimitError) {
    return new AiProviderError(
      "Límite de uso de OpenAI alcanzado",
      "failed",
      {},
      true,
    );
  }
  if (e instanceof OpenAI.BadRequestError) {
    return new AiProviderError(
      `Solicitud rechazada por OpenAI: ${e.message}`,
      "failed",
    );
  }
  if (e instanceof OpenAI.APIError) {
    const retryable =
      e.status === undefined ||
      e.status >= 500 ||
      e.status === 408 ||
      e.status === 409;
    return new AiProviderError(
      `Error de OpenAI (${e.status ?? "red"}): ${e.message}`,
      "failed",
      {},
      retryable,
    );
  }
  return new AiProviderError(
    `Respuesta de OpenAI no válida: ${(e as Error).message}`,
    "invalid_output",
    {},
    true,
  );
}

/** Shared validation of a (parsed) Responses API result: refusal, incomplete, missing output. */
function finalizeParsed(
  response: {
    usage?: { input_tokens?: number; output_tokens?: number } | null;
    output: { type: string; content?: { type: string }[] }[];
    status?: string | null;
    incomplete_details?: { reason?: string | null } | null;
    output_parsed?: unknown;
    model: string;
  },
  providerName: string,
): StructuredResult<unknown> {
  const usage = {
    inputTokens: response.usage?.input_tokens,
    outputTokens: response.usage?.output_tokens,
  };
  const refusal = response.output
    .flatMap((item) => (item.type === "message" ? (item.content ?? []) : []))
    .find((c) => c.type === "refusal");
  if (refusal) {
    throw new AiProviderError(
      "El modelo declinó procesar el contenido",
      "refused",
      usage,
    );
  }
  if (response.status === "incomplete") {
    const reason = response.incomplete_details?.reason ?? "desconocido";
    throw new AiProviderError(
      `Respuesta incompleta del modelo (${reason})`,
      "invalid_output",
      usage,
      true,
    );
  }
  if (response.output_parsed == null) {
    throw new AiProviderError(
      "El modelo no devolvió una salida estructurada válida",
      "invalid_output",
      usage,
      true,
    );
  }
  return {
    data: response.output_parsed,
    usage,
    provider: providerName,
    model: response.model,
  };
}
