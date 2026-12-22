# Plan de Arquitectura y Migración del Ecosistema Kinoko: `kino:db` Post-Quantum + Hub-First (`kinoko serve`)

> **Estado:** Propuesta ejecutable de arquitectura y migración  
> **Ámbito:** Repositorio `kinoko` compilado con Mycelium AOT sobre `kino-runtime` (`kino:db` + `kino:pq`)  
> **Objetivo central:** Unificar la persistencia dispersa en texto plano (`~/.kinoko/**/*.jsonl`, `*.json`) dentro de una única base de datos cifrada Post-Quantum (`X25519-ML-KEM-768` + AEAD por página) y convertir `kinoko serve` en la columna vertebral por defecto del ecosistema.

---

## 1. Visión y Objetivos

Kinoko nació como un arnés ligero orientado a terminal con persistencia basada en archivos planos (`~/.kinoko/sessions/<hash>/<id>.jsonl`, `history.jsonl`, `serve.json`, `models.json`, `integrations.json`, etc.). Al incorporar soporte para aplicación móvil, Kinoko Lab (`/lab`), voz (`/v1/speech`) y puente de Telegram (`src/serve/bridge.ts`), ese almacenamiento fragmentado y el modelo de daemon opt-in (`kinoko serve` lanzado manualmente aparte) introdujeron fricción operativa, duplicación de escaneos en disco y exposición de conversaciones completas en texto claro.

Con la llegada de **`kino:db`** y **`kino:pq`** integrados nativamente en `kino-runtime` y compilados AOT con **`mycelium build`**, es posible dar un salto arquitectónico sin añadir dependencias externas ni sacrificar ligereza:

| Capacidad disponible en `kino-runtime` / Mycelium | Métrica verificada | Impacto directo en Kinoko |
|---|---|---|
| Binario standalone ELF (`mycelium build`) | ~13.3 MiB, arranque ~8–10 ms, ~13.9 MiB RSS en reposo, SSE 75.6k tkn/s | El hub puede auto-arrancar en milisegundos con coste de memoria despreciable |
| Cifrado híbrido Post-Quantum (`kino:pq`) | `X25519-ML-KEM-768` (FIPS 203 + RFC 7748, cero RSA, interoperable bit-a-bit con OpenSSL 3.6.4) | Protección frente a *harvest now, decrypt later* sobre historial, código y credenciales |
| AEAD por página de 4 KiB (`kino:db`) | `AES-256-GCM` o `ChaCha20-Poly1305` cubriendo `.kdb`, `-wal` y `-journal` | **Cero bytes en texto plano en disco** y detección de manipulación de 1 bit (`SQLITE_CORRUPT`) |
| Motor SQLite WAL + caché de sentencias | 10k inserts en 15.2 ms (659k/s), 50k SELECTs en 19.4–20.0 ms (2.5M/s) | Acceso concurrente multi-cliente (TUI, hub, RPC, Telegram) sin bloqueos ni parseo JSONL |
| FTS5 + Similitud Vectorial nativa | 200 consultas FTS5 en ~0.98 ms; `vec_cosine` sobre 2k × 128-dim en 0.41 ms | Memoria episódica y semántica híbrida y búsqueda instantánea de sesiones en < 2 ms |
| Rotación instantánea de claves (`db.rekey`) | ~5.3 ms (solo re-envuelve el DEK de cabecera) | Rotación de claves PQ y purga criptográfica inmediata sin reescribir la base |

### Objetivos concretos

1. **Privacidad por defecto (`private-pq`)**: eliminar los `.jsonl` y `.json` con secretos/prompts en claro dentro de `~/.kinoko/`, consolidándolos en `~/.kinoko/kinoko.kdb` cifrado con `X25519-ML-KEM-768` + `AES-256-GCM` (o `ChaCha20-Poly1305`).
2. **Estado unificado y ACID**: sustituir escaneos `readdir`/`stat` y colas en memoria (`src/serve/devices.ts`, `src/serve/projects.ts`) por consultas indexadas y transacciones SQLite en modo WAL.
3. **Arquitectura Hub-First por defecto**: que `kinoko` arranque o se conecte automáticamente al hub embebido (`$XDG_RUNTIME_DIR/kinoko/hub.sock` o `~/.kinoko/serve.sock`) manteniendo flags explícitos para ejecución aislada (`--no-serve` / `--standalone`), efímera (`--ephemeral`) o sin cifrado (`--plain`).
4. **Capacidades nativas para agentes**: memoria híbrida FTS5 + `vec_cosine`, branching/forking instantáneo de sesiones, auditoría consultable de herramientas (`tool_audit`) y coordinación multi-agente sobre la misma DB WAL.

---

## 2. Arquitectura de Base de Datos Nativa (`kino:db` + `X25519-ML-KEM-768`)

### 2.1 Diagnóstico del modelo actual

Una inspección directa de `kinoko/src/` muestra seis focos de fragmentación y deuda técnica:

1. **`src/session.ts` (`Session`)**:
   - Persiste cada sesión en `~/.kinoko/sessions/<hashOf(cwd)>/<id>.jsonl` usando `appendFile` con permisos `0o600` (`privateDir`/`privateFile`).
   - Aunque protege permisos POSIX, el contenido íntegro (prompts, código fuente leído/escrito, `diff`, `thinking`, `replay`) está en **texto plano**.
   - `Session.load(path)` lee el archivo entero (`Kino.file(path).text()`), parsea línea por línea (`parseRecords`) y reconstruye `#byId`, `#log`, `#head` y `#compactionBySummary` en memoria.
   - `latestSession(cwd)` y `findSession(cwd, id)` ejecutan `readdirSync` + `statSync` sobre cada archivo `.jsonl` del directorio hash; `farewell()` en `src/main.ts` borra el archivo y la carpeta vacía si `ended.empty`.
2. **`src/serve/projects.ts` (`projects()`)**:
   - Cada vez que el cliente móvil o Lab solicita `{ type: "projects" }` en `src/serve/server.ts`, recorre todos los subdirectorios de `~/.kinoko/sessions/`, ordena por `mtimeMs` los 8 archivos más recientes por proyecto y lee slices de 64 KiB (`head()`) para extraer `meta.cwd` y el primer mensaje de usuario.
3. **`src/serve/devices.ts` (`Devices`)**:
   - Mantiene dispositivos emparejados (`Device`) y códigos de emparejamiento temporales (`Pending`, TTL 10 min) en `~/.kinoko/serve.json` en texto plano (tokens hasheados con `Kino.CryptoHasher("sha256")`).
   - Usa una promesa encadenada en memoria (`#serial`) y `rename(tmp, this.#file)` para evitar corrupción, pero la serialización solo protege un proceso; la lectura repetida en `check(token)` para permitir `kinoko serve pair` / `revoke` desde otro proceso sigue sujeta a condiciones de carrera *read-modify-write* entre procesos distintos.
