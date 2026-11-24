/**
 * Optional hard budget for ONE process run (e.g. an authorized paid QA run): AI_RUN_BUDGET_USD.
 *
 * Before every provider call the maximum possible cost (conservative input estimate + the output
 * cap, which also bounds reasoning tokens) must fit in what is left; otherwise the output cap is
 * lowered to fit, and if even a minimal answer does not fit the call is NOT made. Concurrent
 * calls reserve their maximum first, so parallel jobs cannot overspend. After the call the real
 * usage replaces the reservation. Unset → no limit and no behaviour change.
 */
import { DomainError } from "@/lib/errors";

export type BudgetRates = { inputPer1M: number; outputPer1M: number };

/** Below this output cap a structured answer is not worth attempting. */
export const MIN_OUTPUT_TOKENS = 800;
/** Conservative: fewer chars per token than the usual ~4 → over-estimates input. */
const CHARS_PER_TOKEN = 3;

export type Reservation = { id: number; maxCostUsd: number; maxOutputTokens: number; estInputTokens: number };

export class RunBudget {
  private spent = 0;
  private reserved = new Map<number, number>();
  private seq = 0;
  readonly ledger: { purpose: string; status: string; inputTokens: number; outputTokens: number; costUsd: number; maxCostUsd: number; maxOutputTokens: number }[] = [];

  constructor(
    readonly limitUsd: number,
    private readonly rates: BudgetRates,
  ) {}

  get spentUsd() {
    return this.spent;
  }
  get remainingUsd() {
    return this.limitUsd - this.spent - [...this.reserved.values()].reduce((a, b) => a + b, 0);
  }

  cost(inputTokens: number, outputTokens: number) {
    return (inputTokens * this.rates.inputPer1M + outputTokens * this.rates.outputPer1M) / 1_000_000;
  }

  /** Reserve the worst case of a call, lowering its output cap to fit. Throws if it cannot fit. */
  reserve(promptChars: number, requestedMaxOutput: number, purpose: string): Reservation {
    const estInputTokens = Math.ceil(promptChars / CHARS_PER_TOKEN);
    const remaining = this.remainingUsd;
    const inputCost = this.cost(estInputTokens, 0);
    const affordable = Math.floor(((remaining - inputCost) * 1_000_000) / this.rates.outputPer1M);
    const maxOutputTokens = Math.min(requestedMaxOutput, affordable);
    if (maxOutputTokens < MIN_OUTPUT_TOKENS) {
      throw new DomainError(
        "AI_UNAVAILABLE",
        `Presupuesto de la ejecución insuficiente para «${purpose}»: quedan USD ${Math.max(0, remaining).toFixed(4)}. No se hizo la llamada.`,
      );
    }
    const id = ++this.seq;
    const maxCostUsd = this.cost(estInputTokens, maxOutputTokens);
    this.reserved.set(id, maxCostUsd);
    return { id, maxCostUsd, maxOutputTokens, estInputTokens };
  }

  /** Embeddings: no output; reserve the conservative input cost at the embedding rate. */
  reserveFixed(maxCostUsd: number, purpose: string): Reservation {
    if (maxCostUsd > this.remainingUsd) {
      throw new DomainError("AI_UNAVAILABLE", `Presupuesto de la ejecución insuficiente para «${purpose}». No se hizo la llamada.`);
    }
    const id = ++this.seq;
    this.reserved.set(id, maxCostUsd);
    return { id, maxCostUsd, maxOutputTokens: 0, estInputTokens: 0 };
  }

  settleFixed(r: Reservation, purpose: string, status: string, costUsd: number, inputTokens = 0) {
    this.reserved.delete(r.id);
    this.spent += costUsd;
    this.ledger.push({ purpose, status, inputTokens, outputTokens: 0, costUsd, maxCostUsd: r.maxCostUsd, maxOutputTokens: 0 });
  }

  /**
   * Usage that happened OUTSIDE a reserved call and is only known afterwards (Realtime voice:
   * each `response.done` / transcription). Recorded as spent; the caller keeps a standing
   * reservation that covers what can still arrive before it reacts.
   */
  chargeExternal(costUsd: number, purpose: string, status = "external", tokens: { inputTokens?: number; outputTokens?: number } = {}) {
    this.spent += costUsd;
    this.ledger.push({
      purpose,
      status,
      inputTokens: tokens.inputTokens ?? 0,
      outputTokens: tokens.outputTokens ?? 0,
      costUsd,
      maxCostUsd: 0,
      maxOutputTokens: 0,
    });
  }

  /** Release a standing reservation without spending it (the external charges were recorded). */
  release(r: Reservation) {
    this.reserved.delete(r.id);
  }

  /** Replace the reservation with the real usage (also for failed calls that report usage). */
  settle(r: Reservation, purpose: string, status: string, usage: { inputTokens?: number; outputTokens?: number }) {
    this.reserved.delete(r.id);
    const inputTokens = usage.inputTokens ?? 0;
    const outputTokens = usage.outputTokens ?? 0;
    const costUsd = this.cost(inputTokens, outputTokens);
    this.spent += costUsd;
    this.ledger.push({ purpose, status, inputTokens, outputTokens, costUsd, maxCostUsd: r.maxCostUsd, maxOutputTokens: r.maxOutputTokens });
    return costUsd;
  }
}

const holder = globalThis as unknown as { __sgRunBudget?: RunBudget | null };

/** Test-only: install (or clear with undefined) the process budget. */
export function setRunBudgetForTests(b: RunBudget | null | undefined): void {
  if (b === undefined) delete holder.__sgRunBudget;
  else holder.__sgRunBudget = b;
}

/** Process-wide budget from AI_RUN_BUDGET_USD (kept across dev hot reloads). Null when unset. */
export function getRunBudget(env: { AI_RUN_BUDGET_USD?: number; AI_COST_USD_PER_1M_INPUT: number; AI_COST_USD_PER_1M_OUTPUT: number }): RunBudget | null {
  if (holder.__sgRunBudget !== undefined) return holder.__sgRunBudget;
  const limit = env.AI_RUN_BUDGET_USD;
  holder.__sgRunBudget =
    limit && limit > 0
      ? new RunBudget(limit, { inputPer1M: env.AI_COST_USD_PER_1M_INPUT, outputPer1M: env.AI_COST_USD_PER_1M_OUTPUT })
      : null;
  return holder.__sgRunBudget;
}
