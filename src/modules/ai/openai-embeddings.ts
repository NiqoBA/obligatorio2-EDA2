import OpenAI from "openai";
import { AiProviderError, type EmbeddingProvider, type EmbeddingResult } from "./types";

/** OpenAI embeddings adapter (text-embedding-3-* supports a `dimensions` parameter). */
export class OpenAIEmbeddingProvider implements EmbeddingProvider {
  readonly name = "openai";
  private readonly client: OpenAI;

  constructor(
    apiKey: string,
    readonly model: string,
    readonly dimensions: number,
  ) {
    this.client = new OpenAI({ apiKey, maxRetries: 2, timeout: 60_000 });
  }

  async embed(texts: string[]): Promise<EmbeddingResult> {
    if (texts.length === 0) return { vectors: [], usage: {}, provider: this.name, model: this.model };
    try {
      const res = await this.client.embeddings.create({
        model: this.model,
        input: texts,
        dimensions: this.dimensions,
        encoding_format: "float",
      });
      const vectors = [...res.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
      for (const v of vectors) {
        if (v.length !== this.dimensions) {
          throw new AiProviderError(
            `Dimensión de embedding inesperada: ${v.length} (se esperaba ${this.dimensions})`,
            "invalid_output",
          );
        }
      }
      return { vectors, usage: { inputTokens: res.usage.prompt_tokens }, provider: this.name, model: this.model };
    } catch (e) {
      if (e instanceof AiProviderError) throw e;
      if (e instanceof OpenAI.APIError) {
        const retryable = e.status === undefined || e.status === 429 || e.status >= 500;
        throw new AiProviderError(`Error de OpenAI (${e.status ?? "red"}): ${e.message}`, "failed", {}, retryable);
      }
      throw new AiProviderError(`Error generando embeddings: ${(e as Error).message}`, "failed", {}, true);
    }
  }
}
