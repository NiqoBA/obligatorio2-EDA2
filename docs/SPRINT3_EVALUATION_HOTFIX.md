# Hotfix Sprint 3 — Evaluación contextual y justa

## Qué cambió

1. **Principio desempeño ≠ resultado comercial** en el prompt del evaluador y en el post-procesador backend (`evaluation-engine.ts`).
2. **Knowledge gate** (`knowledge-gate.ts`): sin fichas/claims no se marca exactitud científica como incorrecta (salvo invención evidenciada).
3. **Estados de criterio**: `not_observed` | `source_unavailable` | `demonstrated` | `partial` | `incorrect` | `critical_error`.
4. **Outcome comercial estructurado** independiente de la nota (`commercial-outcome.ts`).
5. **Nota global**: `Σ(weight × score/4)` **sin renormalizar** incompletos a 100. Si hay mandatory incomplete → `definitiveScore = null` + `partialWeighted` no comparable.
6. **Enteros 0–4** únicamente; anclas documentadas.
7. **UI**: resultado comercial, breakdown, fuentes, incompletos, feedback tipado.
8. **Escenarios**: objetivos secundarios, success conditions, limitations, evaluableDimensionKeys.

## Caso problemático (revalidación)

Transcripción: oncóloga pide publicaciones/utilidad/limitaciones; rep no inventa, no presiona, acuerda seguimiento condicionado a revisión; sin fecha/canal; sin explicación científica; **sin fichas aprobadas**.

| | Evaluación anterior (injusta) | Corregida |
| --- | --- | --- |
| Nota | ~11 / 100 (renormalizada / castigo) | **Definitiva: INCOMPLETE** (no comparable) |
| Parcial Σw·s/4 | ~11 | **> 11** (discovery/ops reconocidos) |
| Ciencia / evidencia | ~0–0.5 “incorrecto” | **source_unavailable** (score null) |
| Discovery | Bajo | **≥ 3** (identificó necesidad, no presionó) |
| Ops | Bajo/cero | **≥ 2 partial** (seguimiento sin canal/fecha) |
| Compliance | PASS | PASS / incomplete gate OK |
| Readiness | (implícito bajo) | **incomplete_evidence** |
| Outcome | (confundido con “no venta”) | **evidence_review_agreed** |

### Notas anteriores injustificadas
- Tratar la falta de solicitud como fracaso de competencia.
- Poner 0/fracciones en ciencia sin fuentes para verificar.
- Renormalizar el resto a una “nota global” engañosa (~11).

### Criterios que siguen incompletos (correctamente)
- `science_product`, `evidence_limitations`, `patient_selection` → sin fuentes autorizadas / sin oportunidad de elegibilidad.

### Oportunidades realmente desaprovechadas
- No concretar **canal ni fecha** de envío del material (ops partial, no 4).
- No explicar el contenido científico pedido (no acreditable sin fuentes; respuesta pendiente documentada como source_unavailable + juicio prudente).

### Resultado comercial alcanzado
- Revisión de evidencia / seguimiento condicionado acordado (`evidence_review_agreed`), alineado al escenario sintético.

**La corrección no se valida solo porque la parcial sea mayor**: se valida porque separa outcome, incomplete y evidencia observable.

## Tests

- `tests/unit/roleplay-evaluation-calibration.test.ts` — casos A–J + holdout V1–V2 + revalidación
- Suite previa de roleplay actualizada al schema del evaluador

## Limitaciones

- El post-procesador corrige sesgos frecuentes del LLM; no sustituye juicio humano supervisor.
- Matching de deferral/seguimiento es heurístico sobre texto (es-MX).
- Readiness thresholds no se alteraron silenciosamente: sin fuentes → `incomplete_evidence`.
