# Kinoko: agent rules

Kinoko ("mushroom") is a tiny, fast, hackable coding-agent harness (CLI/TUI) written in Blood.
Pi-style: small core, six tools (read, write, edit, bash, search, todo), everything else is an
extension. The Blood workspace is at the repo root (`workspace.blood`); the root CLI is the
`kinoko` package and the libraries live under `pkgs/`.

## How we work
- The phased build is finished (`docs/phases/` is history, not a to-do list). We are now polishing and
  finishing the project: bug fixes, rough edges, small features the user asks for.
- Before starting: read this file, `docs/handoff.md` (where things stand, how the owner works, what is next)
  and the latest entries of `docs/PROGRESS.md`.
- Do only what was asked. If something was not asked for, do not build it.
- Every change gets its own branch off main (`feat/...`, `fix/...`), even a small one. Commit there;
  merge into main (`--no-ff`, "Merge branch '<name>': <what>") only when the user says so, then
  push main (`git push origin main`).
- After finishing: run the checks below and append a short entry to `docs/PROGRESS.md`
  (what changed, what is NOT done, assumptions). If the change touches runtime behavior, rebuild and
  reinstall the binary (`blood build kinoko.main -o kinoko-out/kinoko && install -m 755 kinoko-out/kinoko ~/.local/bin/kinoko`):
  the `kinoko` command on this machine is that binary, not the source.
- Pick sensible defaults and state assumptions in one line instead of stopping to ask.

## Hard rules
- **Blood** (strict types, ownership checked, no GC), zero runtime dependencies. External packages
  come only from Blood's own `.Blood` packages already declared in `package.blood`/`pkgs/*/package.blood`.
- No agent frameworks, no AI SDKs, no TUI libraries.
- No RAG/embeddings, no MCP, no multi-agent, no sandbox in the core.
  (The Post-Quantum DB layer and its memory search are part of KinokoDB, not core prompt logic.)
- Small: each file under ~300 lines, one responsibility per file, core ~2000 lines total.
  Prefer deleting code over adding it.
- Policy lives in config and extensions, not in prompt prose. The system prompt stays under 40 lines.
- INTERRUPTION IS FIRST-CLASS (see `docs/interruption.md`): every async operation accepts and honors
  cancellation (`std.tasks.CancelToken`/scope cancellation), and nothing may block the event loop
  (no heavy synchronous loops), so the user can always cut the model.

## Checks (all must pass with zero warnings before you report)
- `blood check`      (types, ownership, service wiring; workspace root)
- `blood lint`       (must exit 0; zero warnings; advice lines are not warnings but keep clean)
- `blood test --engine native --release`
`blood run check` does not exist; run the three commands. Never disable a lint rule in
`blood-lint.json` just to make code pass; fix the code. A disable needs a one-line reason.

## Conventions
- Blood test files are `*_tests.blood` or inline `test "..." { ... }` blocks. Core packages live in
  `pkgs/` (one Blood package each with `package.blood`); root CLI/glue/tests live in `src/`.
  `pkgs/core` holds shared types/protocol JSON; `pkgs/agent`, `pkgs/store`, `pkgs/sse`, `pkgs/tools`,
  `pkgs/render`, `pkgs/db`, `pkgs/integrations`, `pkgs/server`, `pkgs/term`, `pkgs/tui` are the ports.
- Extensions: Blood executable protocol (`src/ext_plugin.blood`), loaded from `~/.kinoko/ext` and
  `./.kinoko/ext`; legacy `.ts` extensions are skipped.
- User-level files live in `~/.kinoko/` (config, sessions, ext, bin, kinoko.kdb, identity.pq.json).
  Project-level in `./.kinoko/`.
- A tool error becomes a tool message "ERROR: ...". It never crashes the loop.
- DB encryption is Post-Quantum by default (`private-pq`: X25519-ML-KEM-768 hybrid + AEAD container,
  identity at `~/.kinoko/identity.pq.json`); its on-disk `KBDB` format is Blood-only and not binary
  compatible with the old Kino `KNDB` files (export/import via `kinoko db migrate` or `session sync`).

## Architecture map
- Root `src/`: `main.blood` CLI entry (tui | print | rpc | serve | db | memory | --version |
  `--install-omarchy-icon`), `args.blood`, `shell.blood`, `catalog.blood`, `commands.blood`,
  `rpc.blood`, `tui_host.blood`, `main_support.blood`, `omarchy*.blood`, `ext*.blood`, `version.blood`.
- `pkgs/core`: Message/ToolCall/ProviderRequest/StreamEvent/AgentEvent/config types + JSON protocol.
- `pkgs/agent`: linear loop, abort/steer/followUp, guards/nudges, compaction, prompt/context,
  approvals, jobs, inspect, extension hooks.
- `pkgs/sse`: OpenAI-compatible HTTP SSE provider + model listing; `pkgs/tools`: six tools + budget/
  tracker/search/diff/restore; `pkgs/store`: layered config, profiles, history, JSONL/DB sessions.
- `pkgs/db`: KinokoDB (ML-KEM-768, X25519 hybrid, encrypted container, SQLite image, FTS5/memories,
  migrations, vault, CLI); `pkgs/integrations`: QR, Telegram, voice, TLS/LAN, devices, uploads,
  Tailscale, links, integrations.json.
- `pkgs/server`: `kinoko serve` hub (HTTP, WebSocket, devices, bridges, feedback, Lab assets);
  `pkgs/term` (`kterm`): raw terminal/input/editor/live renderer; `pkgs/render`: markdown, code,
  tables, diffs, trees, extension renderer hooks; `pkgs/tui`: App, slash menus, panels, approvals,
  TUI host boundary; `pkgs/server/assets/lab`: Kinoko Lab page (JS, embedded in the binary).