4. **`docs/memory.md` (diseño anterior de memoria)**:
   - El diseño aprobado en diciembre de 2026 prohibía explícitamente BD y embeddings (*"No RAG, no embeddings, no database"*) porque entonces no existía un motor embebido en Kino, proponiendo `~/.kinoko/memory/global.jsonl` y `<cwd>/.kinoko/memory.jsonl` con plegado completo en memoria y búsqueda léxica manual.
   - Con `kino:db` compilado en el propio binario, esa restricción desaparece: FTS5 + `vec_cosine` cuestan < 2 ms sin procesos externos, **manteniendo intacto el principio de eficiencia de prompt** del documento (bloque `pinned` ≤ ~500 tokens en el prefix cacheado del sistema; archivo histórico consultado bajo demanda).
5. **`src/config.ts`, `src/integrations.ts`, `src/profiles.ts`, `src/tui/prompt-history.ts`, `src/serve/main.ts`**:
   - Dispersan configuración sensible y estado en `~/.kinoko/config.json` (`apiKey`), `models.json` (lista de `SavedModel` con `apiKey`), `integrations.json` (token del bot de Telegram), `thinking.json`, `profile.json`, `history.jsonl` (hasta 1000 líneas truncadas a `HISTORY_SIZE = 200`), y `serve-state.json` (`{ pid, port, url, funnel, lan }`).
6. **`src/jobs.ts` (`Jobs`)**:
   - Escribe logs en `~/.kinoko/jobs/<stamp>-<id>.log`, pero el registro de estado (`JobState`, `pid`, `command`, `exitCode`) vive solo en RAM y muere con el proceso, sin trazabilidad histórica ni visibilidad tras un reinicio.

---

### 2.2 Esquema SQL completo (`src/db/schema.ts`)

La base de datos principal residirá por defecto en **`~/.kinoko/kinoko.kdb`** (configurable vía `--db <path>` o `KINOKO_DB_PATH`). Al abrirse ejecutará siempre:

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA temp_store = MEMORY;
```

Esquema completo DDL v1 listo para implementar:

```sql
-- Control de versiones del esquema
CREATE TABLE IF NOT EXISTS schema_migrations (
  version     INTEGER PRIMARY KEY,
  applied_at  INTEGER NOT NULL,
  description TEXT NOT NULL
);

-- 1. Proyectos conocidos (reemplaza el escaneo de carpetas hash en src/serve/projects.ts)
CREATE TABLE IF NOT EXISTS projects (
  id              TEXT PRIMARY KEY,              -- hashOf(cwd) o UUID estable
  cwd             TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  last_opened_at  INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  archived        INTEGER NOT NULL DEFAULT 0     -- 0 = activo, 1 = oculto/temporal
);
CREATE INDEX IF NOT EXISTS idx_projects_last_opened ON projects(archived, last_opened_at DESC);

-- 2. Sesiones (reemplaza ~/.kinoko/sessions/<hash>/<id>.jsonl)
CREATE TABLE IF NOT EXISTS sessions (
  id                     TEXT PRIMARY KEY,       -- UUID v4 (SessionMeta.id)
  project_id             TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  cwd                    TEXT NOT NULL,
  title                  TEXT,                   -- primer prompt de usuario (cacheado para UI/Telegram/App)
  initial_model          TEXT NOT NULL,
  active_model           TEXT,                   -- SessionModel.model
  active_base_url        TEXT,                   -- SessionModel.baseUrl
  active_context_window  INTEGER,                -- SessionModel.contextWindow
  active_branch_id       TEXT,                   -- rama activa actual
  head_message_id        TEXT,                   -- puntero head de la rama activa
  message_count          INTEGER NOT NULL DEFAULT 0,
  compaction_count       INTEGER NOT NULL DEFAULT 0,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL,
  deleted_at             INTEGER                 -- soft-delete antes de purga criptográfica
);
CREATE INDEX IF NOT EXISTS idx_sessions_cwd_updated ON sessions(cwd, updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id, updated_at DESC) WHERE deleted_at IS NULL;

-- 3. Ramas / forks de sesión (forking instantáneo O(1))
CREATE TABLE IF NOT EXISTS session_branches (
  id                   TEXT PRIMARY KEY,         -- "main" o UUID
  session_id           TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  name                 TEXT NOT NULL,
  head_message_id      TEXT,                     -- último mensaje de esta rama
  parent_branch_id     TEXT,
  fork_from_message_id TEXT,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  UNIQUE(session_id, name)
);
CREATE INDEX IF NOT EXISTS idx_branches_session ON session_branches(session_id, updated_at DESC);

-- 4. Mensajes (equivalente exacto de Message en src/types.ts + orden estricto)
CREATE TABLE IF NOT EXISTS messages (
  seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  id              TEXT NOT NULL UNIQUE,
  session_id      TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  branch_id       TEXT NOT NULL,
  parent_id       TEXT,
  role            TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant', 'tool')),
  content         TEXT NOT NULL DEFAULT '',
  thinking        TEXT,
  tool_calls_json TEXT,                          -- JSON array de ToolCall[]
  tool_call_id    TEXT,
  images_json     TEXT,                          -- JSON array de Image[]
  diff            TEXT,                          -- solo display (edit tool)
  code            TEXT,                          -- solo display (write tool)
  stop_reason     TEXT CHECK (stop_reason IN ('end', 'tool_use', 'length', 'aborted', 'error')),
  usage_json      TEXT,                          -- JSON Usage { input, output, cacheRead, cacheWrite, cost }
  replay_json     TEXT,                          -- proveedor opaco (provider replay)
  tokens_est      INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_session_seq ON messages(session_id, seq);
CREATE INDEX IF NOT EXISTS idx_messages_parent ON messages(parent_id);
CREATE INDEX IF NOT EXISTS idx_messages_tool_call ON messages(tool_call_id) WHERE tool_call_id IS NOT NULL;

-- Índice FTS5 sobre contenido y razonamiento de mensajes para `session_search`
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  content,
  thinking,
  content='messages',
  content_rowid='seq',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS trg_messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, content, thinking)
  VALUES (new.seq, new.content, coalesce(new.thinking, ''));
END;
CREATE TRIGGER IF NOT EXISTS trg_messages_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content, thinking)
  VALUES ('delete', old.seq, old.content, coalesce(old.thinking, ''));
END;
CREATE TRIGGER IF NOT EXISTS trg_messages_au AFTER UPDATE OF content, thinking ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content, thinking)
  VALUES ('delete', old.seq, old.content, coalesce(old.thinking, ''));
  INSERT INTO messages_fts(rowid, content, thinking)
  VALUES (new.seq, new.content, coalesce(new.thinking, ''));
