# Hotfix Sprint 3.5 — Carga masiva de archivos grandes

## Diagnóstico

| Hallazgo | Detalle |
| --- | --- |
| Mensaje (1ª causa) | `"Carga demasiado grande"` / `"…canal proxy (15 MB)…"` |
| Origen | `PUT /api/import-batches` → HTTP 413 |
| Causa backend | Body multipart limitado por `IMPORT_BATCH_PROXY_MB` (15) |
| Causa UI (hotfix follow-up) | El cliente seguía pudiendo enviar el ZIP completo por el proxy; el gerente veía el 413 en vez de chunks automáticos |
| ZIP real | ~145 MB · 31 entradas · máx. ~50.8 MB |

**Corrección UI:** `shouldUseResumableUpload` fuerza chunks para **todo ZIP** y para archivos > proxy; nunca muestra jerga de proxy/Storage.

## Cambios

1. **Límites separados y configurables**
   - `IMPORT_BATCH_MAX_FILE_MB` (default 60) — documento individual tras expandir
   - `IMPORT_BATCH_MAX_ZIP_MB` (default 200) — contenedor ZIP
   - `IMPORT_BATCH_PROXY_MB` (default 15) — techo del multipart vía Next.js
   - `IMPORT_BATCH_CHUNK_MB` (default 4) — chunks reanudables
   - Se mantienen guards de bomb / entries / traversal

2. **Carga directa / reanudable** (`/api/import-batches/uploads`)
   - ZIPs y archivos grandes: **chunks reanudables** (4 MB) vía app → ensamblado en servidor (bypass Next.js; el ZIP **no** se guarda entero en el bucket de documentos)
   - Documentos individuales medianos en Supabase: `createSignedUploadUrl` opcional
   - Finalización registra/expande el ZIP **sin IA**; cada documento extraído sí va a Storage

3. **Parcialidad**
   - Documento sobre el máximo → `needs_attention` + motivo; el resto del lote sigue
   - Formatos no admitidos dentro del ZIP → skipped / atención (ejecutables y bombs siguen abortando el ZIP)

4. **Reintento por ítem**
   - UI «Reintentar archivo» + `POST /api/import-batches/retry-item`
   - No requiere volver a subir el lote completo

5. **Bucket Storage**
   - `ensureSupabaseBucket` alinea `fileSizeLimit` con `max(MAX_UPLOAD, FILE, ZIP)`

## Límites resultantes (defaults)

| Límite | Default | Justificación HER2DX |
| --- | --- | --- |
| Proxy Next.js | 15 MB | Evitar 413 / OOM en el app server |
| ZIP | 200 MB | Cubre ~145 MB |
| Descomprimido | 200 MB | Cubre ~150 MB |
| Por documento | 60 MB | Cubre ~50.8 MB |
| Entradas ZIP | 100 | Cubre 31 |
| Chunk | 4 MB | Reanudable bajo proxy |

## Validación ZIP HER2DX (sin IA)

```bash
pnpm tsx src/scripts/validate-her2dx-zip.ts ~/Downloads/HER2DX-20261105T163840Z-1-001.zip
```

Resultado observado (2026-11-05):

- Comprimido: 145 099 219 bytes
- Descomprimido: 150 289 581 bytes
- 31 entradas aceptadas, 0 skipped
- Máx. archivo: 50 821 296 bytes
- Expand OK ~1.7 s · **sin IA**

No inicia extracción LLM. Con `AI_CONFIDENTIAL_PROCESSING_APPROVED=false` y confidencialidad del lote, el worker tampoco envía contenido a OpenAI.

### Infra Storage

Si `updateBucket(fileSizeLimit: 200MB)` falla con límite del plan, el flujo chunked sigue válido: el ZIP no se almacena como un solo objeto; solo los documentos individuales (≤ `IMPORT_BATCH_MAX_FILE_MB`). Confirmá en Dashboard → Storage que el techo del proyecto cubra ~60 MB por objeto.

## Tests

- `tests/unit/import-upload-limits.test.ts` — oversized skip, zip bomb, chunks interrumpidos, límites de sesión
- `tests/integration/import-batch.test.ts` — needs_attention + retry
- Regresión suites existentes
