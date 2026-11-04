# Tratamiento de datos con proveedores externos de IA

Documento para el equipo de producto, legal y cumplimiento. Describe qué información sale de la plataforma
hacia el proveedor de IA (OpenAI) y qué controles existen.

## Qué se envía a OpenAI

| Flujo | Endpoint | Datos enviados | Cuándo |
|---|---|---|---|
| Extracción de fichas | Responses API (`AI_CHAT_MODEL`) | Texto extraído del documento (fragmentos), título y tipo del documento, nombre del producto y del mercado, lista de categorías temáticas | Al procesar un documento **no confidencial** |
| Indexación | Embeddings API (`AI_EMBEDDING_MODEL`) | Texto de la ficha aprobada (título, concepto, explicaciones, puntos clave, limitaciones) | Al aprobar una ficha cuyo documento de origen no es confidencial |
| Búsqueda | Embeddings API | El texto de la consulta escrita por el usuario | En cada búsqueda semántica |

**No se envían:** los archivos originales, identidades ni emails de usuarios, contraseñas, datos de pacientes
(la POC no los admite), metadatos de auditoría ni claves.

## Controles implementados

- **Clasificación de confidencialidad obligatoria** al cargar (`public`, `internal`, `confidential`; por defecto en
  la base: `confidential`).
- Los documentos **confidenciales no se envían** al proveedor salvo `AI_CONFIDENTIAL_PROCESSING_APPROVED=true`:
  el texto se extrae y fragmenta localmente y la versión queda en «Solo texto». Tampoco se indexan sus fichas.
- Las solicitudes de chat usan `store: false` (la API no debe almacenar la respuesta para su recuperación posterior).
- Las claves del proveedor solo existen en el servidor; nunca se envían al navegador (verificado sobre el bundle).
- Cada llamada queda registrada en `ai_invocations` (propósito, modelo, tokens, latencia, resultado), sin contenido.

## Limitaciones: lo que estos controles NO garantizan

- `store: false` **no equivale** a retención cero, a un acuerdo de tratamiento de datos ni a cumplimiento
  regulatorio. El proveedor puede retener datos por un período para monitoreo de abuso según sus términos vigentes.
  Las condiciones aplicables dependen del contrato de la organización con el proveedor (p. ej. DPA, ZDR) y deben
  verificarse por legal.
- El nivel de confidencialidad lo declara quien carga el documento; la plataforma no lo verifica.
- Las consultas de búsqueda las escribe el usuario y siempre se envían al proveedor de embeddings.

## Política vigente para la POC

**No cargar documentación confidencial real** ni activar `AI_CONFIDENTIAL_PROCESSING_APPROVED` hasta contar con
autorización interna explícita para ese procesamiento. Las pruebas automatizadas y E2E usan exclusivamente
contenido sintético.