END;

-- 5. Compactaciones (reemplaza { type: "compaction", summary, keepFrom } en session.ts)
CREATE TABLE IF NOT EXISTS compactions (
  id                   TEXT PRIMARY KEY,
  session_id           TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  branch_id            TEXT NOT NULL,
  summary_message_id   TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  keep_from_message_id TEXT NOT NULL,
  tokens_before        INTEGER,
  tokens_after         INTEGER,
  created_at           INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_compactions_session ON compactions(session_id, created_at);

-- 6. Memoria duradera de agentes (episódica + semántica híbrida FTS5 + vec_cosine)
CREATE TABLE IF NOT EXISTS memories (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  uuid             TEXT NOT NULL UNIQUE,
  scope            TEXT NOT NULL CHECK (scope IN ('global', 'project')),
  project_cwd      TEXT,                         -- NULL cuando scope = 'global'
  fact_key         TEXT,                         -- clave lógica para upserts deterministas
  text             TEXT NOT NULL,
  tags_json        TEXT NOT NULL DEFAULT '[]',   -- JSON string[]
  pinned           INTEGER NOT NULL DEFAULT 0,   -- 1 = inyectado en <memory> (<= 500 tokens)
  source           TEXT NOT NULL DEFAULT 'agent',-- 'tui' | 'rpc' | 'agent' | 'import'
  embedding_model  TEXT,                         -- ej. 'nomic-embed-text' o NULL si solo léxico
  vec              BLOB,                         -- empaquetado con packVector(Float32Array)
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  deleted_at       INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_memories_upsert_key
  ON memories(scope, coalesce(project_cwd, ''), fact_key)
  WHERE fact_key IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_memories_pinned
  ON memories(pinned, scope, project_cwd, created_at)
  WHERE deleted_at IS NULL;

CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
  text,
  tags_json,
  content='memories',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS trg_memories_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts(rowid, text, tags_json)
  VALUES (new.id, new.text, new.tags_json);
END;
CREATE TRIGGER IF NOT EXISTS trg_memories_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, text, tags_json)
  VALUES ('delete', old.id, old.text, old.tags_json);
END;
CREATE TRIGGER IF NOT EXISTS trg_memories_au AFTER UPDATE OF text, tags_json, deleted_at ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, text, tags_json)
  VALUES ('delete', old.id, old.text, old.tags_json);
  INSERT INTO memories_fts(rowid, text, tags_json)
  SELECT new.id, new.text, new.tags_json WHERE new.deleted_at IS NULL;
END;

-- 7. Almacén clave-valor cifrado para preferencias, secretos e historial de prompt
--    Namespaces: 'config', 'models', 'thinking', 'profile', 'integrations', 'prompt_history', 'serve'
CREATE TABLE IF NOT EXISTS kv_store (
  namespace   TEXT NOT NULL,
  key         TEXT NOT NULL,
  value_json  TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (namespace, key)
);

