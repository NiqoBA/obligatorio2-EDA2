import { and, asc, desc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { bibliographicReferences, documentChunks, documentVersions, documents, users } from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requireMarketAccess, requireOrganization, requirePermission } from "@/modules/auth/permissions";
import { requireAudienceWrite, visibleIn } from "@/modules/catalog/audience";
import { locatorFor } from "@/modules/documents/chunking";

/** References found in documents of the given product/market, with their provenance. */
export async function listReferences(actor: Actor, scope: { productId: string; marketId: string }) {
  requirePermission(actor, "references:read");
  requireMarketAccess(actor, scope.marketId);
  const verifier = users;
  const rows = await getDb()
    .select({
      reference: bibliographicReferences,
      documentId: documents.id,
      documentTitle: documents.title,
      versionNumber: documentVersions.versionNumber,
      chunk: {
        pageStart: documentChunks.pageStart,
        pageEnd: documentChunks.pageEnd,
        sectionTitle: documentChunks.sectionTitle,
      },
      verifiedByName: verifier.name,
    })
    .from(bibliographicReferences)
    .innerJoin(documentVersions, eq(documentVersions.id, bibliographicReferences.documentVersionId))
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .leftJoin(documentChunks, eq(documentChunks.id, bibliographicReferences.chunkId))
    .leftJoin(verifier, eq(verifier.id, bibliographicReferences.verifiedById))
    .where(
      and(
        eq(bibliographicReferences.organizationId, actor.organizationId),
        eq(documents.productId, scope.productId),
        visibleIn(documents, scope.marketId),
      ),
    )
    .orderBy(desc(bibliographicReferences.createdAt), asc(bibliographicReferences.id));
  return rows.map((r) => ({ ...r, locator: r.chunk ? locatorFor(r.chunk) : null }));
}

/** A human confirms the reference exists and is correctly cited. */
export async function markReferenceVerified(actor: Actor, referenceId: string, meta: { ipAddress?: string | null } = {}) {
  requirePermission(actor, "cards:review");
  const db = getDb();
  const [row] = await db
    .select({
      reference: bibliographicReferences,
      marketId: documents.marketId,
      doc: { productId: documents.productId, marketId: documents.marketId, scope: documents.scope, audienceMarketIds: documents.audienceMarketIds },
    })
    .from(bibliographicReferences)
    .innerJoin(documentVersions, eq(documentVersions.id, bibliographicReferences.documentVersionId))
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(eq(bibliographicReferences.id, referenceId));
  if (!row) throw new DomainError("NOT_FOUND", "Referencia no encontrada");
  requireOrganization(actor, row.reference.organizationId);
  await requireAudienceWrite(actor, row.doc);
  if (row.reference.isVerified) return;
  await db.transaction(async (tx) => {
    await tx
      .update(bibliographicReferences)
      .set({ isVerified: true, verifiedById: actor.userId, verifiedAt: new Date() })
      .where(eq(bibliographicReferences.id, referenceId));
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "reference.verified",
      entityType: "bibliographic_reference",
      entityId: referenceId,
      marketId: row.marketId,
      ipAddress: meta.ipAddress ?? null,
    });
  });
}
