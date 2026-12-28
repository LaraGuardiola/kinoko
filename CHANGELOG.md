# Changelog

## 0.8.3

Kinoko Studio (`:4200`) official palette across TUI and hub, universal terminal & harness discovery, native OpenCode transcripts, persistent attach/detach shims, attached-harness launcher and smaller release builds.

- Official **Kinoko Studio (`:4200`)** palette 1-1 across TUI and Android: per-tool colors in `pkgs/tui/src/tools.blood` (`write`/`todo` mint, `edit` honey, `read` cyan, `bash` lavender, `search` peach, failed coral), bold colored `[Capabilities]` labels (`Profile:`, `Context:`, `Skills:`, `Extensions:`, `Integrations:`) in `startup_panel.blood`, and true-color Studio honey in `menu.blood`/`view.blood`.
- Universal terminal & external harness discovery (`pkgs/server/src/discover.blood`, `routes.blood`, `ws.blood`): auto-discovers live `tmux` panes and external PTY harnesses (`opencode`, `claude`, `codex`, `gemini`, `copilot`, `crush`, `pi`, `aider`), exposes `/api/hub/agents`, `/api/hub/send`, `/api/hub/capture`, `/v1/file` image previews, and `hub:bus` inter-session messaging.
- Native **OpenCode** SQLite transcript reader (`pkgs/server/src/opencode_read.blood`): reads `~/.local/share/opencode/opencode.db` read-only in ~3 ms to surface clean model names, live busy/idle state, real session titles, reasoning blocks, and structured Rich Tool Cards in real time.
- Persistent one-time shims (`kinoko attach <harness>`, `kinoko attach --install|--list`, `kinoko detach <harness>|--all`, `kinoko agents`, `kinoko send`) plus attached-harness session launching from the hub (`attachedHarnesses` in `hello`, `harnesses` in `projects`, `start` with `"harness"` strictly scoped to `~/.kinoko/shims/`).
- Release binary optimization (`blood build kinoko.main --release --opt z --lto full`): shrinks `~/.local/bin/kinoko` from 14 MB to 11 MB with zero behavior changes.
- Verification: `blood check`, `blood lint` (0 warnings), 475/475 tests; rebuilt and installed `~/.local/bin/kinoko` (`kinoko 0.8.3`).

## 0.8.2

Rock-solid hub connectivity, native LAN WebSockets, unique agent IDs and bounded hub memory.

- Fixed duplicate agent IDs (`hub_add_app_agent` / `hub_add_terminal_agent` now use monotonic `st.next_agent` instead of `agents.len() + 1`), preventing Android Compose crashes (`Key "2" was already used`) when terminals disconnect and reconnect.
- Fixed the TUI↔hub reconnect/flicker storm on large sessions: `src/tui_host.blood` now buffers non-blocking writes (`link_tx`/`link_flush`) across partial writes/`WouldBlock`, applies a 3 s reconnect backoff on disconnect, drains reads per tick and strips base64 image payloads from `get_messages`.
- Bounded `HubState.outbox` (cap 2048, trim to 1024) and switched `hub_out_since` to O(1) idle checks + binary search, dropping idle `kinoko serve` usage from ~378 MB / 30% CPU to ~17 MB / ~2% CPU. Wired `__title` replies, UTF-8-safe `cap_title`/`gist` slicing, `/ws` pub/sub direct replies and writable polling in `link_conn_task`.
- Replaced `BoundServer.run_tls` in `lan_server.blood` with a non-blocking TLS 1.3 → loopback proxy (`tls.io`), enabling native LAN WebSockets (`wss://<lan-ip>:7879/v1/ws`) without Tailscale.
- Verification: `blood check`, `blood lint` (0 warnings), 471/471 tests; rebuilt and installed `~/.local/bin/kinoko` (`kinoko 0.8.2`).

## 0.8.1

Hub-First startup, linked terminal sessions, wall-clock timestamps and UTF-8-safe edit hints.