-- 8. Registro de agentes del hub (reemplaza el estado volátil puro en src/serve/agents.ts)
CREATE TABLE IF NOT EXISTS agents (
  id            TEXT PRIMARY KEY,
  origin        TEXT NOT NULL CHECK (origin IN ('app', 'terminal')),
  cwd           TEXT NOT NULL,
  project       TEXT NOT NULL,
  model         TEXT NOT NULL DEFAULT '',
  session_id    TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  title         TEXT,
  state         TEXT NOT NULL CHECK (state IN ('starting', 'idle', 'running', 'exited')),
  ended         TEXT,
  last_gist     TEXT,
  error         TEXT,
  jobs_running  INTEGER NOT NULL DEFAULT 0,
  approval_json TEXT,
  pid           INTEGER,
  started_at    INTEGER NOT NULL,
  activity_at   INTEGER NOT NULL,
  exited_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_agents_state_activity ON agents(state, activity_at DESC);

-- 9. Dispositivos emparejados y códigos temporales (reemplaza ~/.kinoko/serve.json en claro)
CREATE TABLE IF NOT EXISTS devices (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  token_hash  TEXT NOT NULL UNIQUE,
  created_at  INTEGER NOT NULL,
  seen_at     INTEGER,
  revoked_at  INTEGER
);

CREATE TABLE IF NOT EXISTS pairing_codes (
  code_hash   TEXT PRIMARY KEY,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER
);

-- 10. Auditoría consultable de llamadas a herramientas
CREATE TABLE IF NOT EXISTS tool_audit (
  id           TEXT PRIMARY KEY,
  session_id   TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  message_id   TEXT,
  agent_id     TEXT,
  tool_name    TEXT NOT NULL,
  args_json    TEXT NOT NULL,
  decision     TEXT NOT NULL CHECK (decision IN ('auto', 'approved', 'denied', 'blocked')),
  approved_by  TEXT CHECK (approved_by IN ('tui', 'app', 'telegram', 'policy')),
  status       TEXT NOT NULL CHECK (status IN ('ok', 'error', 'failed')),
  duration_ms  INTEGER NOT NULL,
  exit_code    INTEGER,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tool_audit_session ON tool_audit(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_tool_audit_tool_status ON tool_audit(tool_name, status, created_at);

-- 11. Trabajos en segundo plano (persistencia de src/jobs.ts)
CREATE TABLE IF NOT EXISTS jobs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  agent_id    TEXT,
  command     TEXT NOT NULL,
  cwd         TEXT NOT NULL,
  pid         INTEGER NOT NULL,
  state       TEXT NOT NULL CHECK (state IN ('running', 'done', 'failed', 'killed')),
  exit_code   INTEGER,
  log_path    TEXT NOT NULL,
  tail_text   TEXT NOT NULL DEFAULT '',
  leftover    INTEGER NOT NULL DEFAULT 0,
  started_at  INTEGER NOT NULL,
  ended_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_jobs_state ON jobs(state, started_at DESC);
```

---

### 2.3 Privacidad y ciclo de vida de claves Post-Quantum (`X25519-ML-KEM-768`)

`kino:db` cifra cada página de 4 KiB con AEAD (`AES-256-GCM` por defecto o `ChaCha20-Poly1305`) y envuelve la clave de cifrado de datos (DEK) usando `X25519-ML-KEM-768` (`pq.generateKeyPair()`), passphrase o clave simétrica de 32 bytes. Todo el archivo `.kdb` (empezando por la cabecera mágica `KNDB`, sin la firma `"SQLite format 3"`), así como `-wal` y `-journal`, permanece ilegible en disco.

#### Inicialización del perfil e identidad PQ

Al arrancar Kinoko por primera vez (o ejecutar `kinoko db init`), `src/db/keys.ts` ejecuta el flujo de inicialización:

1. Genera el par híbrido:
   ```ts
   import * as pq from "kino:pq";
   const kp = pq.generateKeyPair(); // algorithm: "X25519-ML-KEM-768"
   ```
2. **Almacenamiento seguro de `secretKey` y `publicKey`** (en orden de preferencia):
   - **Opción A — Keyring del SO (preferida en escritorio)**: guarda `secretKey` en el keyring nativo (`secret-tool` / D-Bus Secret Service en Linux, Keychain en macOS, Credential Manager en Windows) bajo el servicio `kinoko.pq.identity` y deja únicamente `publicKey` + metadatos en `~/.kinoko/identity.pub.json` (`0644`).
   - **Opción B — Keyfile sellado con passphrase**: si no hay keyring disponible (entornos SSH/headless) o el usuario activa passphrase (`KINOKO_PASSPHRASE` o prompt interactivo), `secretKey` se envuelve con cifrado simétrico autenticado (passphrase PBKDF2/AEAD) en `~/.kinoko/identity.pq.enc` (`0600`) y el par se desbloquea en memoria al arrancar el hub.
   - **Opción C — Keyfile local `0600` (fallback automático no interactivo)**: en entornos headless sin TTY ni keyring (por ejemplo CI o servidores sin passphrase configurada), se guarda el bundle `{ algorithm, publicKey, secretKey }` en `~/.kinoko/identity.pq.key` con permisos estrictos `0700` en `~/.kinoko` y `0600` en el archivo, emitiendo aviso informativo para invitar a protegerlo con keyring o passphrase.
3. **Propagación de clave entre hub e hijos `--mode rpc` (sin exposición en `ps`)**:
   - El hub (`kinoko serve`) nunca pasa secretos ni passphrases en `argv` (`process.argv`).
   - Los hijos lanzados por `Agents.start()` en `src/serve/agents.ts` heredan la conexión segura al socket Unix (`0600`) o un descriptor de archivo (`fd` / pipe cerrado tras la lectura inicial) con el material de clave en memoria, evitando que `/proc/<pid>/cmdline` filtre nada.

#### Perfiles de privacidad

| Perfil | Flag / Config | Apertura `kino:db` | Garantía en disco |
|---|---|---|---|
| **`private-pq`** *(por defecto)* | Ninguno (estándar) | `new Database(dbPath, { encryption: { keyPair, cipher } })` | `.kdb` + `-wal` + `-journal` cifrados `X25519-ML-KEM-768` + `AES-256-GCM` (o `ChaCha20-Poly1305` vía `--cipher chacha20-poly1305`), 0 bytes en claro, detección de tamper de 1 bit |
| **`ephemeral`** | `--ephemeral` | `new Database(":memory:")` | 0 escrituras en disco; sesiones, memoria y auditoría viven solo en RAM y desaparecen al salir |
| **`plain`** *(opt-in explícito)* | `--plain` | `new Database(dbPath)` | SQLite WAL estándar sin cifrado; pensado solo para depuración con herramientas SQLite externas o discos ya cifrados por completo |

#### Comandos CLI `kinoko db`

Se añadirá el subcomando `kinoko db <acción>` en `src/main.ts` y `src/db/cli.ts`:

- **`kinoko db rekey [--cipher aes-256-gcm|chacha20-poly1305]`**:
  - Genera un nuevo par `kpNew = pq.generateKeyPair()`, ejecuta `db.rekey({ keyPair: kpNew, cipher })` (~5.3 ms sobre la base activa porque solo re-envuelve el DEK de 4 KiB) y actualiza atómicamente el keyring / keyfile antes de cerrar la transacción de rotación.
  - *Nota de implementación verificada en `crates/mycelium-db/src/vfs.rs`*: `db.rekey()` in-place exige mantener el mismo `cipher` de bloques; si el usuario solicita cambiar entre `aes-256-gcm` y `chacha20-poly1305`, `kinoko db rekey --cipher ...` usará automáticamente `db.backup(tmpPath)` con la nueva configuración y reemplazará el archivo de forma atómica.
- **`kinoko db backup <destino>`**:
  - Ejecuta `db.backup(destino)` (online backup consistente de SQLite compatible con WAL activo y cifrado PQ). Con `--pq-export` genera además un paquete de respaldo portátil sellado con `pq.seal(...)` hacia una clave pública destino.
- **`kinoko db export <archivo.jsonl|archivo.kdb>` / `kinoko db import <archivo>`**:
  - Exporta sesiones, memorias y configuración en JSONL portable (opcionalmente envuelto con `pq.seal`) o en otro `.kdb`, e importa validando esquema, evitando colisiones por `uuid`/`id` y reindexando FTS5.
- **`kinoko db stats`**:
  - Llama a `db.stats()` e imprime: `encrypted`, `cipher`, `keyMode`, `pqAlgorithm` (`X25519-ML-KEM-768`), `sqliteVersion`, `stmtCacheLen`, `stmtCacheHits`, `stmtCacheMisses`, tamaño de `.kdb` y `-wal`, y conteos por tabla (`projects`, `sessions`, `messages`, `memories`, `tool_audit`, `devices`).
- **`kinoko db purge [--session <id> | --before <días> | --all]`**:
  - **Purga criptográfica real**:
    1. Elimina las filas objetivo (en cascada sobre `messages`, `compactions`, `tool_audit`, `session_branches`) y limpia las tablas FTS5.
    2. Ejecuta `PRAGMA wal_checkpoint(TRUNCATE); VACUUM;` para compactar páginas libres.
    3. Rota la clave maestra inmediatamente con `db.rekey(...)` (destruyendo criptográficamente el DEK previo que pudo existir en copias de bloques o snapshots anteriores del WAL) y elimina cualquier archivo temporal o residual `*.jsonl` legacy si se solicita `--legacy`.

---

### 2.4 Posibilidades nuevas para los agentes

1. **Memoria episódica y semántica híbrida (`FTS5 + vec_cosine`)**:
   - **Canal `pinned` (siempre en prompt, ≤ 500 tokens)**: mantiene la ventaja de KV cache descrita en `docs/memory.md` (orden determinista por `created_at` ascendente, sin timestamps cambiantes dentro del bloque `<memory>`), pero ahora se consulta en < 0.1 ms con una sola `SELECT` indexada en lugar de leer y plegar dos archivos JSONL en cada arranque.
   - **Canal archivo (búsqueda híbrida bajo demanda)**: combina ranking BM25 léxico en `memories_fts` con similitud vectorial `vec_cosine(vec, packVector(q))` (0.41 ms sobre 2,000 embeddings de 128 dims), fusionados mediante *Reciprocal Rank Fusion* (RRF) en una única consulta SQL. Si el usuario no tiene modelo de embeddings configurado (`vec IS NULL`), degrada de forma limpia y automática a FTS5 puro sin errores.
2. **Branching / Forking instantáneo de sesiones**:
   - En `src/session.ts` actual, reconstruir la rama activa requiere recorrer `#byId` en memoria tras haber parseado todo el `.jsonl`.
   - Con `session_branches` + `parent_id`, crear un fork desde cualquier `message_id` pasado cuesta una única sentencia `INSERT INTO session_branches` (~0.05 ms), permitiendo que `/fork`, `kinoko --branch <nombre>` o un subagente exploratorio prueben rutas alternativas sin duplicar ni corromper la rama `main`.
3. **Auditoría consultable de herramientas (`tool_audit`)**:
   - Cada llamada ejecutada por `Agent` en `src/loop.ts` queda registrada con su `decision` (`auto`, `approved`, `denied`, `blocked`), quién aprobó (`tui`, `app`, `telegram`, `policy`), duración en milisegundos y `status`.
   - El usuario y los propios agentes pueden consultar métricas reales (ej. comandos que más fallan en este repo, historial de aprobaciones remotas, latencia media de `bash`).
4. **Estado compartido multi-agente concurrente sobre WAL**:
   - Una TUI interactiva, varios agentes `--mode rpc` lanzados por el hub, el puente de Telegram (`src/serve/bridge.ts`) y la Web UI `/lab` pueden leer concurrentemente de `kinoko.kdb` sin bloquearse y escribir eventos/mensajes/memorias de forma atómica con `busy_timeout = 5000`, eliminando la pérdida silenciosa de escrituras concurrentes presente hoy en `devices.ts` o `history.jsonl`.

---

## 3. Unificación / Merge de `kinoko serve` como modo por defecto (Hub-First)

### 3.1 Modelo actual vs. modelo Hub-First

Actualmente en `src/main.ts`:
- `kinoko serve` es una rama separada (`if (process.argv[2] === "serve")`) que debe lanzarse manualmente en otra terminal.
- Si el hub no corre, las TUIs hacen polling cada 3 segundos (`LOOK_MS = 3_000` en `src/serve/link.ts`) buscando `~/.kinoko/serve.sock`.
- `kinoko serve` mantiene el estado de los agentes únicamente en RAM (`Agents` en `src/serve/agents.ts`) y descubre proyectos escaneando `~/.kinoko/sessions/` (`src/serve/projects.ts`).

Con Mycelium AOT (~8–10 ms de arranque y ~13.9 MiB RSS en reposo), mantener un hub vivo en segundo plano cuesta menos memoria que una sola pestaña vacía de navegador. Pasamos a un modelo **Hub-First**:

```text
                    ┌──────────────────────────────────────────┐
                    │       kinoko.kdb (WAL + PQ X25519-MLKEM) │
                    │  sessions · messages · memories · agents │
                    │  devices  · kv_store · tool_audit · jobs │
                    └───────────────▲──────────────▲───────────┘
                                    │              │
   $XDG_RUNTIME_DIR/kinoko/hub.sock │              │ acceso directo WAL
   (fallback ~/.kinoko/serve.sock)  │              │ (si --standalone)
                                    │              │
          ┌─────────────────────────┴──────────────┴──────────────┐
          │          Hub Embebido / Daemon (`kinoko serve`)       │
          │  • HTTP/WS :7878 + LAN TLS :7879 + /lab + /v1/speech  │
          │  • Tailscale optional (--local / --funnel)            │
          │  • Telegram Bridge (src/serve/bridge.ts)              │
          │  • Bus de eventos en tiempo real + Agents manager     │
          └───▲───────────────────▲──────────────────▲────────────┘
              │                   │                  │
     ┌────────┴────────┐ ┌────────┴────────┐ ┌───────┴────────┐
     │  TUI Terminal   │ │  --mode rpc /   │ │ Móvil / /lab / │
     │  (auto-link)    │ │  -p (print)     │ │ Telegram / Voz │
     └─────────────────┘ └─────────────────┘ └────────────────┘
```

### 3.2 Flujo de auto-arranque transparente en `src/main.ts`

Al arrancar `kinoko` (en modo TUI o cuando no se pasa `--no-serve` / `--standalone` / `--ephemeral`):

1. **Resolución de socket y lock**:
   - Ruta primaria en Linux/Unix: `join(process.env.XDG_RUNTIME_DIR, "kinoko", "hub.sock")` si `XDG_RUNTIME_DIR` existe y pertenece al usuario (`uid`), con enlace/fallback a `join(userHome(), ".kinoko", "serve.sock")` (y en Windows `\\.\pipe\kinoko-serve-...` como ya define `hubSocket()` en `src/serve/link.ts`).
   - Lock de coordinador en `hub.lock` (PID + nonce + timestamp en `kv_store` namespace `serve`).
2. **Detección e inicio automático**:
   - Llama a `hubRunning(socket)`. Si responde, la TUI se enlaza **al instante** mediante `linkToHub()` (sin esperar 3 s; el reintento cada 3 s solo queda como fallback si el hub se reinicia).
   - Si no hay hub vivo y no está desactivado (`--no-serve`, `--standalone`, `--ephemeral`, `KINOKO_LINK=0` o `config.autoServe === false`):
     - Por defecto en modo **local seguro** (`--local` si no se ha configurado exposición Tailscale/LAN, o respetando la política guardada en `kv_store` namespace `serve`), lanza el proceso hub desacoplado (`detached: true`, `stdio: "ignore"`) pasando la referencia segura al perfil de clave.
     - Espera hasta 150 ms (polling de socket cada 10 ms; el arranque AOT toma ~8–10 ms) y enlaza la sesión actual al bus de eventos del hub.
   - Si `--foreground` o `kinoko serve` explícito: corre el hub en primer plano con logs en consola (como hoy en `src/serve/main.ts`).
3. **Compartición de DB y bus de eventos**:
   - Todos los clientes (TUI interactiva, `-p`, `--mode rpc`, Web Lab `/lab`, app móvil, voz, Telegram) leen y escriben sobre la misma `kino:db` en WAL.
   - Los hijos `--mode rpc` iniciados desde la app/Telegram heredan su conexión RPC con el hub **y** abren la misma `kino:db` para persistir mensajes, compactions y `tool_audit` directamente con garantías transaccionales.
   - Cuando una TUI cambia de modelo, perfil o sesión (`/new`, `/session`, `/thinking`), el cambio se persiste en `kino.kdb` y se emite por el socket al hub (`announce`) para que la app móvil y Kinoko Lab reflejen el estado al instante.

### 3.3 Flags de flexibilidad y control total (`src/args.ts` y `src/main.ts`)

Se mantienen todos los flags actuales de `src/args.ts` (`--provider`, `--base-url`, `--api-key`, `--model`, `--max-turns`, `--max-cost`, `--context-window`, `--max-output-tokens`, `--reasoning-effort`, `--thinking-budget`, `--thinking-replay`, `--retries`, `-c`/`--continue`, `--session`, `-p`/`--print`, `--mode`, `--tui`) y se incorporan:

| Flag / Subcomando | Comportamiento |
|---|---|
| `--no-serve` / `--standalone` | Desactiva auto-arranque y enlace al hub. Ejecución CLI/TUI 100% aislada (sustituye y formaliza `KINOKO_LINK=0`). |
| `--ephemeral` | Usa `Database(":memory:")` y desactiva el enlace al hub. Cero rastros en disco al cerrar. |
| `--db <path>` | Usa una base de datos `.kdb` alternativa en lugar de `~/.kinoko/kinoko.kdb`. |
| `--plain` | Abre/crea la base de datos sin cifrado PQ (opt-in explícito para debugging). |
| `--cipher <alg>` | Selecciona `aes-256-gcm` (default) o `chacha20-poly1305` al crear/rekey la DB. |
| `--branch <name>` | Abre o crea una rama específica dentro de la sesión al usar `--session` / `--continue`. |
| `kinoko serve status` | Consulta socket + `kv_store` + `agents` y muestra PID, RSS, puertos (localhost/LAN/Tailscale), agentes activos y estado PQ de la DB. |
| `kinoko serve stop` | Envía `SIGTERM` ordenado al hub vivo, espera cierre limpio de agentes/Tailscale/WAL checkpoint y limpia `hub.sock`. |
| `kinoko serve restart` | Ejecuta `stop` + relanzamiento preservando flags de exposición previos guardados en `kv_store`. |
| `kinoko serve pair\|lab\|devices\|revoke` | Conservados con la misma UX, pero operando transaccionalmente sobre `devices` y `pairing_codes` en `kino.kdb`. |
| `kinoko db <subcmd>` | `init`, `stats`, `rekey`, `backup`, `export`, `import`, `purge`. |
| `kinoko migrate` | Importa legado en claro (`~/.kinoko/sessions/**/*.jsonl`, `history.jsonl`, `serve.json`, `models.json`, `config.json`, `integrations.json`, `memory/*.jsonl`) hacia `kinoko.kdb`. |

---

## 4. Plan de Migración e Implementación (archivo por archivo, fase por fase)

### Fase 1: Capa `src/db/` y ciclo de vida de claves PQ

**Objetivo:** Crear la abstracción central sobre `kino:db` y `kino:pq` sin romper aún los flujos existentes.

- **Archivos nuevos:**
  1. `src/db/schema.ts`:
     - Exporta `SCHEMA_VERSION = 1`, el DDL completo de las 11 tablas + FTS5 + triggers + `schema_migrations`, y función idempotente `ensureSchema(db: Database): void`.
  2. `src/db/keys.ts`:
     - Resuelve `PrivacyProfile = "private-pq" | "ephemeral" | "plain"`.
     - Implementa `loadOrCreateKeyPair(home: string, opts?: { cipher?: "aes-256-gcm" | "chacha20-poly1305"; passphrase?: string }): Promise<KeyMaterial>`.
     - Soporta lectura/escritura en keyring del sistema (cuando está disponible), fallback a keyfile sellado (`~/.kinoko/identity.pq.enc`) o keyfile local `0600` (`~/.kinoko/identity.pq.key`), y rotación `rotateIdentityKeyPair(...)`.
     - Provee mecanismo de paso de clave por descriptor/env seguro para subprocesos hijos del hub (`KINOKO_KEY_FD`), evitando exposición en línea de comandos.
  3. `src/db/store.ts`:
     - Clase `KinokoStore` singleton/por instancia con `open(opts: StoreOpenOptions): Promise<KinokoStore>`.
     - Configura `WAL`, `busy_timeout = 5000`, `foreign_keys = ON`.
     - Expone repositorios tipados o métodos transaccionales para: `projects`, `sessions`, `branches`, `messages`, `compactions`, `memories`, `kv`, `agents`, `devices`, `audit`, `jobs`.
     - Expone `rekey()`, `backup(dest)`, `stats()`, `purge(...)` y `close()` (con `PRAGMA wal_checkpoint(PASSIVE)`).
  4. `src/db/cli.ts`:
     - Implementa `runDbCommand(argv: string[]): Promise<void>` para `kinoko db stats|rekey|backup|export|import|purge`.
  5. `src/db/migrate-jsonl.ts`:
     - Escanea `~/.kinoko/sessions/*/*.jsonl`, `~/.kinoko/history.jsonl`, `~/.kinoko/serve.json`, `~/.kinoko/models.json`, `~/.kinoko/config.json`, `~/.kinoko/thinking.json`, `~/.kinoko/profile.json`, `~/.kinoko/integrations.json`, `~/.kinoko/memory/global.jsonl` y `<cwd>/.kinoko/memory.jsonl`.
     - Importa en una transacción por lote (`db.transaction(...)`) verificando duplicados (`INSERT OR IGNORE` / upsert idempotente).
     - Modo `--dry-run` (solo reporte), modo normal (copia y conserva legacy como respaldo) y `--purge-legacy` (verifica conteo de filas post-import y borra archivos planos antiguos).
- **Tests nuevos:**
  - `tests/db_store.test.ts`: apertura `private-pq`, verificación de cero texto plano y ausencia de `"SQLite format 3"` en `.kdb` y `-wal`, detección de tamper de 1 bit (`SQLITE_CORRUPT`), `rekey()`, `backup()`, `:memory:` (`ephemeral`), y concurrencia simulada entre dos conexiones WAL.
  - `tests/migrate_jsonl.test.ts`: fixture con sesiones `.jsonl` con compactions/heads/models/half-written line + `serve.json` + `history.jsonl`, validando paridad 100% tras migración.

**Criterio de salida Fase 1:** Todas las pruebas de `src/db/` pasan bajo `kino test` y bajo binario compilado con `mycelium build`.

---

### Fase 2: Reescritura de `src/session.ts` y consolidación del estado disperso

**Objetivo:** Hacer que `Session`, configuración, dispositivos y proyectos operen sobre `KinokoStore` manteniendo compatibilidad hacia atrás de la API pública de `Session` para `Agent` (`src/loop.ts`) y `App` (`src/tui/app.ts`).

- **Archivos a modificar:**
  1. `src/session.ts`:
     - Mantiene las firmas públicas `Session.create(opts)`, `Session.load(idOrPath)`, `findSession(cwd, id)`, `latestSession(cwd)`, `append(message)`, `markCompaction(summary, keepFrom)`, `setHead(id)`, `setModel(model)`, `activeBranch()`, `view()`, propiedades `meta`, `model`, `history`, `compactions`, `empty`, `path` (ahora identificador lógico `kdb://<session-id>` o alias para compatibilidad con `farewell()`).
     - Añade métodos nuevos: `fork(fromMessageId: string, branchName?: string)`, `switchBranch(branchId: string)`, `listBranches()`, `deleteIfEmpty()`.
     - Cada `append()` inserta en `messages` y actualiza `sessions.head_message_id`, `sessions.message_count`, `sessions.updated_at` y `sessions.title` (si es el primer mensaje de usuario no `[kinoko]`) dentro de una transacción atómica.
  2. `src/session-stats.ts`:
     - `listSessions(cwd)` y `summarize()` consultan SQL directo (`SELECT ... FROM sessions` + agregaciones de `tool_audit` / `messages` en JSON1) en vez de leer y parsear `.jsonl` completos.
  3. `src/main.ts`:
     - Sustituye `rmSync(ended.path)` en `farewell()` por `ended.deleteIfEmpty()` sobre `KinokoStore`.
     - Conecta el comando `kinoko migrate` y `kinoko db ...`.
     - Registra eventos de herramientas en `tool_audit` y trabajos de `src/jobs.ts` en la tabla `jobs`.
  4. `src/config.ts`, `src/integrations.ts`, `src/profiles.ts`, `src/tui/prompt-history.ts`:
     - Leen y escriben desde `kv_store` (`models`, `thinking`, `profile`, `integrations`, `prompt_history`, y opcionalmente `config` cuando se usa `setDefaultModel`) manteniendo lectura de fallback de `~/.kinoko/config.json` y `./.kinoko/config.json` por proyecto para compatibilidad con repositorios y flags CLI.
  5. `src/serve/devices.ts`:
     - Reescribe `Devices` para usar las tablas `devices` y `pairing_codes` con transacciones SQLite (`BEGIN IMMEDIATE`), eliminando `~/.kinoko/serve.json` y las carreras multi-proceso.
  6. `src/serve/projects.ts`:
     - `projects()` ejecuta una consulta SQL indexada sobre `projects` JOIN `sessions` filtrando `archived = 0` y directorios temporales/inexistentes, reduciendo la latencia de decenas de milisegundos de I/O a < 1 ms.
  7. `src/jobs.ts`:
     - Sincroniza ciclo de vida (`start`, `finish`, `kill`) hacia la tabla `jobs` conservando el streaming por archivo de log para salidas largas.

**Criterio de salida Fase 2:** Una sesión creada en TUI puede reanudarse con `--continue` / `--session <id>`, compactarse, cambiar de modelo y mostrarse en `projects()` sin tocar ningún archivo `.jsonl` en disco; `kinoko migrate` importa historiales reales existentes sin pérdida de mensajes ni compactions.

---

### Fase 3: Memoria híbrida de agentes (FTS5 + `vec_cosine`) y herramientas nativas

**Objetivo:** Reemplazar la arquitectura JSONL propuesta en `docs/memory.md` por memoria nativa en `kino:db` y exponer herramientas integradas en `src/tools/registry.ts`.

- **Archivos nuevos:**
  1. `src/memory/store.ts`:
     - Gestión de la tabla `memories` + `memories_fts` + `vec` (`packVector`).
     - `getPinnedBlock(cwd, budgetTokens = 500)`: devuelve los hechos `pinned = 1` aplicables (`scope = 'global'` o `project_cwd = cwd`) ordenados por `created_at ASC`, recortando los más antiguos si superan el presupuesto de tokens, formateados de forma determinista para no invalidar el KV cache del modelo local.
     - `upsertMemory(input)` con deduplicación por `(scope, project_cwd, fact_key)` y cálculo opcional de embedding si hay endpoint de embeddings configurado (`config.embeddingUrl` / `config.embeddingModel`).
     - `searchHybrid(query, opts)`: ejecuta consulta BM25 en `memories_fts` y, cuando hay `queryVec`, ejecuta `vec_cosine(vec, ?)` combinando resultados por RRF (`1/(k + rank_fts) + 1/(k + rank_vec)`), priorizando `scope = 'project'` ante empate.
     - `searchSessions(query, opts)`: busca sobre `messages_fts` y `compactions` filtrando por `cwd` o globalmente, devolviendo snippets con `session_id`, fecha y contexto.
  2. `src/tools/memory.ts`:
     - Registra herramientas nativas (o unificadas):
       - `memory_search` (`query`, `scope?`, `limit?`, `includeSessions?`)
       - `memory_save` (`text`, `key?`, `tags?`, `scope?`, `pinned?`, `forgetId?`)
       - `session_search` (`query`, `cwd?`, `limit?`)
- **Archivos a modificar:**
  1. `src/tools/registry.ts`: añade `memorySearchTool`, `memorySaveTool`, `sessionSearchTool` a `defaultTools()` (con opción de desactivarlos por perfil, por ejemplo en `mycena` si se busca prompt mínimo).
  2. `src/prompt.ts` / `src/main.ts` / `src/loop.ts`: inyecta el bloque `<memory>` `pinned` de forma determinista en `system(model)` (o antes de la primera petición, cache-friendly) y refresca tras `memory_save` solo cuando cambia un hecho `pinned`.
  3. `src/commands.ts` / `src/tui/`: añade el comando integrado `/memory` (`list`, `search <q>`, `sessions <q>`, `pin <id>`, `unpin <id>`, `forget <id>`, `add <text>`).
  4. `docs/memory.md`: actualizar nota de diseño reflejando la superación del límite v1 gracias a `kino:db`.

**Criterio de salida Fase 3:** Un agente guarda un hecho en una sesión, cierra, abre otra sesión en el mismo proyecto y lo recibe en `<memory>` o lo recupera vía `memory_search` / `session_search` en < 2 ms usando FTS5 y `vec_cosine`.

---

### Fase 4: Merge de `kinoko serve` por defecto (Hub-First)

**Objetivo:** Hacer que `kinoko` sea un ecosistema unificado en vivo por defecto, sin obligar al usuario a gestionar dos terminales, manteniendo `--no-serve` / `--standalone` para aislamiento total.

- **Archivos a modificar:**
  1. `src/args.ts`:
     - Añadir flags `--no-serve`, `--standalone`, `--ephemeral`, `--db <path>`, `--plain`, `--cipher <alg>`, `--branch <name>`.
     - Añadir pruebas unitarias en `tests/args.test.ts` (o suite existente).
  2. `src/serve/link.ts`:
     - Actualizar `hubSocket()` para preferir `$XDG_RUNTIME_DIR/kinoko/hub.sock` (si existe `XDG_RUNTIME_DIR` y es escribible por el UID actual) con fallback a `~/.kinoko/serve.sock` (y mantener named pipe en Windows).
     - Reducir latencia de primer enlace: intento inmediato al arrancar tras asegurar hub, manteniendo el temporizador de 3 s únicamente para reconexión en caliente.
  3. `src/serve/main.ts`:
     - Extraer `ensureHubRunning(opts)` (idempotente con lock de archivo + `hubRunning(socket)`) para auto-arranque silencioso en modo `--local` cuando lo invoca `src/main.ts`.
     - Implementar subcomandos `status`, `stop`, `restart` además de `pair`, `lab`, `devices`, `revoke`.
     - Reemplazar `STATE = ~/.kinoko/serve-state.json` por almacenamiento en `kv_store` (`namespace = 'serve'`) + PID/socket verificado.
     - Reemplazar el polling de perfil cada 3 segundos (`setInterval` en `src/serve/main.ts`) por evento reactivo/notificación sobre `kv_store` o mensaje de control por socket.
  4. `src/serve/agents.ts`:
     - Persistir alta, cambios de estado (`starting`, `idle`, `running`, `exited`), `title`, `last`, `approval` y `session` en la tabla `agents` de `KinokoStore`.
     - Pasar descriptor de clave seguro (`KINOKO_KEY_FD` o socket handshake) al hacer `spawnChild` para hijos `--mode rpc`.
  5. `src/serve/server.ts`:
     - Reemplazar `opts.sessionsDir` por `store: KinokoStore`.
     - Conectar `/v1/agents`, WS `projects`, y añadir mensajes WS opcionales (`sessions_search`, `memories`, `audit`) para Kinoko Lab (`/lab`) y app móvil.
  6. `src/main.ts`:
     - Integrar detección de `kinoko db`, `kinoko migrate`, `--ephemeral`, `--plain`, `--db`, `--no-serve` / `--standalone`.
     - Invocar `ensureHubRunning()` antes de `linkToHub()` en modo TUI (y opcionalmente registrar ejecuciones `-p` / `--mode rpc` si no está en `--standalone`), asegurando que el fallo al iniciar el hub nunca impida usar la TUI local (degradación elegante con aviso discreto en stderr/status).

**Criterio de salida Fase 4:** Al abrir `kinoko` en dos terminales distintas, la primera levanta automáticamente el hub embebido en background (~14 MiB RSS), ambas terminales aparecen en `kinoko serve status` y en `/lab`, y `kinoko serve stop` detiene el hub sin matar las TUIs interactivas. Con `kinoko --no-serve`, no se crea socket ni proceso daemon.

---

### Fase 5: Verificación End-to-End y Benchmarks Objetivo con `mycelium build`

**Objetivo:** Validar integridad criptográfica, comportamiento funcional multi-cliente y regresiones de rendimiento frente al baseline de `kino-runtime`.

#### Matriz de verificación funcional y de seguridad

1. **Cero texto plano en disco**:
   - Ejecutar una sesión completa con prompts secretos (`CANARY_SECRET_XYZ`), llamadas a `write`/`edit`/`bash`, dispositivos emparejados y memorias guardadas.
   - Inspeccionar byte a byte `~/.kinoko/kinoko.kdb`, `kinoko.kdb-wal` y `kinoko.kdb-shm`: confirmar cabecera `KNDB`, ausencia total de `"SQLite format 3"` y ausencia de `CANARY_SECRET_XYZ`.
2. **Detección de manipulación (1 bit flip)**:
   - Voltear 1 bit en una página de datos (> offset 4096) de `kinoko.kdb` y comprobar que `Database` rechaza la lectura con error AEAD (`SQLITE_CORRUPT`).
3. **Rotación y purga criptográfica**:
   - Ejecutar `kinoko db rekey`, confirmar fallo de apertura con la clave PQ antigua y éxito con la nueva.
   - Ejecutar `kinoko db purge --session <id>` y validar eliminación en cascada (`messages`, `messages_fts`, `compactions`, `tool_audit`).
4. **Concurrencia real multi-proceso (WAL)**:
   - Hub corriendo (`kinoko serve`), 2 TUIs escribiendo mensajes simultáneamente, 1 agente `--mode rpc` lanzado desde `/lab`, y llamadas concurrentes a `kinoko serve pair` / `kinoko db stats`: cero `SQLITE_BUSY` no recuperados y cero corrupción.
5. **Modos de aislamiento**:
   - `--ephemeral`: verificar con `strace` / monitoreo de directorio que no se crea `.kdb`, `-wal` ni socket en `~/.kinoko`.
   - `--no-serve`: verificar que no se levanta ningún proceso hub ni socket.

#### Benchmarks objetivo con `mycelium build`

| Métrica | Objetivo | Referencia medida en `kino-runtime` |
|---|---|---|
| Tamaño binario compilado (`mycelium build`) | ≤ 15 MiB ELF | ~13.3 MiB |
| Arranque en frío hasta TUI/hub listo (`--version` / socket ready) | ≤ 12 ms | ~8–10 ms |
| RSS en reposo del hub embebido (`kinoko serve` idle) | ≤ 16 MiB | ~13.9 MiB |
| Throughput SSE streaming | ≥ 70k tkn/s | 75.6k tkn/s |
| Append de mensaje en sesión (`Session.append` + FTS5 trigger) | < 0.25 ms | 10k inserts en 15.2 ms |
| Listado de proyectos + últimas sesiones (`projects()`) | < 1.5 ms | 50k SELECTs en 19.4–20.0 ms |
| Búsqueda híbrida de memoria (`memories_fts` + `vec_cosine` 2k × 128d) | < 2.0 ms | FTS5 0.98 ms / 200q; `vec_cosine` 0.41 ms |
| Rotación de clave PQ (`kinoko db rekey`) | < 10 ms | ~5.3 ms |

---

## 5. Orden recomendado de ejecución y riesgos mitigados

1. **No romper compatibilidad de usuarios actuales**: durante las Fases 1–2, `kinoko migrate` debe ejecutarse de forma automática y no destructiva la primera vez que se detecten `~/.kinoko/sessions/**/*.jsonl` y no exista `~/.kinoko/kinoko.kdb`, conservando los `.jsonl` antiguos hasta que el usuario confirme `--purge-legacy` (o tras un periodo de transición).
2. **Desacople estricto del hub**: si el socket Unix falla por longitud máxima de ruta (`SUN_LEN` ~108 bytes en Linux, razón por la cual `$XDG_RUNTIME_DIR/kinoko/hub.sock` es preferible a rutas largas de `$HOME`) o sistema de archivos de solo lectura, la TUI debe seguir operando directamente contra `kino.kdb` sin abortar.
3. **Preservación de KV cache en motores locales (`llama.cpp` / Strata)**: tanto el prompt de sistema base como el bloque `<memory>` `pinned` deben mantener orden determinista de creación para que el prefix de tokens no cambie entre turnos ni sesiones salvo escritura explícita en memoria `pinned`.
