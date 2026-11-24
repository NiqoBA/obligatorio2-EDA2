/**
 * Incremental extractor for ONE top-level string field of a JSON object that arrives in
 * arbitrary chunks (OpenAI Structured Outputs streaming). It emits the decoded text of the
 * field as soon as it is produced, so the UI can show the coach's `message` progressively
 * while the rest of the structured turn (actions, cited cards) is still being generated.
 *
 * Pure and dependency-free. It never "completes" the text: validation of the full turn
 * happens only once the model finishes (see coach-service).
 */
export class JsonStringFieldStream {
  private state: "seek" | "in_value" | "done" = "seek";
  private buffer = "";
  private depth = 0;
  private inString = false;
  private escapeNext = false;
  private lastKey = "";
  private keyAccum: string | null = null;
  private pendingEscape = "";

  constructor(private readonly field: string) {}

  get finished() {
    return this.state === "done";
  }

  /** Feed a raw chunk; returns the newly decoded characters of the field (possibly ""). */
  push(chunk: string): string {
    if (this.state === "done") return "";
    let out = "";
    for (const ch of chunk) {
      if (this.state === "in_value") {
        out += this.consumeValueChar(ch);
        if (this.finished) break;
        continue;
      }
      this.scanStructure(ch);
    }
    return out;
  }

  /** Track JSON structure until we are right after `"<field>":` at depth 1 and its opening quote. */
  private scanStructure(ch: string) {
    if (this.inString) {
      if (this.escapeNext) {
        this.escapeNext = false;
        if (this.keyAccum != null) this.keyAccum += ch;
        return;
      }
      if (ch === "\\") {
        this.escapeNext = true;
        return;
      }
      if (ch === '"') {
        this.inString = false;
        if (this.keyAccum != null) {
          this.lastKey = this.keyAccum;
          this.keyAccum = null;
          this.buffer = "after_key";
        }
        return;
      }
      if (this.keyAccum != null) this.keyAccum += ch;
      return;
    }
    if (ch === "{" || ch === "[") {
      this.depth++;
      this.buffer = "";
      return;
    }
    if (ch === "}" || ch === "]") {
      this.depth--;
      this.buffer = "";
      return;
    }
    if (ch === ",") {
      this.buffer = "";
      return;
    }
    if (ch === ":") {
      if (this.buffer === "after_key") this.buffer = "after_colon";
      return;
    }
    if (ch === '"') {
      if (this.depth === 1 && this.buffer === "after_colon" && this.lastKey === this.field) {
        this.state = "in_value";
        return;
      }
      this.inString = true;
      // A string at depth 1 that is not a value is a key.
      this.keyAccum = this.depth === 1 && this.buffer !== "after_colon" ? "" : null;
      return;
    }
  }

  /** Decode one char of the target string value (handles escapes split across chunks). */
  private consumeValueChar(ch: string): string {
    if (this.pendingEscape) {
      this.pendingEscape += ch;
      const p = this.pendingEscape;
      if (p.length === 2 && p[1] !== "u") {
        this.pendingEscape = "";
        const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", '"': '"', "\\": "\\", "/": "/" };
        return map[p[1]!] ?? p[1]!;
      }
      if (p.length === 6) {
        this.pendingEscape = "";
        const code = Number.parseInt(p.slice(2), 16);
        return Number.isNaN(code) ? "" : String.fromCharCode(code);
      }
      return "";
    }
    if (ch === "\\") {
      this.pendingEscape = "\\";
      return "";
    }
    if (ch === '"') {
      this.state = "done";
      return "";
    }
    return ch;
  }
}
