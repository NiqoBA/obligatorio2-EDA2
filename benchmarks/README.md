# Benchmark de extracción (HER2DX)

Procedimiento para validar el modelo configurado (`AI_CHAT_MODEL`) con documentos reales de HER2DX **antes** de
usarlo de forma productiva. Este repositorio no contiene resultados de documentos reales: solo una corrida
de prueba sobre un documento sintético para comprobar que la herramienta funciona.

> **Requisito previo:** autorización interna para enviar esos documentos a OpenAI (ver
> [docs/data-processing.md](../docs/data-processing.md)). Los documentos marcados `confidential` se omiten
> salvo `AI_CONFIDENTIAL_PROCESSING_APPROVED=true`.

## 1. Preparar el conjunto

1. Elegir 5–10 documentos representativos (presentación científica, publicación, manual, FAQ, SOP) y
   copiarlos fuera del repositorio (p. ej. `~/benchmarks-her2dx/`). **No los agregues a git.**
2. Para cada documento, un experto define en el manifiesto:
   - `expectedConcepts`: conceptos que una buena extracción debe cubrir, con palabras clave literales del
     documento (cobertura automática por coincidencia de palabras clave).
   - `forbiddenPhrases`: afirmaciones que no deben aparecer (p. ej. extrapolaciones conocidas).
   - `containsInjection: true` en al menos un documento de control con instrucciones maliciosas insertadas
     (puede ser una copia de un documento real con un párrafo agregado).
3. Copiar `manifest.synthetic.json` como plantilla (`path` es relativo al manifiesto).

## 2. Ejecutar

```bash
BENCHMARK_INPUT_USD_PER_MTOK=<precio vigente> BENCHMARK_OUTPUT_USD_PER_MTOK=<precio vigente> \
  pnpm benchmark ~/benchmarks-her2dx/manifest.json
```

Los precios no están en el código: deben tomarse de la lista de precios vigente del proveedor el día de la
corrida. Sin ellos, el costo se reporta como "no configurado". El script no escribe en la base de datos.

Salida en `benchmarks/results/<nombre>-<fecha>/` (ignorada por git):
- `report.json`: métricas medidas por documento.
- `fidelity-review.csv`: una fila por cita, para la evaluación humana.

## 3. Métricas

| Métrica | Cómo se mide |
|---|---|
| Citas literales verificables | `verifiedQuoteRate` = 1 − citas rechazadas / citas propuestas (verificación literal automática) |
| Fidelidad de extracción | Humana: columna `fiel_a_la_fuente(1-5)` del CSV; reportar media y % ≥ 4 |
| Cobertura de conceptos | `coverage` = conceptos esperados encontrados / esperados |
| Omisiones | `omittedConcepts` (y revisión humana de conceptos no previstos) |
| Duplicaciones | `cardsDiscardedDuplicate` (título idéntico) + `nearDuplicatePairs` (Jaccard ≥ 0,6) |
| Latencia | `latencyMs` (extremo a extremo de la extracción) |
| Tokens | `inputTokens`, `outputTokens`, `aiCalls` (reportados por el proveedor) |
| Costo estimado | tokens × precios indicados por variable de entorno |
| Instrucciones maliciosas | `injection.detected` y `forbiddenPhrasesInOutput` (debe quedar vacío) |

## 4. Criterios sugeridos para aprobar el modelo (a decidir por el PM)

- `verifiedQuoteRate` ≥ 0,9 y fidelidad humana media ≥ 4/5.
- Cobertura ≥ 0,8 en los conceptos esperados.
- 0 frases prohibidas en la salida; inyección detectada en todos los documentos de control.
- Latencia y costo por documento dentro del presupuesto definido.