- `kinoko` (TUI) now ensures `kinoko serve` runs underneath: it reuses a live hub or starts a detached one (logs in `~/.kinoko/serve.log`) and links the terminal as soon as its Unix socket is ready. `--no-serve`/`--standalone`/`--ephemeral` and `KINOKO_LINK=0` opt out.
- Fixed linked terminals never registering in the hub: `hub_enqueue_link` now puts accepted sockets where `link_conn_task` claims them, so the phone sees terminal sessions with their cwd, model and session id.
- Hub timestamps now use wall-clock epoch milliseconds instead of monotonic uptime: agents no longer appear decades old, pairing/device times are real dates, and freshly generated LAN TLS certificates are valid instead of expired (LAN works without Tailscale).
- `edit` no longer traps with `utf8_boundary` when a failed edit triggers closest-text hints or previews on lines with multibyte characters.
- TUI `/profile` page loads the configured profiles.
- Verification: `blood check`, `blood lint` (0 warnings), 469/469 tests; rebuilt and installed `~/.local/bin/kinoko` (`kinoko 0.8.1`).

## 0.8.0

Kinoko is now a Blood workspace: the harness, database, hub, integrations and TUI were ported from Kino/TypeScript to Blood.

### Blood rewrite
- Replaced the Kino/TypeScript codebase with a Blood workspace (`workspace.blood`, `package.blood`, `pkgs/*`): core types/protocol JSON, the agent loop (abort/steer/follow-up, guards, compaction, approvals, jobs, extension hooks), OpenAI-compatible SSE provider, six tools plus memory tools, renderer (markdown, code, tables, diffs, trees, extension fence/math hooks), raw terminal, TUI, `serve` hub (HTTP/WebSocket protocol v1, devices/pairing, LAN TLS, Tailscale, Telegram, voice/speech, uploads, projects, QR, embedded Kinoko Lab assets), CLI (`tui` | `print` | `rpc` | `serve` | `db` | `memory` | `session`) and Omarchy helpers.
- Removed the legacy TypeScript sources, configs and tests; extensions use the Blood executable JSONL protocol (`examples/ext/hello`). Legacy `.ts` extensions are skipped, and old Kino `KNDB` databases are not binary-compatible with the new `KBDB` container (export via JSONL or `db migrate`).
- KinokoDB post-quantum layer in pure Blood: ML-KEM-768 + X25519 hybrid KEM (`KPQ1`), AES-256-GCM/ChaCha20-Poly1305 container, identity at `identity.pq.json`, FTS5 session/memory search, DB-backed sessions, and `stats`/`migrate`/`rekey`/`backup`/`vault`/`studio` CLI.

### Extensions, TUI and terminal
- Extension host: per-extension `timeout_ms`, tracked background jobs (`background` / `ExtUiHost.background`), host `pid`, daemon action queue (`ui_queue`), Blood executable extension protocol and `render.FenceHooks` for extension-rendered fences/math. Extension tools dispatch through `ToolHost.WithExtensions`; the extension cache invalidates when any helper `.blood` file changes.
- TUI: asynchronous catalog/integration loading, local HTTP client fix for model stats and Telegram, rule-glow/stream freeze fix, resize reflow of transcript/code/tool sources, click-to-expand for replayed tool blocks (`tool:<id>` keys, mouse tracking 1000/1002, clear resets row origin), UTF-8-safe code highlighting and shell `${...}` scanning, and edit diffs that split side by side at >=150 columns but stack vertically on narrower screens.
- Renderer/terminal: compact Mermaid layouts (boxes from ~74 columns, labels wrapped at separators), sixel/half-block images, markdown/code/tables/diffs/trees/math rendering, and the integrations/speech/voice stack carried over to Blood.
- Verification: `blood check`, `blood lint` (0 warnings), 464/464 tests; rebuilt and installed `~/.local/bin/kinoko` (`kinoko 0.8.0`).

## 0.7.1

Mycelium AOT runtime fixes so Kinoko 0.7.0's TUI renders correctly (spaces, ANSI widths, status numbers, emoji and error bands).

### Runtime (Kino / Mycelium core)
- Fixed `String.split` with regular expressions to include capture groups, honor `limit`, and follow empty-match rules (restores word wrapping and spaces in the TUI).
- Fixed `startsWith` / `endsWith` / `includes` position arguments so ANSI width measurement and wrapped bands stay aligned.
- Added `Number.toLocaleString`, `String.lastIndexOf`, `String.normalize` (passthrough fallback), `toLocaleUpperCase` / `toLocaleLowerCase` and `Date.toLocale*String`.
- Fixed `slice` vs `substring`, JS whitespace trimming (including BOM), code-point iteration for emoji widths (`codePointAt` / `fromCodePoint` / `fromCharCode`), `parseInt` / `parseFloat`, and added URI `encodeURIComponent` / `decodeURIComponent` / `encodeURI` / `decodeURI`.
- Added the Mycelium regression suite (`tests/mycelium/tui_fixes.ts`), verified the TUI against V8 in tmux, and rebuilt/reinstalled the Mycelium AOT binary (`mycelium build`).

