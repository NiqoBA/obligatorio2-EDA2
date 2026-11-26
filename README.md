# SouthGenetics Training AI — Sprint 1: Knowledge Management

Plataforma interna de capacitación y evaluación de representantes médicos. Este sprint construye el
**fundamento técnico** y el **módulo de gestión de conocimiento**: documentos → extracción trazable →
fichas revisadas por humanos → base de conocimiento vectorial oficial.

POC: mercado **México**, producto **HER2DX**, español latinoamericano. No se precarga contenido científico:
todo el conocimiento proviene de documentos cargados y de la revisión humana.

## Arquitectura

Monolito modular en Next.js (App Router) sobre Supabase.

```
Navegador ──► Next.js (UI + Server Actions + Route Handlers)
                 │  valida sesión (Supabase Auth JWT) y permisos en servidor
                 ▼
           src/modules/*  (dominio y servicios, sin dependencias de UI)
                 │
     ┌───────────┼──────────────┬───────────────────┐
     ▼           ▼              ▼                   ▼
 Supabase     Supabase      Cola de trabajos     OpenAI (adaptadores)
 Postgres +   Storage       en Postgres          chat: structured outputs
 pgvector     (bucket       (lease + reintentos) embeddings
 (Drizzle)    privado)      ◄── worker
```

| Módulo | Estado |
|---|---|
| 1. Knowledge Management | **Implementado** (backend + UI Lovable) |
| 2. Assessment Engine | Placeholder en `/diagnostico`; motor pendiente |
| 3. AI Training Coach | Placeholder en `/capacitacion`; motor LLM pendiente |
| 4. Medical Roleplay Engine | Placeholder en `/roleplays`; motor pendiente |
| 5. Analytics & Supervision | Dashboard con métricas reales de conocimiento/equipo; capacitación pendiente |
| Investigación externa | Solo contratos e interfaces (`src/modules/research/types.ts`) y tablas |

### Estructura

```
src/
  app/                    UI (App Router). Solo llama a servicios.
    login/                Inicio de sesión (Supabase Auth)
    (app)/                Shell por rol: gerente (conocimiento, fichas, equipo) y representante
                          (inicio, diagnóstico, coach, roleplays, progreso). Rutas en español.
    api/documents/        Carga multipart de documentos (Route Handler)
  components/             Kit visual Lovable (Panel, Pill, Shell) + shadcn/ui
  proxy.ts                Refresco de sesión Supabase + redirección optimista a /login
  db/
    schema/               Modelo de datos Drizzle (acceso, catálogo, documentos, conocimiento, operaciones)
    migrate.ts, seed.ts   Migraciones y datos demostrativos
  lib/                    env validado, errores de dominio, clientes Supabase, DAL de sesión
  modules/
    auth/                 Permisos por rol y alcance de mercado; resolución de usuario
    audit/                Registro de auditoría
    catalog/              Productos × mercados accesibles
    documents/            Validación, parsers (PDF/DOCX/TXT), fragmentación, servicio de carga
    storage/              Abstracción: Supabase Storage / sistema de archivos local
    ai/                   Interfaces de proveedor + adaptadores OpenAI + registro de consumo
    extraction/           Prompt, esquema Zod, verificación literal de evidencia
    processing/           Cola de trabajos, pipeline de ingesta, worker
    cards/                Flujo de revisión (reglas puras) y servicio de fichas
    retrieval/            Indexación y búsqueda semántica oficial
    references/           Referencias bibliográficas
    research/             Contratos del motor de investigación (sin implementación)
    learning/             Contratos del coach (sin motor LLM)
    assessment/           Contratos del diagnóstico (sin motor real)
    roleplay/             Contratos de roleplay (sin evaluador real)
    supervision/          Métricas reales de equipo y conocimiento
  scripts/worker.ts       Worker en segundo plano
drizzle/                  Migraciones SQL versionadas
tests/                    unit / integration / live
```

## Decisiones técnicas

- **Supabase como plataforma**: Postgres + pgvector (base), Auth (identidad) y Storage (originales en bucket
  privado). El acceso a datos es **solo desde el servidor** con Drizzle por conexión directa. Todas las tablas
  tienen **RLS activado sin políticas**, de modo que la Data API pública (clave publicable) no puede leerlas ni
  escribirlas.
