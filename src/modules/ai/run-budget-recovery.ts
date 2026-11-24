import "server-only";

import { and, gte, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { aiInvocations, roleplayVoiceEvents } from "@/db/schema";
import { getEnv } from "@/lib/env";
import { getRealtimeProvider } from "./realtime";
import { getRunBudget } from "./run-budget";

/**
 * Restart safety for a capped run (AI_RUN_BUDGET_USD + AI_RUN_BUDGET_SINCE): before this process
 * spends anything, everything already recorded since the run started is charged to its budget —
 * chat/evaluation/embedding invocations, voice usage reported by the server monitor, amounts left
 * pending at each hang-up — and any call that a previous process left without control is hung up
 * and charged its full margin (its usage was never reported).
 */
const holder = globalThis as unknown as { __sgBudgetRecovery?: Promise<RecoverySummary | null> };

export type RecoverySummary = {
  since: string;
  chatUsd: number;
  embeddingsUsd: number;
  voiceReportedUsd: number;
  pendingUsd: number;
  orphanCalls: { callId: string; marginUsd: number; hungUp: boolean }[];
  totalUsd: number;
};

export function ensureRunBudgetRecovered(): Promise<RecoverySummary | null> {
  const env = getEnv();
  const budget = getRunBudget(env);
  if (!budget || !env.AI_RUN_BUDGET_SINCE) return Promise.resolve(null);
  holder.__sgBudgetRecovery ??= (async () => {
    const since = new Date(env.AI_RUN_BUDGET_SINCE!);
    const db = getDb();
    const [inv, ev] = await Promise.all([
      db.select().from(aiInvocations).where(gte(aiInvocations.createdAt, since)),
      db
        .select()
        .from(roleplayVoiceEvents)
        .where(and(gte(roleplayVoiceEvents.occurredAt, since), inArray(roleplayVoiceEvents.type, ["usage_server", "call_ended", "budget_exhausted", "segment_opened"]))),
    ]);
    const isEmb = (m: string) => /embedding/i.test(m);
    const chatUsd = inv
      .filter((i) => !isEmb(i.model))
      .reduce((a, i) => a + ((i.inputTokens ?? 0) * env.AI_COST_USD_PER_1M_INPUT + (i.outputTokens ?? 0) * env.AI_COST_USD_PER_1M_OUTPUT) / 1e6, 0);
    const embeddingsUsd = inv.filter((i) => isEmb(i.model)).reduce((a, i) => a + ((i.inputTokens ?? 0) * env.AI_EMBEDDING_COST_USD_PER_1M) / 1e6, 0);
    const voiceReportedUsd = ev.filter((e) => e.type === "usage_server").reduce((a, e) => a + Number((e.payload as { usd?: number }).usd ?? 0), 0);
    const ended = ev.filter((e) => e.type === "call_ended" || e.type === "budget_exhausted");
    const pendingUsd = ended.reduce((a, e) => a + Number((e.payload as { pendingUsd?: number }).pendingUsd ?? 0), 0);
    const endedCalls = new Set(ended.map((e) => (e.payload as { callId?: string }).callId));
    const provider = getRealtimeProvider();
    const orphanCalls: RecoverySummary["orphanCalls"] = [];
    for (const s of ev.filter((e) => e.type === "segment_opened")) {
      const p = s.payload as { callId?: string; marginUsd?: number };
      if (!p.callId || endedCalls.has(p.callId)) continue;
      let hungUp = false;
      try {
        if (provider) {
          await provider.hangup(p.callId);
          hungUp = true;
        }
      } catch {
        hungUp = false; // already ended at the provider, or unreachable: charged anyway
      }
      orphanCalls.push({ callId: p.callId, marginUsd: Number(p.marginUsd ?? 0), hungUp });
    }
    const orphanUsd = orphanCalls.reduce((a, o) => a + o.marginUsd, 0);
    const totalUsd = chatUsd + embeddingsUsd + voiceReportedUsd + pendingUsd + orphanUsd;
    if (totalUsd > 0) budget.chargeExternal(totalUsd, "recovered_since_run_start", "recovered");
    const summary = { since: since.toISOString(), chatUsd, embeddingsUsd, voiceReportedUsd, pendingUsd, orphanCalls, totalUsd };
    console.log(`[ai-budget] recuperado desde ${summary.since}: USD ${totalUsd.toFixed(4)} · restante USD ${budget.remainingUsd.toFixed(4)}`, JSON.stringify(summary));
    return summary;
  })();
  return holder.__sgBudgetRecovery;
}

/** Test-only. */
export function resetRunBudgetRecoveryForTests() {
  delete holder.__sgBudgetRecovery;
}
