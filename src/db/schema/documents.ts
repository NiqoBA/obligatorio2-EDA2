import { type AnyPgColumn, boolean, index, integer, pgTable, smallint, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, tsz, updatedAt, contentScopeColumns } from "./_shared";
import { markets, organizations, users } from "./access";
import { products } from "./catalog";
import { documentConfidentiality, documentType, documentVersionStatus, referenceOrigin, sourceType } from "./enums";

/**
 * Where information comes from: an internal document, a partner's official
 * material, a primary publication, a clinical guideline, an institution...
 * `authorityRank` encodes the research priority (1 = highest).
 */
export const sources = pgTable(
  "sources",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    type: sourceType("type").notNull(),
    title: text("title").notNull(),
    publisher: text("publisher"),
    url: text("url"),
    doi: text("doi"),
    publishedOn: text("published_on"), // free-form (YYYY, YYYY-MM or YYYY-MM-DD) — sources are imprecise
    accessedAt: tsz("accessed_at"),
    authorityRank: smallint("authority_rank").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("sources_org_type_idx").on(t.organizationId, t.type)],
);

export const documents = pgTable(
  "documents",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    marketId: uuid("market_id")
      .notNull()
      .references(() => markets.id, { onDelete: "restrict" }),
    ...contentScopeColumns(),
    sourceId: uuid("source_id").references(() => sources.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    documentType: documentType("document_type").notNull(),
    /** Defaults to the most restrictive level; the uploader must declare it explicitly. */
    confidentiality: documentConfidentiality("confidentiality").notNull().default("confidential"),
    description: text("description"),
    /** Latest uploaded version. Set after the version row exists. */
    currentVersionId: uuid("current_version_id").references((): AnyPgColumn => documentVersions.id, {
      onDelete: "set null",
    }),
    createdById: uuid("created_by_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    archivedAt: tsz("archived_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("documents_scope_idx").on(t.organizationId, t.productId, t.marketId)],
);

export const documentVersions = pgTable(
  "document_versions",
  {
    id: id(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    versionNumber: integer("version_number").notNull(),
    storageKey: text("storage_key").notNull(),
    originalFilename: text("original_filename").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    /** SHA-256 of the file contents; used to detect duplicates. */
    sha256: text("sha256").notNull(),
    status: documentVersionStatus("status").notNull().default("uploaded"),
    pageCount: integer("page_count"),
    characterCount: integer("character_count"),
    /** Parser used and its warnings, e.g. "pdf/unpdf". */
    extractor: text("extractor"),
    statusDetail: text("status_detail"),
    uploadedById: uuid("uploaded_by_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    processedAt: tsz("processed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("document_versions_doc_number_uq").on(t.documentId, t.versionNumber),
    index("document_versions_sha_idx").on(t.sha256),
  ],
);

/**
 * Traceable text fragment of a document version. Carries its location
 * (pages / section heading / character offsets) so every claim can be cited.
 */
export const documentChunks = pgTable(
  "document_chunks",
  {
    id: id(),
    documentVersionId: uuid("document_version_id")
      .notNull()
      .references(() => documentVersions.id, { onDelete: "cascade" }),
    chunkIndex: integer("chunk_index").notNull(),
    content: text("content").notNull(),
    pageStart: integer("page_start"),
    pageEnd: integer("page_end"),
    sectionTitle: text("section_title"),
    charStart: integer("char_start").notNull(),
    charEnd: integer("char_end").notNull(),
    contentSha256: text("content_sha256").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("document_chunks_version_index_uq").on(t.documentVersionId, t.chunkIndex)],
);

/**
 * Bibliographic references. References extracted from documents are only
 * stored when their citation text literally appears in a chunk (`chunkId`).
 * `isVerified` is set by a human after checking the reference itself.
 */
export const bibliographicReferences = pgTable(
  "bibliographic_references",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    sourceId: uuid("source_id").references(() => sources.id, { onDelete: "set null" }),
    origin: referenceOrigin("origin").notNull(),
    citationText: text("citation_text").notNull(),
    authors: text("authors"),
    title: text("title"),
    journal: text("journal"),
    year: smallint("year"),
    doi: text("doi"),
    pmid: text("pmid"),
    url: text("url"),
    /** The fragment where the citation was found (for extracted references). */
    chunkId: uuid("chunk_id").references(() => documentChunks.id, { onDelete: "set null" }),
    documentVersionId: uuid("document_version_id").references(() => documentVersions.id, {
      onDelete: "cascade",
    }),
    isVerified: boolean("is_verified").notNull().default(false),
    verifiedById: uuid("verified_by_id").references(() => users.id, { onDelete: "set null" }),
    verifiedAt: tsz("verified_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("bib_refs_org_idx").on(t.organizationId),
    index("bib_refs_doc_version_idx").on(t.documentVersionId),
  ],
);
