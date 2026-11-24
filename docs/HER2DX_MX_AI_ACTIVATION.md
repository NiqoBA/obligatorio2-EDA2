# HER2DX MX — Activación IA (pre-lanzamiento)

**Lote:** Biblioteca HER2DX MX · `f13b174a-f098-4c4e-b031-02cf82762917`  
**Estado al informe:** autorización por lote implementada; **extracción IA aún no encolada** (pendiente confirmación de alcance/presupuesto).

## Autorización

- **Modelo elegido:** autorización **por lote** (`import_batches.ai_external_*`), no el flag global.
- **Riesgo del flag global** `AI_CONFIDENTIAL_PROCESSING_APPROVED=true`: habilitaría *cualquier* documento confidencial de *cualquier* producto/mercado en esta app. **No se modificó.**
- UI: Gerente → lote → registrar autorización OpenAI → confirmar costo → encolar.

## ZIP 31 → 28

| Entrada | Destino |
| --- | --- |
| 31 archivos aceptados en el ZIP | — |
| 2 pares con SHA-256 idéntico | 1 de cada par en el lote (duplicado exacto) |
| `HER2DX/her2dx triptico general digital 11 2026.pdf` (~50,8 MB) | **No registrado** en el lote |
| **Total en lote** | **28** |

Duplicados en ZIP (mismo contenido):

1. `2025-SABCS EA1181-CompassHER2 v5_AP.pptx` ≡ `…v5_AP(1).pptx`
2. `2023 Villacampa G et al 7 cohorts.pdf` ≡ `…cohorts(1).pdf`

El tríptico no está; no reimportar hasta decidir si debe entrar al lote MX.

## Estimación (tarifas `.env`)

- Modelo: `AI_CHAT_MODEL` (`gpt-6.1-sol`)
- USD/1M tokens: input `AI_COST_USD_PER_1M_INPUT` (2) · output `AI_COST_USD_PER_1M_OUTPUT` (8)
- Elegibles: **22** · OCR pendiente: **6** · ~**97** ventanas · ~**1,16M** in / **0,36M** out
- **Costo estimado total: ~USD 5,18**

Dominan el costo (mercados ≠ MX / decks comerciales):

| Documento | ~USD |
| --- | ---: |
| HER2DX Uruguay 2026.pptx | 1,65 |
| HER2DX Chile May 2026.pptx | 1,65 |

## Próximo paso (humano)

Confirmar alcance antes de pulsar «Encolar extracción IA» en la UI.