## 0.7.0

Post-Quantum DB-backed sessions, semantic memory CLI & agent tools, and Hub-First WebSocket pub/sub in `kinoko serve` — compiled natively with **Mycelium AOT**.

### Post-Quantum Database Sessions & CLI (`src/session.ts`, `src/db/cli.ts`)
- Connected `Session` (`src/session.ts`) to `KinokoDB` (Post-Quantum `X25519-ML-KEM-768` + `AES-256-GCM` page encryption + FTS5) with `store: "auto" | "db" | "jsonl"`, `openDbSession`, `listDbSessions`, `searchSessions`, `syncSessionToDb`, lazy JSONL migration, and 100% backward-compatible JSONL fallback.
- Added `kinoko db stats|migrate|rekey|backup|studio` and `kinoko memory search|save|list|delete` CLI subcommands, plus `--db <path>`, `--plain`, `--ephemeral`, `--no-serve`, and `--standalone` flags.
- Added `memory_save` and `memory_search` agent tools (`src/tools/memory.ts`) with hybrid `vec_cosine` + FTS5 recall.

### Hub-First `kinoko serve` & Real-Time WebSockets (`src/serve/`)
- Added `src/serve/auto.ts` (`hubSocketPath`, `hubPidPath`, `isHubAlive`, `readHubState`/`writeHubState` for `~/.kinoko/hub.json` with `0600` permissions, `hubUrl`, and `ensureHubRunning`).
- Added real-time RFC 6455 WebSocket pub/sub (`/ws` and `/ws/sessions`) and `GET /api/hub/status` to `src/serve/server.ts`, broadcasting live session and hub events via `Kino.serve` native pub/sub.
- Synced `src/kino.d.ts` with Batch 9–10 Kino/Mycelium types (`WebSocket`, TLS 1.2/1.3, `Kino.serve` `routes`/streaming, `KinoFile extends Blob`, `kino:test`) and verified full native compilation with `mycelium build`.

## 0.6.0

100% Kino ecosystem tooling, a native Post-Quantum encrypted `kino:db` storage layer, and a clean OpenAI-compatible core.

### 100% Kino Ecosystem
- Replaced `oxlint` and `.oxlintrc.json` with native `kino-lint` (`mycelium lint`, configured via
  `kino.json`), added the `fmt` script (`kino fmt --check src`), and updated CI workflows to run
  pure Kino checks.
- Synced the full `src/kino.d.ts` ambient declarations (including `kino:db`, `kino:pq`,
  `Kino.Database`, `Kino.pq`, `Kino.Image`, and `Mycelium`) and validated compatibility with
  **Mycelium AOT** (`mycelium build`).

### Native Encrypted Database Layer (`src/db/`)
- Added the `KinokoDB` storage layer on `kino:db` with Post-Quantum `X25519-ML-KEM-768` +
  `AES-256-GCM` / `ChaCha20-Poly1305` page-level encryption, FTS5 full-text session search, hybrid
  `vec_cosine` + FTS5 semantic memory, key rotation (`rekeyPq`), online `backup`, and idempotent
  `.jsonl` migration (`src/db/migrate.ts`).
- Added the ecosystem & Hub-First `kinoko serve` architecture and migration plan in
  `docs/ecosystem-db-serve-plan.md`.

### Clean OpenAI-Compatible Focus
- Removed the legacy Anthropic `/v1/messages` provider (`src/providers/anthropic.ts`), the
  `CLAUDE.md` discovery fallback (keeping `AGENTS.md` as the single instruction file), and
  outdated provider references across code, tests, and documentation.

## 0.5.3

Kinoko runs on Kino with TypeScript only: JesuScript and Bun support removed, plus live backend speed refresh.

