import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { contentScopeColumns, createdAt, id, tsz, updatedAt } from "./_shared";
import { markets, organizations, users } from "./access";
import { products } from "./catalog";
import { knowledgeConflicts } from "./import";

/** Plan mode: what sellers must never promise a client. Same multi-market scope as content. */
export const productRestrictions = pgTable(
  "product_restrictions",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    /** Origin market (where it was stated). Visibility comes from scope / audienceMarketIds. */
    marketId: uuid("market_id")
      .notNull()
      .references(() => markets.id, { onDelete: "restrict" }),
    ...contentScopeColumns(),
    text: text("text").notNull(),
    source: text("source", { enum: ["manager", "document"] }).notNull().default("manager"),
    status: text("status", { enum: ["active", "retired"] }).notNull().default("active"),
    questionId: uuid("question_id"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("product_restrictions_scope_idx").on(t.organizationId, t.productId, t.status),
    check("product_restrictions_scope_chk", sql`${t.scope} IN ('base', 'markets')`),
  ],
);

export const PLAN_QUESTION_KINDS = ["contradiction", "restriction"] as const;
export type PlanQuestionKind = (typeof PLAN_QUESTION_KINDS)[number];

/**
 * Questions the Asistente asks the manager in plan mode — the only interruptions: a real
 * contradiction between documents, and «what must never be promised to a client».
 */
export const planQuestions = pgTable(
  "plan_questions",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    marketId: uuid("market_id")
      .notNull()
      .references(() => markets.id, { onDelete: "restrict" }),
    kind: text("kind", { enum: PLAN_QUESTION_KINDS }).notNull(),
    status: text("status", { enum: ["open", "answered", "dismissed"] }).notNull().default("open"),
    conflictId: uuid("conflict_id").references(() => knowledgeConflicts.id, { onDelete: "set null" }),
    question: text("question").notNull(),
    /** contradiction: { claimA, claimB, cardVersionIds }. */
    context: jsonb("context").$type<Record<string, unknown>>().notNull().default({}),
    answer: text("answer"),
    answeredById: uuid("answered_by_id").references(() => users.id, { onDelete: "set null" }),
    answeredAt: tsz("answered_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("plan_questions_conflict_uq").on(t.conflictId).where(sql`${t.conflictId} IS NOT NULL`),
    uniqueIndex("plan_questions_restriction_uq").on(t.productId, t.marketId).where(sql`${t.kind} = 'restriction'`),
    index("plan_questions_open_idx").on(t.organizationId, t.productId, t.status),
  ],
);
