# Sprint 3.5 — Entrega: ingesta masiva y curación inteligente

## Objetivo

Self-service para que un gerente cargue N documentos (o un ZIP), deje procesar en segundo plano, revise clasificación/fichas, consolide conocimiento, detecte conflictos y proponga capacitación — **sin scripts ni intervención de desarrollo**.

Sin reglas hardcodeadas de HER2DX. Reutiliza la base de conocimiento existente.

## Arquitectura

| Pieza | Rol |
| --- | --- |
| `import_batches` / `import_batch_items` | Lote + ítems con etapas |
| `expandZipSafe` | ZIP con guards (traversal, bomb, exees, profundidad) |
| Cola `processing_jobs` | Misma cola Postgres + `pnpm worker` / `kickJobs` |
| `document_ingestion` | Extracción → clasificación → propuestas de ficha |
| `batch_consolidate` / `batch_conflict_scan` | Jobs de lote |
| UI `/gerente/conocimiento/importar` | Flujo gerente |

Transiciones de ítem (backend): uploaded → validating → classifying → extracting → analyzing → ready_for_consolidation | needs_attention | failed | duplicate_exact | cancelled.

## Formatos

| Formato | Extracción |
| --- | --- |
| PDF | unpdf |
| DOCX | mammoth |
| TXT/MD | UTF-8 |
| PPTX | texto de diapositivas (XML); sin interpretar gráficos como exactos |
| PNG/JPG | `needs_attention` (OCR no configurado) |
| ZIP | contenedor seguro → archivos anteriores |

## Seguridad / costos

- Confidencialidad por defecto del lote; IA externa solo si `AI_CONFIDENTIAL_PROCESSING_APPROVED`.
- Estimación de costo antes de arrancar; confirmación en UI.
- Límites: `IMPORT_BATCH_*` (ZIP/file/proxy/chunk separados), `MAX_UPLOAD_MB`.
- Cargas > `IMPORT_BATCH_PROXY_MB`: signed URL (Supabase) o chunks reanudables — ver `docs/SPRINT3_5_HOTFIX_LARGE_UPLOAD.md`.
- Duplicados exactos por SHA-256 (no reproceso).
- Aislamiento org/mercado/permisos + auditoría.
- RLS en tablas nuevas (`0010`).

## Consolidación y conflictos

- Propuestas en `card_consolidation_proposals` (aceptar/rechazar **no publica**).
- Conflictos en `knowledge_conflicts` con resolución auditada por `cards:review`.
- Currículo: reutiliza `proposeCurriculumFromCards` (Sprint 2).

## Migraciones

- `drizzle/0009_real_darkstar.sql`
- `drizzle/0010_enable_rls_import.sql`

## Tests

- Unit: `tests/unit/import-zip.test.ts`
- Integration: `tests/integration/import-batch.test.ts`
- Regresión: suites Sprints 1–3

## Limitaciones

- OCR real no implementado (configurable a futuro); escaneados → needs_attention.
- Clasificación/consolidación dependen de OpenAI cuando hay clave.
- Lote HER2DX real: no procesar con LLM si no hay autorización de transferencia; validar con documentos sintéticos.
- Concurrencia de worker sigue siendo claim-one; `IMPORT_BATCH_CONCURRENCY` es guía operativa.
- Relación semántica entre documentos (`document_relations`) modelada; población automática limitada a consolidación por concepto.

## Cómo operar (gerente)

1. Conocimiento → **Importar y procesar documentos**
2. Crear lote (producto/mercado del scope)
3. Arrastrar archivos / ZIP
4. Iniciar procesamiento (se puede cerrar el navegador)
5. Revisar ítems, consolidar, conflictos
6. Aprobar fichas en el flujo existente
7. Generar propuesta de capacitación