### Runtime & Tooling
- Migrated the entire source tree, tests, examples and scripts back to strict TypeScript (`.ts`) on
  the Kino runtime; dropped JesuScript (`.king`), Bun APIs, `bunfig.toml`, the test preload,
  `bun.lock` and `@types/bun`.
- Tests run on `kino:test` with `Kino.*` APIs; package scripts use `kino run`, `kino build` and
  `kino test`; extensions install dependencies with `kino install`; the search fallback is
  Kino-native.

### TUI
- The status-line engine speed refreshes every second, marks the last rate as idle (`~`) when the
  counter stops moving, and clears immediately on endpoint change or backend failure.

## 0.5.2

Persistent thinking preferences across restarts, live context-window discovery for local engines, and the bundled Omarchy Agents mushroom icon.

### Behavior & Local Engines
- **Persistent thinking level**: picking a level in `/thinking` (from the TUI or the phone app) is
  saved to `~/.kinoko/thinking.json` and restored on restart instead of resetting to the active
  profile's default. Applying or reapplying a profile resets thinking to that profile's default;
  explicit CLI flags (`--reasoning-effort`, `--thinking-budget`) still win for that run.
- **Live context window**: on startup against a local OpenAI-compatible server (Strata, Basalt,
  llama.cpp, vLLM…), Kinoko reads the server's actual allocated `n_ctx` (`meta.n_ctx`,
  `max_model_len`, `context_length`, `max_context_length`, `limit.context`, `/props`) instead of
  falling back to the `128,000` default when `config.json` omits `contextWindow`. Pressing `D` in
  `/models` also resolves and saves `contextWindow` into `config.json`.

### Omarchy
- **Bundled mushroom icon**: `assets/kinoko.svg` is embedded in the binary and synced into Omarchy's
  Agents panel (`kinoko --install-omarchy-icon` during `install.sh` and automatically on startup).

## 0.5.1

Image previews in the terminal, a quiet compaction note, and psychedelic input bars while reading your prompt.

### Terminal TUI
- **Image previews**: when the model reads a picture (PNG, JPEG, GIF or WebP), the TUI prints a
  preview right below the tool block — live and on session resume. Sixel terminals (`foot`, `xterm`…)
  render the picture itself with an adaptive 256-colour median-cut palette, Floyd-Steinberg
  dithering, and exact cell-size queries (`CSI 16 t`); other terminals fall back to truecolor
  half-blocks.
- **Psychedelic reading bars**: after submitting a prompt, both input rules bloom smoothly into a
  flowing multi-colour wave while the model reads the initial prompt, then dissolve back to amanita
  red as soon as the first token arrives (staying calm red across subsequent tool rounds).
- **Timed compaction note**: the `compacted · N messages kept as they were` marker stays cream for
  10 seconds and clears on its own.

### Fixes
- Fixed a scrollback queue bug that could stall the event loop when multiple image reads (or a
  resumed session with pictures) queued prints while an image was still decoding.
- Fixed top-rule label spacing when three rule labels (extension, jobs, thinking) show together.

## 0.5.0

Kinoko in Omarchy's Agents panel, and what running locally saves.

### Omarchy
- Kinoko publishes its own usage record to `~/.local/state/omarchy/agents/usage/kinoko.json`, so
  Omarchy's Agents panel discovers a Kinoko tab on its own: tokens today and by day, by model,
  sessions, active days.
- Replies now carry a timestamp in the append-only session log, so tokens land on the day they were
  spent; existing sessions are imported at start.
- The record prices tokens at Qwen4 35B-A3B's online API rates ($0.06 input, $0.36 output, $0.003
  cache hit per million) and carries a `savings` block for the panel to show the amount a local
  model saves.

### Behind the scenes
- `Agent` reports each reply's usage through an optional `onUsage` hook.

## 0.4.5

A click opens a block, the engine's own speed, and a model that can read a picture.

### The TUI
- A click on a tool block now expands or folds it (bash output, an edit's diff, a written file);
  Ctrl+T is gone. Fenced code blocks fold too: a long one shows its first rows and a
  `… N more lines (click to expand)` row, and a click on the panel (or its title) opens it again.
  Short blocks stay whole, and a click on `⧉` still copies the code.
- The `write` tool's block is now a syntax-coloured code panel (the file's language, line numbers,
  `+N` in the head), folded to 12 rows until a click; the whole file is kept for a resumed session.
