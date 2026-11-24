# Sprint 2 — Entrega: diagnóstico y motor pedagógico adaptativo

## Ausencia del brief

`SouthGenetics_Sales_Academy_IT_Brief_v3.md` **no está en el workspace**. Se implementó según los requisitos explícitos del prompt del Sprint 2.

## Arquitectura (motores A–D)

| Motor | Responsabilidad | Ubicación |
| --- | --- | --- |
| **A. Pedagógico** | Objetivos, colas, prerrequisitos, avance, dominio | `plan-service`, `mastery-rules`, schema `learning_*` |
| **B. Conversacional** | Explicar, preguntar, feedback; propone acciones Zod | `coach-service`, `coach-actions` |
| **C. Evaluación** | Scoring diagnóstico + evidencia formativa | `diagnostic-service`, `scoring`, `competency_evidence` |
| **D. Conocimiento** | Retrieval filtrado + claims de frase | `searchKnowledge`, `claims/service`, filtros mercado/idioma |

El LLM **nunca** escribe dominio ni completa objetivos sin pasar por reglas de backend.

## Modelo de datos

Migraciones: `drizzle/0005_*.sql`, `drizzle/0006_enable_rls_pedagogy.sql`.

Incluye programas versionados, fases, objetivos, blueprints/ítems, intentos, scores, planes, sesiones, mensajes, evidencia, mastery (`is_demo`), claims comerciales, propuestas de currículo.

Estados de dominio: `not_assessed` | `needs_foundation` | `developing` | `proficient` | `advanced`.

## Flujos

1. **Diagnóstico** (`/diagnostico`): welcome → ítems uno a uno → finish → resultados por competencia → ruta personalizada o desde cero.
2. **Plan** persistido; cola decidida en backend; desde cero no borra el diagnóstico.
3. **Coach** (`/capacitacion`): sesión real con OpenAI estructurado + retrieval + claims; acciones Zod; PII pre-LLM; resumen al cerrar.
4. **Progreso** (`/progreso`) y **gerente/programa**: revisión de fases, gaps, propuestas desde fichas.

## Demo

Cookie explícita `sg_demo_session` (banner en UI). El cambio de vista gerente→representante **no** activa demo. Sesiones/planes/mastery oficiales aislados con `is_demo`.

## Investigación externa

`modules/research/background-search.ts`: on-demand si `WEB_SEARCH_PROVIDER` + `WEB_SEARCH_API_KEY` + `WEB_SEARCH_ENDPOINT`. Sin config → mensaje claro de no disponible. Etiqueta `BACKGROUND_LEARNING`.

## Tests

- Unit: `tests/unit/pedagogy-sprint2.test.ts` (scoring, mastery, PII, claims, acciones, web search status).
- Integration: `tests/integration/diagnostic-coach.test.ts` (diagnóstico, reanudación, rutas, coach, demo, PII).

## Limitaciones conocidas

- Sin fichas HER2DX aprobadas reales: Fase 0 conceptual; fases 1–5 plantilla con gaps.
- Claims comerciales de frase: modelo listo; sin seed de claims inventados.
- Streaming de coach: no implementado (respuesta estructurada completa por turno).
- Currículo desde fichas: propuesta draft; aplicación manual a nueva versión de programa pendiente de UX fina.
- Brief IT v3 ausente.
- Filtro PII best-effort (documentado; no cobertura total).

## Pendiente HER2DX real

- Cargar y aprobar fichas científicas MX.
- Autorizar claims de frase es-MX.
- Revisar/publicar currículo generado.
- Ítems diagnósticos de producto respaldados (hoy: fundamentos conceptuales).

## Siguiente sprint (recomendado)

- Roleplays / objeciones con claims.
- Certificación formal de supervisor.
- Aplicar propuesta curricular → nueva versión de programa con links a fichas.
- Streaming + panel enriquecido (tablas/gráficos validados).
- Informes gerenciales agregados.

## Tests ejecutados

- `pnpm test`: **95 passed** (2 skipped), incluyendo `diagnostic-coach` e integración unitaria Sprint 2.
- `pnpm typecheck`: OK.

Migraciones aplicadas en Postgres local (Docker `:5434`). La migración contra el pooler de Supabase falló por `statement timeout` al crear tipos — reintentar con conexión directa o fuera de hora pico.

## Costos / latencia (pruebas reales LLM)

No se midió un turno live OpenAI en esta corrida (tests usan `FakeChatProvider`). Para una medición live: `pnpm test:e2e` / suite live existente con `OPENAI_API_KEY`.

## Cómo probar

```bash
# Local Docker (recomendado para desarrollo)
DATABASE_URL='postgres://sgtraining:sgtraining_local_only@localhost:5434/sgtraining' pnpm db:migrate
DATABASE_URL='postgres://sgtraining:sgtraining_local_only@localhost:5434/sgtraining' SEED_DEMO_USERS=true pnpm db:seed
pnpm test
pnpm dev
```
