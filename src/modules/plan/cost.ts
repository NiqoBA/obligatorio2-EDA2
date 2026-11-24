import "server-only";

import { eq, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { products } from "@/db/schema";
import { getEnv } from "@/lib/env";

/** Share of the monthly cap from which the manager is warned before processing. */
export const BUDGET_WARNING_RATIO = 0.8;

/** Rough per-document AI cost of plan mode beyond extraction: integration (consolidation + conflicts). */
const INTEGRATION_TOKENS_PER_DOC = { input: 6000, output: 1500 };
/** Rough cost of generating the plan draft (once per integration). */
const PLAN_GENERATION_TOKENS = { input: 12000, output: 4000 };
/** Same rough extraction estimate the batch start already uses. */
const EXTRACTION_TOKENS_PER_DOC = { input: 4000, output: 1000 };

function usd(tokens: { input: number; output: number }) {
  const env = getEnv();
  return (tokens.input * env.AI_COST_USD_PER_1M_INPUT + tokens.output * env.AI_COST_USD_PER_1M_OUTPUT) / 1_000_000;
}

/**
 * AI spend of a product in the current calendar month (UTC), from the recorded provider calls of
 * its jobs: document ingestion (document → product), batch jobs (batch → product) and plan jobs
 * (result.productId). Calls outside jobs (chat) are not counted.
 */
export async function productMonthlySpendUsd(productId: string): Promise<number> {
  const env = getEnv();
  const rows = (
    await getDb().execute(sql`
      select coalesce(sum(coalesce(a.input_tokens, 0)), 0)::bigint as input, coalesce(sum(coalesce(a.output_tokens, 0)), 0)::bigint as output
      from ai_invocations a
      join processing_jobs j on j.id = a.processing_job_id
      left join document_versions dv on dv.id = j.document_version_id
      left join documents d on d.id = dv.document_id
      left join import_batches b on b.id::text = j.result->>'batchId'
      where a.created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'
        and coalesce(d.product_id, b.product_id, case when j.result->>'productId' ~ '^[0-9a-f-]{36}$' then (j.result->>'productId')::uuid end) = ${productId}
    `)
  ).rows as { input: string | number; output: string | number }[];
  const r = rows[0] ?? { input: 0, output: 0 };
  return (Number(r.input) * env.AI_COST_USD_PER_1M_INPUT + Number(r.output) * env.AI_COST_USD_PER_1M_OUTPUT) / 1_000_000;
}

export type PlanBudget = {
  /** Estimated cost of processing this upload in plan mode (extraction + integration + plan). */
  estimateUsd: number;
  spentThisMonthUsd: number;
  monthlyCapUsd: number | null;
  /** spent + estimate reaches the warning share of the cap. */
  near: boolean;
  /** The cap is already reached (processing is blocked until next month or a higher cap). */
  over: boolean;
};

export function estimatePlanProcessingUsd(documents: number): number {
  if (documents <= 0) return 0;
  return documents * (usd(EXTRACTION_TOKENS_PER_DOC) + usd(INTEGRATION_TOKENS_PER_DOC)) + usd(PLAN_GENERATION_TOKENS);
}

/** Budget view of a plan-mode product for an upload of `documents` documents. */
export async function planBudget(productId: string, documents: number): Promise<PlanBudget> {
  const [p] = await getDb().select({ cap: products.monthlyAiBudgetUsd }).from(products).where(eq(products.id, productId)).limit(1);
  const cap = p?.cap ?? null;
  const spent = await productMonthlySpendUsd(productId);
  const estimate = estimatePlanProcessingUsd(documents);
  return {
    estimateUsd: estimate,
    spentThisMonthUsd: spent,
    monthlyCapUsd: cap,
    near: cap != null && spent + estimate >= cap * BUDGET_WARNING_RATIO,
    over: cap != null && spent >= cap,
  };
}
