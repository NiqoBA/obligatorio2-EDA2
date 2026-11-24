import { index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createdAt, id, updatedAt } from "./_shared";
import { markets, organizations, users } from "./access";
import { products } from "./catalog";
import { importBatches } from "./import";
import { roleplayScenarios } from "./roleplay";

/**
 * Manager assistant ("Asistente"): a chat that PREPARES work for the existing services.
 * Conversations belong to one user (never shared) and keep the product × market active at creation.
 * Artifacts hold the editable proposal and the REFERENCES to the real records (scenario draft /
 * import batch) so cards reopen without duplicating anything.
 */
export const assistantConversations = pgTable(
  "assistant_conversations",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    marketId: uuid("market_id")
      .notNull()
      .references(() => markets.id, { onDelete: "restrict" }),
    title: text("title").notNull().default("Nueva conversación"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("assistant_conversations_user_idx").on(t.userId, t.updatedAt)],
);

export type AssistantAttachment = { localId: string; name: string; size: number; type: string };

export const assistantMessages = pgTable(
  "assistant_messages",
  {
    id: id(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => assistantConversations.id, { onDelete: "cascade" }),
    role: text("role").notNull(), // user | assistant
    content: text("content").notNull(),
    /** Client-generated id of a user message: a retry / double send never duplicates it. */
    clientMessageId: text("client_message_id"),
    /** Assistant message: the user message it answers (one reply per user message). */
    replyToId: uuid("reply_to_id"),
    attachments: jsonb("attachments").$type<AssistantAttachment[]>().notNull().default([]),
    artifactIds: jsonb("artifact_ids").$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (t) => [
    index("assistant_messages_conversation_idx").on(t.conversationId, t.createdAt),
    uniqueIndex("assistant_messages_client_uq")
      .on(t.conversationId, t.clientMessageId)
      .where(sql`${t.clientMessageId} IS NOT NULL`),
    uniqueIndex("assistant_messages_reply_uq").on(t.replyToId).where(sql`${t.replyToId} IS NOT NULL`),
  ],
);

export type AssistantImportFile = {
  localId: string;
  name: string;
  size: number;
  type: string;
  /** Set when the existing transport finished registering the file in the batch. */
  uploadedAt: string | null;
  removed?: boolean;
};

export const assistantArtifacts = pgTable(
  "assistant_artifacts",
  {
    id: id(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => assistantConversations.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    marketId: uuid("market_id")
      .notNull()
      .references(() => markets.id, { onDelete: "restrict" }),
    kind: text("kind").notNull(), // scenario | import | plan
    /** scenario: proposal | saving | saved · import: collecting | creating | ready | starting | started */
    status: text("status").notNull(),
    revision: integer("revision").notNull().default(1),
    /** Scenario proposal (validated shape) or import parameters. */
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    files: jsonb("files").$type<AssistantImportFile[]>().notNull().default([]),
    scenarioId: uuid("scenario_id").references(() => roleplayScenarios.id, { onDelete: "set null" }),
    scenarioVersionId: uuid("scenario_version_id"),
    savedRevision: integer("saved_revision"),
    batchId: uuid("batch_id").references(() => importBatches.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("assistant_artifacts_conversation_idx").on(t.conversationId, t.createdAt)],
);
