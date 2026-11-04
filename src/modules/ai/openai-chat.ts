import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import type { z } from "zod";
import { AiProviderError, type ChatProvider, type StructuredRequest, type StructuredResult } from "./types";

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
    this.client = new OpenAI({ apiKey, maxRetries: 2, timeout: 10 * 60_000 });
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
        reasoning: { effort: this.effort },
        store: false,
        text: { format: zodTextFormat(request.schema, "structured_output") },
      });
    } catch (e) {
      if (e instanceof OpenAI.AuthenticationError) {
        throw new AiProviderError("Credenciales de OpenAI inválidas", "failed");
      }
      if (e instanceof OpenAI.RateLimitError) {
        throw new AiProviderError("Límite de uso de OpenAI alcanzado", "failed", {}, true);
      }
      if (e instanceof OpenAI.BadRequestError) {
        throw new AiProviderError(`Solicitud rechazada por OpenAI: ${e.message}`, "failed");
      }
      if (e instanceof OpenAI.APIError) {
        const retryable = e.status === undefined || e.status >= 500 || e.status === 408 || e.status === 409;
        throw new AiProviderError(`Error de OpenAI (${e.status ?? "red"}): ${e.message}`, "failed", {}, retryable);
      }
      throw new AiProviderError(`Respuesta de OpenAI no válida: ${(e as Error).message}`, "invalid_output", {}, true);
    }

    const usage = { inputTokens: response.usage?.input_tokens, outputTokens: response.usage?.output_tokens };
    const refusal = response.output
      .flatMap((item) => (item.type === "message" ? item.content : []))
      .find((c) => c.type === "refusal");
    if (refusal) {
      throw new AiProviderError("El modelo declinó procesar el contenido", "refused", usage);
    }
    if (response.status === "incomplete") {
      const reason = response.incomplete_details?.reason ?? "desconocido";
      throw new AiProviderError(`Respuesta incompleta del modelo (${reason})`, "invalid_output", usage, true);
    }
    if (response.output_parsed == null) {
      throw new AiProviderError("El modelo no devolvió una salida estructurada válida", "invalid_output", usage, true);
    }
    return { data: response.output_parsed as z.infer<S>, usage, provider: this.name, model: response.model };
  }
}
