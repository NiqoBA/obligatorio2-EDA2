# Hotfix Sprint 3.5 — Consolidación incremental (HER2DX MX)

## Causa precisa

El job monolítico `batch_consolidate` enviaba hasta **80 fichas completas** (intro + advanced + key points) y pedía hasta **20 grupos** en **una sola** respuesta Structured Outputs (`max_output_tokens` por defecto 16k). Con ~347 fichas / ~65k tokens de entrada estimados, el modelo cortaba por `max_output_tokens` / timeout. Reintentar la misma operación fallaba igual.

Además, al encolar, el lote pasaba a `consolidating` y el botón UI **no incluía** ese estado → el gerente perdía la acción.

## Arquitectura nueva

1. **Agrupación** por producto×mercado implícito + `contentType` + uso + concepto normalizado (sin un solo LLM gigante).
2. **Partición** por `CONSOLIDATION_MAX_CARDS_PER_GROUP` / tokens de entrada-salida.
3. **Síntesis** de **un grupo por llamada** con payload compacto (sin ensayos largos) y Zod chico.
4. **Persistencia inmediata** en `card_consolidation_proposals` + estado por grupo en `card_consolidation_groups` / `card_consolidation_runs` (idempotente, reanudable, presupuesto).
5. UI: progreso, reintento de fallidos/diferidos, botón visible también en `consolidating`.

## Límites (env)

- `CONSOLIDATION_MAX_CARDS_PER_GROUP` (default 8)
- `CONSOLIDATION_MAX_INPUT_TOKENS` (default 6000)
- `CONSOLIDATION_MAX_OUTPUT_TOKENS` (default 3500)

No se subió el techo global del modelo como “solución”.

## Validación HER2DX MX (2026-11-05)

| Métrica | Valor |
| --- | --- |
| Fichas originales | 347 (intactas, `pending_review`) |
| Grupos temáticos | 40 |
| Propuestas generadas | 38 (`proposed`, sin auto-aprobar) |
| Diferidos por presupuesto | 2 |
| Fallidos | 0 |
| Conflictos conservados | 19 (6 vinculados a grupos) |
| Costo consolidación run | ~USD 0.48 |
| Presupuesto lote | USD 8 (extracción ~6.97 + batch jobs previos) |
| Estado lote | `pending_review` |

UI: `/gerente/conocimiento/importar/f13b174a-f098-4c4e-b031-02cf82762917` — panel de consolidación incremental + propuestas + conflictos. Botón «Reintentar grupos fallidos» para los 2 diferidos si se amplía presupuesto.
