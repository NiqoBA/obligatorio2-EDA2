/**
 * TEST DOUBLES — never used by the application. They let the automated suite
 * exercise the pipeline deterministically without calling a real provider.
 */
import { createHash } from "node:crypto";
import type { z } from "zod";
import { EMBEDDING_DIMENSIONS } from "@/db/schema";
import type { ChatProvider, EmbeddingProvider, StructuredRequest } from "@/modules/ai/types";

/** Returns canned structured output built from the user message by a callback. */
export class FakeChatProvider implements ChatProvider {
  readonly name = "fake";
  readonly model = "fake-chat";
  calls: StructuredRequest<z.ZodType>[] = [];
  constructor(private readonly respond: (userMessage: string) => unknown) {}
  async generateStructured<S extends z.ZodType>(request: StructuredRequest<S>) {
    this.calls.push(request);
    const data = request.schema.parse(this.respond(request.user)) as z.infer<S>;
    return { data, usage: { inputTokens: 1, outputTokens: 1 }, provider: this.name, model: this.model };
  }
}

/** Deterministic bag-of-words hashing embedding: texts sharing words are closer. */
export class FakeEmbeddingProvider implements EmbeddingProvider {
  readonly name = "fake";
  readonly dimensions = EMBEDDING_DIMENSIONS;
  constructor(readonly model = "fake-embedding") {}
  async embed(texts: string[]) {
    const vectors = texts.map((t) => {
      const v = new Array<number>(this.dimensions).fill(0);
      for (const word of t.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []) {
        const h = createHash("md5").update(word).digest();
        v[h.readUInt32BE(0) % this.dimensions]! += 1;
      }
      const norm = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
      return v.map((x) => x / norm);
    });
    return { vectors, usage: {}, provider: this.name, model: this.model };
  }
}

/** Extract `<fragmento id="F0" ...>content</fragmento>` blocks from a prompt. */
export function fragmentsOf(userMessage: string): { id: string; content: string }[] {
  return [...userMessage.matchAll(/<fragmento id="(F\d+)"[^>]*>\n([\s\S]*?)\n<\/fragmento>/g)].map((m) => ({
    id: m[1]!,
    content: m[2]!,
  }));
}

/**
 * Streaming test double: emits the JSON of the canned answer in small chunks with real async
 * gaps (so callers observe progressive deltas), can fail before/mid stream and honours abort.
 */
export class FakeStreamingChatProvider implements ChatProvider {
  readonly name = "fake-stream";
  readonly model = "fake-stream-chat";
  calls: StructuredRequest<z.ZodType>[] = [];
  failBefore = false;
  failAfterChunks: number | null = null;
  chunkSize = 7;
  /** Hook to observe/abort mid-stream (called after each chunk with its index). */
  onChunk?: (index: number) => void | Promise<void>;
  constructor(private readonly respond: (userMessage: string) => unknown) {}

  async generateStructured<S extends z.ZodType>(request: StructuredRequest<S>) {
    this.calls.push(request);
    const data = request.schema.parse(this.respond(request.user)) as z.infer<S>;
    return { data, usage: { inputTokens: 1, outputTokens: 1 }, provider: this.name, model: this.model };
  }

  async streamStructured<S extends z.ZodType>(
    request: StructuredRequest<S>,
    _ctx: unknown,
    opts: { onTextDelta: (d: string) => void; signal?: AbortSignal },
  ) {
    this.calls.push(request);
    if (this.failBefore) throw new Error("upstream unavailable");
    const json = JSON.stringify(this.respond(request.user));
    let i = 0;
    for (let k = 0; i < json.length; k++) {
      if (opts.signal?.aborted) throw new Error("aborted");
      if (this.failAfterChunks != null && k >= this.failAfterChunks) throw new Error("stream broke");
      opts.onTextDelta(json.slice(i, i + this.chunkSize));
      i += this.chunkSize;
      await this.onChunk?.(k);
      await new Promise((r) => setTimeout(r, 1));
    }
    const data = request.schema.parse(JSON.parse(json)) as z.infer<S>;
    return { data, usage: { inputTokens: 1, outputTokens: 1 }, provider: this.name, model: this.model };
  }
}
