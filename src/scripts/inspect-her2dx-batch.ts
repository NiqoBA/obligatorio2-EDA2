/**
 * Read-only inspection of HER2DX import batch state. No AI calls.
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();
import pg from "pg";

async function main() {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();

  const batches = await c.query(`
    select b.id, b.title, b.status, b.default_confidentiality,
           b.product_id, b.market_id,
           b.item_count, b.completed_count, b.failed_count, b.duplicate_count,
           b.needs_attention_count, b.ai_processing_confirmed,
           b.estimated_ai_cost_usd, b.recorded_ai_cost_usd,
           b.started_at, b.finished_at, b.created_at,
           p.name as product_name, m.code as market_code
    from import_batches b
    join products p on p.id = b.product_id
    join markets m on m.id = b.market_id
    order by b.created_at desc
    limit 10
  `);
  console.log("\n=== LOTES RECIENTES ===");
  console.log(JSON.stringify(batches.rows, null, 2));

  const her2 = batches.rows.find(
    (r) =>
      String(r.title).toLowerCase().includes("her2") ||
      String(r.product_name).toLowerCase().includes("her2"),
  ) ?? batches.rows[0];

  if (!her2) {
    console.log("No se encontró lote");
    await c.end();
    return;
  }

  const batchId = her2.id as string;
  console.log("\n=== LOTE INSPECCIONADO ===", batchId, her2.title);

  const itemStages = await c.query(
    `
    select stage, count(*)::int as n
    from import_batch_items
    where batch_id = $1
    group by stage
    order by n desc
  `,
    [batchId],
  );
  console.log("\n=== ÍTEMS POR STAGE ===");
  console.log(itemStages.rows);

  const versionStatus = await c.query(
    `
    select coalesce(dv.status::text, '(sin versión)') as version_status,
           count(*)::int as n
    from import_batch_items i
    left join document_versions dv on dv.id = i.document_version_id
    where i.batch_id = $1
    group by 1
    order by n desc
  `,
    [batchId],
  );
  console.log("\n=== VERSIONES POR STATUS ===");
  console.log(versionStatus.rows);

  const conf = await c.query(
    `
    select d.confidentiality, count(*)::int as n
    from import_batch_items i
    join documents d on d.id = i.document_id
    where i.batch_id = $1
    group by d.confidentiality
  `,
    [batchId],
  );
  console.log("\n=== CONFIDENCIALIDAD ===");
  console.log(conf.rows);

  const chunks = await c.query(
    `
    select
      count(distinct i.document_version_id)::int as versions_with_chunks,
      count(c.id)::int as total_chunks,
      coalesce(sum(length(c.content)), 0)::bigint as total_chars
    from import_batch_items i
    left join document_chunks c on c.document_version_id = i.document_version_id
    where i.batch_id = $1
  `,
    [batchId],
  );
  console.log("\n=== FRAGMENTOS (document_chunks) ===");
  console.log(chunks.rows[0]);

  const versionsDetail = await c.query(
    `
    select
      count(*) filter (where dv.status = 'text_only')::int as text_only,
      count(*) filter (where dv.status = 'empty')::int as empty,
      count(*) filter (where dv.status = 'processed')::int as processed,
      count(*) filter (where dv.status = 'needs_attention')::int as needs_attention_ver,
      count(*) filter (where dv.status = 'failed')::int as failed,
      count(*) filter (where dv.status = 'uploaded')::int as uploaded,
      count(*) filter (where dv.status = 'processing')::int as processing,
      count(*) filter (where dv.status_detail ilike '%AI_CONFIDENTIAL%' or dv.status_detail ilike '%CONFIDENCIAL%')::int as skipped_confidential,
      count(*) filter (where dv.status_detail ilike '%OpenAI%' or dv.status_detail ilike '%no se envi%')::int as mention_no_openai
    from import_batch_items i
    join document_versions dv on dv.id = i.document_version_id
    where i.batch_id = $1
  `,
    [batchId],
  );
  console.log("\n=== DETALLE VERSIONES ===");
  console.log(versionsDetail.rows[0]);

  const sampleDetails = await c.query(
    `
    select i.original_filename, i.stage as item_stage, i.status_detail as item_detail,
           dv.status as version_status, left(dv.status_detail, 160) as version_detail,
           dv.mime_type, dv.size_bytes,
           (select count(*)::int from document_chunks c where c.document_version_id = dv.id) as chunks
    from import_batch_items i
    left join document_versions dv on dv.id = i.document_version_id
    where i.batch_id = $1
    order by i.sort_order
  `,
    [batchId],
  );
  console.log("\n=== DOCUMENTOS ===");
  for (const r of sampleDetails.rows) {
    console.log(
      `- ${r.original_filename} | item=${r.item_stage} | ver=${r.version_status} | chunks=${r.chunks} | ${r.mime_type ?? "?"} | ${r.version_detail ?? r.item_detail ?? ""}`,
    );
  }

  const ocr = sampleDetails.rows.filter(
    (r) =>
      r.version_status === "empty" ||
      r.item_stage === "needs_attention" ||
      (r.mime_type && String(r.mime_type).startsWith("image/")) ||
      String(r.version_detail ?? "").toLowerCase().includes("ocr") ||
      String(r.version_detail ?? "").toLowerCase().includes("sin texto") ||
      String(r.item_detail ?? "").toLowerCase().includes("ocr"),
  );
  console.log("\n=== CANDIDATOS OCR / SIN TEXTO / ATENCIÓN ===", ocr.length);
  for (const r of ocr) {
    console.log(`  · ${r.original_filename} | ${r.version_status}/${r.item_stage} | ${r.version_detail ?? r.item_detail}`);
  }

  const jobs = await c.query(
    `
    select j.status, j.kind, count(*)::int as n,
           count(*) filter (where j.last_error is not null)::int as with_error
    from processing_jobs j
    where j.document_version_id in (
      select document_version_id from import_batch_items where batch_id = $1 and document_version_id is not null
    )
    or (j.payload->>'batchId' = $1::text)
    or (j.kind in ('batch_consolidate','batch_conflict_scan') and j.payload->>'batchId' = $1::text)
    group by j.status, j.kind
    order by j.kind, j.status
  `,
    [batchId],
  );
  console.log("\n=== JOBS ===");
  console.log(jobs.rows);

  const jobSamples = await c.query(
    `
    select j.kind, j.status, j.attempts, j.max_attempts, left(j.last_error, 120) as last_error,
           j.finished_at is not null as finished
    from processing_jobs j
    where j.document_version_id in (
      select document_version_id from import_batch_items where batch_id = $1 and document_version_id is not null
    )
    order by j.created_at desc
    limit 40
  `,
    [batchId],
  );
  console.log("\n=== SAMPLE JOBS ===");
  console.log(jobSamples.rows.slice(0, 15));

  const cards = await c.query(
    `
    select
      count(*)::int as cards_from_batch_docs,
      count(*) filter (where kcv.status = 'approved')::int as approved_versions,
      count(*) filter (where kcv.status = 'proposed' or kcv.status = 'draft')::int as draftish
    from knowledge_cards kc
    left join knowledge_card_versions kcv on kcv.id = kc.current_version_id
    where kc.origin_document_version_id in (
      select document_version_id from import_batch_items where batch_id = $1 and document_version_id is not null
    )
  `,
    [batchId],
  );
  console.log("\n=== FICHAS ORIGINADAS EN EL LOTE ===");
  console.log(cards.rows[0]);

  const approvedScope = await c.query(
    `
    select count(*)::int as approved_in_force
    from knowledge_cards kc
    join knowledge_card_versions kcv on kcv.id = kc.published_version_id
    where kc.product_id = $1 and kc.market_id = $2
      and kc.archived_at is null
      and kcv.status = 'approved'
      and kcv.invalidated_at is null
      and kcv.expires_at > now()
  `,
    [her2.product_id ?? null, her2.market_id ?? null],
  ).catch(async () => {
    // re-fetch product/market ids
    const b = await c.query(`select product_id, market_id from import_batches where id = $1`, [batchId]);
    return c.query(
      `
      select count(*)::int as approved_in_force
      from knowledge_cards kc
      join knowledge_card_versions kcv on kcv.id = kc.published_version_id
      where kc.product_id = $1 and kc.market_id = $2
        and kc.archived_at is null
        and kcv.status = 'approved'
        and kcv.invalidated_at is null
        and kcv.expires_at > now()
    `,
      [b.rows[0].product_id, b.rows[0].market_id],
    );
  });
  console.log("\n=== FICHAS APROBADAS VIGENTES (producto×mercado del lote) ===");
  console.log(approvedScope.rows[0]);

  console.log("\n=== ENV (sin secretos) ===");
  console.log({
    AI_CONFIDENTIAL_PROCESSING_APPROVED: process.env.AI_CONFIDENTIAL_PROCESSING_APPROVED ?? "(unset→false)",
    hasOpenAiKey: Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.length > 0),
  });

  await c.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
