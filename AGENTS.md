# Kinoko: agent rules

Kinoko ("mushroom") is a tiny, fast, hackable coding-agent harness (CLI/TUI) in JesuScript (`.king`) on Kino.
Pi-style: small core, six tools (read, write, edit, bash, search, todo), everything else is an extension.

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
  reinstall the binary (`kino build --compile --outfile kinoko-out/kinoko src/main.king && install -m 755 kinoko-out/kinoko ~/.local/bin/kinoko`):
  the `kinoko` command on this machine is that binary, not the source.
- Pick sensible defaults and state assumptions in one line instead of stopping to ask.

## Hard rules
- Kino + JesuScript (`.king`, `src/kino.d.ts` ambient declarations for optional type checks). ZERO runtime dependencies.
  devDependencies allowed ONLY: typescript, @types/bun (ambient type declarations), oxlint.
- No agent frameworks, no AI SDKs, no TUI libraries.
- No RAG/embeddings, no MCP, no multi-agent, no sandbox in the core.
- Small: each file under ~300 lines, one responsibility per file, core ~2000 lines total.
  Prefer deleting code over adding it.
- Policy lives in config and extensions, not in prompt prose. The system prompt stays under 40 lines.
- INTERRUPTION IS FIRST-CLASS (see `docs/interruption.md`): every async operation accepts and honors
  an AbortSignal, and nothing may block the event loop (no spawnSync, no heavy synchronous loops),
  so the user can always cut the model.

## Checks (all must pass with zero warnings before you report)
- `bun run lint`      (oxlint, with --deny-warnings)
- `bunx tsc --noEmit` (declarations only; JesuScript has no separate type checker)
- `kino test src/testing`
`bun run check` runs all three. oxlint is the only linter: add no other linter or formatter.
Never disable a rule just to make code pass; fix the code. A disable comment needs a one-line reason.

## Conventions
- Tests live in `src/testing/`, mirroring `src/` (`src/tui/app.king` → `src/testing/tui/app.test.king`),
  as `*.test.king` using `kino:test`. The one exception is `examples/ext/hello.king`, tested by `src/testing/ext.test.king`. Extensions
  themselves live in the kinoko-extensions repo (`~/Projects/kinoko-extensions`, its own AGENTS.md); legacy `.ts` extensions still load.
  Use a fake Provider and fake tools for loop tests, and a fake SSE server (`Kino.serve`) for providers.
- A tool error becomes a tool message "ERROR: ...". It never crashes the loop.
- User-level files live in `~/.kinoko/` (config, sessions, ext, bin). Project-level in `./.kinoko/`.

## Architecture map
src/main.king        CLI entry, modes (tui | print | rpc)     src/args.king  command-line parsing
src/types.king       shared contracts (Message, Provider, Tool, StreamEvent...)
src/loop.king        Agent class: linear loop + abort/steer/followUp   src/approvals.king  calls waiting for the user
src/agent-events.king  what an Agent tells its listeners (the TUI, rpc, the hub, Kinoko Lab)
src/jobs.king        background jobs (bash background: true)          src/integrations.king  integrations.json
src/providers/     one file per wire protocol + models.json (data, not code)
src/tools/         read, write, edit, bash, search, todo, budget, tracker, registry
src/context.king     AGENTS.md / skills discovery      src/prompt.king  system prompt builder
src/session.king     append-only JSONL (id + parentId)  src/compact.king threshold compaction
src/ext.king         extensions' API + event bus         src/ext-load.king  loading them (start, reload)
src/config.king      layered config
src/serve/         `kinoko serve`: hub for the phone app (agents as rpc children, devices, QR, Tailscale)
src/serve/lab/     Kinoko Lab: the live harness view at /lab (pure floor logic here, the browser's in page/)
src/commands.king    slash commands for the phone (rpc)   src/disabled.king extensions/skills switched off
src/tui/           raw-ANSI renderer, editor, markdown-lite, slash menu, side panel (plan + git changes);
                   app.king wires the TUI's parts together (its header lists them: scrollback, run-view, ...)
src/testing/       the tests, same layout as src/ (src/testing/tui/app.test.king tests src/tui/app.king)