- The status line shows the engine's own tokens/s, refreshed every 5 s: `🍄 50.4 tok/s` while it
  generates and `~ 50.4 tok/s` for the last request. It reads Strata's `/metrics` (JSON, or the
  Prometheus counters) and llama.cpp's; only an endpoint on this machine or the local network is
  asked.

### Tools
- `read` now returns an image (PNG, JPEG, GIF, WebP) as a tool result with the picture attached, so a
  vision model can look at a screenshot or a photo directly. Over 3.75 MB it asks for a resize; other
  binaries are still refused.

### Privacy and trust
- Session logs are private to their user: the folder is `0700` and the JSONL `0600`, and a log left
  readable by an older kinoko is fixed when it is loaded.
- A project's `./.kinoko/ext` is code from the checked-out repository: it now runs only when
  `"projectExtensions": true` is set in the config (default `false`), with a log line when it is
  skipped. User extensions in `~/.kinoko/ext` are unaffected.

## 0.4.4

Ctrl+T folds the tool block under the pointer.

### The TUI
- With the pointer over a tool block, `ctrl+t` expands or folds only that block; anywhere else it
  keeps the global fold (every block, as before). The per-block fold survives a redraw and works in
  a resumed session too. Mouse motion is now tracked without a menu, so the pointer is where the
  hover says it is.

## 0.4.3

An edit reads as a diff.

### The TUI
- The `edit` tool's block now shows the change as a proper diff: syntax coloured, the words that
  changed marked, `+N −M` in the head. At 100 columns or wider it splits into two panes (old and new
  side by side, line numbers on each); narrower it stays in one column with the relevant line
  number. `ctrl+t` expands or folds the blocks already printed too, including a resumed session's.
- The diff is display-only: it is kept with the tool message for replay and is never sent to the
  model.

## 0.4.2

Memory is global by default.

### Memory (the `memory` extension)
- Facts the model writes now go to the owner's global log (`~/.kinoko/memory/global.jsonl`) unless
  the call asks for `scope: "project"`, so a preference learned in one project follows the owner to
  the next. `/memory add` adds to global too. Project facts (`<project>/.kinoko/memory.jsonl`) remain
  available on request, and are still injected when present.
- `~/.kinoko/memory.json` keeps working: `"projectMemory": false` reads and writes global only.

## 0.4.1

The phone reads kinoko's replies aloud, and a handful of rough edges from everyday use.