- **Identidad vs. autorización**: Supabase Auth autentica; el rol y los mercados viven en tablas propias
  (`users`, `user_market_assignments`) y se validan en el servidor en cada operación. El JWT nunca define permisos.
- **Separación por mercado**: todo servicio exige el mercado y verifica que esté asignado al usuario
  (`requireMarketAccess`). La búsqueda aplica los filtros dentro del SQL.
- **Versionado inmutable de fichas**: editar crea una versión nueva; las versiones revisadas no se modifican.
  `knowledge_cards.published_version_id` es la única versión que se sirve como conocimiento oficial.
- **Aprobación científica ≠ autorización comercial**: aprobar requiere asignar una clasificación de uso;
  `commercial_authorized` exige un permiso distinto y una confirmación explícita, registrada aparte. Restricciones
  `CHECK` en la base impiden estados inconsistentes aunque se salte la aplicación.
- **Separación de funciones**: quien redacta una versión no puede aprobarla, autorizarla comercialmente ni
  revalidarla. Una misma persona distinta del autor puede completar ambas aprobaciones si tiene los permisos.
- **Autorización comercial desacoplada del rol**: permiso `commercial_approve` (por rol admin o concedido
  individualmente, p. ej. a cumplimiento). Es un paso posterior a la aprobación científica, sobre una versión vigente.
- **Vigencia**: al aprobar se fija el tipo de contenido y el vencimiento según políticas configurables
  (evidencia científica 12 meses, información de producto 6, mensajes comerciales 6, SOP 12, precios con fecha
  explícita). Fichas vencidas o invalidadas (cambio crítico) salen de las consultas oficiales sin perder historial.
  Se pueden revalidar.
- **Confidencialidad**: ver [docs/data-processing.md](docs/data-processing.md).
- **Anti-alucinación**: cada evidencia propuesta por la IA debe ser una **cita literal** de un fragmento real
  (verificada por código); las fichas sin evidencia verificable se descartan. DOI/año/autores de referencias se
  conservan solo si están escritos en el documento.
- **Inyección de instrucciones**: el contenido del documento va delimitado y neutralizado en el mensaje de usuario;
  las instrucciones confiables van separadas; el modelo no tiene herramientas; la salida está restringida a un
  esquema Zod; las propuestas nunca se publican solas. Si el documento intenta dar instrucciones, se marca para el revisor.
- **Procesamiento asíncrono sin infraestructura extra**: cola en Postgres con lease, reintentos con backoff y
  etapas idempotentes (texto/fragmentos se reutilizan si ya existen). Se dispara tras la carga (`after()`) y el
  worker (`pnpm worker`) recoge trabajos interrumpidos.
- **IA intercambiable**: interfaces `ChatProvider` y `EmbeddingProvider`; adaptadores OpenAI (Responses API con
  Structured Outputs y `text-embedding-3-small`). Sin clave configurada, la UI informa que la función no está
  disponible; nada se simula.
- **Recuperación**: vectorial (coseno, índice HNSW) sobre fichas aprobadas. El esquema admite agregar búsqueda
  léxica (híbrida) más adelante sin cambiar el contrato de `searchKnowledge()`.
- `cacheComponents` de Next.js desactivado: todas las páginas dependen del usuario y su mercado.

## Puesta en marcha

Requisitos: Node 22+, pnpm 9, Docker (solo para tests) y un proyecto de Supabase.

```bash
pnpm install
cp .env.example .env          # completar variables (ver abajo)
pnpm db:migrate               # crea el esquema en DATABASE_URL (Supabase)
pnpm db:seed                  # datos base + políticas de vigencia + bucket privado
                              # (SEED_DEMO_USERS=true para usuarios [DEMO]; rechazado con APP_ENV=production)
pnpm dev                      # http://localhost:3100
pnpm worker                   # (otra terminal, recomendado) procesa la cola en segundo plano
```

Los usuarios reales se crean desde **Administración → Usuarios** (contraseña temporal que debe cambiarse en el
primer ingreso). No hay registro público. Con `SEED_DEMO_USERS=true`, el seed imprime una sola vez las
contraseñas de los usuarios demo (o usa `SEED_DEMO_PASSWORD`). Usuarios demo:
`admin.demo@example.com` (admin), `gerente.demo@example.com` y `capacitador.demo@example.com` (gerentes),
`representante.demo@example.com` (representante). Todos están marcados `[DEMO]`.

