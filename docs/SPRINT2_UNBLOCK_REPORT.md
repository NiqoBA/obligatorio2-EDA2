# Sprint 2 — Desbloqueo de migración y validación integral

Fecha: 2026-11-04 · Brief `SouthGenetics_Sales_Academy_IT_Brief_v3.md`: **ausente en el workspace** (no se inventó su contenido).

---

## 1. Causa del timeout (confirmada)

| Hallazgo | Evidencia |
| --- | --- |
| Journal remoto | `drizzle.__drizzle_migrations` tenía **5** filas (0000–0004). `0005`/`0006` no aplicadas. |
| Objetos parciales | **Ninguno**: 0 enums / 0 tablas Sprint 2 tras los fallos (rollback de la transacción Drizzle). |
| Locks al diagnosticar | Sin bloqueos activos entre sesiones de usuario. |
| `statement_timeout` (Session Pooler) | **`2min`** |
| Sentencia que fallaba | Primera de `0005`: `CREATE TYPE public.activity_kind AS ENUM (...)` cancelada con `57014` / `statement timeout`, `where: while inserting index tuple … pg_type_typname_nsp_index` |
| Interpretación | No era “CREATE TYPE lento” en sí: era **espera de lock de catálogo** hasta agotar el timeout de 2 min del pooler. Probe posterior de `CREATE TYPE` en Direct y Pooler: **~143 ms** una vez libre el catálogo. |
| Conexión | `DATABASE_URL` = Session Pooler (`*.pooler.supabase.com:5432`). **Direct** `db.<ref>.supabase.co:5432` accesible desde este entorno (IPv6). |

## 2. Corrección aplicada

1. `src/db/migrate.ts`: `SET statement_timeout = '10min'` y `SET lock_timeout = '2min'` **solo a nivel de sesión**; soporte opcional de `DATABASE_DIRECT_URL` para DDL.
2. Migración remota ejecutada con Direct Connection (sin cambiar permanentemente `DATABASE_URL` de la app).
3. `.env.example` documenta `DATABASE_DIRECT_URL`.
4. **No** se marcó a mano ninguna migración como aplicada.

## 3. Estado de la migración `0005` (+ `0006`)

Tras aplicar con Direct:

- Migraciones en journal: **7/7**
- Enums Sprint 2: **14/14**
- Tablas: **22/22**
- RLS habilitado: **22/22** (sin policies abiertas; acceso server-side)
- Índices en tablas nuevas: 47 · FKs: 76
- Seed pedagógico idempotente OK (competencias, programa plantilla, diagnóstico publicado)

## 4. Estado de Supabase

- Proyecto de la app (`NEXT_PUBLIC_SUPABASE_URL` / `DATABASE_URL`): esquema Sprint 1+2 presente.
- Seed base + pedagogía aplicados; usuarios demo reactivados para UI (`is_active`, unban Auth).
- Nota: el MCP `user-supabase training` apunta a **otro** proyecto (`prusrgscteungpzohqyz`), no al de Trainer.

## 5. E2E Diagnóstico (navegador + servicio)

| # | Prueba | Resultado |
| --- | --- | --- |
| 1–2 | Bienvenida / inicio | OK (UI `representante.demo`) |
| 3–4 | Preguntas MC + caso conceptual; persistencia | OK |
| 5 | Reanudación (intento in_progress) | OK |
| 6 | Omitir pregunta | OK |
| 7–8 | Resultados por competencia persistentes | OK (UI + `/progreso`) |
| 9 | Ruta personalizada | OK → redirect `/capacitacion` |
| 10 | Demo vs oficial | Cubierto en E2E sintético (`is_demo`); banner UI presente |

Fix UI: `startDiagnosticAction` / `createPlanAction` / `startCoachAction` ahora hacen `redirect` (antes solo `revalidatePath` y la welcome no se refrescaba).

## 6. E2E Coach

### Suite sintético + LLM real — `RUN_SPRINT2_VALIDATE=1 pnpm test:e2e`

