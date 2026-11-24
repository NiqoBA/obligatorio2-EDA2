# Sprint 3 — Entrega: motor de roleplays médicos (texto)

## Alcance POC

- Producto: HER2DX · Mercado: México · Idioma: es-MX
- Escenarios versionados (gerente) → visitas de texto (representante) → evaluación independiente → refuerzo coach
- Sin proveedor de voz (contrato reservado en `modules/roleplay/contracts.ts`)
- Sin certificar automáticamente readiness/HER2DX clínico

## Arquitectura

| Pieza | Responsabilidad | Ubicación |
| --- | --- | --- |
| Escenarios | CRUD, público vs oculto, versionado, publish/archive | `scenario-service.ts` |
| Sesión | Start/resume/pause, turnos, hints, finish | `session-service.ts` |
| Médico virtual | Prompt + structured turn + stateDelta | `physician-actions.ts` + LLM |
| Estado | Transiciones clampadas (no persuasión única) | `physician-state.ts` |
| Rúbrica | Dimensiones brief + INCOMPLETE≠0 + critical keys | `rubric.ts` |
| Evaluador | Agente separado; evidencia textual verificada | `finishRoleplaySession` |
| Coach link | Recomendaciones → `roleplay_coach_links` + objetivos | post-evaluación |
| UI Lovable | Catálogo, config, chat, informe | `/roleplays`, `/gerente/escenarios`, `/gerente/evaluaciones` |

El LLM del médico **nunca** escribe estado final sin `applyPhysicianDelta`. El evaluador **no** es el médico.

## Modelo de datos

Migraciones: `drizzle/0007_cool_lady_mastermind.sql`, `drizzle/0008_enable_rls_roleplay.sql`.

Tablas: `roleplay_scenarios`, `roleplay_scenario_versions` (public_config / hidden_config / rubric), `roleplay_sessions` (physician_state, is_demo, hint_paused), `roleplay_messages`, `roleplay_evaluations`, `roleplay_coach_links`.

Intentos pinnean `scenario_version_id`. Publicar otra versión no muta sesiones en curso.

## Flujos

1. **Gerente** crea borrador (público + oculto + modalidad práctica/evaluada) → publica → opcionalmente fork de nueva versión.
2. **Representante** inicia visita desde catálogo publicado → conversación texto → pausa/retoma → (práctica) pista como pausa system assisted → finalizar.
3. **Evaluador** analiza transcripción + rúbrica; filtra excerpts no presentes; compliance PASS/FAIL/INCOMPLETE independiente de la nota; readiness provisional.
4. **Coach**: recomendaciones con match best-effort a objetivos del programa; no altera certificación.

## Seguridad

- Auth Supabase + permisos `roleplay:*`
- Aislamiento mercado en servicios
- Hidden config no en APIs de rep (solo conteos de objeciones durante la visita; detalle en informe post-visita)
- Prompt injection detectada → respuesta de rechazo sin revelar hidden
- PII pre-LLM (`assertSafeForLlm`)
- Demo `is_demo` / cookie explícita; evaluaciones demo `is_official=false`
- RLS habilitado en tablas roleplay

## Seed

`seed-roleplay.ts`: escenario **[SINTÉTICO]** oncólogo escéptico. No inventa claims clínicos HER2DX.

## Tests

- Unit: `tests/unit/roleplay-sprint3.test.ts`
- Integration: `tests/integration/roleplay.test.ts` (fake LLM)
- E2E opcional: `ROLEPLAY_E2E_LIVE=1 OPENAI_API_KEY=… pnpm test:e2e -- tests/e2e/sprint3-roleplay.e2e.ts`

## Limitaciones

- Sin fichas HER2DX aprobadas vinculadas: el médico debe exigir fuentes / no inventar.
- Readiness rules parametrizadas; **no** certifican.
- Brief IT v3 ausente en repo (dimensiones tomadas del prompt Sprint 3).
- Voz: no implementada.
- Matching de objetivos coach por título parcial (best-effort).
- Streaming de turnos: no (respuesta estructurada completa).

## Costos / latencias

Con fake LLM: <1s por turno en integración. Con LLM real (E2E): registrar `latency_total_ms` en consola del test; típico 15–60s para 2 turnos + evaluación según modelo.

## Recomendaciones para voz (próximo sprint)

1. Implementar `VoiceProviderContract` (STT → texto → mismo `sayInRoleplay`; TTS de `message`).
2. Persistir `modality: "voice"` y audio refs sin cambiar el evaluador (trabaja sobre texto).
3. Marcar turnos voice-assisted si hubo dictado corregido por UI.
4. No mezclar pistas con audio del médico.

## Criterios de aceptación (checklist)

1–16 cubiertos por servicios + UI + tests fake.  
17: E2E real opt-in (`ROLEPLAY_E2E_LIVE=1`).  
Validación científica HER2DX: **no declarada** sin documentos aprobados.