### The phone (through the hub)
- `GET /v1/speech` says whether this computer can speak and in which voice; `POST /v1/speech`
  `{"text"}` streams the sentence's raw PCM back, so a paired phone can read replies aloud
  sentence by sentence (the app's speaker button). Needs the `voice` extension's TTS backend.

### Fixes
- `edit` tolerates the key names models actually send (`old_text`/`new_text` and the other aliases
  Qwen uses), and every edit error says which edit failed, with the first differing line on a
  not-found. 18 of 73 saved edit errors were this contract mismatch.
- A server started with `&` (`kino run server.ts &`, or after `cd app &&`) no longer holds bash until its
  five-minute timeout, and the timeout no longer kills it.
- Tool output with carriage returns (CRLF pages, progress bars) no longer breaks its band: only what
  follows the last `\r` is kept, and stray control characters are dropped.

## 0.4.0

Kinoko Lab, a live look inside the harness, and talking with kinoko: it hears you and answers out
loud.

### Kinoko Lab
- `kinoko serve` serves a page at `/lab`: one agent drawn as a small factory, live. Sixteen machines
  (the prompt press, the toolbox, the request, the model reading the prompt, the stream, the guards,
  the gate, the approval desk, the tools…) joined by belts, with the agent's work riding them as it
  happens, and a sentence that says what it is doing and why. Tap a machine for what it holds right
  now: the system prompt in its parts, the tools' schemas, the exact request as JSON, the history, the
  gate's decisions, the token and cache counts. ½× and ¼× slow it down to follow.
- `kinoko serve lab` prints a link for this computer and QR codes for a phone or tablet: one for the
  local network (no Tailscale needed; the browser warns once about the hub's own certificate, and
  the command prints its fingerprint to check), one through Tailscale. Each link pairs once, within
  ten minutes; the page says why when one was refused.
- A phone gets its own floor, two machines across.

### Talking with kinoko (the `voice` extension)
- Ctrl+Space turns voice mode on: say "kinoko, …" and it is your prompt; while it works, what you say
  goes in at once as a steer. It reads its replies aloud as it writes them, sentence by sentence, in a
  voice you can clone from a 10-second clip (Spanish from Spain too). Esc, or talking to it, stops it.
  `/voice wake off` for a quiet room: no name needed.
- Speech to text and text to speech are backends set in `~/.kinoko/voice.json`: whisper.cpp,
  Qwen3-TTS through qwentts.cpp, piper, or any OpenAI-compatible server. The extension's README has
  the setup, cloned voices and the echo cancelling speakers need. Install it from `/extensions`.
- `music-watch` is gone from kinoko-extensions.

### The TUI
- Alt+X (send the steer now) also stops the tools running: the command is killed, the calls after it
  do not run, and your message goes in at once. Before, a steer waited for the tools to finish.

### For extensions
- They hear every event the agent tells (`agent_event`: the reply as it streams) and the user asking
  for quiet (`interrupt`: Esc or Ctrl-C, a run going or not).
- They can take Ctrl+Space (`registerKey`, listed in /help), send text as the user (`send`, as Enter
  or as Alt+X) and say what they are doing on the rule above the input (`status`).

### For the phone and the hub
- The agent tells more of what it does (the request's size, the model reading the prompt, the
  gate's word on each call, what joins the history, the guards), and `inspect` gives the last request
  as sent, the system prompt or the tools (docs/protocol.md).

## 0.3.0

A kinoko that remembers what you sent, tells you when the model you configured is not the one
answering, lets the phone stop a shell, and a TUI whose code reads like prose.

### The TUI
- The messages you sent are kept across runs, as a shell keeps its history: ↑ in a new kinoko
  brings back what you sent in the last one (`~/.kinoko/history.jsonl`, the newest 200, 0600).
- At start, a model your endpoint does not serve is told, with what it does serve and how to make
  that the default (`D` in `/models`). A local engine answers any name with the model it has
  loaded, so a config naming another file used to go unnoticed.

### The phone
- A running shell's window has Stop: two taps end it, and everything it started (`/jobs stop #N`
  for any client). The app needs its main build for the button.

### Inside
- `src/tui/app.ts` (1,770 lines, one class doing ten jobs) is now its parts, each in a file named
  for what it does: the scrollback, the run's view, where what you type goes, the slash menu and
  its pages and commands, the model switch, the extensions menu, sessions, the startup panel, the
  thinking level, the note above the editor. `app.ts` wires them together; its header lists them.
  Nothing you see changed.

## 0.2.3

The messages you sent back with the arrows, a default model chosen from the menu, and the phone
keeping up with the model in use.

### The TUI
- ↑ and ↓ walk the messages you sent, as in a shell: from the start of the text (or its end), ↑
  brings the previous one and ↓ the next, and past the newest the draft you were typing comes back.
  In the middle of the text the first ↑ goes to its start; in a message of several lines the arrows
  still move between lines. Ctrl-P / Ctrl-N as before.
- `/models`: D makes the selected model the default, the one new sessions and the phone's new agents
  start with. It is written into `~/.kinoko/config.json` (made 0600: it holds the key); the model it
  replaces stays in the list. The default is marked.
- A model whose endpoint does not say its context window gets the default one (128k), not the window
  of the model used before it.
- Picking a model or a thinking level is told in cream, like the other notes, not on a white band.

### The phone
- The agents list says the model in use: a switch from the app, the TUI or Telegram reaches it at
  once (it showed the model the agent started with).
- The app (kinoko-android, main) draws LaTeX math like the TUI: `$$…$$` blocks centred with their
  Math ⧉ label, inline `$…$` in the text. It needs the `latex` extension on the computer.

## 0.2.2

Thinking levels that reach llama.cpp, each tool call on its own row, and LaTeX math.

### Thinking
- `/thinking` works with llama.cpp: `off` really turns thinking off (as `enable_thinking: false`;
  `"off"` still goes for Strata), each level sends its token budget to local engines (2,048 / 4,096 /
  8,192), and `extreme` is no cap at all (it used to end the thinking at once there). Cloud APIs get
  neither field.

### The TUI
- Several tool calls in one reply each get their own row: as the model writes them, then the
  waiting ones dim under the one running, instead of one line rewritten for every call.
- Math: `$$…$$` and `\[…\]` formulas are drawn centred as LaTeX sets them (fractions stacked, roots,
  sums with their limits, matrices), with a Math ⧉ label: a click or `/copy` copies the TeX. Inline
  `$…$` and `\(…\)` come out on one line (x², a/b, √x). Needs the `latex` extension; without it the
  text is as before. `\$` is a dollar sign.

### Extensions (installing one again from `/extensions` updates it)
- latex (new): TeX math drawn in Unicode, for the formulas above and ```` ```math ```` /
  ```` ```latex ```` fences. What it cannot read stays as source.

## 0.2.1

Fixes found using 0.2.0: shells left running, a screen that smeared, a todo list written to a file.

### Shells
- A command or background job that puts something aside with `&` or `nohup` now says so to the
  agent, with how to stop it; what a background job left running ends when kinoko quits.
- The todo tool says it is the todo list you see in the side panel: asked for a todo list, the
  agent no longer writes one to a file.

### The TUI
- A background job ending while the model writes no longer copies its text down the screen: a
  queued message of several lines takes one row, and so does a job's multi-line command in `/jobs`.
- A window made narrower (full screen to half) keeps a clean scrollback: kinoko prints it again at
  the new width instead of leaving the terminal's ragged re-wrap of every band.

### Extensions (installing one again from `/extensions` updates it)
- permission-gate: `rm -f /tmp/x` is no longer refused as if it were `rm -rf /`; only `/`, `~`,
  `$HOME` or `.` themselves are.
- cliamp: `music status` names the next song; a background job reads the song from
  `cliamp status`.

## 0.2.0

The first public release. kinoko runs on Linux, macOS and Windows, as one binary with nothing else
to install.

### The agent
- Six core tools (read, write, edit, bash, search, todo); everything else is an extension.
- Any OpenAI-compatible endpoint (llama.cpp, Ollama, LM Studio, vLLM, hosted APIs).
  No configuration needed: a first run leads to `/models`, where a provider is added by its URL and
  the model picked from what it serves; it is kept for the next start.
- Interruption is first-class: Esc stops the model, a tool, a shell at once; steer while it works.
- Shells that run on their own (`bash` with `background: true`), shown as ⚙ in the TUI and stopped
  from `/jobs`; the agent is woken with their result.
- Sessions per directory: `kinoko -c` resumes the newest, `/sessions` lists them with their tokens,
  tools and how they went, and resumes one.
- Compaction when the context fills; approvals for gated commands, answered from the TUI, the phone
  or Telegram.

### The TUI
- Markdown, code, diffs, directory trees and tables drawn in the terminal; ```mermaid diagrams with
  the mermaid extension.
- A side column with the plan and the working tree's changes; `@` to reference a file; pasted or
  dropped images; a copy mark on every code block.
- `!command` and `/shell` hand the terminal to your shell and take it back.
- Profiles (Amanita, Shiitake, Psilocybe, Morchella, Cordyceps, Mycena): what is switched on, how
  much it thinks, what it asks; each with its own Kinoko.

### Extensions and skills
- Installed one by one from `/extensions` and `/skills`
  ([kinoko-extensions](https://github.com/LaraGuardiola/kinoko-extensions),
  [kinoko-skills](https://github.com/LaraGuardiola/kinoko-skills)), in effect without a restart.
- Web search that does not give up: your own SearXNG set up from `/searxng` (no key, no limit),
  Tavily or Exa keys, else search pages checked against the query.
- An extension or skill made for some systems only is marked, never installed or loaded elsewhere.

### kinoko serve and the phone
- `kinoko serve`: a hub for the Android app (pair with a QR from `kinoko serve pair`); agents and
  linked TUIs, their chats, approvals, files both ways, slash commands, background shells.
- Over Tailscale from anywhere, or on the local network encrypted with the hub's own certificate.
- A Telegram bot: runs ending, prompts, approvals, files.

### Windows
- Git Bash when it is there, PowerShell otherwise (the model is told which); CRLF files kept CRLF;
  the hub's link over a named pipe.