### Variables de entorno

| Variable | Uso |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | URL del proyecto Supabase |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Clave publicable (login desde el servidor; segura para el navegador) |
| `SUPABASE_SECRET_KEY` | **Solo servidor.** Storage privado y creación de usuarios en el seed |
| `DATABASE_URL` | Conexión Postgres (Supabase → Connect → Session pooler) |
| `TEST_DATABASE_URL` | Base **local y descartable** para tests (Docker). Nunca Supabase |
| `STORAGE_DRIVER` | `supabase` (por defecto) o `local` |
| `SUPABASE_STORAGE_BUCKET` | Bucket privado de originales (`documents`) |
| `MAX_UPLOAD_MB` | Tamaño máximo de carga (25) |
| `AI_CHAT_MODEL` / `AI_CHAT_EFFORT` | Modelo OpenAI de extracción (`gpt-6.1-sol`) y esfuerzo de razonamiento |
| `AI_EMBEDDING_MODEL` / `AI_EMBEDDING_DIMENSIONS` | `text-embedding-3-small` / `1536` (debe coincidir con la migración) |
| `OPENAI_API_KEY` | **Solo servidor.** Sin ella, extracción y búsqueda se muestran como no disponibles |
| `APP_ENV` / `APP_URL` | Entorno (`development`/`staging`/`production`) y URL pública |
| `AI_CONFIDENTIAL_PROCESSING_APPROVED` | `false` por defecto: documentos confidenciales no se envían a la IA |
| `SEED_DEMO_USERS` | Solo desarrollo: crea usuarios `[DEMO]` |

## Tests

```bash
pnpm db:up            # Postgres + pgvector local en el puerto 5434 (crea la base de tests)
pnpm test             # unitarios + integración (con dobles de prueba para la IA)
RUN_LIVE_AI_TESTS=1 pnpm test tests/live   # opcional: llamadas reales a OpenAI (cuesta tokens)
RUN_SUPABASE_E2E=1 pnpm test:e2e           # E2E contra Supabase + OpenAI reales, contenido sintético
pnpm benchmark <manifest.json>             # benchmark de extracción (ver benchmarks/README.md)
```

La suite E2E crea una organización aislada `[E2E]` con un producto sintético, usuarios temporales en Supabase
Auth (eliminados al terminar) y recorre: login, roles, carga, Storage privado, extracción real, edición,
aprobación por otro usuario, autorización comercial, indexación, búsqueda con fuentes, exclusión de no aprobadas y
vencidas, aislamiento por mercado, RLS de la Data API y desactivación de cuentas.

Los tests de integración aplican las mismas migraciones sobre la base local y cubren: carga y validación,
duplicados, formatos inválidos, documentos vacíos, permisos y aislamiento por mercado, pipeline completo,
reintentos y trabajos interrumpidos, flujo de revisión (doble revisión, rechazo, autorización comercial,
restricciones en base de datos), indexación, búsqueda con citas y exclusión de contenido no aprobado,
archivado y modelo de embeddings vigente.

## Pendiente (siguientes sprints)

- Motores reales de coach, diagnóstico y roleplay (las UIs ya existen como preview demostrativa).
- Invitación por email (requiere SMTP propio en Supabase); hoy: alta con contraseña temporal.
- Notificaciones de vencimiento próximo (hoy: filtro «Vence pronto» en Fichas).
- Creación manual de fichas desde cero y edición de evidencia.
- OCR para PDF escaneados; visor del documento original.
- Búsqueda híbrida (léxica + vectorial) y re-ranking.
- Motor de investigación externa (contratos listos; falta un proveedor real configurable).

### Worker de procesamiento

Durante el desarrollo, ejecutar `pnpm worker`. En macOS el worker evita la suspensión por inactividad mientras procesa y reanuda el sondeo al despertar. Antes de cualquier piloto, desplegar el worker como un servicio persistente en un servidor, con reinicio automático y acceso a PostgreSQL y al almacenamiento de la aplicación.
# obligatorio2-EDA2
# obligatorio2-EDA2