**5/5 passed** (org/producto sintéticos; no HER2DX clínico).

Incluye: claims mercado/idioma/vencimiento, diagnóstico principiante vs experto, planes distintos, demo aislada, PII, turnos LLM, resumen, reanudación.

### Navegador (HER2DX MX, sin fichas aprobadas)

Tras el fix de schema, el coach **real** respondió y escaló correctamente:

> no hay material aprobado sobre HER2… sin inventar conceptos ni cifras  
> panel “Fuente no disponible”

Comportamiento esperado ante vacío de conocimiento oficial.

### Bug corregido (calidad coach / Structured Outputs)

Fallos previos en `ai_invocations` (`invalid_output`):

- `.optional()` sin `.nullable()` (p.ej. `expectedFocus`)
- `z.record` / `additionalProperties` en `SHOW_RESOURCE`

Schema `coach-actions.ts` ajustado a requisitos strict de OpenAI. Turnos posteriores: **`succeeded`**.

### Costos / latencia observados (LLM real, `ai_invocations`)

| Propósito | Status | Tokens in/out (ej.) | Latencia |
| --- | --- | --- | --- |
| `coach_turn` | succeeded | ~1128–1310 / ~346–452 | ~9–12 s |
| `coach_summary` | succeeded | ~407 / ~550 | ~11 s |
| embeddings búsqueda | succeeded | ~16–30 in | ~0.5–1 s |

Modelo chat: el configurado en env (`gpt-6.1-sol`). **No es validación científica de HER2DX.**

### Evaluación cualitativa (sintético + UI)

- Fidelidad / no invención: OK (escala sin fichas; E2E con ficha sintética).
- Citas: solo sobre retrieval recuperado.
- Adaptación / evidencia: reglas de backend; dominio no por fluidez.
- Límites comerciales: claims filtrados por mercado/locale/vigencia.
- Incertidumbre: `ESCALATE_UNSUPPORTED_QUESTION` visible en UI.

## 7. Tests / regresión

| Comando | Resultado |
| --- | --- |
| `pnpm test` | **95 passed**, 2 skipped |
| `pnpm typecheck` | OK |
| `pnpm lint` | OK (tras limpiezas) |
| `pnpm build` | OK |
| `RUN_SPRINT2_VALIDATE=1 pnpm test:e2e` (sprint2-pedagogy) | **5 passed** |

Sprint 1 (documentos/fichas/aprobación/retrieval/roles) no se reabrió; migraciones nuevas no debilitaron RLS (enable-only, sin policies permisivas nuevas).

## 8–9. Problemas encontrados y correcciones

1. Timeout migración pooler → Direct + timeouts de sesión.
2. Usuarios demo `is_active=false` / banned (efecto colateral E2E previos) → reactivados para UI.
3. Welcome diagnóstico sin refresh → `redirect`.
4. Schema coach incompatible con Structured Outputs → nullable + payload tipado.
5. E2E inicial “pasaba” con fallback soft → assertion anti-fallback agregada.

## 10. Limitaciones pendientes

- Brief v3 no está en el repo.
- HER2DX MX sin fichas científicas aprobadas → coach no enseña contenido de producto (correcto).
- Fase 0 conceptual; fases 1–5 plantilla con gaps.
- Home del representante aún menciona “próximos sprints” (copy desactualizado).
- Investigación web externa: sin proveedor configurado.
- Streaming del coach: no implementado.
- MCP training ≠ DB Trainer.

## 11. Estado final del Sprint 2

| Criterio | Estado |
| --- | --- |
| Migración remota `0005`/`0006` | **Aplicada y verificada en Supabase** |
| Seed pedagogía | OK |
| Diagnóstico E2E UI | OK |
| Coach LLM real | OK (E2E sintético + UI con escalado honesto) |
| Tests / typecheck / lint / build | OK |
| Sprint 3 | **No iniciado** |

**Sprint 2: desbloqueado en Supabase y validado de extremo a extremo dentro de los límites de contenido aprobado disponible.**
