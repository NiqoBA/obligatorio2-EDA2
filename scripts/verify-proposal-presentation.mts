import "dotenv/config";
import { Client } from "pg";
import {
  ORIGINAL_REF_PENDING_LABEL,
  classifyDocumentTier,
  dedupeAndClassifyReferences,
  dedupeEvidence,
  mapClaimsToEvidence,
  originalReferencePending,
  resolveThemeFields,
} from "../src/modules/import/consolidation-presentation";

const ids = process.argv.slice(2);
const defaultIds = [
  "5ab5b7d0-9e5e-4417-91e6-7f06c39babe9", // APT/ATEMPT RFI
  "751940f4-1e78-45f0-95d2-a93d7fa0f9e4", // pCR score
  "a5b0293f-252a-4db7-af27-4c9d620e119e", // qué integra HER2DX
];

async function main() {
  const c = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await c.connect();
  for (const id of ids.length ? ids : defaultIds) {
    const { rows } = await c.query(
      `SELECT id, title, main_concept, proposal, source_card_ids, source_version_ids
       FROM card_consolidation_proposals WHERE id=$1`,
      [id],
    );
    const p = rows[0];
    if (!p) {
      console.log("MISSING", id);
      continue;
    }
    const body = p.proposal || {};
    const theme = resolveThemeFields({
      title: p.title,
      mainConcept: p.main_concept,
      themeLabel: body.themeLabel,
      subthemeLabel: body.subthemeLabel,
    });
    const ev = await c.query(
      `SELECT id, card_version_id, kind, quote, locator, chunk_id, reference_id
       FROM card_evidence WHERE card_version_id = ANY($1::uuid[])`,
      [p.source_version_ids || []],
    );
    const evidence = dedupeEvidence(
      ev.rows.map((r: Record<string, unknown>) => ({
        id: r.id as string,
        cardVersionId: r.card_version_id as string,
        kind: r.kind as string,
        quote: r.quote as string | null,
        locator: r.locator as string | null,
        chunkId: r.chunk_id as string | null,
        referenceId: r.reference_id as string | null,
      })),
    );
    const docs = await c.query(
      `SELECT d.document_type, dv.id as vid
       FROM knowledge_cards kc
       JOIN document_versions dv ON dv.id = kc.origin_document_version_id
       JOIN documents d ON d.id = dv.document_id
       WHERE kc.id = ANY($1::uuid[])`,
      [p.source_card_ids || []],
    );
    const refs = await c.query(
      `SELECT id, citation_text, doi, year, document_version_id, is_verified
       FROM bibliographic_references WHERE document_version_id = ANY($1::uuid[])`,
      [docs.rows.map((d: { vid: string }) => d.vid)],
    );
    const linked = new Set(
      ev.rows.filter((r: { reference_id: string | null }) => r.reference_id).map((r: { reference_id: string }) => r.reference_id),
    );
    const refPres = dedupeAndClassifyReferences({
      references: refs.rows.map((r: Record<string, unknown>) => ({
        id: r.id as string,
        citationText: r.citation_text as string,
        doi: r.doi as string | null,
        year: r.year as number | null,
        documentVersionId: r.document_version_id as string | null,
        isVerified: r.is_verified as boolean,
      })),
      linkedReferenceIds: linked,
      verifiedOriginalReferenceId: body.verifiedOriginalReferenceId ?? null,
    });
    const mentioned = refPres.filter((r) => r.role === "mentioned_only");
    const linkedBib = refPres.filter((r) => r.role !== "mentioned_only");
    const pending = originalReferencePending({
      documentTiers: docs.rows.map((d: { document_type: string }) => classifyDocumentTier(d.document_type)),
      linkedBibliographicCount: linkedBib.length,
      verifiedOriginalReferenceId: body.verifiedOriginalReferenceId || null,
    });
    const claims = mapClaimsToEvidence(
      [
        { text: p.main_concept as string, kind: "scientific_claim" as const },
        ...((body.keyPoints as string[]) || []).map((t) => ({ text: t, kind: "key_point" as const })),
      ],
      evidence,
    );
    console.log(
      JSON.stringify(
        {
          id: p.id,
          title: p.title,
          theme: theme.theme,
          themeSuggested: theme.themeSuggested,
          themeIsClaimLike: theme.themeIsClaimLike,
          claimPreview: String(theme.scientificClaim).slice(0, 100),
          evidenceRaw: ev.rows.length,
          evidenceDeduped: evidence.length,
          refsRaw: refs.rows.length,
          refsMentionedDeduped: mentioned.length,
          refsLinked: linkedBib.length,
          pendingOriginal: pending,
          pendingLabel: pending ? ORIGINAL_REF_PENDING_LABEL : null,
          claimSupport: claims.map((cl) => ({
            status: cl.supportStatus,
            links: cl.supportingEvidenceKeys.length,
            preview: cl.claim.slice(0, 60),
          })),
          docs: [...new Set(docs.rows.map((d: { document_type: string }) => d.document_type))],
        },
        null,
        2,
      ),
    );
  }
  const cnt = await c.query(`SELECT count(*)::int AS n FROM card_consolidation_proposals`);
  console.log("total_proposals", cnt.rows[0].n);
  await c.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
