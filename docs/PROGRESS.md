# Progress

One entry per finished change: what is done, what is NOT done, assumptions.
Phases 1-10 built the core; everything after them is polish.

## Phase 1: skeleton, shared types, provider, print mode, lint ✅ DONE

Created all files specified in the phase spec:
- `package.json` (type:module, scripts: start/lint/test/check, devDeps only typescript/@types/bun/linter)
- `tsconfig.json` (strict, bun types)
- linter config (correctness=error, suspicious/perf=warn, no-explicit-any=warn; now `kino.json` with `kino-lint`)
- `src/types.ts` (exact contracts as spec)
- `src/config.ts` (layered config: defaults < ~/.kinoko/config.json < ./.kinoko/config.json < CLI flags)
- `src/providers/openai-compat.ts` (raw fetch, hand-written SSE parser, accumulates tool-call args, emits no partial tool calls on abort)
- `src/main.ts` (`bun run src/main.ts -p "prompt"` print mode)
- `src/providers/openai-compat.test.ts` (4 tests via Bun.serve fake SSE server)

`bun run check` passes with zero warnings; all 4 tests pass.

Assumptions: none beyond spec — default model `gpt-4o-mini`, base URL `https://api.openai.com/v1`, contextWindow 128_000.
Phase 2: agent loop with abort, steer and follow-up — DONE. src/loop.ts, src/loop.test.ts. All 13 tests pass, bun run check zero warnings. Rules 1-8 implemented + 9 (compaction placeholder).
Phase 3: core tools + output budget — DONE.
- Done: src/tools/budget.ts (estimateTokens chars/4; budget() spills full output to .kinoko/spill/<id>.txt, keeps head+tail), src/tools/tracker.ts (read-before-change tracker, Bun.hash), read.ts (line-numbered, offset/limit, binary refusal), write.ts (mkdir -p, read-before-overwrite, changed-on-disk detection), edit.ts (exact-substring edits: unique match required, not-found vs ambiguous(N) errors with closest-line hints, overlapping edits rejected all-or-none, NFKC+smart-quote+trailing-ws normalization for matching but original bytes preserved), bash.ts (detached sh -c in own process group; abort/timeout SIGKILL the whole group; output through budget()), tracker.ts, registry.ts (defaultTools = read/write/edit/bash).
- Tests: src/tools/tools.test.ts — 10 acceptance tests in temp dirs (read paging/binary, read-before-edit, write mkdirs/read-before-overwrite/stale detect, edit unique/ambiguous/overlap, bash spill spill-file readable, abort kills group <200ms, timeout kills group). bun run check: lint+tsc+test all pass, zero warnings (23 tests).
- Assumptions: spill files go to <cwd>/.kinoko/spill/; bash default no timeout, budget maxTokens 4000; tracker is a per-process singleton (reset() for new session); abort returns exactly "Aborted by user".

## Phase 4: the search tool — DONE
- Done: src/tools/search.ts (tool + schema, query building, content/files rendering, token budget with early kill, ranking by match count then mtime, truncation hint, "Aborted by user"), src/tools/search-backends.ts (3 backends: rg on PATH -> pinned ripgrep download to ~/.kinoko/bin (gunzip + hand-rolled tar + sha256 + run-verify, graceful fall-through) -> pure-Bun fallback with Bun.Glob.scan, chunked Bun.file().slice() reads, basic .gitignore matcher, smart-case). Registered searchTool in registry.ts.
- Streaming: rg --json parsed as NDJSON events; async pump generator kills the child on early exit / abort / 10s timeout; abort honored via AbortSignal listener.
- Tests: src/tools/search.test.ts — 4 acceptance tests (identical rg vs bun output incl. files mode; budget cap + hint + early exit measurably faster; abort kills rg process; .gitignore respected by both, no_ignore override). bun run check: lint+tsc+test all pass, zero warnings (27 tests).
- Assumptions: pinned ripgrep 14.1.1 musl (x64) / aarch64-gnu (arm64) with sha256 pins; KINOKO_RG_BACKEND=bun forces the fallback (test hook); KINOKO_RG_URL overrides the pinned URL; fallback .gitignore matching is root-level only (no nested/nested ignore files); paths in output are relative to the search path; default max_tokens 2000, hard timeout 10s.
- NOT done: search-backends.ts is ~710 lines (over the ~300-line guideline); the spec names only these two files, so no third file was invented. The download/unpack part is self-contained and the obvious candidate for one.

## Phase 4b: local engine compatibility (Strata / llama.cpp style) — DONE
- Done: config `reasoningEffort` ("off"|"low"|"medium"|"high") + `maxOutputTokens` (default 8192) with `--reasoning-effort` / `--max-output-tokens` flags; `reasoning_effort` / `max_tokens` go into the body only when the option is set. `StreamEvent {type:"thinking"}` + `Message.thinking` (display and session logs only, never sent back). openai-compat maps `delta.reasoning_content` / `delta.reasoning` to thinking (never mixed into text), always sends `stream_options.include_usage`, maps prompt_tokens/completion_tokens and `prompt_tokens_details.cached_tokens` to cacheRead. `<think>` fallback lives in src/providers/think-split.ts (moved out to keep openai-compat.ts under 300 lines): state machine across chunk boundaries, armed only once a tag is first seen, so plain content streams straight through. No request and no idle timeouts anywhere in src/ — only the AbortSignal ends a request, and it reaches `fetch`, so abort closes the HTTP connection immediately. Loop emits `request_start` + `first_token` AgentEvents with epoch timestamps. examples/config.strata.json matches docs/engines/strata.md.
- Probe: docs/engines/strata-probe.txt now holds the real report from the engine on port 8081 (Qwen3.8-Flash-Next-Coder IQ1, n_ctx 122880) — all five checks OK: thinking in `delta.reasoning_content` (no `<think>` in content), tool args stream as fragments that concatenate to valid JSON, **abort really frees the engine** (next request's first delta 1.1s after a cut generation), the prompt prefix is reused (13.1s cold vs 0.42s warm), and a usage chunk with cached_tokens is sent. `reasoning_effort` is honored live ("off" sent 0 reasoning frames, "low" sent 34) and Kinoko's print mode answers normally against it. Port 8081 in strata.md, the example config and the probe default.
- Fixed: scripts/probe-engine.ts did not run at all (duplicate `blank()`, undefined `line()`, dead vars, inverted prefix-reuse comparison) and its lint errors broke `bun run check`. It also `JSON.parse`d raw SSE lines including the `data: ` prefix, so every frame was dropped and all five checks reported SUSPECT; it now parses frames, skips `: keep-alive` comments, and times the first delta carrying output instead of the first byte (the engine sends an empty first frame straight away, so first byte proves nothing).
- Tests: src/providers/engine-compat.test.ts — acceptance 1-5 against a Bun.serve fake SSE server (reasoning fields never leak into text; `<think>` split inside both tags across chunks with clean text; the splitter stays disarmed until a tag appears; reasoning_effort/max_tokens only when configured; first byte after 3s does not time out; usage chunk with and without cached tokens). src/loop.test.ts 10-11: two prompts plus a mid-run extra request never overlap (peak in-flight 1; that mid-run request is the path Phase 5 compaction will use) and request_start/first_token bracket a request. bun run check: lint+tsc+test all pass, zero warnings (35 tests).
- Spec branch NOT needed: because check 3 said OK, the "SUSPECT: server kept generating after abort" path (startup warning, capped maxOutputTokens, note in strata.md) is deliberately absent — the probe says no workaround is required, and no hacks were added.
- Assumptions: since maxOutputTokens defaults to 8192, max_tokens is always sent; "only when set" is honoured at the provider level, i.e. `openaiCompat()` built without the option sends neither key. The `<think>` splitter is kept even though this engine never emits tags: it is disarmed until a tag appears, and llama.cpp chat templates of other engines do use them.

## Phase 5: session persistence, context discovery, compaction — DONE
- Done: `src/session.ts` (append-only JSONL at `~/.kinoko/sessions/<project-hash>/<id>.jsonl`; records are session/message/head/compaction; every message gets a parentId; `create`/`load`/`append`/`activeBranch`/`view`; `--continue` resumes the newest session of the project). `src/context.ts` (AGENTS.md per directory, walked to the filesystem root and returned ROOT-FIRST as `<ctx path>` blocks; `.agents/skills/*/SKILL.md` from the project then `~`, frontmatter name+description only, emitted as an XML index with no bodies). `src/prompt.ts` (persona + tool list + 4 guidelines + date + cwd + context + skills index; 9 fixed lines, no clock read inside, so the prefix is byte-stable). `src/compact.ts` (late trigger at `contextWindow - 16384`, reactive retry on a provider overflow error, ~20k-token verbatim tail, head summarized by the same model with Objective/Decisions/Work State/Next Step/Relevant Files, previous summary passed in to be merged, the run's abort signal honoured). `src/loop.ts` (every finalized message appended through `#push`, compaction before an oversized request and after an overflow error, new `compacted` AgentEvent). `src/main.ts` (print mode now runs the Agent with tools, thinking and tool activity on stderr, text on stdout; `--continue`/`-c` resumes).
- Cache-friendly history held in practice: on the live engine a resumed 6358-token prompt came back as `prompt_tokens 6358, cached_tokens 6316`, i.e. the whole prefix was reused. Verified byte-identical replay in a test too.
- Found and fixed a real bug on the way: `Bun.file(p).writer()` writes at offset 0 instead of appending, so a resumed session overwrote its own log. Appends now use `appendFile` (O_APPEND), which is what an append-only log needs; a test covers resume-then-append.
- Tests: `src/session.test.ts` (6: append-only shape with parentIds, resume + head pointer fork, resumed aborted run with every tool call paired with exactly one result, byte-identical request bodies for two replays, `--continue` picks the newest, compaction record -> summary + verbatim tail), `src/context.test.ts` (5: root-first discovery through nested dirs, single AGENTS.md per dir, ctx wrapping, skills index order and content, frontmatter), `src/prompt.test.ts` (5: fixed-text budget, byte-stability, only the date block changes per day, blocks present, no empty blocks), `src/compact.test.ts` (9: late trigger, tail kept verbatim, previous summary merged, abort is a no-op on the input array, nothing-to-compact cases, tail never starts with an orphaned tool result, generous tail keeps call+result together, overflow detection, Agent-level compaction and abort-during-compaction). bun run check: lint+tsc+test all pass, zero warnings (60 tests).
- Live run against Strata on 8081: 56 tool calls / 56 tool results, all paired, every message with a parentId; `--continue` resumed that log and answered in 2.9s; with `--context-window 30000` the Agent compacted for real ("compacted: 21 messages kept verbatim", summary written with all five sections, view = summary + tail) and answered correctly from the compacted view.
- NOT done (phase 4 bug, found while smoke-testing, deliberately not touched here): `searchTool` with `mode: "files"` always returns "" — `{pattern, path:".", mode:"files"}` finds nothing while the same call with `mode:"content"` returns `notes.txt\n1: hello`. A path that does not exist also returns "" instead of an error, so a model that picks files mode gets no signal at all and repeats the same call until the turn limit. Reproduce with `searchTool.run({pattern:"hello", path:".", mode:"files"}, ctx)` in a dir containing a matching file.
- Assumptions: print mode was the only place `--continue` could live, so it now runs the Agent (tools enabled, activity on stderr) rather than a bare provider call; the TUI and rpc modes remain Phase 8/10. The summary is a `user` message wrapped in `<compacted_summary>` so it is valid for every provider template and detectable when merging. `--context-window` doubles as the compaction trigger knob. `run_end` AgentEvent is still declared but never emitted (pre-existing since Phase 2, left for the TUI).

## Phase 4 fix pass: the search tool stops lying — DONE
Found by driving the tool through the real model on Strata (8081): it repeated one `search` call 50 times and ended in `[limit]`, because the tool returned an empty string. Everything below is fixed in src/tools/search.ts + src/tools/search-backends.ts.
- Empty output no longer means "nothing found": content mode answers `[no matches for \`x\` in <path>]`, files mode answers `[no files matching \`glob\` in <path>]`, and when a plain word is handed to files mode the message says that `pattern` is a glob there and points at `mode "content"`. That single message is what stops the repeat loop. Re-run live: same prompt, the model now uses bash to look, retries with a real glob, and answers correctly instead of burning 50 turns.
- Invalid regex is caught up front (`smartRegex`) so both backends answer identically, and stderr is now drained: `ScanNote.error` carries rg's own message, so a backend failure can never be mistaken for an empty result.
- `path` was concatenated onto the cwd, which mangled absolute paths (`/etc` became `<cwd>//etc`), hid a missing directory as "", and crashed the whole tool with ENOTDIR when pointed at a file. Now `resolve()` (absolute paths and `..` work) plus `ERROR: path not found` / `ERROR: not a directory` before any backend starts.
- The Bun fallback aborted the whole scan on one unreadable file. Unreadable files are skipped now; an unreadable directory ends the scan as a partial result (`ERROR: search failed: scan stopped early: ...`) instead of throwing out of the tool. A spawn that cannot even start is captured the same way.
- Test fixtures leaked: every run left a `.tmp-search-test-<pid>` directory in the repo (107 had piled up). Cleanup is an `afterAll` in search.test.ts and tools.test.ts now, so a failing run still cleans up, and the old junk is gone.
- Verified all three backends give identical output for the whole matrix: rg on PATH, the pinned `~/.kinoko/bin/rg` (checked with rg hidden from PATH, so the download path is finally exercised), and the Bun fallback.
- Tests: search.test.ts 4 -> 7 (empty results per mode and per backend, refusals instead of throws, absolute paths outside the cwd). 62 tests, zero warnings.
- Known limitation, documented not fixed: the Bun fallback stops early on a directory it cannot read, where rg skips it. The spec pins the fallback to `Bun.Glob.scan`, so instead of hand-rolling a walker the scan reports it honestly. Only reachable when searching system directories like /etc.

## Phase 6 (extra provider): SKIPPED on purpose
The spec itself marks it "optional if you only use local models", and nothing in phases 7-10 refers to
it, so the first version ships against Strata only (it speaks the OpenAI wire format, which
`openai-compat` already handles). No placeholder or stub was written for it.
Deferred, for whenever a second wire format is actually needed:
- A second `Provider` implementation (content blocks + SSE) — just
  another `Provider`, one file, no change to the loop.
- Prompt caching: `cache_control` breakpoints on the system prompt and the last tool definition,
  mapped to the `cacheRead` / `cacheWrite` that `Usage` already has.
- `reasoning_effort` is OpenAI-specific; other APIs may use `thinking: {type, budget_tokens}`.
- `max_tokens` is REQUIRED by some Messages APIs (no server default). Today it is always sent anyway
  because `maxOutputTokens` defaults to 8192, so nothing breaks if this is bolted on later.
- `src/providers/models.json` (per-model contextWindow / supportsCache / reasoning format) is
  provider-agnostic and would be worth having as soon as a second provider or model appears;
  `contextWindow` is a hand-written config value today.
- Strata also exposes `/v1/responses` in addition to Chat Completions.

## Phase 7: extension system — DONE
- Done: `src/ext.ts` — a typed event bus plus the loader. Extensions are plain `.ts` files with a default export, imported dynamically from `~/.kinoko/ext` and `<cwd>/.kinoko/ext` (top-level `*.ts`, no subdirectories). All eight events are wired: `session_start`, `context` (chained: each handler sees what the previous returned), `before_provider_request`, `tool_call` (may mutate args in place, or return `{block, reason}`), `tool_result`, `turn_end`, `compact`, `run_end`. A blocked call never runs and its reason becomes the tool result the model reads, reported through the normal `tool_output`/`tool_end` events so a UI closes the row. A throwing handler is logged and skipped; a file that fails to import, has no default export, or throws while starting is skipped and the rest still load.
- `src/loop.ts` emits the events; extension-registered tools are callable like any other (main.ts passes `[...defaultTools(), ...ext.tools()]`). `context` rewrites only the copy sent to the provider — the session log and `agent.messages` keep every message, which is what keeps the prompt byte-stable.
- Shipped in `examples/ext/` (not core): `permission-gate.ts` (a hardline floor for `rm -rf /`, `~`, mkfs, fork bombs and friends that `KINOKO_YOLO=1` can never open, plus a confirm/deny gate for `rm -rf`, `sudo`, `chmod 777`, `dd`, `shutdown`), `plan-mode.ts` (blocks `write` and `edit`, and any bash segment that is not read-only — checked per `&&`/`||`/`;`/`|` segment, with redirection and `tee` treated as writes), `hello.ts` (a tool plus a `/hello` command).
- `src/main.ts` loads extensions before anything else, so a slash command (`-p "/hello kinoko"`) runs without an engine, a config or an API key; an unknown command lists the ones that exist. `tsconfig.json` now includes `examples`, so the shipped extensions are typechecked.
- Tests: `src/ext.test.ts` — 9 tests: load order (user dir first, then project, name-sorted inside each, non-`.ts` ignored), broken extensions skipped with the good ones still loaded, `tool_call` mutating args and blocking (and the blocked tool never running), a throwing handler skipped while the run finishes, a registered tool callable by the agent plus commands reachable, `context` rewriting the request without touching history, and all three shipped extensions installed the way a user installs them — including that `KINOKO_YOLO=1` opens the gate but not the hardline. 71 tests, zero warnings.
- Live: `/hello kinoko` answers with no engine configured; with permission-gate installed the model asked for `chmod 777 /tmp/ext-live/x`, the gate blocked it, the model reported the block instead of claiming success, and nothing was created.
- Assumptions: load order is user extensions first, then project ones, so a project file wins a duplicate command name. `tool_result` handlers may rewrite the output in place (only blocking was specified for `tool_call`). `session_start` is emitted once when the session is opened, not per run. Slash dispatch lives in print mode for now.
- NOT done: the README that `hello.ts` is written for is Phase 10; no TUI wiring for commands or events yet (Phase 8/9).

## Phase 8: TUI foundation — DONE
- Done: `src/tui/term.ts` (raw stdin mode, bracketed paste on, resize events, and a `KeyParser` that is pure and unit-testable: chars, control keys, CSI/SS3 arrows, modified arrows, Alt+Enter as the Shift+Enter a terminal sends, Alt+char, delete/home/end/pagedown, UTF-8 intact), `src/tui/editor.ts` (multiline editor: insert at the cursor, grapheme-aware backspace/delete, line and word movement, ctrl-a/e/k/u/w/p/n, history, `view()` for a wrapped cursor), `src/tui/render.ts` (live region only, differential repaint, 33ms throttle, identical frames are not repainted at all, `printAbove` moves the region out of the way and redraws it below, so the native scrollback is never touched), `src/tui/markdown.ts` (fences dimmed and never inline-formatted, bold, inline code), `src/tui/demo.ts`.
- No alternate screen anywhere, and nothing blocks the event loop: keys are parsed synchronously from stdin data events and the region is repainted from a timer.
- Esc disambiguation: a lone ESC is held back for one frame and only becomes an Esc if nothing follows it, so ESC and Alt+<key> never fight. `Term.pollKeys()` drains it from the render loop.
- Tests: 36 new tests across `term.test.ts`, `editor.test.ts` and `render.test.ts`, covering chunk-split escape sequences, pastes that straddle chunks, wrapping, history, the differential ANSI output, the throttle, and markdown. 107 tests, zero warnings.
- Verified by running the demo: typing stays live for the whole 10s stream (211 frames show the typed line), a submitted prompt is echoed and the editor clears, Esc quits. Four bugs found and fixed on the way: `match(...).length` measured the match ARRAY (1) so ctrl+arrow moved one character; ctrl-u/ctrl-k killed to the buffer edge instead of the line edge; ctrl-k kept the wrong half; and a lone ESC split across chunks was read as ESC + "[".
- Assumptions: Up/Down move the cursor between lines and history is on Ctrl+P/Ctrl+N (readline). Alt+Up/Alt+Down are NOT used by the editor: the editor reports them as `alt-up`/`alt-down` so Phase 9 can wire "pull the queued message back" without the two bindings fighting. Editor history is in-memory only (persisting it is Phase 10's business).
- NOT done, by design: no Agent wiring, no interruption bindings, no queued area, no status line beyond the demo's own header (Phase 9).

## Phase 9: TUI wired to the Agent — DONE
- Done: `src/tui/keys.ts` (the binding table as a pure function of key + {running, editor empty}, so docs/interruption.md is testable on its own), `src/tui/view.ts` (how the live region looks: pure layout, status line, tool blocks, stream overflow, /help text), `src/tui/app.ts` (the App: keys in, Agent events out), `src/main.ts --tui` (raw terminal, 30fps loop, Ctrl-SIGINT as Ctrl-C).
- Every binding from docs/interruption.md is wired and tested: Enter prompts when idle and steers when running; Alt+Enter follows up when running and prompts when idle; Esc aborts while running and does nothing when idle; Ctrl-C is the ladder abort -> clear -> quit; Alt+Up pulls the newest queued message back. Plus Ctrl-D quits on an empty editor, Ctrl-T expands tool output, and /help /model /compact /fork /quit. A leading slash in the editor is a command and never reaches the model.
- Interruption is first class: `dropped` messages come back into the editor joined by newlines with a one-line "Interrupted" marker, and tool blocks that were cut say `aborted` instead of showing a result. Finalized assistant text and finished tool blocks print above the region so the native scrollback keeps them; only the running tool, the streaming tail, the queued area, the editor and the status line stay live.
- The Agent grew what the TUI needed: it now emits `run_end` to its listeners (declared since Phase 2, never fired) and `compactNow()` for /compact.
- Tests: `src/tui/app.test.ts` drives the App with a scripted provider and a keyboard feed (13 tests: abort under 100ms, partial answer kept, steer delivered after the tool batch, follow-up only at the stop, queued messages restored, Alt+Up, the Ctrl-C ladder, status line with usage and cache, tool blocks collapsed and expanded, aborted tool, slash commands, /compact both ways, typing during a stream) and `src/tui/keys.test.ts` covers the binding table (8). 129 tests, zero warnings.
- Bugs found and fixed while wiring: the status line existed but was never rendered; the queued area double-counted (both the App and `queue_change` pushed); an aborted tool printed its synthetic result instead of "aborted"; `Session.setHead` only moved the head after the write, so /fork appeared to do nothing; Enter stopped submitting after the key-table refactor; `#followUp` and Alt+Enter were never wired to a key at all.
- Live: `bun run src/main.ts --tui` against Strata on 8081 accepted a prompt, streamed the answer, and walked the status line from RUNNING to IDLE with real usage (1,214/128,000 tokens); /help, /model, /compact and /quit all ran through the real binary.
- Assumptions: "collapsible tool blocks" is a global Ctrl-T toggle for whether finished blocks print their full output (3 lines + a hint when off); expanding one after it has scrolled into the scrollback is not interactive. Alt+Enter and Shift+Enter are the same bytes in most terminals, so Ctrl-O is the newline key while idle (documented in /help). `run_end` is emitted once per `prompt()`. Editor history is in-memory.
- NOT done: no rpc mode and no packaging/README (Phase 10); /model only reports the model, it does not switch it (no models.json yet); the TUI does not restore an editor draft across restarts.

## Phase 10: modes, README, binary — DONE
- Done: `src/rpc.ts` (JSONL over stdio: `prompt`, `steer`, `follow_up`, `abort`, `get_state` in; the AgentEvent stream plus `ok`/`error` replies out; partial input lines are buffered until complete; bad JSON is answered, never thrown). `src/main.ts` gained `--mode tui|print|rpc`; print mode now runs the full agent loop and exits non-zero when the run was aborted or failed, so a script can tell. `README.md`. `bun run build` = `bun build --compile --outfile kinoko-out/kinoko src/main.ts` (single 81MB ELF, no runtime deps). `.gitignore` so the binary, test fixtures and spills stay out of git.
- One request at a time over rpc too: a second `prompt` while busy is an error naming the alternatives (`use steer or follow_up`), never silently queued. `steer`/`follow_up` without a run are errors, and an empty `id` is echoed back on the reply.
- Tests: `src/rpc.test.ts` (8) — event stream of a whole run, steer + follow_up + abort mid-run with the reply order checked (`started -> steering -> follow up queued -> aborting -> aborted`), a refused second prompt, state reporting, malformed input, the partial-message-before-run_end ordering, and every line out being one complete JSON object even when the answer contains newlines. 137 tests, zero warnings.
- Verified against the compiled binary, not just the source: `-p` answered a fake server and exited 0; SIGINT mid-run aborted in 13ms, printed `[aborted]`, kept the partial answer and exited **1**; rpc mode answered 27 lines with zero invalid JSON, the replies in the order above, and exited 0 when stdin closed.
- Bugs found by that verification: **rpc mode never exited when stdin closed** (no `onClose` wired, so `process.exit` was never reached), and **`run_end` was emitted before the partial `message_end` on abort** — `#emitPartialAssistant` became async in Phase 9 (it appends to the session) and one call site did not await it, so the event a client paints arrived after the run had already closed. Both fixed, both now covered by tests.
- Assumptions: rpc replies are `{type:"ok"|"error", id?, text?, detail?, state?}` and events are wrapped as `{type:"event", event:<AgentEvent>}`, so a client can tell them apart without guessing. Closing stdin ends the process with exit 0. Print mode treats "done" as success and everything else (`aborted`, `error`, `limit`) as non-zero.
- NOT done: `/model` still only reports the model (no models.json yet); no editor-facing rpc client is shipped; the compiled binary is not cross-compiled or signed; editor history is still in-memory.

## TUI layout adjustment — DONE
- Done: the live conversation remains top-aligned and `liveRegion` fills the available terminal height with blank rows before the editor; the editor/status therefore stay at the bottom. App receives terminal height at startup and updates it on resize.
- Test: `src/tui/view.test.ts` verifies the transcript begins at the top and editor/status occupy the final rows. `bun run check` passes (138 tests, zero lint warnings).
- Assumption: the TUI starts at the terminal's current cursor position, as before; viewport filling uses the terminal row count and avoids introducing an alternate screen.

## TUI transcript and cursor fix — DONE
- Fixed renderer cursor bookkeeping: repaints now return to the live region's actual top row from the editor cursor, avoiding a line of scroll for each keypress in a full-height region.
- TUI startup now clears the visible screen and homes the cursor before the first frame, giving the full-height renderer a stable origin instead of inheriting the shell prompt's cursor row.
- Submitted prompts are printed with a gray background, and completed assistant text is preserved in scrollback so exchanges remain visible in order.
- Tests: renderer full-height repaint regression and app prompt/answer visibility. `bun run check` passes (140 tests, zero lint warnings).

## TUI repaint and message visibility follow-up — DONE
- Done: the renderer does not emit a newline after its last live row, so a full-height repaint cannot scroll the terminal while typing. Small viewports retain the cursor, editor and status rows, trimming only transient stream/queue rows; wrapped editor rows are now used for layout.
- Done: every submitted prompt, including a steer or follow-up, is printed into scrollback with a light-blue treatment before the model response.
- Tests: short-viewport layout and no-final-newline renderer regression. `bun run check` passes (141 tests, zero lint warnings).
- Assumption: a terminal shorter than two rows cannot show both an editor and status line, so it retains the existing unconstrained rendering fallback.

## TUI terminal-width fix — DONE
- Fixed: editor wrapping had incorrectly used the model context-window width instead of terminal columns. The App now receives columns on startup and resize, wraps the editor to that width, and clips every live row before the terminal's final column so emulator autowrap cannot scroll the region.
- Build: rebuilt `kinoko-out/kinoko` and installed it at `~/.local/bin/kinoko`, which is the `kinoko` command on this machine.
- Tests: `bun run check` passes (142 tests, zero lint warnings).

## TUI visual follow-up — DONE
- Done: the editor/status anchor at the lower edge of the active upper two-thirds of the terminal, leaving a quiet lower third like Pi while the transcript stays above it. User messages keep their light-blue foreground without a background.
- Done: the agent now emits `thinking_delta`; streamed and finalized reasoning is rendered dim and italic, never mixed with answer text or sent back to a provider.
- Build: rebuilt and installed `~/.local/bin/kinoko`. `bun run check` passes (143 tests, zero lint warnings).

## TUI Pi-style startup and padding — DONE
- Done: startup prints the version, discovered context/skills/extensions, and a one-line prompt above the live region. These rows remain reserved across terminal resizes.
- Done: a one-column global horizontal padding applies to live and finalized transcript output. Finalized transcript rows wrap to the current terminal width instead of overflowing or requiring fullscreen to read.
- Build: rebuilt and installed `~/.local/bin/kinoko`. `bun run check` passes (144 tests, zero lint warnings).

## TUI fixed-bottom input — DONE
- Fixed: live rendering uses absolute terminal row positioning and the actual terminal height. The live region fills from below the startup panel through the bottom row; editor/status stay anchored there while transcript content scrolls above them.
- Styled `[Capabilities]` in orange and reserved two blank rows before the editor.
- Build: rebuilt and installed `~/.local/bin/kinoko`. `bun run check` passes (144 tests, zero lint warnings).

## TUI adaptive input anchor correction — DONE
- Corrected: the live region now begins immediately below the startup panel and starts at half the available terminal height. It grows with transcript content until it fills the viewport; only then the editor/status sit at the terminal's bottom edge.
- The renderer positions the adaptive region from a stable top row, rather than bottom-anchoring a short initial frame.
- Build: rebuilt and installed `~/.local/bin/kinoko`. `bun run check` passes (145 tests, zero lint warnings).
- Prompt visibility restored in the live transcript using light-blue foreground only; echoes no longer go through `printAbove`, where absolute repaint covered them.

## TUI completed answer persistence — DONE
- Fixed: finalized assistant text is retained in the live transcript instead of being printed under the absolute-positioned region and then erased by its repaint. User prompts remain blue; assistant answers remain visible after run completion.
- Tests: final app frame retains the answer and user styling has no background. `bun run check` passes (146 tests); binary rebuilt and installed.
- Fixed thinking persistence too: finalized reasoning is kept as its own transcript entry and stays dim/italic after the run ends.

## CLI reference doc — DONE
- Added `kinoko-cli.md`: tables of invocations, flags, RPC commands and dev commands, read off `src/main.ts`, `src/rpc.ts`, `src/ext.ts`. No code touched.
- `bun run check` passes (147 tests, zero warnings).
- Assumption: "cli commands" = modes, flags, RPC commands and npm scripts; the five agent tools are already tabulated in README.md and were not duplicated.

## TUI transcript width fix — DONE
- Fixed: long transcript rows (user prompts, assistant/stream text, queued, markers) are wrapped to the full terminal width with ANSI colors preserved across split rows, instead of being clipped with a "…" ellipsis. `clipAnsi` no longer cuts rows that already fit (a trailing reset used to trigger the ellipsis), remaining only as a safety net for truly overlong rows. The idle hint wraps instead of clipping too; editor rows and cursor math are untouched (the editor was already wrapped by the App).
- Tests: two new tests in `src/tui/view.test.ts` (full-width wrap with no ellipsis + style-preserving `wrapAnsi`). `bun run check` passes (149 tests, zero warnings).
- Build: rebuilt `kinoko-out/kinoko` and installed it at `~/.local/bin/kinoko`.

## TUI flowing layout (no fixed input, no filler gap) — DONE
- Fixed: the live region no longer pads with blank rows or reserves a bottom third, so the input sits right below the startup panel (the panel's own trailing lines are the only gap, max 2) and flows downward as the conversation grows. Only when content + editor + status exceed the viewport is the head trimmed, which pins the editor/status to the bottom while the conversation scrolls above. Cursor-visibility trimming for oversized editors is kept.
- Tests: reworked the two viewport layout tests in `src/tui/view.test.ts` (flowing start, tail-keep on short viewport) plus a new overflow-pinning test. `bun run check` passes (150 tests, zero warnings).
- Build: rebuilt `kinoko-out/kinoko` and installed it at `~/.local/bin/kinoko` (via `mv`, the old binary was running).

## TUI scrollback keeps every chat — DONE
- Fixed: transcript head rows trimmed by the viewport are no longer lost. `liveRegion` now reports them as `dropped` (transcript rows only — streaming/queued/tool rows are never reported, so the stream-spill path in `#finishMessage` can never double-print), and the App moves them to the native scrollback with `printAbove` exactly once, in order, tracked by a running count over the append-only transcript prefix. Scrolling up now reaches every prompt and answer.
- Tests: two `view.test.ts` cases (dropped head, tail rows never dropped) and an `app.test.ts` case driving two prompts in a 6-row viewport (first exchange reachable in scrollback, exactly once, correct order). `bun run check` passes (153 tests, zero warnings).
- Assumptions: a terminal resize rewraps rows, so the flushed-row count can misalign by a few boundary lines after a width change (resize-only cosmetic artifact, never a loss). `session.test.ts` #5 ("--continue picks the newest") failed once in a full run and passed alone and on rerun: pre-existing mtime-resolution flake, untouched by this change.
- Build: rebuilt `kinoko-out/kinoko` and installed it at `~/.local/bin/kinoko`.

## TUI tool block styling — DONE
- Tool head: name in bold yellow, then what the call acts on in bold white instead of its JSON (`read`/`write`/`edit` → path, `bash` → cmd, `search` → pattern [in path], unknown/extension tools → JSON fallback). Same style on the running line.
- Tool output sits on a full-width light band: green on success, red on failure. Failure = `ERROR:` result, a non-zero exit or a timeout.
- `bash` now appends `[exit code N]` on a non-zero exit (visible to the model too; stdout/stderr stay merged in order).
- Tests: view.test.ts (summary, head colors, failure detection, bands) and tools.test.ts (exit code). 174 pass, tsc clean. Lint: the pre-existing test-file warnings/errors from commit 43bd5f2 remain (render/order/view tests), untouched.
- Build: rebuilt and installed `~/.local/bin/kinoko`.

## TUI tool block styling, round 2 — DONE
- The band now covers the whole tool block (head, output and the "more lines" hint), not just the output; resets inside a row re-open the band so it never breaks mid-row.
- Softer tints, one step off a dark background: ok `rgb(30,44,38)`, error `rgb(50,30,36)`.
- The tool dot is yellow like the tool name (yellow = tool), also on the running line.
- Tests: band covers every row and pads to the width, yellow dot. 175 pass, tsc clean, view.ts lints clean.
- Build: rebuilt and installed `~/.local/bin/kinoko`.

## TUI input restyle (phase 6) — DONE
- Tool blocks: one band row of padding above and below.
- Input: a blank row separates the transcript from the input; the editor sits between two dim rules with a drawn block cursor (inverse cell; the terminal cursor stays hidden), the hint is a placeholder under the cursor. Under the bottom rule: `~/Projects/kinoko (master)` from `src/tui/place.ts` (reads `.git/HEAD`, worktree-aware, no git process; refreshed after every run), then the status line. Tiny viewports drop the rules first.
- Split `src/tui/view.ts` (was 402 lines): `style.ts` (ANSI palette, wrap/clip) and `tools.ts` (tool head/summary/band). Startup region now uses the full terminal height (rows - 1) like resize; dropped the deprecated App options.
- Added `Message.replay` (opaque, set from a `replay` stream event) so providers with signed/opaque blocks can send them back as-is; compaction and the session view strip it from the kept tail.
- Fixed: `maxCost` was never enforced (cost was never accumulated); the loop now adds `usage.cost`.
- Lint: fixed the pre-existing test-file errors/warnings from 43bd5f2. `bun run check` passes (191 tests, zero warnings).
- Build: rebuilt and installed `~/.local/bin/kinoko`.

## TUI polish: amanita rules, no prompt mark, separate tool bands, widths, Shift+Enter — DONE
- No "> " prompt mark in the editor or in the transcript echo; just the block cursor (user text stays light blue).
- Input rules in amanita red `rgb(232,36,36)`; an interruption marker uses the same red, after a blank row (other markers keep inverse).
- Tools run one at a time (the loop is sequential); each tool block now gets a blank row above it, so consecutive calls are separate bands.
- Band overflow fixed: width math is per terminal column (`style.ts` `charWidth`: wide emoji/CJK = 2, combining = 0, code-point iteration); tabs in transcript blocks expand to 4 spaces.
- Shift+Enter inserts a newline: Term pushes the kitty keyboard protocol (level 1) on start and pops it on stop; `CSI 13;2u` is Shift+Enter, and the parser understands CSI-u Esc/Ctrl/Alt keys. Ctrl+J (`\n`) is a newline everywhere; legacy `ESC CR` is Alt+Enter (follow-up/submit) as the spec says.
- `bun run check` passes (197 tests, zero warnings). Rebuilt and installed `~/.local/bin/kinoko`.

## TUI: Shift+Enter for real, no placeholder, coloured path — DONE
- Root cause: Zed (like VS Code/iTerm) sends ESC+CR for Shift+Enter (`~/.config/zed/keymap.json`), and kinoko read ESC+CR as Alt+Enter (submit/follow-up). ESC+CR is now a newline, as in pi and other TUIs; kitty `CSI 13;2u` too. Alt+Enter (follow-up) remains available where the kitty protocol tells it apart (`CSI 13;3u`).
- The idle placeholder is gone: an empty editor shows only the block cursor. Dropped the now-unused `editorEmpty` from RegionInput.
- Place line: path in amanita cream `rgb(238,222,186)`, branch in amanita red.
- Tests: app-level ESC+CR / CSI 13;2u newline test, place colours. `bun run check` passes (199 tests). Rebuilt and installed `~/.local/bin/kinoko`.

## TUI: token count fix, intro spacing, status margin — DONE
- Fixed the context counter: the status line summed every request's `input`, but each request re-sends the whole conversation, so a turn with N tool rounds counted the history N times (and showed more than the context window). It now shows the latest request's prompt + output; the cache hit rate stays a session total (cached / sent).
- The startup panel goes through `App.intro()` (printAbove), so the first prompt gets the usual blank row after "Kinoko can inspect…".
- Status line starts level with the rows above (`IDLE` / inverse `RUNNING`, no leading space).
- Checked the fixed prompt cost: system prompt ~990 tokens + tool schemas ~630 (chars/4). Note: `read` is the only tool without an output budget (up to 2000 lines per call).
- Tests: tool-round context test, intro spacing, status margin. `bun run check` passes (201 tests). Rebuilt and installed `~/.local/bin/kinoko`.

## feat/parser: markdown + code panes — DONE (branch feat/parser)
- `markdown.ts` rewritten: headings (h1 amanita red, h2 cream, rest bold), bullets (red •), numbers, task boxes (☐/☑), nesting, block quotes (│ bar, italic), horizontal rules, tables, fenced code, and nested inline spans (`code`, **bold**, *italic*/_italic_ at word boundaries, ~~strike~~, [links](url), escapes). A span re-opens its parent's style after its reset (bold around `code` stays bold). Rows are wrapped by word (`style.ts` `wrapWords`) with hanging indents for lists/quotes.
- `table.ts`: box-drawn grid, bold cream header, `:---:` alignment; shrinks the widest columns and word-wraps cells to fit the terminal.
- `code.ts` + `highlight.ts`: fenced code as an editor pane — own background, language label, line-number gutter, soft-wrapped long lines with empty gutter; data-driven tokenizer (C-like/TS/JS/JSON/Go/Rust…, Python, shell, SQL, YAML/TOML, diff) for keywords, strings, numbers, comments (block comments carry across lines), calls, types, JSON keys, shell variables. Foreground-only escapes, so the pane background never breaks.
- Streaming: `splitStable` never cuts inside a fence or between table rows, so those render whole (widths, numbering, highlighting); while streaming the region shows their tail, and on close the whole block goes to the scrollback. Removed the now-dead `inFence` plumbing. `formatBlock` keeps a one-entry cache (the region asked for the same block every frame; a 500-line pane costs ~9 ms).
- Tests: new `markdown.test.ts` (inline, blocks, tables, panes, highlighting) and splitStable cases. `bun run check` passes (216 tests). Rebuilt and installed `~/.local/bin/kinoko`.
- Note: `app.ts` (484) and `term.ts` (326) were already over the ~300-line guideline before this branch.
- Round 2: a padding row above the language label; long code lines soft-wrap at token boundaries (after space , ; ( [ {, before a dot) with a hanging indent two columns past the line's own indentation, instead of cutting mid-identifier; only an unbreakable run is cut by column. The language label is the full name ("TypeScript", not "ts") in the top-right corner with a two-column margin. Template literals colour `${expr}` as code (red `${ }`), and shell double-quoted strings colour `$VAR`. 219 tests pass; rebuilt and installed.
- Lowercase built-in types (string, number, boolean, i32, str…) are coloured as types.

## fix/llm-behaviour: overthinking, loops, runs that stop on their own — DONE (branch fix/llm-behaviour)
- Diagnosis (flappy-bird/voxel session `nu1cktkorwfi`, 440 entries): 16 replies ended `stop=length` at exactly 4096 output tokens with no text and no tool call (the model drafts whole files inside its thinking; `~/.kinoko/config.json` has `maxOutputTokens: 4096`). The loop treated `length` as the end of the run, so the user had to type "continue"; the next request had the same context minus the thinking, so the model re-derived the same plan and was cut again (10 times in a row at entries 372–391). Two more runs ended at exactly 50 turns (default `maxTurns`), silently. One reply repeated a line 36 times. Compaction never ran because the run peaked at ~86k tokens, under the 106k trigger (122880 − 16384).
- Effort: probed Strata directly. `reasoning_effort` does reach the template; unset means xhigh, `low` is only a soft hint, `off` disables thinking. So the setting works but only `off` is a hard limit.
- Loop: a reply cut by the output limit (or by the repeat guard) with no tool call gets a nudge user message and the run continues, up to 3 in a row (`MAX_NUDGES`), then stops with a reason. New `src/guard.ts`: `RepeatGuard` cuts a reply mid-stream when one line (≥24 chars) repeats 8 times (its looping thinking is not kept); `CallGuard` notes on the tool result when the same call returns the same output 3 times, and stops the run at 10. Each request gets its own AbortController (`AbortSignal.any` with the run's), so a guard cuts one reply without aborting the run.
- `RunResult.detail` / `run_end.detail`: the TUI shows "Stopped — turn limit (500)" etc. for `limit`/`error`; print mode prints it. Default `maxTurns` 50 → 500.
- openai-compat: assistant thinking is sent back as `reasoning_content` (templates that preserve thinking rendered an empty `<think>` for every past turn); a reply with `finish_reason: "length"` never yields tool calls, even if their JSON parses (a truncated `write` must not run). `ProviderRequest.effort` overrides the configured effort; compaction asks for `off` so a reasoning model cannot spend the whole output limit thinking and return no summary. `messageTokens` now counts thinking, since it is sent.
- Docs: `docs/engines/strata.md` and `examples/config.strata.json` recommend `maxOutputTokens: 32768`.
- Tests: `guard.test.ts`, `loop-guards.test.ts` (nudge, nudge cap, cut looping thinking, repeated call), two openai-compat cases. `bun run check` passes (229 tests). `session.test.ts` #5 flaked once more (known mtime flake), passed on rerun.
- NOT done: the user's `~/.kinoko/config.json` still says `maxOutputTokens: 4096` (user file, not touched). `loop.ts` is now 422 lines (was 393, already over the guideline).

## fix/llm-behaviour, round 2: tool review — DONE
- Session check: the model's "the environment rewrites my files" was a hallucination; every write landed byte for byte and the edit error showed the real text. But the tools had real bugs feeding that distrust:
- `edit`: the overlap check compared each range with itself, so EVERY call with 2+ edits failed with "edits overlap" (9 times in the voxel session; the model fell back to heredocs/base64 and blamed the write tool). Fixed; the test only covered a real overlap, now also two separate edits.
- `edit`: exact `indexOf` first; the per-char NFKC normalization runs only when an old string does not match byte for byte. "not found" no longer echoes the whole `old`; it shows the file window most like it (each line of `old` votes for the start), ready to copy. "ambiguous" gives the line numbers.
- Loop: tools ran read-only first, so `[write a, read a]` read the old `a`. They now run in the order called (they never ran in parallel anyway). `docs/interruption.md` item 7 updated.
- `tracker`: no more synchronous whole-file reads (`readFileSync` blocked the event loop on every write/edit). Same mtime = unchanged; the hash is only checked when the mtime moved, using the text the caller already read.
- `read`: output capped at ~40k chars (~10k tokens) at a line boundary, with `[lines a-b of N; continue with offset=…]` whenever the file goes on.
- `bash`: stdin is closed (a command waiting for input used to hang forever), utf8 decoding per stream (multi-byte chars split across chunks were mangled), default timeout 300 s.
- `write`: says which argument is missing; reports lines and chars.
- `bun run check` passes (231 tests). src net −12 lines.

## fix/llm-behaviour, round 3: "the harness rewrites my files" — DONE
- Traced session `e58094f8` (66 turns, 9 of them suspecting the environment): every write landed exactly as sent and every read matched; Strata does render past tool-call arguments into the prompt (measured: longer args → more prompt tokens). The model sees its own calls and even spots its own typos in them (`color: 'POWERUPS.magnet'`). The cause is the model: what it emits differs from what it meant (1.75-bit quant), and when it reads the file back it does not recognise its own output. Its `_probe.ts` "test" wrote `MARKER = 42`, read `MARKER = 42`, and concluded the harness rewrites files. One trigger came from the harness: a read with `offset: 30` showed only a slice of a file, which the model took for the whole file.
- `read`: every partial view is labelled (`[lines a-b of N]`, plus `continue with offset=` when more follows).
- System prompt: one line, files change only through the tools or the user, so when a file differs from memory, trust the tool result.
- `edit`: "missing path (string)", like write.
- Tool errors fell from 13 (voxel session, 214 turns) to 2 in this one (66 turns).
- `bun run check` passes (231 tests; the session #5 mtime flake fired once).

## fix/llm-behaviour, round 4: a run that ended "done" mid-task — DONE
- Session `a01968e1`: the last reply (#65) never closed its thinking. It looped `"strict": true,` 129 times, then wrote its tool call (`</parameter></function></tool_call>`) inside the thinking. Strata returned it all as reasoning: no text, no call, `stop=end`, so the loop took it as "done". The repeat guard missed it: the line is 15 chars and only lines ≥ 24 chars were counted.
- `RepeatGuard`: also trips on 12 identical non-empty lines in a row, whatever their length.
- Loop: a reply with no text and no tool call is nudged (`NUDGE_EMPTY`: a call inside the thinking does not run; close it, then call or say you are done), under the same `MAX_NUDGES` cap.
- `bash`: the parameter is `command`, the name models expect (the model sent `command` and got "cmd must be a string"); `cmd` is still accepted. `examples/ext/permission-gate.ts` and `plan-mode.ts` read both names. Reading only `cmd` would have let a `command` through the gate unchecked. Tested.
- Still open: `~/.kinoko/config.json` has `maxOutputTokens: 4096` (reply #10 cut at exactly 4096).
- `bun run check` passes (233 tests).

## fix/llm-behaviour, round 5: tool results as the only version of a file — DONE
- Audit of session `2fdb6bee`: replaying every write/edit in memory gives exactly the files on disk (13/13 identical; 11 skipped because bash touched them); every comparable read matched its write. The tools are right. The model said it itself: "the files on disk are different from what I drafted in my thinking". It holds two versions of each file in context (the draft in its thinking, the real call) and trusts the draft.
- openai-compat: only the newest assistant turn sends its thinking back (`reasoning_content`), so a cut reply can still continue; older thinking (old drafts) is no longer sent. It also costs far less context. `historyTokens` counts only that one thinking.
- `edit`: the result shows the edited lines as they are now on disk (2 lines of context, at most 30 per edit, `…` between distant edits), so the real text sits right after the action.
- `bun run check` passes (233 tests).

## fix/llm-behaviour, round 6: thinking copied verbatim; same error under different flags — DONE
- Session `58ae57a5`: the thinking of #29 is a byte-for-byte copy of #27's, which was the newest thinking and so the one round 5 sent back. A small model copies its last reasoning, and that makes the loop. Thinking now goes back only when the newest reply was cut by the output limit (`stop: "length"`), the one case where continuing from it helps.
- The same session ran 7 different `bun build` commands (only the flags changed) that all returned the identical "Could not resolve" error. `CallGuard.failures` counts consecutive identical failures (`ERROR:`, `[exit code N]`, or an `error` word) of one tool whatever its args; from the 3rd it appends a note: the arguments being changed are not the cause, re-read the error itself.
- Seen, not changed: after the user's steer, the model sometimes reads tool results as the user speaking ("The user is asking about the --config flag"). Strata's chat template renders tool results inside user turns, so pi gets the same rendering.
- `~/.kinoko/config.json`: `maxOutputTokens` 4096 → 32768 (with the user's permission).
- `bun run check` passes (234 tests).

## fix/llm-behaviour, round 7: a hard thinking budget, real token counts for compaction — DONE
- Thinking: `reasoningEffort` already reaches the template (the "keep your thinking brief" sentence), but per Strata's own docs it is "an instruction, not a hard token limit", and this model ignores it. Strata caps thinking with `reasoning_budget_tokens` (its config defaults to 4096, the cut the user saw every turn; a request's value wins). Measured on the live engine with effort high: no budget gave 21,966 chars of thinking that degenerated into a loop and used all 6,000 tokens with no answer; a budget of 400 ended the thinking with "I have thought about this long enough" and the model answered. New config `thinkingBudget` (`--thinking-budget`) → openai-compat `reasoning_budget_tokens`, sent only when set (OpenAI rejects unknown fields). User config: 2048.
- Compaction: chars/4 ran 16-26% short of Strata's real prompt counts (no system prompt or tool schemas, and the tokenizer's ratio), and the gap grew. With the 122,880 window it would trigger at ~130k real tokens, after the server had already overflowed. `contextTokens` takes the server's usage (prompt + reply) of the newest reply and estimates only what came after. A compacted tail drops its `usage` (compact.ts and session.ts view) so it cannot re-trigger compaction at once.
- The context counter was right: the session peaked at 19,764 tokens (16% of the window), so compaction correctly never ran. Thinking from earlier turns is not resent, so it is not in the prompt.
- Tests polluted the real `~/.kinoko/sessions`: `app.test.ts` created sessions without `home`, one new directory per run. Fixed (`home: ROOT`); removed 152 test-only session directories, kept the 11 real ones.
- `bun run check` passes (236 tests).

## TUI: context %, generated tokens, thinking level on the input rule — DONE
- Status line: `19,764/122,880 tok 16%` (how full the window is) and `61,873 generated`, a session total of every reply's output, thinking included. Thinking is not resent, so it costs time, not context; the two numbers together show both.
- The rule above the editor carries the thinking level near its right end, bold cream: `──────── LOW · 2048 ──` (`thinkingLabel` in config.ts: effort uppercased, `DEFAULT` when unset, `OFF`, plus the budget when one is set). A plain rule when the terminal is too narrow for it.
- Tests: status percent and generated total (app.test), labelled rule (view.test), `thinkingLabel` (new config.test). `bun run check` passes (238 tests).
- Next (asked for later): changing the level from the TUI.

## Repeat note for writes — DONE
- Live session `33effaae`: the model wrote byte-identical content to `spawning.ts` four times (#122-#128) while its plan said "fix the bugs". The call guard fired at the third, but its note ("got this exact result every time") read to the model as "the write tool keeps returning the same content". For a tool that changes files (not `readOnly`) the note now says the arguments were byte-identical, the file already holds exactly that content, and fixing it needs different arguments. Read-only tools keep the old note.
- `bun run check` passes (239 tests).

## TUI: steer echo on delivery, plain run state, two-tone name — DONE
- A steer (Enter while running) or follow-up (Alt+Enter) no longer prints its blue user line when typed: it shows only in the queued area (`[steer]` / `[follow-up]`) until the loop hands it to the model. New AgentEvent `delivered` (loop `#deliver`: leave the queue, append the user message, emit), and the App echoes it then, so it lands where the model actually read it.
- Status line: `RUNNING` without the inverse background.
- Startup panel: `kinoko` in amanita red, the version in cream.
- Tests: app.test (no echo before delivery, exactly one after; no inverse in the status), order.test updated to the new order. `bun run check` passes (239 tests).

## examples/ext/web.ts: web search and fetch, no API key — DONE
- Two read-only tools. `web_search(query, max?)` scrapes the HTML result pages of Brave Search, then DuckDuckGo, then Bing, and returns the first that answers with results: numbered title, real URL (DuckDuckGo's `uddg=` and Bing's `u=a1<base64url>` redirects decoded), snippet clipped to 300 chars. `web_fetch(url, offset?)` turns a page into readable text (`<main>`/`<article>` when present; scripts, styles, nav, header, footer dropped; headings `#`, list items `-`, entities decoded), JSON and text as-is, binaries refused, 12,000 chars per page with `continue with offset=`.
- Probed live: DuckDuckGo's HTML page answers 202 (its bot check) after a few queries, and the lite page at once; Bing without cookies matches only the first word of the query (and localizes "bun" to blood urea nitrogen); Mojeek and Startpage refuse; Brave gave the most relevant results, so it goes first.
- Every request honors the run's AbortSignal, plus a 20 s cap so a silent server cannot hold a run.
- Tests (`examples/ext/web.test.ts`, no network): the three parsers on fixtures, entity decoding, HTML to text, `web_fetch` against a local `Bun.serve` (page, paging, JSON, binary, 404, non-http, abort), the engine fallback past a 202, and the tool registration. `bun run check` passes (250 tests).
- Not installed for the user yet (it would change the kinoko vs pi comparison); `cp examples/ext/web.ts ~/.kinoko/ext/` switches it on.

## TUI: the place line follows git during a run — DONE
- The cwd/branch line was re-read only when a run ended, so a `git init` (or a checkout) made early in a long run did not show until the end, which looked like it needed a restart. It is now re-read after every tool call too: two small file reads, no git process.
- Test (app.test 8e): a tool "inits a repo" mid-run; the branch shows while the run is still going. Verified the test fails without the fix. The harness gained a `place` option. `bun run check` passes (251 tests).

## TUI: a tool call shows at once, its bullet pulsing until the result — DONE
- Before, nothing showed while the model wrote a tool call (a `write` with a whole file can take minutes): the call only appeared once its args were complete and the tool was running, as a static line.
- New StreamEvent / AgentEvent `tool_pending { name }`: openai-compat emits it on the first `tool_calls` chunk that carries the name. The App shows `● name …` at once and keeps it until `tool_start` (then the running line, args known) and `tool_end` (the static result block, as before). A call cut off before it completes (no tool calls on the message) drops the line.
- While a call is pending or running the bullet fades between dim amber rgb(70,58,22) and its resting yellow rgb(255,215,95) on a cosine, 1.2 s per cycle in 12 steps (`pulseLevel` / `pulseDot` in tools.ts), so the 33 ms render timer repaints about 10 times a second and only while a tool is in progress.
- Tests: both providers announce the name first; pulse steps and colours; running line colour with and without a pulse; app.test 8f shows the line before the call exists (fails without the feature). `bun run check` passes (254 tests).

## Sessions: resume by id, per directory — DONE
- On exit (Ctrl+C on an empty editor, Ctrl+D, /quit) the TUI prints `resume this session with  kinoko --session <id>`. A session nothing was said in is deleted instead (no file, no hint), so the per-directory session list holds only real conversations.
- `--session <id>` (exact id, a unique prefix, or the pasted `<id>.jsonl`) is looked up in this directory's sessions only (`findSession` in session.ts); an unknown id, or one from another directory, exits with "no session … sessions are kept per directory". `--continue` now works in the TUI too (it was print mode only) and takes the newest one.
- Resuming in the TUI prints the conversation again (`src/tui/replay.ts`, `App.replay`): your messages, the answers and each tool call with its result, as the live view shows them; thinking and the loop's own `[kinoko]` nudges are left out, a compaction shows as a one-line note. The context counter comes back from the last reply's usage.
- Tests: session.test 7-8 (find by id/prefix/pasted name, not across directories; `empty`), replay.test. End to end with the built binary in a pseudo-terminal: resume by 8-char prefix shows the conversation and 920 tok, quitting prints the command; an empty session leaves no file; wrong or foreign ids exit 1 with the message. `bun run check` passes (257 tests).
- Next (asked for later): a small session picker menu.

## Flaky session.test #5 — FIXED
- "--continue picks the newest session" failed now and then under the full suite. Cause: Linux stamps mtimes from a coarse clock (a few ms per tick), so the two sessions' writes, microseconds apart, could share one mtime and "newest" became a tie decided by readdir order. The test's 10 ms pause sat after both writes, where it does nothing; a 25 ms pause now sits between them. 15/15 isolated runs and 5/5 full `bun run check` runs pass. (It also slipped through the previous commit: that check's exit code was hidden by a pipe.)

## Resume keeps the prompt's date — DONE
- A resumed ~53k-token session read its whole prompt once (first request: 53,315 in, 0 cached), then went back to the cache (next: 53,310 of 54,111 cached). Expected: the engine reuses only a byte-identical prefix, and here the prefix had changed (the `web.ts` extension was installed after the session started, and tool schemas render first) or the engine no longer held it.
- One avoidable cause fixed: the system prompt's date was today's at every start, so a session resumed on a later day changed its very first line and always re-read everything. The date now comes from the session's creation (`meta.created`), resolved before the prompt is built: a new session gets today, a resumed one keeps its own.
- `bun run check` passes (257 tests).

## Resume keeps read-before-change — DONE
- After resuming, the model got "you must read this file before changing it" for `hud.ts`, a file it had just written: the read-before-change tracker lives in memory, so a restarted kinoko forgot every file the session had read or written.
- `src/tools/restore.ts` (`restoreTracker`, called in main.ts on resume): from the session's messages, the last content the model saw of each file (a write's content, each later edit replayed byte for byte, a whole read with its line numbers stripped; partial reads, failed calls and unknown bases teach nothing). A file is marked read only if the disk still holds exactly that (the trailing newline aside, since a read cannot show it); anything changed since still needs a read.
- On the real resumed session: 44 files touched, 38 trusted again, `hud.ts` among them.
- Tests: restore.test (write, write then edit, read with blank lines, changed on disk, partial read, missing file, failed calls, edit on an unknown base). `bun run check` passes (259 tests).

## TUI: the pending tool line shows its path as soon as it is written — DONE
- The pulsing line only had the tool's name while the model wrote the call. Strata streams a call's JSON args piece by piece (string params character by character), so the path or command can show long before the call completes.
- `src/providers/partial-args.ts` (`ArgsWatcher`): fed the arg pieces, reports every complete `"key": "string"` field when a piece completes a new one (escapes undone, numbers ignored). It only rescans on a piece containing a quote, from where the last complete field ended. Both providers emit `tool_pending { name, args }` again on each new complete field; the loop forwards `args`; the App shows `toolSummary(name, args)` without its JSON fallback, so a call with nothing useful yet shows just its name. `toolSummary` also names `web_search`'s query and `web_fetch`'s url.
- A model that writes `content` before `path` gets its path shown only at the end: what is shown is what the model has written so far.
- Tests: partial-args.test (char by char, escaped quotes), both providers announce the path after the name, app.test 8f shows `● bash make all …` before the call exists (10/10 runs). `bun run check` passes (261 tests).

## feat/tui-slash-menu: the "/" menu — DONE (branch feat/tui-slash-menu)
- Typing "/" opens a menu between the rule under the input and the place line, in the [Capabilities] orange (`src/tui/menu.ts`: state, scrolling window of 8 rows, rows; `src/tui/menu-pages.ts`: what it offers). The root lists `thinking`, `models`, `session`, then the existing `compact`, `fork`, `help`, `quit`; typing after the slash narrows it. ↑/↓ move (wrapping), Enter opens or runs, Esc on a page goes back to the root, Esc on the root closes it and empties the input. While the menu is open it takes Esc first, so it never aborts a run. A slash command with an argument (`/model now`) closes the root and runs as typed.
- thinking: profiles off / low (2,048) / medium (4,096) / high (8,192) / extreme (no cap), the one matching the config marked. A pick applies from the next request (`Agent.setThinking`, `ProviderRequest.budget`; budget 0 = no cap is sent) and relabels the input rule. A budget is sent only when the config sets one (the engine takes it); elsewhere the effort alone.
- models: asks the provider (`Provider.models`: openai-compat `GET /models`), shows "asking the engine…" until it answers; a pick applies from the next request (`Agent.setModel`) and updates the status line.
- session: a table of the file, id, start, messages (user / assistant; the loop's nudges are not the user), tool calls and results, context and tokens.
- Tests: menu.test (state, filter, rows, scrolling, labels, session table), app.test slash menu (placement, filter, thinking and model picks reaching the next request, Esc levels, session table, Esc never aborts a run). End to end with the built binary in a pseudo-terminal: root, Thinking with `low` marked, Models listing Strata's real model. `bun run check` passes (275 tests).
- Debt: `src/tui/app.ts` is 641 lines (527 before this branch); the menu glue that needs the App's state stays in it.
- Picks last for the session; persisting them to the config is not done.

## feat/tui-slash-menu: /help tables, adding models — DONE
- `/help` prints two tables in the session table's style: keys, and the menu (built from the menu's own list, so it cannot fall behind). The old plain-text HELP is gone.
- `/models` lists the endpoint's own models, then models saved before (labelled by host; the configured model is always one of them, so there is a way back), then `+ add model`. Adding takes three steps inside the menu: endpoint (a scheme added when missing), API key (shown as dots; Enter skips it), then one of the models the endpoint lists (`listModels`: `GET /models`, with `meta.n_ctx` as the context window when the engine gives it), or the model id typed by hand when it lists none. The pick is switched to (`Agent.setProvider` with its context window, `setModel`) and saved to `~/.kinoko/models.json` (0600, it holds keys; the same endpoint and model replace the old entry). Esc at any step goes back to the root.
- Menu: a new input page kind (typing, backspace, Enter submits, secret fields as dots). A list pick that opens another page keeps the menu open. `Menu.refresh(from, to)` replaces a loading page only while it is still on screen; matching by title failed when the title changed on load.
- Tests: models-menu.test (endpoint parsing, page order and dedupe, saved file and its 0600 mode), app.test adding a model (discovered and typed-by-hand paths, key dots, Esc back to the root, the next request reaching the new endpoint and model). End to end with the built binary against the real Strata, in a scratch HOME: the endpoint lists its model with 122,880 tokens of context and the entry is saved 0600. `bun run check` passes (281 tests).

## feat/tui-slash-menu: removing saved models — DONE
- On `/models`, Del (or Backspace) on a saved model arms it (its description turns red: "Del again to remove"), a second press removes it from `~/.kinoko/models.json` (`removeModel`) and the page redraws in place; moving the selection disarms. The configured model (from config.json) is not removable here (`ModelsHost.fixed`), so there is always one to go back to. The page's last row says so when anything is removable.
- Menu: list pages may carry `remove` and a `hint`; items may be `removable`; `Menu.arm` holds the armed item until the selection moves or the page changes.
- Tests: removeModel, removable flags and the hint (models-menu.test), the two-press flow with a fixed entry ignoring Del, disarm on move, Backspace as Del, the page staying open (app.test). `bun run check` passes (283 tests).

## feat/tui-slash-menu: say when an endpoint does not answer — DONE
- Adding a model at an endpoint where nothing was running went straight to "type the model id" (that is how a wrong port and a made-up id ended up saved). The id step now tells the two cases apart: an endpoint that answered with no list ("did not list its models"), and one that did not answer at all ("Nothing answered at host: is its server running? Esc to go back, or type the model id anyway").
- Tests: both hints (app.test). `bun run check` passes (284 tests).

## feat/tui-slash-menu: each model's own context window — DONE
- Switching to a model on llama.cpp kept Strata's 122,880 as the window: only `meta.n_ctx` (Strata) was read. A window too large lets the prompt overflow before compaction triggers. `listModels` now reads it wherever the server puts it: Strata's `meta.n_ctx`, llama.cpp router mode's launch args (`--ctx-size N` / `-c N`), a single-model llama.cpp server's `/props` (`default_generation_settings.n_ctx`). Never `n_ctx_train` (the training size, not what the server allocated). Live: the user's router on 8086 reports 65,536 for each of its three models.
- Picks: a known window is applied on every pick, also within the same endpoint (it was only applied when the endpoint changed). A model picked without one (typed by hand, or served by the engine in use) asks its endpoint, applies the answer, and saves it on the entry; if the endpoint never says, the marker says the window is unknown and which one stands. `Agent.setContextWindow`.
- Tests: the three server styles and n_ctx_train ignored (openai-compat.test), a saved model learning and keeping its window (app.test). `bun run check` passes (286 tests).

## feat/update-folder-structure: tests in src/testing/ — DONE (branch feat/update-folder-structure)
- The 28 test files moved from next to the code to `src/testing/`, mirroring `src/` (`src/tui/app.ts` → `src/testing/tui/app.test.ts`), with `git mv` so each keeps its history. Their relative imports were rewritten by resolving each one from the old place and re-expressing it from the new one; nothing else in them depended on their location (the paths they use are data or `process.cwd()`-based).
- `examples/ext/web.test.ts` stays next to its example: an example is copied to `~/.kinoko/ext/` on its own, and its test travels with it.
- AGENTS.md: the test-location rule and the architecture map say so.
- `bun run check` passes (286 tests, the same count as before the move).

## Unique skills and extensions; out of the phases — DONE
- Run from `$HOME`, the project dirs (`<cwd>/.agents/skills`, `<cwd>/.kinoko/ext`) are the user dirs, so every skill and extension was listed twice. `uniqueDirs` (context.ts) dedupes the scanned dirs by real path (symlinks included), and skills are unique by name, a project skill shadowing a home one. Same-named extensions in different dirs still both load (different files, different code).
- AGENTS.md: the phased build is over; the workflow is now polish, with a rebuild of `~/.local/bin/kinoko` after runtime changes (the user saw the old duplicates because the installed binary predated the fix). Phase references dropped from `docs/interruption.md` and `docs/engines/strata.md`; the stale root `PROGRESS.md` (an early phase-1 copy of this file) removed.
- Tests: cwd == home for skills and extensions, project skill shadowing (context.test, ext.test). `bun run check` passes (288 tests). Rebuilt and installed the binary.

## Keypad Enter acts as Enter — DONE
- With the kitty protocol on, keypad keys arrive with their own codes (KP_Enter is `CSI 57414u`, Shift+KP_Enter `CSI 57414;2u`), in the private use area, and were typed as that character. `kittyKey` now maps KP_0..KP_Separator (57399-57416) to their main-block twin, so the keypad Enter submits / newlines like Enter, and other private-use functional keys (F13+, media) type nothing. `ESC O M` (application keypad Enter) is Enter too.
- Tests: term.test 6a. `bun run check` passes (289 tests). Rebuilt and installed the binary.

## feat/paste-images: images as [Image #N] — DONE (branch feat/paste-images)
- `Message.images` (`{ mime, data }`, base64), user messages only. The Agent takes them on `prompt`, `steer` and `followUp` (the queues carry them; queue events and dropped messages stay text). openai-compat sends a text part plus `image_url` data URLs. Sessions store them as part of the message, so a resume keeps them. Compaction counts ~1,600 tokens per image; the summary transcript stays text.
- TUI (`src/tui/images.ts`): Ctrl-V reads the clipboard (`wl-paste` on Wayland, `xclip` on X11; types listed first, 5 s timeout, killed on abort). A paste that is one image path (dropped file: quoted, backslashed, `file://`, `~`) attaches that file; a path to nothing stays text; an empty paste reads the clipboard. The type is sniffed from the bytes (PNG, JPEG, GIF, WebP), max 3.75 MB (5 MB of base64). Each gets `[Image #N]` in the input; numbers only grow and continue after a resumed session's images. On submit, the placeholders still in the text pick the images, so deleting one drops its image, and queued messages handed back after an abort keep theirs. A failure shows as the marker ("Image not attached: ...").
- NOT done: images in print and rpc modes; showing the image itself in the terminal.
- The user's Strata model is text-only (`input_modalities: ["text"]`); it answers an image with a clear error ("started without the vision encoder"), which kinoko shows as the run's error. Checked live with a clipboard PNG.
- Tests: images.test (registry, sniffing, paths, files, clipboard tools with a fake runner), app.test (Ctrl-V in both encodings, a failed read, a dropped file), loop, both providers' wire format, session resume, term (Ctrl-V). `bun run check` passes (301 tests). Rebuilt and installed the binary from this branch.
- Follow-up: a run that fails with an error (an engine refusing images, an HTTP 500...) prints its message on the same red band and margins as a failed tool (`errorBlock`, tools.ts), instead of a long plain marker line; the marker just says "Stopped — error". Limits keep their one-line marker. Test: app.test 8g (302 tests).

## feat/model-in-prompt: the model knows its name — DONE (branch feat/model-in-prompt)
- Asked "which model are you", the model only had "You are Kinoko" (the harness) and went looking with bash (ps, configs), then claimed to be pi or opencode. The prompt's date block now says `Model: <name> (Kinoko is the harness, this is the model)`. The Agent takes `system` as a string or one per model (`(model) => string`), so a switch from `/models` sends the new model's prompt from the next request; for one model the prompt stays byte-stable.
- `modelName` (prompt.ts): llama.cpp ids are file paths, so the directory, the file type (.gguf, .safetensors...) and a shard suffix (-00001-of-00002) go. Used in the prompt and everywhere the TUI shows a model (status line, /model, markers, the models pages; picks still use the full id).
- Live, against the Qwen3.6 on :8085: "Soy Qwen3.6-35B-A3B-Uncensored-HauhauCS-Aggressive-Q4_K_M, operando bajo el nombre de Kinoko."
- AGENTS.md: every change on its own branch; merge only when the user says so.
- Tests: prompt (model line, modelName, a switch changes one block), loop (prompt per model), app (status line shows the name). `bun run check` passes (304 tests). Rebuilt and installed the binary from this branch.

## feat/menu-improvements (branch feat/menu-improvements)
- `/session`: a `Cached` row, the share of the tokens sent this session that the engine read from its cache (`usage.cacheRead`, summed over the session's messages, resumed ones included): "75% (750 of 1,000 sent)", or "nothing sent yet". llama.cpp reports it (`prompt_tokens_details.cached_tokens`, checked live on :8085). Test: menu.test.
- Resume keeps the model: a switch from `/models` is now a `model` record in the session log (model, endpoint, context window once known; `Session.setModel`, `session.model`). On resume, `resumeModel` (config.ts) starts with the last one, with the key and provider of a known entry at that endpoint (the configured one or `~/.kinoko/models.json`), and the session's window, never another model's. A session that never switched, or whose endpoint is no longer known, starts with the configured model as before. Sessions from before this change have no record, so they still start with the default. Checked end to end in a scratch HOME: config pointing at a dead port, the resumed session ran against the Qwen on :8085.
- Status line: totals come back on resume (sent, cache hit rate, generated; they restarted at 0). "N generated" became `↑ sent ↓ generated`.
- Tests: session (model record round trip), config (resumeModel), app (a pick is recorded; resumed totals; the arrows). `bun run check` passes (307 tests).

## fix/short-continue-flag: `kinoko -c` — DONE (branch fix/short-continue-flag)
- `-c` was not a resume switch: only `--continue` (and `--c`) were, and `-c` fell through to the bare prompt, so `kinoko -c` started a new session with "-c" as its prompt. `-c` now resumes. The argument parser moved out of main.ts into `src/args.ts` (pure, so it is tested: args.test). README says `-c`. `bun run check` passes (306 tests).

## feat/menu-improvements: models grouped by provider
- `/models` (still called Models) groups the models by provider, one per endpoint, providers in name order: a header row (the provider's name, then its host), its models, then saved models it no longer lists. Every saved provider is asked what it serves when the page opens (the one in use through the agent), in parallel, the page filling in as they answer; a model only served (never saved) takes its provider's key, wire protocol and name, never another model's window.
- `+ add model` became `+ add provider`: name (1/4, required: strata, llama.cpp...), endpoint, API key, model. The name is `SavedModel.label`; `"label"` in config.json names the configured provider. Without one, a provider shows as its host.
- Menu: `MenuItem.header` rows are never selected, the arrows step over them (`Menu.move(delta, count, skip)`), the count leaves them out, Enter on one does nothing.
- The user's own setup got names: `label: "strata"` in `~/.kinoko/config.json`, `"llama.cpp"` on the :8085 entry of `~/.kinoko/models.json` (backups: `*.bak`).
- Tests: models-menu (grouping, order, picks, unnamed provider, loading title), menu (headers), app (the four add steps, removal and window learning with headers), config (label). `bun run check` passes (312 tests).

## feat/reference-files: @ file references (branch feat/reference-files)
- Typing `@` (at the start or after a space, so an email is left alone) opens a list under the input, where the slash menu goes: the directory being typed (`@` the cwd, `@src/tu` lists `src/` narrowed by "tu"; `~/` and absolute paths work), names starting with the text first, directories first (with a `/`), dotfiles only when the text starts with a dot, at most 200. Arrows move, Tab or Enter completes: a directory in place (the list follows into it), a file as `@path ` (the space closes it). Esc closes it for that word; Enter with nothing to complete sends as usual. Typing a path by hand works too.
- `src/tui/files.ts`: `atQuery`, `splitQuery`, `narrow` (pure) and `FilePicker` (async `readdir`, cached per directory, read again on each fresh `@`). The reference is sent as text; the model reads the file with its read tool (no contents inlined).
- `/help` and the README keys table list `@`.
- Tests: files.test (word detection, narrowing, the picker with a fake lister: completion, caching, Esc), app.test (list on screen, Enter completes without sending, Tab into a directory, Esc). `bun run check` passes (317 tests). Rebuilt and installed the binary from this branch.

## feat/ux-improvements-2: code panels copy cleanly with the mouse (branch feat/ux-improvements-2)
- Selecting a code panel copied its line numbers. A terminal cannot make text unselectable (harnesses that avoid it capture the mouse and run their own selection on an alternate screen, which would cost kinoko its native scrollback and the terminal's search). An Alt+C "copy the last block" key was tried and dropped (finding an older block took too many presses). Now the panels have no line numbers. Code flush at the panel's edge was tried too and looked bare; the two-column margin is back, the lesser evil: a terminal copies blank cells before the code as spaces (cursor moves and erased cells included), so several lines copied with the mouse each start with two spaces. A long line still soft-wraps, so copying it gives two lines.
- AGENTS.md: after a merge, push main.
- Tests: markdown.test (no numbers, code from the edge, wrapping). `bun run check` passes (317 tests). Rebuilt and installed the binary from this branch.

## feat/to-do-list-git-diff: the side panel, plan and changes (branch feat/to-do-list-git-diff)
- On a window two thirds of the screen wide or more, a column on the right of the live region: the model's **plan** on top (title, done/total, a progress bar in green over the rule's colour, ✓ done dimmed, ● in progress in the tool yellow and bold cream, ○ pending, word-wrapped), a rule, then the working tree's **changes** (files against HEAD plus untracked ones, `+added −removed` in soft green/red, `new` for untracked, `bin` for binaries, directories dimmed so the eye goes to the name, a total in the header). Its background (#202230) sits a step above the terminal's (Tokyo Night #1a1b26) and below a code panel's. Both columns are bottom-aligned; the panel runs the region's full height. When the rows run short each section gets about half: the plan keeps its first unfinished item in view, the changes their first files, each with a "… N more" row. Empty states: "no plan yet", "no changes", "not a git repository".
- When: the window's share of the screen comes from the terminal (`SIZE_QUERY`: XTWINOPS `14;2t` window and `15t` screen, in pixels; foot answers both, checked in `foot-ctlseqs(7)`), sent at start and on every resize, parsed as `size-report` keys. A terminal that does not answer gets the panel from 140 columns; under 100 never. Tiling the window narrower hides it at once, widening brings it back.
- The plan: a new example extension `examples/ext/todo.ts` (one `todo` tool, the WHOLE list each call, statuses pending/in_progress/done; refused lists get a reason), installed in `~/.kinoko/ext/todo.ts` on this machine. The five core tools stay five. The panel reads the newest successful `todo` call (`src/tui/todos.ts`, as strict as the tool), live from `tool_start` and from the history on resume. The todo tool block's head shows `2/4 · the step at hand` instead of JSON (`toolSummary`).
- The changes: `src/tui/changes.ts` (`git diff HEAD --numstat --no-renames`, staged+unstaged when there is no commit yet, untracked files counted by their lines, binaries and files over 1 MB not counted), async, at most one git run at a time with one queued; read when the panel first shows and after every tool and run while it is on screen.
- `src/tui/panel.ts` (layout, pure), `src/tui/side.ts` (state, fetching); the App only feeds events and asks for the region.
- Renderer fix found on the way (live): after the window got narrower, the terminal had reflowed the rows drawn wider than it, so the repaint walked up too few rows and left the old region's pieces on screen (it already happened in small with the full-width rules). `reflowedUp` counts the re-wrapped rows when the width shrank since the last paint.
- Checked live in foot against the Qwen on :8085 in a scratch repo: the model planned with `todo`, the panel followed it to 4/4, the changes matched `git diff --numstat` (+40 over 3 files); resumed with `-c` the plan came back; tiled to half the panel went without leftovers; maximized it came back. The scratch session was deleted afterwards.
- Tests: panel.test (thresholds, widths, exact rows on the background, empty states, splitting the room, short paths, side by side), changes.test (numstat, against HEAD with new files, no HEAD, no repository), todo.test (the extension, and the panel reading the same args), app.test (comes and goes with size reports, follows todo calls and refreshes changes after a tool, resume), term.test (size reports), render.test (reflow), view.test (todo head). `bun run check` passes (333 tests).
- Follow-up: the panel was a column beside the input running the region's full height, so a long plan (16 steps) made the region 35+ rows, padded the left column with blank rows and moved everything. It is now a full-width **band above the input**: the plan on the left (55%), the changes on the right, a thin divider between them, padding above and below, at most 40% of the window's rows (each column cut with "… N more", the plan keeping its first unfinished item in view). The input, the rules and the status line stay full width at the bottom, exactly as without the panel: the band only pushes the transcript up, and a window too short for both drops the band first. `liveRegion` takes `panel` rows between the streamed text and the input; `panelBand` replaced the column layout. Checked in foot with a 16-step plan and 7 files. `bun run check` passes (334 tests).
- Follow-up 2: the band was not it; the user wanted two columns, the transcript on the left and the plan/changes on the right from the screen's top row down to the input's rule, the input full width below. Done, with the terminal's own scrollback kept:
  - The renderer knows which screen row the region starts on: it asks (`requestPosition`, `CSI 6n`; the answer `CSI row;col R` is a `cursor-report` key) at start and after each resize, and keeps count as it prints and as the region scrolls the screen. Until it knows, no column.
  - The column (`RenderState.side`: start column, the region's rows above the rule, its rows for a height, a key for frame comparison, the text width beside it) is drawn with absolute positions from row 1 down beside the region's upper rows, then the cursor goes back to the editor row. Printed text is wrapped to the left column's width (App `#printCols`: formatBlock, tool bands, replays, spill all use it; `liveRegion` takes `tailCols` for the streamed rows and returns `upper`).
  - Before anything scrolls (printAbove) the column is erased (`ESC[K` from its column on each of its rows), so the scrollback keeps only the transcript. Each repaint erases and redraws it inside one synchronized update.
  - A resize while the column is drawn redraws the screen from the top (`ESC[H ESC[2J`), from the last printed lines (kept, 2000) wrapped to the new width; the window's pixel width is forgotten until the terminal answers again, so a shrink falls back to the column rule at once. Known caveat (accepted, option A): rows the terminal's own re-wrap pushed into the scrollback before kinoko heard of the resize keep pieces of the column.
- `todo` is a core tool now (`src/tools/todo.ts`, the sixth: AGENTS.md says six), not an extension; `examples/ext/todo.ts` is gone (and `~/.kinoko/ext/todo.ts` on this machine). With the column on, successful todo calls print no block in the transcript; narrow, they print their compact head (`todo 2/4 · step`).
- Checked live in foot against the Qwen on :8085: two columns, the plan from the top, the input full width, no todo blocks in the transcript. (The resize path is covered by tests; the live window was moved off screen by the user's own work before it could be checked by hand.)
- Tests: render.test (the column from row 1 once the position is known, erased before printing, the text width beside it, the redraw on resize), app.test (the column after the position answer, erased when tiled narrower, todo blocks hidden, resume), view.test (tailCols and upper), panel.test (the column layout), tools/todo.test (core). `bun run check` passes (334 tests).

## fix/thinking-replay: the model keeps its plan between tool calls (branch fix/thinking-replay)
- After a cut reply and "what happened?", the Qwen3.6 re-answered that question in 5 of its next 30 steps and kept re-listing the files it had just listed: kinoko sent no old thinking back (a rule made for the 1.75-bit Strata model, which copied it verbatim), so each step started without its own reasoning and the last user message read as new. Now `thinkingReplay` (config, `--thinking-replay`): `"turn"` (default) sends `reasoning_content` for every assistant step since the user's last message (kinoko's `[kinoko]` nudges do not count as the user), as Qwen3's own chat template and interleaved thinking do; older thinking stays out. `"none"` keeps the old rule (only a reply cut by the output limit).
- Connection errors say what happened: `no answer from 127.0.0.1:8085 after 5m02s: <cause> (a server timeout, or the server stopped?)` instead of `HTTP 0:`, and a stream that dies mid-reply says so with the time. The user's cut was llama-server's `--timeout 300`: a 33k-token prompt with a cold cache takes longer than that to process before the first byte.
- Tests: openai-compat (turn replay with a nudge in the way, a server that never answers). `bun run check` passes (336 tests).

## feat/sidebar-improvements (branch feat/sidebar-improvements)
- Plan: after a 20/20 plan the model went on (fixing the dev server) with no plan at all: the tool answered "All done." and said nothing about new work. Its description and answer now say to add new work to the same list, keeping the done items, even after everything was done.
- Compaction: a cream note with no background instead of the inverse marker. While it runs: mushrooms sprouting one by one and going one by one (`src/tui/sprout.ts`, the frame from the clock), and how far it is: "reading 12,400 / 28,100 tokens" as llama.cpp reports it (`return_progress`, sent to local servers only: OpenAI's own API rejects unknown fields; the openai-compat provider turns `prompt_progress` into `progress` events), then "writing the summary · N tokens". Done: "compacted · N messages kept as they were". `compactHistory` takes `onProgress`; the Agent emits `compacting` events (and a `compacted` with keep -1 when nothing was done, so the note goes).
- Changes: HEAD's short hash beside the title, dimmed. kinoko's own `.kinoko/` files (spilled tool output) are no longer listed as the project's changes. `gitChanges` returns `{ files, head }`.
- Queue: a blank row above the queued messages, a dim key line ("alt+x send now · alt+c cancel · alt+↑ edit the last"), the messages in cream. Alt+X (`Agent.sendNow`) cuts the reply being streamed, thinking included (its text and thinking so far are kept, half-written calls are not) and delivers the steer at once. Alt+C (`Agent.unqueue("all")`) takes the queue back into the editor. Bug fixed on the way: Alt+Up only took the message out of the view, the agent still delivered it; it now takes it out of the agent's queue (`unqueue("last")`).
- Tests: loop (sendNow, unqueue), compact (progress), openai-compat (progress events, return_progress for local servers), sprout (frames, notes), view (queue rows, cream note), changes (head, .kinoko/ filtered), app (Alt+Up really takes back, Alt+X, Alt+C, compaction note), tools/todo (new texts). `bun run check` passes (346 tests).
- Plan unfolds: Ctrl+O unfolds the plan over the side column (the changes fold to their title), opening on the task at hand; ↑↓ PgUp PgDn Home End scroll it by whole tasks ("↑ 12 earlier tasks", "↓ 4 more tasks"), Esc or Ctrl+O folds it (Esc does not abort a run while it is unfolded). Folded, the plan is cut by whole tasks too and says "… 16 more tasks · ctrl+o" (it said rows). A window too narrow for the column gets the plan printed into the transcript. Ctrl+O was a spare newline key: Shift+Enter and Ctrl+J remain. `panelRows` takes a `PlanView`, `maxScroll` bounds the scroll from the height the column was last drawn with. Tests: panel (unfolded rows, maxScroll, tasks not rows), app (Ctrl+O, arrows, Esc, narrow print), editor. `bun run check` passes (348 tests).
## feat/kinoko-evolve: lessons from the kinoko vs pi Flappy Bird run (branch feat/kinoko-evolve)
- From `harness_benchmark.md` (same model, same prompt: kinoko made 170 requests to pi's 63, stopped on a dropped connection until the user typed "continue", and wrote ~25 files before its first typecheck, then spent ~78 turns fixing errors one by one).
- **Several calls per reply.** openai-compat now sends `parallel_tool_calls: true` when there are tools (OpenAI's default; pi sends it; llama.cpp's default is off). The persona gained one line: independent calls (several files to write or read) go in one reply. The edit tool's description says several changes to one file go in one call. Measured on a 7-file task against the Qwen3.6 on :8085: without the flag the model announced "all files in parallel" and sent one call per reply in 2 of 6 runs (13 and 18 requests); with it 3 of 3 runs batched (6, 6, 8 requests). `/apply-template` renders the same prompt with or without the flag, and a bare 3-file request batches either way, so the mechanism inside llama.cpp is not pinned down: the sample is small.
- **Retries.** A transient failure (no answer, HTTP 408/409/425/429/5xx, the connection lost mid-reply) is marked `retry` on the provider's error event. The loop sends the same request again after 2s, 4s, 8s (`retries`, default 3, config/`--retries`, 0 = never), throws the partial reply away, spends no turn, and an Esc during the wait stops the run at once. A `retry` agent event: the TUI closes the partial block and shows "<error> · retry 1/3 in 2s" above the input until the next first token; print mode writes it to stderr. A non-transient error (400, a bad key) stops as before. Checked live through a proxy that cut the second request mid-stream: retried once and the task finished on its own.
- **Check early.** `examples/ext/check-early.ts` (with its test): after 4 source files written or edited with no build/typecheck/lint/test command in between, the tool result gets a note asking the model to run the check now. Installed in `~/.kinoko/ext/` on this machine. Live: the model wrote 8 files in one reply, the note fired, the next call was `tsc --noEmit`.
- Not done: comparable token accounting in the status line (benchmarks only, the user said to leave it).
- Tests: loop (retry with backoff, partial dropped, no turn spent; gives up; 0; non-transient; Esc during the wait), openai-compat (retry flags by status, `transient`, parallel_tool_calls), app (the retry note comes and goes), config/args (`retries`), examples/ext/check-early.test. `bun run check` passes (345 tests).
## fix/skill-frontmatter-multiline: skill descriptions written as YAML blocks (branch fix/skill-frontmatter-multiline)
- `frontmatter` (context.ts) read one line per key, so `description: >` followed by indented lines gave the description `>`: the omarchy, diagnose-crash and flux-send skills on this machine reached the model with no description at all. Now a key's value continues over the indented lines below it (`>`/`|` blocks with their `+`/`-` chomping, and wrapped plain text), joined with spaces because the skills index is one line per skill. Indented keys (a nested map) are not read as top-level keys.
- NOT done: full YAML (quoted multi-line strings, escapes, anchors). Assumption: one-line descriptions are enough for the index, so `|` line breaks are joined too.
- Tests: context.test (5b: `>` with a blank line, `|-`, wrapped plain text, nested key ignored). `bun run check` passes (337 tests). Rebuilt and installed the binary.

## fix/flux-view: kinoko seen from a phone through herdr + Flux (branch fix/flux-view)
- Seen on the user's tablet (Flux's terminal view of a herdr pane): the input's rules filled two and a half lines each, and the side column's text (Plan, no plan yet, Changes, not a git repository) sat in the middle of the startup panel. Cause, reproduced with `herdr pane read`: herdr keeps the pane at the desktop client's size (180 columns), and Flux's *Terminals* screen shows that text re-wrapped at the phone's width (white-space pre-wrap): a 179-character rule becomes 2-3 lines, and each row carrying the column on its right wraps the column's words onto the next line.
- First tries, reverted: kinoko laid out on at most 80, then 70 columns inside herdr. The side column went, but the rules still wrapped (the tablet's font draws `─` 1.2 times wider than a letter, measured on the screenshot), portrait (~40 columns) stayed broken, and any fixed number is a guess for some screen. herdr's API has no way to learn the viewer's width.
- Fix, from Flux's source (github.com/bjarneo/flux, docs/herdr.md): Flux for Android has **Live** for agent panes: it opens `herdr terminal session control PANE --cols C --rows R`, herdr resizes the pane to the phone's grid (again after a rotation) and back to the desktop's when the phone lets go. Only panes herdr lists as agents get it, and herdr lists a pane as an agent when the agent reports itself (`pane.report_agent`, as herdr's own pi integration does). New `examples/ext/herdr.ts` (with its test): in the TUI inside herdr (`HERDR_ENV`, `HERDR_SOCKET_PATH`, `HERDR_PANE_ID`), it reports `kinoko` idle at start, working from a run's first request, idle at its end, in order and with growing sequence numbers, over herdr's socket (node:net, 1s timeout, never throws). herdr forgets the agent when kinoko exits (checked). Installed in `~/.kinoko/ext/`. `SessionStartInfo` gained `mode` so print and rpc runs (no screen) report nothing.
- System blocks (the startup panel) now break between words with each line's indent kept (`formatBlock` "system" with a width): the terminal alone cut "a codi" / "ng task".
- Checked live in a temporary herdr tab: `herdr agent list` shows kinoko idle → working → done; a control session at 60×40 and at 40×40 (what Live does) got rules and status line drawn exactly 59 and 39 columns wide. Text printed before a resize is re-wrapped by herdr's terminal, as in any terminal. Not checked on the phone itself: open kinoko under Agents in Flux and tap Live (Android; needs `herdr_control = true`, which is set).
- NOT done: Flux's non-Live views still re-wrap the 180-column text (Flux's side). No resume command is reported to herdr (it would restart kinoko sessions after a herdr restart).
- Tests: examples/ext/herdr.test (fake herdr socket: reports and their order, print mode and no herdr report nothing, a missing socket is no error), view (system word wrap). `bun run check` passes (361 tests).

## feat/extensions-repo: extensions in their own repository, installed one by one (branch feat/extensions-repo)
- The extensions moved to **kinoko-extensions** (`~/Projects/kinoko-extensions`, github.com/LaraGuardiola/kinoko-extensions, public; kinoko is private, so that repo stands alone): one folder each (`index.ts`, `index.test.ts`, `package.json` with a `description` and, when needed, its own `dependencies`), `api.ts` (kinoko's extension types, copied: extensions import them with `import type` only, so an installed folder needs nothing outside it), `testing/bus.ts` (a stand-in for kinoko's host), its own AGENTS.md, README and `bun run check` (20 tests). Moved: check-early, herdr, permission-gate, plan-mode, web; permission-gate and plan-mode got their tests there (they lived in ext.test). `examples/ext/hello.ts` stays as the smallest example.
- Loader: an extension is a `.ts` file or a folder with an `index.ts` (`listEntries`), same byte order on every machine; `extensionName` (the folder's name, or the file's without `.ts`) in the startup panel.
- `src/extstore.ts`: the repository is a shallow git clone in `~/.kinoko/registry/` (cloned the first time, `fetch --depth 1 origin HEAD` + `reset --hard FETCH_HEAD` on every listing, cloned again when `extensionsRepo` points elsewhere). `list` (folders with an index.ts, their descriptions, installed or not), `install` (copies the folder into `~/.kinoko/ext/<name>/` without tests or node_modules, deletes an older `<name>.ts` copy, runs `bun install --production` there when it has dependencies), `remove`. Names are checked (no paths). Async (Bun.spawn), abortable, errors say the last line git or bun printed.
- TUI: `/` → **extensions** (a ListPage like models): "fetching …" until the list comes, installed ones marked, Enter installs or updates (the note: "web installed: restart kinoko to load it"), Del twice removes. Extensions still load only at startup. Config `extensionsRepo` (default the kinoko-extensions https URL).
- This machine: `~/.kinoko/ext/{check-early,herdr,web}.ts` replaced by their folders from the repository (installed with the store itself). Checked live: the list from GitHub, the folders loaded (web's two tools registered), and the page in the compiled TUI in a temporary herdr tab.
- Follow-up: the page no longer depends on the network. It opens with `local()` (the last fetched copy's extensions plus installed ones it lacks: hand-made, or never fetched, still listed and removable), then fetches in the background and redraws; a failed fetch keeps that list and the hint says why ("could not update …: … · showing what is on this computer"). Bug found by the test: a failed `git remote get-url` (no git, a broken clone) was taken for another repository and deleted the cached copy before cloning again. Now a clone for another repository goes to `registry.new` and replaces the old copy only once complete. Installing works offline from the last fetched copy. Fetching on every open stays: it is in the background, so the page is never slower for it.
- The install and remove notes (and "installing …") are cream with no background, like the compaction note; other notes keep their style.
- NOT done: loading or unloading without a restart; a per-project install from the page (`./.kinoko/ext/`, by hand still works).
- Tests: extstore.test (a real git repository as the registry, bun install recorded: listing, install without tests, the old single file replaced, dependencies in the folder and their failure, updating the clone, removal, refused names, an unreachable repository), ext.test (folders, names), app.test (the page: list, install, Del twice, fetch error, offline list), extstore.test (local, the old copy kept when another repository fails). `bun run check` passes (354 tests).

## feat/skills-repo: skills from their own repository too (branch feat/skills-repo, off feat/extensions-repo)
- **kinoko-skills** (`~/Projects/kinoko-skills`, github.com/LaraGuardiola/kinoko-skills, public): one folder per skill with its `SKILL.md`, README, AGENTS.md, and `bun run check` (`check.test.ts`: every folder has a SKILL.md named after it, with a description). Seeded with `write-kinoko-extension` (how to write, test and ship an extension in kinoko-extensions). The user's own skills (torrente, flux-send) stay where they are: the repository is public and flux-send names their devices.
- `src/extstore.ts` became `src/catalog.ts`: one `catalog({ kind })` for anything installed from a git repository, a `Kind` saying the rest (registry folder `~/.kinoko/registry/<kind>/`, install folder, entry file, description, default repository, old single-file installs). `EXTENSIONS` (index.ts, description from package.json, `name.ts` copies count) and `SKILLS` (SKILL.md, description from its frontmatter, into `~/.kinoko/skills/`). Integrations would be a third Kind.
- Skills discovery reads `~/.kinoko/skills/` too, after `./.agents/skills/` and `~/.agents/skills/` (the first of a name wins). The page only manages `~/.kinoko/skills/`: the shared `~/.agents/skills/` (Omarchy's links, the user's own) is never touched.
- TUI: `/` → **skills**, the same page as extensions (`catalogPage(title, …)`, `#openCatalog`). Config `skillsRepo`.
- This machine: the old `~/.kinoko/registry/` (the extensions clone itself) deleted, a cache: fetched again as `registry/extensions/`. `write-kinoko-extension` installed from GitHub; kinoko's skills index lists it. Checked the `/skills` page in the compiled TUI in a temporary herdr tab.
- NOT done: integrations; loading without a restart.
- Tests: catalog.test (the skills kind: SKILL.md folders, frontmatter descriptions, install folder, single files ignored; extensions as before with the new registry path), context (skills from ~/.kinoko/skills, shadowed by a shared one), app (the /skills page). `bun run check` passes (356 tests).

## feat/live-reload: extensions and skills in effect without a restart (branch feat/live-reload, off feat/skills-repo)
- Extensions: `Extensions` knows who registered what (`#ownerOf`; the owner is the extension running its factory or one of its handlers, so registrations made inside a handler, e.g. a command in `session_start`, are its own too). `start(name, factory)` runs a factory as `name` and replays the session's `session_start` to it alone (herdr needs the mode); `unload(name)` takes back its handlers, tools and commands; `loadOne(k, path)` imports the file afresh (a unique `?v=` query: Bun caches by specifier), unloads the old copy only once the new one imported, then starts it. What an extension did outside kinoko (a socket, a timer) is not undone.
- Agent: `setTools(tools)` (the next request carries them) and `note(text)`: notes go out as one `[kinoko]` user message right before the next user message (replay hides `[kinoko]` messages as before).
- TUI: catalogs return `{ ok, note }`; after a successful install or removal the App calls `apply` (main): extensions are loaded or unloaded and the agent's tools follow ("web installed: loaded; its tools change the prompt, so the next request reads it all again" when the tool list changed: tools are in every request's opening bytes, and in the system prompt's tool line); skills become a note to the model ("… the model hears of it with your next message"), the system prompt's skills index staying byte-stable so the local engine keeps its cache; the next start lists the skill there. Without `apply` (tests), the note says to restart. Hint: "in effect at once".
- Checked: plan-mode installed from GitHub, loaded live (a write blocked at once), removed and unloaded (allowed again, web's tools intact); in the compiled TUI in a temporary herdr tab, the install note "plan-mode installed: loaded" and the skill note. The test plan-mode was removed afterwards. Live removal from the TUI was not driven by hand (herdr's send-keys has no Delete key); the test covers it.
- Bug found by the test: commands registered in a `session_start` handler belonged to no one, so an unload left them behind.
- NOT done: extension slash commands from the TUI (print mode only, as before); integrations.
- Tests: ext (live load with session_start replay, reload from an updated file, someone else's handler kept, unload, a bad file keeps the old copy), loop (note before the next message, once; setTools), app (apply called, its note shown). `bun run check` passes (360 tests).

## fix/skills-page: the skills page lists every skill kinoko loads (branch fix/skills-page)
- The user saw five skills in the startup panel and one on `/skills`: the page only looked at `~/.kinoko/skills/`, and the other four live in the shared `~/.agents/skills/`. `Kind.shared` (skills: `.agents/skills`): its entries are listed too, `shared: true`, shown as "shared · …", not removable, and Enter on one says "<name> lives in ~/.agents/skills, shared with other agents: kinoko leaves it alone". A name in both lists once (the kinoko one), as in discovery.
- Bug on the way: Omarchy's skills there (diagnose-crash, omarchy) are symlinks, and the folder listing took only real directories; links to a folder with the entry file count now (extensions too).
- Not listed: a project's own `./.agents/skills/` (the catalog does not know the cwd).
- Tests: catalog (shared entries, a linked skill, install refused, nothing removed), app (shared label, Del does nothing). `bun run check` passes (362 tests). Live: the page's list matches the startup panel's five.

## feat/clear-new: /clear and /new (branch feat/clear-new)
- `/clear`: the screen and the terminal's scrollback go (`Renderer.clear`: `ESC[H ESC[2J ESC[3J`, the region painted again from the top row, the printed history forgotten so a later resize redraw does not bring it back); the conversation, the counters and the session stay.
- `/new`: a new conversation. main's `newSession` creates a new session file (current model), reads the skills again (those installed live join the system prompt), resets the read-before-write tracker, and `Agent.restart(session)` empties the history, queues and pending notes (only while idle: during a run the note says to Esc it first). The App clears the screen, prints the startup panel again (with the extensions loaded now, kept in a set `/extensions` updates), zeroes tokens and cost, drops the plan, and says "new session: the model starts with no history" in cream. The last session is deleted when nothing was said in it (as on quit); otherwise the panel ends with `the last session: kinoko --session <id>`.
- Both are in the `/` menu and `/help` (built from ROOT).
- Checked live in a temporary herdr tab against the Qwen on :8085: an answer, `/clear` (screen empty, 2,487 tokens of context kept), `/new` (panel again, the last session's command, 0 tokens), then asked about the earlier reply: "nothing". The test sessions were deleted afterwards.
- Tests: render (clear), loop (restart: history, notes, refused while running), app (/clear keeps the messages and writes `ESC[3J`; /new resets, prints the panel, refuses during a run). `bun run check` passes (366 tests).

## feat/diagrams: diff blocks, directory trees, fences drawn by extensions (branch feat/diagrams)
- Diff blocks (`src/tui/diff.ts`): ```` ```diff ````/`patch`, or an unlabelled fence that starts like one (`diff --git`, `--- `+`+++ `, `@@ `). Added and removed lines on a green or red row (the tint survives a wrap), the part of a changed line that differs marked brighter (a run of n removed lines then n added ones: the k-th of each paired, common prefix and suffix left out; no marks when they share under 30%), the code coloured in the language of the `+++` file, file headers bold cream (no longer painted as removed lines), `@@ … @@` blue with the context dim, git's other headers dim.
- Directory trees (`src/tui/tree.ts`): a fence with no language or text/tree/sh/bash/console whose lines are tree lines (guides then `├──` `└──`, or ASCII `|--` `` `-- `` `+--` `\--`) is a **Tree** panel: guides dim, ASCII drawn as box lines, folders (a trailing slash, or rows under them) bold blue, comments (`# …`, `// …`, `← …`, two spaces) dim italic with their original alignment, a long row wrapped under its name with the guides going on. The same rows outside a fence (a root line ending in `/` or a tree line, then tree lines) are no longer read as markdown (`__init__.py` stayed bold-less).
- Fences drawn by extensions: `registerRenderer(lang, render)` in the extension API (`FenceRenderer = (source, width) => string[] | undefined`), owned and unloaded like tools and commands. markdown.ts asks main's lookup (`setFenceRenderers`) for a closed fence only (while it streams it shows the source), keeps the last 16 drawings per renderer (frames redraw while the reply streams), and falls back to the code panel when the renderer has none, throws, or draws wider than the panel. The drawing goes in the same panel with the language's label (`drawnBlock`).
- kinoko-extensions: `mermaid` (flowchart/graph, stateDiagram, sequenceDiagram, pie; branch feat/mermaid there), drawn in characters (no images: herdr and Flux read the pane's text).
- Checked live: the compiled TUI in a foot window against the Qwen on :8085, asked for a flowchart and a sequence diagram of kinoko's loop: both drawn (screenshots), the decision rhombi, Sí/No labels, nested alt/loop frames.
- NOT done: classDiagram, erDiagram, gantt and the other mermaid kinds (they stay as source); math; callouts and the rest of the list the user passed on.
- Tests: diff (detection, tints, header colours, word marks, language from the header, a wrapped tinted row), tree (lines, ASCII, folders, wrap, fence and bare), markdown (a renderer for a closed fence only and remembered; gives up / throws / too wide → source), ext (renderer registered, case-insensitive, unloaded). `bun run check` passes (378 tests).

## feat/vision: tools that answer with images (branch feat/vision)
- `Tool.run` may return `ToolResult { text, images? }` (types.ts) instead of a string; core tools still return strings. The loop puts the images on the tool message (`Message.images` is now for user and tool messages); the `tool_result` event and the TUI see the text. openai-compat: the wire has no images in tool results, so after a run of tool results one user message follows, "[the image(s) from the tool result above]" plus their `image_url` parts (checked against llama.cpp: the Qwen on :8085 described them). Sessions store the images like pasted ones (base64): a screenshot is ~0.5 MB in the JSONL.
- kinoko-extensions: `vision` (branch feat/vision there): `view` (a file or URL; any format ffmpeg decodes, scaled to 1280 px by default, PNG for sharp sources, JPEG for photos; a video as N frames, default 6, spread over it or over from..to; without ffmpeg a small PNG/JPEG/GIF/WebP goes as it is) and `screenshot` (screen or focused window: grim on Wayland with Hyprland's focused monitor/window, import on X11, screencapture on macOS).
- Checked live with the compiled binary: Qwen looked at a screenshot of the mermaid flowchart, three frames of a test video (saw the counter and the moving diagonal) and the screen. The test sessions were deleted afterwards (they held the screenshot).
- NOT done: showing the images in the TUI itself (kitty/sixel would not reach herdr/Flux); the core `read` still refuses binary files rather than pointing at `view`.
- Tests: loop (a tool's images ride on its message), openai-compat (results, then one user message with their images); core tool tests read results as text. `bun run check` passes (381 tests).

## Integrations, phase 1: cliamp, github, notify (kinoko-extensions, branch feat/integrations-1; kinoko: docs only)
- The plan agreed with the user: (1) tools with no auth trouble (this), (2) `kinoko serve` + Telegram (approvals by buttons, photos, voice), (3) scheduled tasks reporting to Telegram, (4) Gmail read-only first, (5) Discord. Integrations are extensions; phase 2 adds secrets (`~/.kinoko/secrets`, `k.secret()`) and the daemon to the core.
- `cliamp`: tool `music` over cliamp's v2 IPC (`cliamp remote call --wait`): status, play/queue (a song from ~/Music by name, a path, a URL, a playlist index), pause/toggle/next/prev/stop, volume (a level in dB, or up/down/+N), seek, list, find, radio (station search, plays the first), shuffle/repeat/eq, history. Starts `cliamp --daemon` (setsid, detached) for play/queue/radio when none runs; status does not. Found on the way: `url.load` with play false still starts playback, so songs go in with `queue` and are played by index.
- `github`: tools `github` (read-only: prs, pr with checks/reviews/files or its diff, issues, issue with comments, ci: the branch's runs, or one run with its jobs and, when failed, `--log-failed` cut to the error: setup groups dropped, 25 lines before each failure line, the runner's cleanup after "Process completed with exit code" dropped, 160 lines per job) and `github_write` (comment, create_issue, create_pr). Through `gh`, its login and repository detection; `repo` for another one.
- `notify`: a run of 30 s or more that ends (done, limit, error; not aborted, not rpc) is announced on the desktop (notify-send / osascript) and, with `KINOKO_NTFY`, through ntfy; quiet when the focused Hyprland window is kinoko's own terminal (its pid among kinoko's ancestors). `KINOKO_NOTIFY_AFTER`, `KINOKO_NOTIFY_DESKTOP=0`. Tool `notify` for the model.
- Checked live: Qwen found cli/cli's last failed run and explained it (govulncheck, golang.org/x/net 0.58 → 0.60); cliamp driven through its daemon at -30 dB (queue without sound, play then pause at once, shuffle and EQ put back, the daemon stopped afterwards); a real desktop notification. The test session was deleted.
- NOT done: phases 2-5.

## feat/serve: `kinoko serve`, the hub for the phone app (branch feat/serve)
- The plan with the user: a native Android app (Kotlin + Compose, repository kinoko-android) that draws agents' events natively (no terminal mirror), reaching the computer through Tailscale. This branch is the computer's half; the protocol is `docs/protocol.md`.
- `kinoko serve` (src/serve/, routed from main.ts before anything else): Bun.serve on 127.0.0.1:7878. Agents are `kinoko --mode rpc` children in their project's directory (own cwd, context, extensions, session; the compiled binary runs itself, dev runs bun + main.ts). The hub relays commands, keeps each agent's info (state, model, session, title, activity, exit reason) and the events of the run in progress, so an app attaching mid-run (or after a reconnect) gets the history plus the live part. Projects and their recent sessions are read from ~/.kinoko/sessions for the app's picker.
- Protocol: `GET /v1/health`, `POST /v1/pair`, `GET /v1/agents`, one WebSocket `/v1/ws` per device: hello, agents (pushed on changes), projects, start (cwd, session id or "continue", model), attach (history + live), detach, prompt/steer/follow_up (with images), abort, stop; events relayed to attached devices. History images go without their bytes.
- Devices: one-use pairing codes (24 random bytes, 10 minutes) traded for a device token; ~/.kinoko/serve.json keeps sha256 hashes only, mode 600, atomic writes, read on every check so `kinoko serve pair`/`revoke` in another process act at once. Ten wrong codes a minute → 429.
- Pairing QR: a QR encoder of our own (src/serve/qr.ts, byte mode, level M, versions 1-40, mask by penalty), drawn black on white in half blocks. Verified with zbarimg on versions 1, 6 and 15. Link: `kinoko://pair?u=<url>&c=<code>`.
- Tailscale: `tailscale status --json` for the machine's name and the phones in the tailnet; `tailscale serve --bg --https=8443` (or `funnel`) to 127.0.0.1:7878, taken down on Ctrl+C/SIGTERM; refusals come back with the fix (operator, HTTPS certificates, Funnel attribute). 8443 by default: this machine already serves 127.0.0.1:8790 on 443 (herdr/Flux), left alone.
- rpc: `get_messages`, images on prompt/steer/follow_up, `session` and `cwd` in get_state.
- Checked live: a client script paired (wrong and reused codes refused, no token 401), listed projects, started an agent in a folder, prompted the Qwen on :8085 ("hola" in ~3 s, events streamed), attached again (history), stopped it; then shared on the tailnet (https://omarchy.tail62bd39.ts.net:8443/v1/health answered through Tailscale with a real certificate) and through Funnel; both shares gone after stopping, the 443 one intact. The test device was revoked.
- NOT done: the Android app; TUI sessions showing up in the app (only agents the hub starts); approvals from the phone; push notifications; a systemd unit.
- Tests: serve/qr (versions, finder and timing patterns, terminal drawing), serve/devices (once, expiry, hashes and mode 600, revoke seen by another process), serve/tailscale (status, errors, serve/funnel/off commands, hints), serve/server (pair, auth, start/prompt/stream/attach/stop with a fake rpc child, resume and model flags), rpc (get_messages, images, session). `bun run check` passes (395 tests).

## feat/link: kinoko TUIs show up in the phone app (branch feat/link)
- A TUI links itself to `kinoko serve` while it runs (src/serve/link.ts): it looks for the hub's Unix socket `~/.kinoko/serve.sock` every 3 s (a stat, unref'd timer), connects, says hello (`origin: "terminal"`, cwd, pid, model, session, running) and then speaks the rpc mode over the socket with the same `Rpc` class. A hub that starts later or restarts is found again. `KINOKO_LINK=0` opts out.
- Rpc: `running` also counts a run the TUI started (so a phone prompt mid-run is refused and the app steers instead), model and session may be functions (they change with /model and /new), `dispose()` stops relaying when the link closes.
- TUI: a `run_start` it did not start (a prompt from the phone) is echoed as the user's message with a 📱 and counts as its own run (Enter steers).
- Hub: listens on the socket (mode 600; its folder created first; a stale one removed; a socket that cannot be opened leaves the phone side working and logs why). Each connection's hello makes an agent with `origin: "terminal"`, titled by the first thing said in it (get_messages). It leaves the list when the terminal closes; `stop` from the phone is refused ("it stops there"); a hub going down lets its terminals go (they keep working).
- kinoko-android (branch feat/terminal-agents): a terminal badge and "terminal" on such agents, no Stop for them; the card's time stays at the right edge.
- Checked live: a sandbox hub (its own HOME, port 7979) and a real TUI in a foot window: "a terminal linked: scratchpad" within seconds; the emulator app listed it with the badge, opened it and prompted it ("Hola desde el movil…"); the answer came back and the TUI's own session file holds both messages. The sandbox, the test session, the TUI and the emulator were cleaned up. The user's running hub was not touched (it predates this branch: restart it to get the socket).
- Bugs found on the way: the socket's folder may not exist yet (a fresh HOME): EINVAL from listen, which also crashed the hub; now created first, and a failure is logged instead.
- NOT done: approvals from the phone; push notifications; a systemd unit.
- Tests: serve/link (a linked terminal listed with its title, history, a prompt from the phone runs in it, stop refused, gone when it closes; a hub that starts after the TUI is found), tui/app (a phone prompt shown with 📱, the run counted as the terminal's). `bun run check` passes.

## feat/toggle-commands: switch extensions/skills on and off, the mouse in the menu, slash commands from the phone (branch feat/toggle-commands, on top of feat/link)
- /extensions and /skills: Enter on an installed entry switches it off (○, `~/.kinoko/disabled.json`, unloaded or told to the model at once) or on again; Enter on one not installed installs it; U updates; Del twice removes; the page stays open. Loading and skills discovery skip disabled ones.
- The menu takes the mouse while it is open (SGR mouse on, off when it closes, so selecting text works otherwise): a click picks, the wheel moves. Checked in tmux with real mouse sequences.
- Phone prompts are no longer marked with 📱 in the TUI.
- Slash commands for the phone (src/commands.ts): new, compact, thinking, extensions, skills, session, through rpc `get_commands`/`command`, relayed by the hub (`commands`/`command_result`); a linked TUI runs them through itself (its marker says what the phone changed). kinoko-android (feat/commands): typing "/" shows the commands above the input; list commands open a panel (tap: on/off/install or pick a profile; hold: update/remove).
- Checked live (sandbox HOME, emulator, TUI in tmux): /extensions from the app switched check-early off and on in the TUI; /thinking high on a hub agent.
- Incident: a bare `adb uninstall` meant for the emulator hit the user's phone while it was the only device; reinstalled and re-paired over USB. adb always takes -s now.
- NOT done: highlighted code and mermaid in the app (next phase), models from the phone.
- Follow-up on the same branch: hovering a menu item selects it (mouse motion, mode 1003, while the menu is open), the selected row's description in full colour; the phone gets models (saved + served, the one in use marked; a TUI switches through its own model logic), clear (the TUI's screen; the app wipes its view), fork (a TUI's) and help, so its slash list matches the TUI's (quit stays out: a hub agent has Stop, a terminal is not the phone's to close). Checked in tmux (hover) and on the emulator (10 commands scrolling, /models).

## feat/phone-notify: what the phone's notifications say (branch feat/phone-notify)
- AgentInfo carries `ended` (how the last run ended: done, aborted, error, limit; cleared when a run starts) and `last` (the start of the last reply, one line, code and markup out, 160 chars), so the agents list the hub pushes to every device is enough for a notification.
- kinoko-android (feat/notifications): the connection lives in the process (HubCore, owned by KinokoApp) instead of a screen's view model; a foreground service (type remoteMessaging, a quiet "Listening to your agents on <host>" notification with Disconnect) keeps the process listening in the background; when an agent goes from running to anything else while the app is not on screen, a notification "<project> · done/stopped/failed" with the reply's start; tapping it opens that chat. POST_NOTIFICATIONS asked once paired. No Google services.
- Checked on the emulator: a prompt sent, Home pressed, the run ended: "scratchpad · done" with the reply's start; tapping it opened the chat.
- NOT done: notification actions (reply from the notification), per-agent mute.

## feat/phone-render: blocks for the phone drawn by kinoko itself (branch feat/phone-render)
- `kinoko serve` loads the user's extensions (for their renderers only) and answers `render` {text, width} with `rendered` {lines}: renderMarkdown's ANSI rows, so code (highlighted), diffs, trees, mermaid and tables look on the phone exactly as in the TUI, at the phone's column count. Any future renderer reaches the phone with no app change.
- kinoko-android (feat/rich-blocks): closed fences, tables and bare trees are asked of the hub (cached by width and source; plain code while a fence streams or when the hub cannot); ANSI → styled text (24-bit, 256, bold, dim, italic, underline, strike, inverse); the block's dominant background drawn once behind it (per-row backgrounds covered the reach of │ into the next row: seams); Noto Sans Mono bundled as a subset (Android's monospace has no box drawing), rows 1.18 em so strokes overlap; task lists ☐/☑; tool cards on the TUI's green/red bands; /help in two columns and /session read-only in the panel.
- Checked on the emulator against a real reply (TS block, diff, tree, mermaid flowchart, table; tasks, a bare tree, a bash call), measured pixel rows to set the line height.
- NOT done: the TUI's collapsed/expandable tool output (the app's card expands on tap instead), clickable file paths.

## fix/blocks-vue: Vue and markup coloured; boxes drawn in text are not trees (branch fix/blocks-vue)
- highlight.ts: a `markup` spec for html, htm, xml, svg, vue, svelte, astro: tag names as keywords, attribute names (`@click`, `:prop`, `v-if`, `#slot`) as properties, `<!-- -->` comments, quotes and backticks, the script's JavaScript keywords; a string before ` :attr` is a value, not a JSON key. Language labels Vue, Svelte, Astro, SVG.
- tree.ts: a tree line needs a name after its connector, and does not end on a box border: a box drawn in text (├────┤ rows, │ … │) was taken for a tree (the user saw it on the phone: a "Tree" label, its content in comment italics, the right border slanted).
- Tests: markdown (markup colours, a text box not a tree), tree (box rows are not tree lines). `bun run check` passes (411 tests).

## feat/copy-snippets: a copy mark by each code block's language, /copy (branch feat/copy-snippets)
- code.ts: the label reads "TypeScript ⧉" (the mark alone when there is no language), in the two free columns after the name, not italic. The phone app (kinoko-android feat/copy-snippets) turns the mark into a button.
- A click on ⧉ copies the block (the user chose it over keeping the mouse the terminal's): kinoko now always takes clicks (mode 1000; 1003 too while the menu is open), and Shift gives the terminal its mouse back (foot's selection-override-modifiers: selecting; the wheel through the history with Shift). Which block: code.ts keeps each drawn block's code with the text of its first rows, the renderer keeps the rows it printed (`rowAt`), and the rows under the clicked mark are matched; nothing hidden is written, so widths and the phone's rows are unchanged. Also `/copy` (menu-pages.ts `copyPage`, snippets.ts) lists the replies' code blocks, newest first (language, first line, line count). Enter or a click copies one (clipboard.ts): OSC 52 to the terminal, plus wl-copy (Wayland) or xclip (X11) when present. The note "copied: N lines" only informs: cream, no background.
- Not done: Shift + wheel in foot not checked by hand (no pointer tool here); the click itself was checked in tmux with a typed SGR click. A terminal that reflowed its scrollback (resize without the side column) can leave the kept rows stale: a click then copies nothing. /copy is not among the phone's slash commands (the phone has its button). OSC 52 inside tmux needs the user's tmux to allow it; wl-copy covers this machine.
- Tests: snippets (extraction, order, an open block, the page), clipboard (OSC 52, the tool per display server), markdown (the label, copyFor), render (rowAt), app (a click on each mark copies its block, nowhere else). `bun run check` passes (419 tests). Checked live: the TUI in tmux, /copy put the TS block on the Wayland clipboard; on the emulator, the button copied the code and showed the tick.

## docs/integrations: the plan for Telegram and approvals (branch docs/integrations)
- `docs/integrations.md`: a handover for the next context. What the user wants (Telegram, approvals that wait for the user, setup from the menu step by step), what exists (hub, AgentInfo.ended/last, commands.ts, menu pages, the synchronous tool_call hook, permission-gate denying), the decisions (the bot in the hub, long polling, approvals in core first, one paired chat, HTML messages), the setup pages, the bridge, security, testing with a fake Bot API, and the order of work in four branches.
- Nothing built. Assumption: Telegram before Discord/Gmail/GitHub, as the user said.

## feat/approvals: a gated call waits for the user instead of being denied (branch feat/approvals)
- Step 1 of `docs/integrations.md`. A `tool_call` handler may return `{ask: true, reason}` (a block from any handler still wins). The loop (`src/approvals.ts`, called from `#runTool`) emits `approval_request {id, call, reason}`, waits for `agent.approve(id, allow, {by, remember})`, then emits `approval_end {id, allow, by}`. The first answer wins; a late one gets false.
- The wait honors the run's signal: an abort denies at once (result "Aborted by user"); `approvalTimeoutMs` (config, default 10 min) denies; print mode has nobody to ask and denies at once. A deny is the tool result `ERROR: denied by the user: it did not run` (the first wording, "denied by the user", was read by the Qwen as the command's own output).
- "Allow for this session": the tool and its command (whitespace collapsed; other tools by their args) kept in memory, forgotten on /new, never on disk.
- rpc: `approve {request, allow, remember?, by?}` (`request` is the approval's id: `id` stays the reply's echo); events pass through as they are.
- TUI (`src/tui/approval.ts`): in the marker's place, 🔐 and the reason (dim), the command in cream, `y allow · n deny · a allow for this session · esc deny`. Its keys come first while it shows; Esc denies the call, not the run; Ctrl-C still aborts. Answered elsewhere: a quiet note "allowed from the phone / Telegram", or "nobody answered: denied".
- kinoko-extensions (branch feat/approvals): permission-gate asks instead of denying; the hardline still blocks and is never askable; `KINOKO_YOLO=1` still allows. `api.ts` and the test bus mirror `ToolCallAsk`. It needs a kinoko with approvals (an older one ignores an ask, i.e. allows): the user does not have permission-gate installed, so nothing changes on this machine until they install it.
- Checked live: a sandbox HOME with the new permission-gate, the TUI in tmux, the Qwen on :8085: `sudo -n true` showed the prompt, n denied it; `sudo -n echo hi` twice, a ran both with one question.
- NOT done (next steps of the plan): the hub relay and `docs/protocol.md` (feat/approvals-hub), the Android card, Telegram.
- Tests: approvals (allow, deny, abort within 100 ms, timeout and 0, this session and /new forgets, one result per call, block over ask), rpc (approve, a second answer refused, bad input), tui/app (the prompt's rows, y, n, a, Esc keeps the run, answered elsewhere). `bun run check` passes (430 tests).

## feat/approvals-hub: approvals reach the phone through `kinoko serve` (branch feat/approvals-hub)
- Step 2 of `docs/integrations.md` (the hub's half; the Android card is its own branch in kinoko-android). `approval_request`/`approval_end` are relayed to attached devices like any event, and `AgentInfo.approval {id, call, reason}` carries the call waiting, so the `agents` list every device gets (attached or not) is enough to notify from, as with `ended`. Cleared on `approval_end` and on `run_end`.
- WebSocket `approve {agent, request, allow, remember?}` → the agent's rpc `approve` with `by: "app"`; a late answer (the terminal answered first) is refused with the agent's reason. `docs/protocol.md`: the message, the field, the two events, an Approvals section. Still protocol 1 (new messages only).
- Bug found on the way: `Devices` (serve.json) ran its read-change-writes concurrently: two devices connecting at once shared the temp file (ENOENT, the connection failed with a 500) and a later write could drop an earlier change (a device just paired). They now run one after another within the process.
- Checked live: a sandbox hub on 7979 (own HOME, the new permission-gate), a real TUI linked to it, the Qwen on :8085, a script as the phone: it saw the pending `sudo -n true` in the agents list, approved it; the TUI ran it and showed "allowed from the phone". Sandbox removed; the user's hub was not touched (it runs the old binary: restart it to get this).
- NOT done: the Android card and notification (kinoko-android, next branch), Telegram.
- Tests: serve/server (two devices, the pending call in the list for the one not attached, events for the attached one, approve with bad input, allowed once, the second refused, cleared after), serve/devices (two pairings and two checks at once all land). `bun run check` passes (432 tests).

## kinoko-android feat/approvals: answering approvals from the phone (logged here; branch docs/approvals-android)
- The rest of step 2 of `docs/integrations.md`. kinoko-android (branch feat/approvals): `AgentInfo.approval` parsed (`Approval`, its command as the user reads it: `$ <command>` for bash, name and args otherwise); `asking`/`answered` (pure, tested) find the requests that are new or gone between two agent lists.
- The chat: a card above the input while the open agent waits (🔐 wants to run, the reason, the command in mono on night, Allow · Deny · For this session) → `approve`. It comes from the agents list, so a chat opened mid-wait shows it too, and it goes when anyone answers.
- In the background: a notification "<project> · wants to run" with the command; tapping it opens the chat. Cancelled when the request is answered anywhere (even with the app on screen).
- Checked on the emulator against a sandbox hub on 7979 and a linked TUI with the new permission-gate: the card showed `sudo -n true`, Deny from the phone → the TUI said "denied from the phone"; a deny in the TUI took the card away; with the app in the background the notification came and went when the TUI allowed it. Emulator, sandbox and TUI cleaned up.
- NOT done: answering from the notification itself (Allow/Deny actions, would need a receiver); the APK is not on the user's phone (flux-cli when they want it).

## kinoko-android feat/approval-actions: answering from the notification (logged here; branch docs/approval-actions)
- The approval notification has Allow · Deny · This session actions (`ApprovalReceiver`, not exported): the answer goes through the connection HubService keeps open, and the notification goes. When the connection is down the send fails and the notification stays, so the chat's card can still answer it.
- Checked on the emulator (sandbox hub on 7979, a linked TUI, the new permission-gate): Deny on the notification → the TUI said "denied from the phone", the hub logged it, the notification went; tapping the body opened the chat on its card.
- NOT done: "This session" was not tapped on the notification itself (my tap opened the chat instead; the card's For this session went through), it is the same receiver path with `remember`.
- Telegram, decided with the user: no 30 s threshold (every run that ends is told, except the ones the user aborted).

## feat/integrations-menu: /integrations and Telegram's setup (branch feat/integrations-menu)
- Step 3 of `docs/integrations.md`. `src/integrations.ts`: `~/.kinoko/integrations.json` (mode 600, written beside and renamed), `{telegram: {token, bot, chat, name, notify, prompts, approvals, on}}`; a broken file or one without a token counts as not set up, missing switches as on.
- `src/serve/telegram.ts`: the Bot API client (fetch + AbortSignal, `apiBase` injectable): getMe, getUpdates (long poll), sendMessage (HTML, buttons, replies), editMessageText, answerCallbackQuery, setMyCommands. `TelegramError` carries the status (401 bad token, 0 no answer) and never the token. `escapeHtml`, `capMessage` (4096 with "… (full reply in kinoko)"), `pairingCodeIn`, `waitForPairing` (ignores what was sent before the code was shown, other codes, groups; confirms the update it took).
- `src/tui/integrations-menu.ts`: the root `Integrations` page (● on, ○ set up but off); setup 1/3 create the bot (the privacy note), 2/3 the token (secret, getMe in ≤10 s; a wrong one stays and says why), 3/3 pair (a 6-digit code, ten minutes, `/start <code>` or the t.me link; Esc stops the poll; "🍄 paired with <machine>" sent to the chat); then the options (on, notify, prompts, approvals toggled with Enter and the page stays; send a test message; Disconnect with Del twice) with a line saying whether `kinoko serve` runs (a connect to its socket, no hello). A token saved but never paired goes straight to pairing.
- Menu: an info page may have `next` (Enter goes on), its own `hint`, and `leave` (runs when the page is left: Esc, another page, the menu closed).
- Decided with the user: no notify threshold (every run that ends, except aborted ones). Assumed (not answered yet): Telegram may start new agents (/new), for step 4.
- Checked live: the TUI in tmux, /integrations → the pages; a fake token was refused by the real Telegram ("not valid"). The real bot and pairing are the user's to do (never a token in chat or a commit).
- NOT done: the bridge in the hub (step 4: notifications, prompts, commands, approvals); `kinoko serve` does not read integrations.json yet, so the switches act on nothing until then.
- Tests: serve/telegram (a fake Bot API on Bun.serve: getMe, a bad token and no answer without the token in the message, HTML/buttons/replies, pairing filters, abort at once, helpers), integrations (mode 600, defaults, broken file), tui/app (the whole setup with the fake API: wrong then right token, pairing by the code on screen, a toggle, Disconnect; Esc stops the polling). `bun run check` passes (442 tests).

## feat/telegram-bridge: the bot in the hub (branch feat/telegram-bridge)
- Step 4 of `docs/integrations.md`. `src/serve/bridge.ts`: `kinoko serve` long-polls the paired bot (one consumer per bot: in the hub, not an extension) and rereads `integrations.json` when its mtime changes (off, unpaired or missing: it only looks again every 5 s, never polls). The hub's `watch()` gives it every agent's events, attached or not.
- Runs that end: "🍄 <project> · done in 2m 10s" (failed / stopped at a limit with the detail) and the reply as Telegram HTML (`src/serve/bridge-text.ts`: fences in <pre>, `code`, **bold**, the rest escaped, cut at 4096). No threshold (the user's call); aborted runs stay quiet; with notify off, runs started from the chat are still answered.
- Text: a reply to one of the bot's messages goes to that agent; otherwise the selected one (the last told or picked); none: "Which agent?" with buttons, and the text goes once one is picked. A working agent gets it as a steer ("↪ … as a steer"), an idle one as a prompt ("▶ … is on it"). Messages older than 5 minutes (sent while the hub was down) are not obeyed; another chat is ignored (logged once); prompts off says so.
- Commands (set with setMyCommands): /agents (buttons), /new [project] (by name, or buttons of the projects; Telegram may start agents: assumed, the user did not say), /status, /stop, /compact and /models (through the agent's slash commands; models as buttons), /help.
- Approvals (approvals on): "🔐 <project> wants to run:" the command in <pre>, the reason, ✅ Allow · ❌ Deny · ✅ This session → `approve` with `by: "telegram"`; the message is edited to the outcome by whoever answered ("❌ denied from the terminal", "✅ allowed here", "⌛ nobody answered").
- Bug found by the tests: two settings reads at once (the poll and an event) — the second saw the new mtime and returned the old (empty) settings; they now share the read in flight.
- Checked live with the user's paired bot from a sandbox hub on 7979 (a copy of integrations.json, deleted after; the user's hub runs the old binary, so only one consumer): the bridge started ("telegram: @AmuscariaBot with Sergio"), a TUI run's end and an approval (denied in the TUI) were sent with no error. What arrived in Telegram is the user's to look at.
- NOT done: images from Telegram, a "working…" message while a run goes, Discord/GitHub/Gmail. The user's `kinoko serve` must be restarted to get the bridge.
- Tests: serve/bridge (a fake Bot API and a fake hub: an ending told as HTML, aborted quiet, a reply prompts its agent; notify off; which agent? then the pick, steer while running; another chat, prompts off; every command and the buttons; approvals with buttons, a tap, the edits for here and the terminal; off: no polling). `bun run check` passes (449 tests).

## feat/telegram-files: files through Telegram, both ways (branch feat/telegram-files)
- Asked by the user after trying the bridge. In: a document, photo, video, audio or voice sent to the bot is downloaded (getFile + the file URL, at most 20 MB, a bot's limit; bigger says so) into `~/.kinoko/telegram/<time>-<its name>` (the name cut to its basename and safe characters) and the agent gets a prompt: the caption, then `[sent from Telegram: <path> (<size>)]`; a photo (its largest size) also goes as an image on the prompt. Same routing as text (a reply → that agent, else the selected one, else "which agent?"). `src/serve/bridge-files.ts`; the client got `getFile`/`download`.
- Out: kinoko-extensions `telegram` (branch feat/telegram): a `telegram_send {path, caption?}` tool, sendDocument (the file as it is) to the paired chat from integrations.json, up to 50 MB; a folder must be zipped; not paired says to use /integrations; the token never in a result. An extension because extra tools are; it calls the Bot API itself, so it works from a terminal without the hub.
- Checked live: a sandbox TUI with the extension and a copy of the user's settings (deleted after), the Qwen asked in Spanish to send `kinoko-test.txt` with a caption: it called telegram_send, "sent kinoko-test.txt (82 B) to Telegram". Incoming files were not tried live (the user sends them; the hub must be restarted to get this).
- NOT done: sending a folder (the model zips it with bash first), photos sent recompressed as photos (always as documents), files bigger than Telegram's limits.
- Tests: serve/bridge (a document saved with its own name and no way out of the folder, the prompt with caption and path; a photo with its image; too big), kinoko-extensions telegram (not paired, missing file, folder, sent with name and caption to the fake API, a refusal without the token). `bun run check` passes in both (450 / 79 tests).

## feat/integrations-files-ext: /integrations offers the telegram extension (branch feat/integrations-files-ext)
- Found while the user tested files: the model was asked to send a song on Telegram with no `telegram_send` tool (the extension was never installed: the local copy of the catalog predated it, and why that one listing did not update could not be reproduced: it updates fine now). Without the tool the Qwen searched the disk, found an old `telegram-send` setup, read its token and wrote Python against it.
- Telegram's options page now has `files`: ● when the telegram extension is loaded, ○ switched off (Enter switches it on), none when not installed (Enter fetches the catalog first, then installs and loads it at once, as /extensions does). The integration no longer depends on remembering a separate extension.
- Checked live: a fresh sandbox HOME with a copy of the user's settings (deleted after): /integrations → Telegram → files → Enter cloned the catalog, installed and loaded telegram, the item turned ●.
- Tests: tui/app (missing → Enter installs → on, the note). `bun run check` passes (451 tests).

## feat/live-capabilities: the [Capabilities] lines follow what is switched on (branch feat/live-capabilities)
- Asked by the user: installing, removing or switching an extension or a skill (from /extensions, /skills, /integrations' files, or the phone through a linked TUI) left the startup panel's `Extensions:`/`Skills:` lines as they were until a restart.
- Every applied change now asks main for the panel as it is (`capabilities`: the loaded extensions, the skills read again) and its [Capabilities] lines replace the printed ones. The renderer keeps the block printed with a key (`printAbove(text, key)`) and `rewrite(key, text)` writes its rows in place while its first row is on screen (cursor saved and restored, the history a redraw prints and what a click lands on follow; a block that would need more rows is cut per line). The block's place survives the redraw the side column causes (the first live check failed exactly there: the redraw forgot it). Scrolled away (or position unknown): a fresh [Capabilities] block is printed once, when the menu closes.
- Bug found on the way (it was there before): toggling an entry on /extensions moved the selection to the first entry still on (the page was reopened), so a second Enter acted on another extension. `Menu.swap` keeps the same item selected; the catalog pages and /integrations use it.
- Checked live: a sandbox HOME with mermaid and notify, the TUI in tmux with the side column: notify off → "Extensions: mermaid" at the top at once, the selection stayed on notify; on again → "mermaid, notify".
- NOT done: skills were not toggled live (the same path: discovery read again); the system prompt's skills index stays as it was (byte-stable, as before).
- Tests: tui/render (rewritten in place, cut to its rows, more lines than it had, off screen/unknown/wiped), tui/app (on screen: rewritten, nothing printed again; scrolled away: printed once when the menu closes; the selection stays on the toggled entry). `bun run check` passes (457 tests).

## feat/background-jobs: shells that run on their own and wake the agent (branch feat/background-jobs)
- Asked by the user: "watch the download of X, then do Y, and tell me on Telegram", and to see the running shells and open them as a window.
- `src/jobs.ts`: a job is `sh -c` in its own process group, output to `~/.kinoko/jobs/<time>-<id>.log` (600) and a 64 KB tail in memory (`lastLines`: \r progress resolved, colours out). Kill stops the whole group; `killAll` on exit and on SIGTERM (kinoko serve stopping an agent: checked, exit 143). Print mode has none.
- `bash` takes `background: true` (no new tool): it starts the job through `ToolContext.background` (the Agent passes it, with the run's cwd) and returns at once. Its reply says not to wait or poll: the first live try had the Qwen run `wait <pid>` (which returns at once from another shell) and believe the job had ended; with the firmer wording it ended its reply and was woken.
- When a job ends main tells the agent `[kinoko] Background job #N finished (exit 0) after 20s: \`cmd\`` with its last 15 lines and the log's path: a steer mid-run, a new run when idle (the TUI shows it as "⚙ …", kinoko's, not the user's; the hub tells Telegram when that run ends, as any run). A job the user stopped is only noted for their next message.
- TUI (`src/tui/jobs-view.ts`): "⚙ 2 shells" in orange on the rule above the input, left of the thinking level; a click on it (or `/jobs`) opens the list (newest first, ● running, state and time, the command); Enter opens the job's window: a frame titled with its state and clock, its last lines (up to 18 rows), the log at the foot, redrawn as it writes (≤ every 100 ms, and each second for the clock); Enter goes back to the list, Esc closes, Del twice on the list stops a job.
- Menu: `leave` on any page (stops its timers), and `swap` carries it over instead of running it (a redraw is the same screen).
- kinoko-extensions (branch feat/background-jobs): api.ts mirrors `ToolContext.background`.
- Checked live (sandbox HOME, the Qwen, tmux): a 20 s loop in the background with "then create listo.txt": the rule showed ⚙ 1 shell, the reply ended, the job's end woke the agent and it checked the file; a 90 s job: /jobs listed it, its window followed the output, Del twice stopped it and the model was told.
- NOT done: the phone app does not show jobs (its chat shows the end note as a message); a job's window is the TUI's only; jobs do not survive kinoko (by design).
- Tests: jobs (start returns at once, end with state/code/log mode 600, failure and stderr, kill of the group and killAll, listeners, lastLines, the note; the loop: background in the run's cwd, nobody waits, the end wakes the idle agent), tools (bash background through the context; without it an error), tui/app (the label left of the thinking level and a real SGR click on it opens the list, a click elsewhere not; /jobs list, the framed window following the output, back, Del twice stops; the end note shown as kinoko's). `bun run check` passes (468 tests).

## kinoko-extensions feat/delegate: other coding agents as background jobs (logged here; branch docs/delegate)
- Asked by the user: multi-agent / multi-harness. Multi-agent stays out of the core (hard rule): an extension, `delegate`, with one tool `delegate {to, task, model?}`. `to` is one of the agents installed (checked with Bun.which at load, the description lists them): opencode (`run`), pi (`-p`), Codex (`exec --skip-git-repo-check -s workspace-write`), kinoko (`--mode print`: `-p` would take `--model` as the prompt; caught by the tests). `~/.kinoko/delegate.json` adds or changes agents (`command` with `{task}`, `model` with `{model}`).
- It runs as a background job (ToolContext.background, the task shell-quoted): the agent ends its reply, the job shows under ⚙ shells with its window, and its end wakes kinoko with the answer (the last lines; the whole of it in the log). Where there are no jobs (print mode) it waits, at most 30 minutes, honoring the signal, colours stripped.
- No `wait` option for the model: the Qwen chose `wait: true` even when told "in the background", which blocks; being woken already covers "then do this".
- Checked live: opencode and pi answered `run`/`-p` with the local Qwen; from a kinoko TUI, "ask opencode to create hola.py, then run it" (it worked, with the `wait` the model then still had) and "delegate to pi … then run it": pi worked 30 s as job #1, kinoko was woken and ran adios.py. pi needs the real HOME (a sandbox HOME made it lose its keys), so that run used the real one with the extension loaded from the project folder; its session and job log were deleted after. Codex was not run (it spends the user's account): its flags were read from its --help.
- NOT done: the phone/Telegram do not list delegated agents apart from jobs; no parallel runs on purpose (the local Qwen has one slot: two agents at once evict each other's cache).
- Tests (kinoko-extensions): only installed agents offered, print mode waits and answers, bad target, background: one quoted shell command that runs the task as one argument, each known agent's argv with a model. `bun run check` passes in both repos.

## docs/readme: README review through delegate (branch docs/readme)
- The user tried `delegate` to review README.md and give 3 concrete improvements; it worked 52 s as a background job and kinoko was woken with its answer. The user asked to apply what holds up. Each claim was checked against the code first.
- Quick start at the top (clone, build, install, `mkdir -p ~/.kinoko`, a model: with no config kinoko talks to OpenAI with `$KINOKO_API_KEY`; local examples; the three modes), replacing the old opening block (its `--tui` is not a flag: interactive is the default) and the Install section.
- Config: a table of every key with its default (`maxTurns`, `maxCost` in USD and `thinkingBudget` were documented nowhere), and the sentence that said the opposite of the code fixed: unknown keys, wrong types and a file that is not valid JSON are skipped silently.
- Order: Quick start → What it is → Keys → Modes → Config → Tools → Sessions → Extensions → Skills → Background jobs → Integrations → Side panel → Development, with a contents line. The side panel's terminal details stay (moving them to docs/ was optional).

## feat/profiles: profiles, named sets of what is on (branch feat/profiles)
- Asked by the user: profiles with mushroom names, Amanita Muscaria the full pack asking nothing, and at least four more; in the phone app too.
- `src/profiles.ts`: six built in. Amanita Muscaria (every extension and skill in the catalogs but plan-mode, thinking high, `approvals: "auto"`), Shiitake (the coder), Psilocybe (media and the desktop), Morchella (the reviewer: plan-mode, writes nothing), Cordyceps (the orchestrator: delegate, telegram), Mycena (few tools for a fast local model). `~/.kinoko/profiles.json` changes or adds them (a test caught the merge putting empty defaults over the built-in fields). The one in use: `~/.kinoko/profile.json`, written first so the panel shows it while the switches happen.
- Applying one goes through the command host the phone and the TUI share: every catalog entry installed (when missing and not shared), switched on or off as the profile says, each applied at once (so the [Capabilities] lines follow); then thinking; then `Agent.setAutoApprove` (an ask runs unasked, a block still blocks: the hardline holds). Names listed and found nowhere are reported.
- At start the profile in use sets thinking (the rule's label too) and auto approvals. The [Capabilities] lines have a `Profile:` line ("none (/profile)" before one is chosen, so the rewrite keeps its rows).
- TUI: `/profile` lists them with the one in use; Enter switches; a note says what changed. Phone: a `profile` list command (kinoko-android feat/profiles: a tap picks it, as thinking and models do, instead of "install"); a linked TUI's panel follows a switch made from the phone.
- Checked live (sandbox HOME, tmux): Amanita installed 11 extensions from the real catalog, the panel said "Amanita Muscaria · nothing asked", the rule HIGH, and `sudo -n true` ran with no question; Mycena switched 10 off, LOW; after a restart the panel still said Mycena and the same sudo asked again.
- NOT done: a per-project profile (disabled.json is global: a project switching it would switch every kinoko); Telegram has no /profile.
- Tests: profiles (six names, the user's file, apply: install/on/off/shared/missing, thinking, approvals, remembered; Amanita; the phone's command), approvals (auto approve runs unasked, a block still blocks), tui/app (/profile lists and switches), commands (profile listed). `bun run check` passes (474 tests).

## fix/resize-reflow: the transcript redrawn at the new width on any resize (branch fix/resize-reflow)
- Reported by the user with two screenshots: after leaving fullscreen the tool bands were cut into pieces (their rows were padded to the old width, and the terminal re-wrapped them), and back in fullscreen the text stayed at the narrow width instead of reaching the side column (the redraw reprinted lines already wrapped at the old width; it cannot unwrap them).
- The renderer's history keeps each printed piece with, when the caller gives one, how to draw it at another text width (`printAbove(text, key, source)`). Any change of width (the window's, or the text's when the side column comes or goes; before, only resizes with the column on) redraws the screen from it: a reply rewraps by words, a tool's band refills, the [Capabilities] block keeps its key (its place is recomputed, so it still rewrites in place). Pieces without a source (a user message, notes) are rewrapped as before.
- The TUI gives a source for replies (each spilled chunk and the closing one), tool bands, error bands, the panel (and its rewrites), job notes, /help; a resumed session's replay blocks carry theirs.
- Checked live in tmux: a bash call and a long reply at 130 columns, then 70 (every band row exactly the window's width, the reply rewrapped), then 130 again (the text up to the side column).
- NOT done: rows the terminal pushed into its own scrollback before the resize are its own (kinoko keeps the terminal's scrollback, no alternate screen); thinking keeps its character wrap.
- Tests: tui/render (a source drawn again narrower and wider, a plain piece rewrapped, a keyed piece still rewrites after the redraw; the old re-wrap way up and the side column erase now redraw), tui/app (a tool band and a reply printed at 100 columns: at 60 no band row wider than the window, at 100 wide again; fails without the fix). `bun run check` passes (476 tests).

## feat/phone-files: files and photos from the phone app (branch feat/phone-files; kinoko-android feat/attach)
- Asked by the user, so the app does what the TUI and Telegram already do. Hub: `prompt`/`steer`/`follow_up` take `files: [{name, mime, data}]` (`src/serve/uploads.ts`): each saved in `~/.kinoko/uploads/<time>-<n>-<name>` (the name cut to its last part and safe characters; malformed entries ignored), the message gets `[sent from the phone: <path> (<size>)]` per file (alone, when there is no text), and a PNG/JPEG/GIF/WebP up to 3.75 MB also goes as an image. `docs/protocol.md` documents it (still protocol 1).
- App: a 📎 left of the input: Photo (the system photo picker), Camera (TakePicture into the cache through a FileProvider; the CAMERA permission asked when needed, since the app holds it for the QR), File (any document). Photos are decoded at most 2048 px on the long side and re-encoded as JPEG 85; a GIF and anything else go as they are; at most 20 MB a message. Chips above the input (🖼/📄, name, size, ✕); a message may be files alone; send and "later" take them.
- Separate thing done on the way, on the user's machine (not in a repo): foot's `selection-target=both`, so a selection (Shift+drag inside kinoko) lands on the clipboard; foot.ini backed up first.
- Checked on the emulator (sandbox hub on 7979, a linked TUI, the Qwen): a camera shot (33 KB after shrinking) and a pushed compra.txt sent with a question; both saved in uploads, the TUI showed the message with their paths, the model described the picture and read the list.
- NOT done: the app's chat shows the message's path lines as text (no thumbnail); videos are files like any other (not shrunk).
- Tests: serve/server (two files and a malformed one: saved with safe names, named in the text, the PNG as an image; a file alone), app AttachmentsTest (shrink factor, jpeg name, sizes). `bun run check` passes (477 tests).

## feat/jobs-badge + fix/steer-batch: shells on the phone, steers together (branches feat/jobs-badge, fix/steer-batch; kinoko-android feat/jobs-badge)
- Shells on the phone (asked by the user): the agent announces how many background jobs run when the count changes (`Agent.announce`, event `jobs {running}`); the hub keeps it in `AgentInfo.jobs` (none: no field), handled before the run's events so it is never replayed. The app shows "⚙ 2 shells" in yellow by the time on the agent's card. Checked on the emulator with a linked TUI running two sleeps.
- Bug found while checking it: closing the terminal (SIGHUP) left the jobs running (only quit and SIGTERM ended them): two `sleep`s outlived their TUI. SIGHUP now exits too, so the exit handler kills them; checked: a closed tmux window leaves no job.
- Steers together (asked by the user: two typed during a reply reached the model one per step, the second only after another whole reply): every steer waiting is delivered as one user message, in order, joined by a blank line, images kept (`#takeSteers`). Follow-ups stay one at a time (each a task for after). `docs/interruption.md` item 4 says so. Checked live: "que rime" and "y que el titulo sea Amanita" typed during the reply arrived as one message.
- Also, on the user's machine: foot's `selection-target=both` did not seem to copy for the user; left as it is (they said it is not important).
- Tests: serve/server (the jobs count in the list, gone at 0, not replayed), app ProtocolTest (jobs parsed), loop (two steers in one message and one more request; fails without the fix). `bun run check` passes (479 tests).

## kinoko-skills feat/bluetooth + feat/bluetooth-profile: Bluetooth (logged here)
- Asked by the user: "play music on the speakers" (an LG CM), and finding and connecting any device (a PS5 controller). A skill in kinoko-skills, `bluetooth`: `bt.sh` wraps bluetoothctl and pactl so each step is one command that ends (never bluetoothctl's interactive shell): `list` (connected, then paired, then nearby; nameless ones only counted), `scan [s]`, `connect NAME|ADDR` (scans when unknown, pairs with the NoInputNoOutput agent, trusts, connects; a speaker or headset also becomes the audio output, what plays moves to it), `audio`, `disconnect`, `forget`. A name matches any part, ignoring case; two of the same name ask for the address. SKILL.md says how to put a DualSense or a speaker in pairing mode and what each failure means. The repo is public: nothing of the user's devices is in it (the paired list is their favourites).
- Psilocybe (the media profile) switches the skill on.
- Checked on the user's machine: `list` showed their two paired DualSense; a 10 s `scan` found their speaker ("LG CM2460(04)", audio-card) among the neighbours' TVs; a sandbox kinoko with the skill answered "which Bluetooth devices are paired" through bt.sh. Nothing was paired or connected (the speaker needs its pairing mode: the user's to do).
- Tests (kinoko-skills): bt.sh against a fake bluetoothctl and pactl on PATH: list order and nameless count, a speaker never seen (scan, pair, connect, default sink), a paired controller (no scan, sound untouched), not in pairing mode, two of a name, nothing found, audio on a controller at once, forget. Both repos' checks pass.

## feat/capabilities-integrations: Integrations in the [Capabilities] lines; the menu in their order (branch feat/capabilities-integrations)
- The startup panel has an `Integrations:` line under Extensions: `telegram`, `telegram (off)` (the bot switched off), `telegram (not paired)`, or `none (/integrations)`. It follows /integrations live, like skills and extensions: every save there (set up, pair, a switch, disconnect) calls the host's `changed`, which rewrites the lines in place.
- The slash menu lists skills, extensions, integrations together and in that order, as the panel does (session, profile and jobs follow).
- Tests: integrationsSummary's four cases; switching the bot off in /integrations rewrites the line (fails without the hook); the menu's order. Seen live in tmux with a sandbox HOME and a fake bot: off → on rewrote the line.
- Not done: other integrations (only Telegram exists).

## feat/tui-shell: the user's shell inside the TUI (branch feat/tui-shell)
- `!command` (a line starting with `!`) runs it in `$SHELL -c` on this terminal, and `/shell` (menu item `shell`) opens an interactive shell until exit. kinoko lends the terminal: the region and side column are wiped (`Renderer.suspend`), `Term.stop` gives back cooked mode, keys and mouse, the shell runs with inherited stdio in kinoko's cwd, then `Term.start` and `Renderer.resume` paint the region below whatever the shell printed. sudo prompts work (a real tty); Ctrl-C reaches the shell, and the App ignores the SIGINT kinoko gets too.
- While lent: the App neither paints nor takes keys; prints (a job's end, a capabilities refresh) wait and show after. Refused during a run (its output would land inside the shell's). A non-zero exit is said under the input.
- The side column is drawn over the screen in absolute positions: after a shell it waits until kinoko has printed a screenful (or the screen was redrawn), so it never covers the shell's full-width lines. A resize is passed on only when the size really changed (a resize redraws from kinoko's history, which the shell's output is not in).
- Seen live in tmux (sandbox HOME): a hidden `read -s` prompt took input, `/shell` with Ctrl-C on a sleep, `exit 3` said, typing after came back to the input, a long line stayed whole and the column came back after /help.
- Tests: App (!command handed over, nothing painted and keys ignored meanwhile, mouse back; /shell, the exit code, refused during a run; held prints shown after), renderer (suspend/resume; the column waits for a screenful; fails without the guard).
- Not done: the model cannot use this shell (on purpose: it is the user's); output of the shell is not in kinoko's history, so a resize after it redraws without it (it stays in the scrollback).

## feat/sessions: /sessions, every session of the directory with its numbers; resume one (branch feat/sessions)
- `/session` (this one only) became `/sessions`: the directory's sessions, the latest first, each with its date, first prompt, prompts and tokens; this one marked; empty ones left out. The first row, `all`, adds them up. Enter on a session: its table (file, id, started, last, first prompt, live context for this one, model, messages, tokens, cache, per reply, compactions, tools with a success rate, and each tool's calls with its errors and failures). Enter again: one row per tool (calls, OK, errors, failed, success). R on a past session resumes it in place (like /new: the agent restarted on it, its conversation printed again; the model in use stays).
- `src/session-stats.ts` reads it all from the session files: a result starting with ERROR is an error, a bash result ending in `[exit code N]` a failed command; kinoko's `[kinoko]` notes are not prompts. `Session` gained `history` (every message ever appended) and `compactions`. Info pages take letter keys (`keys`).
- Seen live on the user's home directory (59 sessions, 4.3 MB, read in under two seconds): 11.4M tokens, 849 tool calls, bash 77% success, web_fetch 62%. R resumed the FighterZ session with its tokens; no session file left behind.
- Tests: tool outcomes, listing (latest first, empty left out, notes not prompts, totals), the tools line and table; /sessions in the TUI (this one marked, its numbers, per tool) and R resuming a past session. 490 pass.
- Not done: time per tool (sessions record no timestamps per message); the phone's /session still shows this session only.

## refactor/bun-native: Bun.spawn and Bun.file; no download behind the user's back (branch refactor/bun-native)
- Processes: the bash tool, background jobs and search (ripgrep) moved from `node:child_process` to `Bun.spawn`, keeping their own process group (`detached: true`, checked: `kill(-pid)` takes the grandchildren too). bash: Esc still answers at once (the group killed, the pipes not waited for); a signal leaves no exit code, as before. Jobs: the log is written through a Bun FileSink over a 0600 descriptor. Search: the pump reads the Bun stream and kills rg on a timeout, an abort, or a reader that stops early.
- Files: search's per-file `statSync` (once per hit or per listed file, blocking on big trees), its `.gitignore` read and its path check are async now (`Bun.file().stat()`/`.text()`, in parallel); restore reads through `Bun.file`. `rg` is found with `Bun.which`.
- Removed: the pinned ripgrep that search downloaded on its own into `~/.kinoko/bin` when `rg` was not on PATH (asked by the user: every download must be opt-in). Without rg, search uses its pure-Bun scan. The core's remaining network use is the model, Telegram when set up, and the catalogs when /extensions or /skills are opened.
- Kept on node:fs on purpose: the session's `appendFile` (O_APPEND is what keeps a line from ever being rewritten; Bun has no append), the config's `writeFile` with mode 0600 (Bun.write takes no mode), `node:path`/`node:os` (Bun implements them natively; there is no Bun alternative), and sync calls at startup or exit only.
- Seen live with the Qwen: bash's exit code 3, search over two files, a background job that woke the model with its output and a 0600 log. 490 tests pass on both search backends.

## feat/pairing-polish: pairing a second device without hunting for the QR (branch feat/pairing-polish; kinoko-android feat/forget-unpairs)
- Reported by the user: after "Forget this computer" in the app, `kinoko serve` showed no QR (the computer still listed the device, and the QR only shows when none is paired).
- `kinoko serve pair` now starts the hub when it is not running and shows the QR (before: an error saying to start it first); running, it prints a new code as before. The startup's hint is a normal line now: `pair one more: kinoko serve pair`.
- `DELETE /v1/device` (authenticated by the device's own token): the device unpairs itself, its sockets close with 4001. The app's Forget calls it (best effort, 4 s) after forgetting locally, and says whether the computer heard; offline, the entry stays (`kinoko serve revoke`). docs/protocol.md has it.
- The app's pairing screen says `kinoko serve pair` (works whether the hub runs or not).
- Seen live: sandbox hub (port 7979, `--local`) and the emulator: `serve pair` started the hub with a QR, the app paired through the link, Forget removed it from `serve devices` ("unpaired itself"), pairing again worked. Once, right after the emulator's first boot, the app's socket reconnected every second; not reproduced in five more connections (and a probe client stayed connected), so likely the fresh adb reverse; noted, not fixed.
- Tests: the hub's self-unpair (4001 close, the token refused, the other device kept, no token: 401). 491 pass.

## feat/lan: the phone at home without Tailscale, encrypted (branch feat/lan; kinoko-android feat/lan)
- Asked by the user (the tablet has no Tailscale). Chosen with them: encrypted with the hub's own certificate, not plain http.
- `src/serve/tls.ts`: an EC P-256 key and a self-signed X.509 v3 certificate built with node:crypto (a minimal DER encoder; no openssl, nothing downloaded), kept in `~/.kinoko/tls` (0700/0600), made once; its fingerprint is the SHA-256 of the DER, base64url. `lanAddresses()`: private IPv4 of real interfaces (not docker, bridges, VPNs, Tailscale).
- The hub listens on the LAN too (`--lan-port`, 7879) with TLS, the same handlers as on localhost (`listen()` called twice). Pairing answers and hello carry `lan {urls, fingerprint}`; the QR adds `&l=<lan url>&f=<fingerprint>`, and with Tailscale off the LAN is the main address. `--no-lan` turns it off, `--no-tailscale` keeps the LAN only, `--local` neither. The startup prints a `lan` line; by hand, the full link is printed (a typed address could not carry the pin).
- The app: `Lan(url, pin)` from the QR, the pairing answer or hello (a new IP is kept). OkHttp with a trust manager that accepts the pinned certificate only (the hostname check is the pin). Pairing, connecting and unpairing try the LAN first (3 s), then the main address; each reconnect round starts with the LAN again. The header says `<ip> · LAN` when connected that way. A certificate that is not the pinned one says so in words.
- Seen live (sandbox hub, emulator, no adb reverse): paired and connected over the LAN with TLS; a link with a wrong fingerprint was refused (no pairing happened); with the LAN port unreachable it paired through the main address; restarted with --no-lan the app fell back by itself, and with the LAN back it returned to it. Forget unpaired over the LAN.
- Tests: the certificate (valid, self-signed, 20 years, fingerprint = X509's), kept and 0600, LAN address filtering; the hub over TLS (health, pairing with lan, wss hello with lan, plain http refused). App: the fingerprint of a certificate made by tls.ts matches the one kinoko computes, the pin accepts it and refuses others, the QR and hello parse lan. 495 pass here.
- With Tailscale stopped (the user had turned it off), the QR's main address is the LAN one: away from home it cannot be reached. The startup says so in yellow; the app explains a home-network address it cannot reach (join that Wi-Fi, or `tailscale up`, restart, new code).
- For the user: UFW blocks the port; `sudo ufw allow from 192.168.1.0/24 to any port 7879 proto tcp` (their subnet).

## fix/serve-renderers: the phone draws ```mermaid with what is switched on now (branch fix/serve-renderers)
- Reported by the user: mermaid switched on (outside the psilocybe profile) and the app still showed the source. `kinoko serve` loaded the extensions' renderers once at startup (theirs started at 02:41, mermaid off then) and never again.
- `src/serve/renderers.ts`: before each drawing the hub looks at the mtimes of `~/.kinoko/disabled.json` and `~/.kinoko/ext` (two stats), and loads the extensions again when they changed (one load at a time). `render` in the server may now be async.
- Not done: an extension updated in place (same folder) is not seen until the hub restarts (Bun keeps the imported module).
- Tests: a renderer off at start, switched on, then off again, without a new hub. 496 pass.

## feat/start-anywhere: start an agent anywhere from the phone (branch feat/start-anywhere; kinoko-android too)
- Asked by the user: "Start an agent in…" listed temporary folders from tests (/tmp/…), and there was no way to search or type a path.
- Hub: `projects` leaves out folders under the temp dirs (os.tmpdir(), /tmp, /var/tmp) and those that no longer exist. New `folders` request (`src/serve/dirs.ts`): the folders completing a typed path (`~` is the home; inside it when it ends in "/", else those starting with its last part, any case; hidden ones only when asked for with "."). `start` takes `~` too.
- App: a field at the top of the sheet. Words filter the projects (name or folder, every word). A path (/ or ~) asks the computer for its folders as it is typed (150 ms after the last key): tap one to go into it, ▶ to start there; "Start here" when what is typed is a folder (ends in "/" or is one of those listed); Go on the keyboard does the same.
- Seen live (sandbox hub 7979, emulator): the /tmp and deleted projects gone, typing /home/enterprise/Projects/kin listed the five kinoko folders, tapping kinoko went in (docs, examples…), Start here started the agent there.
- Not done: no "~" shown back in the list (absolute paths), no creating folders.
- Tests: projects without throwaway/deleted ones, folder completion, the hub's `folders`; app: parsing, isPath/matching/isFolder. 499 pass.

## feat/phone-shells: the agent's background shells inside the phone's chat (branch feat/phone-shells; kinoko-android too)
- Asked by the user: the shells showed only on the agents list; they wanted them in the chat, clickable, to see what each one is doing, choosing one when there are several.
- `/jobs` for the phone (`src/commands.ts`, both an rpc agent and a TUI linked to the hub): the shells, running ones first, each `#id` with its command and how long; `#id` (or the only one there is) answers with its last 300 lines (colours out, \r resolved) and the command under them.
- App: "⚙ N shells" in yellow on the right of the status line above the input, shown while shells run even when the agent is not working. A tap opens the panel with the list; a shell opens its window (smaller monospace, its end kept in sight), asked again 1.5 s after each answer without the spinner; ← back to the list.
- Seen live (sandbox hub 7979, emulator, the local Qwen): the model started two shells, the label said 2 shells, the list had both, #1's window followed its ticks (28 → 32), back returned to the list. Nothing left running after the hub stopped.
- Not done: stopping a shell from the phone (not asked); the list itself does not refresh while open.
- Tests: /jobs listed only with jobs, the only one's output at once, the list's order and state, a window, an unknown one. 500 pass.

## feat/magic: Kinoko with the face of each profile (branch feat/magic; kinoko-android too)
- Asked by the user: our mushroom instead of 🍄 on the phone's agents list, and a Kinoko per profile (Amanita super saiyan with a golden aura, Psilocybe "in Narnia"; the rest the same mushroom with other faces), in the TUI too if possible.
- App (`ui/Mushroom.kt`): the launcher icon's shapes drawn in Canvas, framed on the mushroom; faces: Amanita angry (brows, clenched teeth, 💢 on the cap) in rising golden flames; Psilocybe heavy-lidded with a grin and tongue, rainbow spots, stars around; Shiitake glasses; Morchella round gold glasses and a raised brow; Cordyceps the conductor (baton, bow tie, notes around); Mycena eyes shut with joy and speed lines; none or a user's own profile: the plain smile. On the agents list's header (the profile in use) and beside each profile in /profile.
- Hub: `hello` carries `profile`; a `profile` message when ~/.kinoko/profile.json changes (looked at every 3 s). Seen live: switching the file switched the phone's header within seconds.
- TUI (`src/tui/mushroom-art.ts`): the same faces as 20×18 pixel art (▀▄, 24-bit colour) on the startup panel, the profile's description beside it. The panel's rewritten section now starts at its top, so switching profile in /profile redraws the face (seen live: amanita → psilocybe).
- Not done: the launcher icon stays the plain one; no art in /profile's list in the TUI.
- Tests: the art (sizes, each face, unknown → plain), hello's profile and the profile message. 502 pass.
- Second pass, after the user's review: Morchella's TUI face was lopsided (a monocle): round gold glasses on both eyes, in the app too. Cordyceps' wink read as an extra black pixel and the headset did not say "orchestrator": now a conductor with a baton and music notes (and a bow tie in the app; in pixels it read as red trousers, left out).
- App bug found meanwhile: an agent started from the phone opened its chat without asking for its slash commands, so "/" showed no menu (opened from the list it did). The chat now asks for them on "/" when it has none (a starting agent could not answer the first time either). Seen on the emulator: new agent, "/", the menu.
- Third pass (app only, the TUI ones approved as they are): Shiitake has a small laptop beside it, code on its screen. A Dragon Ball aura for Amanita was tried and dropped: the user preferred its flames.

## fix/public-profiles: nothing of the user's in what is published (kinoko; kinoko-extensions and kinoko-skills too)
- The release review (the user: what is published should not be personal). The built-in profiles switched on the user's own skills (ffmpeg, torrente, flux-send, omarchy in Psilocybe; diagnose-crash in Shiitake and Morchella), which live in their ~/.agents/skills, not in the public catalog: anyone else got "not found". Now they list catalog skills only; the user's go in their ~/.kinoko/profiles.json (written, merged over the built-in ones: their profiles switch on exactly what they did).
- Their real Tailscale address in a test, and a skill fixture naming their phone: example values now.
- kinoko-extensions: README and cliamp's description told nothing of YouTube (search, stream, playlists, yt-dlp), remove or clear. kinoko-skills: README said to restart after a change; a skill installed while kinoko runs is told to the model.
- Checked: no secrets or tokens in the four repos, no extension downloads anything by itself (notify posts only with KINOKO_NTFY set, telegram only when the model sends a file).
- Not done here: web_search (its own branch next); harness_benchmark.md and kinoko-cli.md at kinoko's root (the release branch).

## feat/web-search: web search that works (kinoko-extensions feat/web-search; kinoko too)
- Asked by the user: web_search "va fatal", only Bing, almost never finds anything; a serious refactor, free APIs welcome. Measured first (10 real queries): Bing's RSS answered with junk (a porn site for the 2022 World Cup, Guinness ads for "cliamp github"), DuckDuckGo turned kinoko away from the second search (HTTP 202), Marginalia never answered.
- kinoko-extensions/web, split in parsers.ts, engines.ts, search.ts: set up ones first (Tavily, Exa, the user's SearXNG, a Brave API key), then Brave's results page, DuckDuckGo, Bing's page and Wikipedia (the region's language). Bing's RSS and Marginalia gone. Scraped hits must share the query's words (one, two for longer queries): junk falls through to the next engine. A refused key, a spent quota or a bot check is said and rests that engine. Keys from the environment or ~/.kinoko/web.json, read on every search.
- After it: Brave's page found the right things (Wikipedia for the World Cup, the cliamp repo, StackOverflow for LazyColumn), but turns scripts away for minutes after a burst (measured: >2 min of 429). So without a key it is better, not reliable.
- The user would not give Tavily a card: SearXNG it is, optional. `/searxng` in the web extension: status; `setup` writes ~/.kinoko/searxng/settings.yml (SearXNG's defaults + JSON format, a random secret, no limiter) and start.sh, runs the container (127.0.0.1:8888, FORCE_OWNERSHIP=false, cache in a volume) or, when Docker refuses the user, gives the one line `!sudo sh ~/.kinoko/searxng/start.sh`; once it answers JSON, web.json gets its URL. `use <url>`, `remove`. When everything fails with nothing set up, the error tells the model to point the user to /searxng.
- kinoko: the TUI now runs an extension's `/command args` (its answer printed as a system block; a throw says so) and lists them in the slash menu with the description an extension may pass to registerCommand (a third, optional argument). Before, extension commands only worked as `kinoko /command`.
- Not verified: a real SearXNG container (Docker refuses this user here; docker.service is disabled, only its socket is on), Tavily and Exa against their APIs (no keys). Their request shapes follow their docs.
- Tests: parsers (Tavily, Exa, SearXNG, Brave API and page, Bing, DuckDuckGo, Wikipedia), engines' order and requests, web.json, relevance, the chain (rests, quota, hint), /searxng with a fake Docker; the TUI running and listing an extension's command. kinoko 503, extensions 104.
- Then, asked by the user (a new user may not be on Linux, may have no sudo): /searxng fits the system. Podman is used when Docker cannot (it runs as the user, no sudo; `:Z` on the volume only with SELinux enforcing; podman-restart.service for reboots). With nothing installed: Podman from the distribution on Linux (pacman, apt, dnf), Docker Desktop on macOS and Windows (no sudo there); Docker stopped: systemctl on Linux, "start Docker Desktop" elsewhere. Kept as the web extension's command, not in /integrations (the user: a particular piece; if more like it pile up, we will see).
- Seen live, after the user ran the two sudo lines: SearXNG answers on 127.0.0.1:8888, /searxng says it is ready, web.json holds it, a stock search came "via searxng" with the right pages; the user's own stock analysis in the TUI was "much more complete", with no search failing.

## ci/matrix: the checks on Linux, macOS and Windows (branch ci/matrix)
- Asked by the user, before the release: kinoko must run everywhere ("un todoterreno"), Windows included. `.github/workflows/check.yml`: lint, tsc and bun test on ubuntu-latest, macos-latest and windows-latest on every push (Bun 1.4.1 pinned, fail-fast off).
- First run: Linux and macOS failed one test, the same: the bun search backend ignored no_ignore (read .gitignore anyway). Unseen here because this machine has rg; CI's have not. Fixed, and the test now checks no_ignore on both backends.
- Now: Linux and macOS green. Windows: 471 of 503 pass; the 32 failing (HOME, sh -c, process groups, the hub's Unix socket, paths, file modes) are the next branch, feat/windows.
- Not done: Windows itself; the release workflow (binaries) is release/v0.2.0's.

## feat/windows: kinoko on Windows (branch feat/windows)
- Asked by the user: kinoko must run anywhere ("un todoterreno"), Windows a must; they test on their dual boot. CI (ci/matrix) gave the list: 32 of 503 tests failing on Windows; now 0 of 512, on all three systems.
- The user's home: `userHome()` (src/home.ts: HOME, else USERPROFILE, else os.homedir()) in the 30 places that read HOME.
- Paths: extension names and the catalog's node_modules filter split on either separator (Windows: disabled extensions were not recognised); the search backend's paths normalised to `/` (Windows: .gitignore never matched); the phone's folder completion and the throwaway-folder filter separator-agnostic (`relative`, `[\\/]`); a dropped image keeps a `C:\...` path's backslashes, `file:///C:/` works, relative paths join the cwd properly; `~\` like `~/`; the @ picker takes `\`.
- The shell (src/shell.ts): sh in its own process group on Linux and macOS as before; on Windows Git for Windows' bash (not System32's, which is WSL), else PowerShell, and the prompt says the OS and the shell ("System: Windows; the bash tool runs ...") so commands fit. Stopping kills the group (Unix) or the tree (taskkill /T /F); the stop hint for background jobs follows. `!command` and /shell use $SHELL on Unix, the same shell on Windows. A stopped job waits at most 1 s for its pipes (Windows: a grandchild can hold them).
- The hub link: a named pipe on Windows (`\\.\pipe\kinoko-serve-<hash of home>`), the Unix socket elsewhere; no file checks or chmod for a pipe. Works on Windows CI.
- Line endings: CRLF files (Windows) are read without "\r", edited with the model's "\n" text found and written as "\r\n", and stay CRLF when overwritten; new files as given. .gitattributes: LF in this repo.
- Read-before-change: a size check beside the mtime (Windows: a change right after a read kept the mtime); Windows paths keyed case-insensitively.
- Tests: built with join (not "/"), Unix modes only off Windows, MSYS pids not checked on Windows; new: shell choice per system, the hub's address, Windows image paths, CRLF.
- CI also builds kinoko.exe on Windows and keeps it 14 days as a run artifact, for the user's tests.
- Not done: pasting an image from the clipboard on Windows (dropping the file works; copy uses OSC52); Linux-only extensions (cliamp, bluetooth, vision's screenshot, notify's focus check) stay Linux-only; the TUI in a real Windows terminal is the user's test.
- First run with nothing set up (the user: "no debería ser la TUI sola?"): kinoko used to refuse to start ("no apiKey"). Now, when no config.json or flag names a model, endpoint or key, it starts with the model last added in /models (models.json), so what is set up from the TUI holds; with nothing there either the TUI starts anyway, says how (a local server's URL without key, or an API's URL and key), the status reads "no model yet", and a prompt opens /models keeping its text. Print and rpc modes say to open kinoko and use /models. Seen live: an empty home, /models, Qwen added by URL with its 131k window discovered, restarted: it started with it.

## feat/platforms: extensions and skills for the system they work on (kinoko, kinoko-extensions, kinoko-skills)
- Asked by the user after trying Windows (it worked: Git Bash, SearXNG; bluetooth did not, being Linux's): extensions and skills compatible everywhere, or set apart, so as not to spend prompt on what cannot work.
- kinoko (src/platforms.ts): an extension names its systems in package.json the npm way (`"os": ["linux", "darwin"]`), a skill in its frontmatter (`platforms: linux, macos`; windows/win32, mac/osx too). Nothing said: everywhere. Elsewhere: not loaded (no tools; logged), left out of the skills index (no prompt), shown in /extensions and /skills (and on the phone) as "Linux only", refused by install, passed by by a profile.
- Reviewed every extension: generic ones stay unmarked; cliamp too (cliamp itself runs on Windows). vision's screenshot is not registered on Windows (it captures on Wayland, X11 and macOS); notify's desktop notification only where notify-send or osascript is (ntfy anywhere). The bluetooth skill says `platforms: linux`. READMEs, AGENTS.md and the write-kinoko-extension skill say how to name systems.
- Tests: names and labels, a loader skipping another system's extension, the index skipping another system's skill, the catalog marking and refusing; all written against "a system that is not this one", so they pass on all three.
- Not done: a Windows desktop notification (PowerShell toast); vision's screenshot on Windows.

## release/v0.2.0: the first public release (branch release/v0.2.0)
- Decided with the user: curl only for now (npm and bun later), Windows a must, MIT.
- One version: package.json (0.2.0), read by src/version.ts (the binary carries it); `kinoko --version` (-v).
- CHANGELOG.md (0.2.0: what the first public release brings), LICENSE (MIT), package.json license; the loose notes at the root moved to docs/notes/.
- install.sh (Linux, macOS: the system's binary from GitHub Releases, checked against SHA256SUMS, into ~/.local/bin, the PATH line added once to the shell's startup file unless KINOKO_NO_MODIFY_PATH=1; KINOKO_VERSION, KINOKO_INSTALL_DIR, KINOKO_DOWNLOAD_URL) and install.ps1 (Windows: into %LOCALAPPDATA%\kinoko\bin, the user PATH; a running kinoko.exe is said, not overwritten).
- .github/workflows/release.yml: a tag v* checks, verifies it is package.json's version, builds linux-x64/arm64 and windows-x64 on Linux and darwin-x64/arm64 on macOS (codesigned ad hoc: Apple Silicon needs it), then publishes them with SHA256SUMS and the CHANGELOG's section as notes.
- CI (check.yml) now runs each installer end to end on its system: the binary built and served locally as a release would be, installed, then `kinoko --version`.
- Tested here: install.sh against a local server (off the PATH with bash and fish, run twice, already on the PATH, a wrong checksum refused).
- README: the one-line install per system, the first run through /models, the license.
- Not done: npm/bun packages; FUNDING.yml (needs the user's links); the APK (signing undecided).

## fix/job-leftovers: shells the model put aside (branch fix/job-leftovers; kinoko-extensions fix/hardline-paths, merged)
- Found in a real session on 0.2.0 (the user asked for a watcher that tells the model when the song changes): two things went wrong with its shells.
- permission-gate's hardline matched `rm -f` on ANY absolute path (`rm -f /tmp/x` as if `rm -rf /`): a watcher script was refused and never written, and the model built scripts on scripts. Now the hardline is rm -r/-f on `/`, `/*`, `~`, `$HOME` or `.` as a whole argument, in any position; the rest of rm -rf is asked as before. Test with the session's script. Merged in kinoko-extensions.
- `nohup … &` inside a background job: the job ended at 0s and what it started ran on, unwatched, after kinoko quit. Now a job that ends with its process group still alive is marked (leftover), its end note says so with the stop command and "use background: true without & or nohup to be told", and quitting kinoko takes those groups too. A plain bash command that leaves processes behind gets the same note but they are NOT killed on quit (a server put aside on purpose must outlive kinoko).
- Unix only: Windows has no process groups to ask (groupAlive is false there).
- Not done: a job that tells the model on each line of output (only its end wakes the model; a job that exits on the event and is started again is the way).

## fix/steer-multiline: a queued job note no longer smears the screen (branch fix/steer-multiline)
- Seen live (screenshot): a background job ended while the model was thinking; its end note, queued as a steer, has several lines, and the live region drew `[steer] <note>` as ONE row with raw newlines in it. The renderer counted fewer rows than the terminal showed, so every repaint left a copy of the streaming thinking above ("The", "The user", "The user also wants me"...).
- Now a queued message shows its first line, with " …" when there is more (the whole text still goes to the model). Test: no region row holds a newline.
- Then the same, seen with the jobs menu open (screenshot: the editor and its rules copied down the screen, one copy a second as the elapsed time ticked): a job's multi-line command in its row. Fixed where every row passes (view.ts region()): a raw newline in any row becomes " ↵ ", so no menu or note can do it again.
- Seen by eye (foot): a 3-line `bash -c` job in /jobs is one row, nothing copied after 8 s of ticking.
- Not done: the scrollback already smeared by old copies stays so (it is the terminal's); resizing to half a screen was not retried here.
## fix/todo-description: "todo list" is the todo tool (branch fix/todo-description)
- Seen live: asked to "update the todo list", the local Qwen wrote ~/.agents/kinoko/todo.md (a path it made up), then a second .md in ~/.kinoko; the todo tool's description only said "a short plan for a task with several steps", never "todo list" nor that the user sees it.
- Now it opens with: your todo list, the plan the user sees in kinoko's side panel; asked for a todo list, a checklist or a plan, this is it, never a file.
- Not done: the same session's other slip (`music status` in a shell: music is a tool) is the cliamp extension's, its own branch.

## fix/resize-scrollback: a narrower window keeps a clean scrollback (branch fix/resize-scrollback)
- Seen live (screenshot): full screen, then half a screen, then a scroll up: every tool band was ragged pieces. The terminal re-wraps its scrollback itself on a resize, and a band is padded to the old full width; kinoko only redrew the screen's rows (the code said so: "what the terminal's re-wrap pushed into the scrollback stays there").
- Now, on a new width, when all of the scrollback is kinoko's and still in its history (up to 2000 lines, and nothing from !command or /shell in between), the scrollback is wiped too (CSI 3J) and printed again whole at the new width; otherwise as before, the screen's rows only.
- Tests: ten bands past the screen all redrawn at the new width with 3J; after a suspend/resume (a shell in the terminal) no 3J, only the screen's rows.
- Not done: seen by eye: from here wtype's Super+F does not reach Hyprland, so the window could not be resized; the user's check (row 66).

## release/v0.2.1: the fixes found using 0.2.0 (branch release/v0.2.1)
- package.json 0.2.1; CHANGELOG section: job leftovers, the todo list, one-row queued messages and /jobs commands, the scrollback after a resize; the extensions' fixes (permission-gate, cliamp) listed for reinstalling from /extensions.
- Tag v0.2.1 on main: release.yml builds and publishes.

## fix/thinking-levels: /thinking reaches llama.cpp (branch fix/thinking-levels)
- Seen live with MiniCPM-V 4.7 on llama.cpp :8085: /thinking changed nothing. Three causes, checked in llama.cpp's server-common.cpp: it turns thinking off only on `reasoning_effort: "none"` or `chat_template_kwargs.enable_thinking: false` (kinoko sent "off"); a budget of 0 there means "end the thinking at once" (kinoko's 0 is "no cap", so extreme was off wherever a budget was configured); and the profiles' budgets were sent only with `thinkingBudget` configured, while a template that ignores the effort (MiniCPM's) has only the budget to tell the levels apart.
- Now, for a local endpoint (isLocal): off also sends `enable_thinking: false` ("off" stays: it is Strata's switch); the profile's budget is sent (local engines take `reasoning_budget_tokens`); 0 goes as -1. A cloud endpoint gets neither the kwarg nor a budget unless one is configured (OpenAI rejects the field).
- `budgets` (main.ts) is now "a budget is configured, or the starting endpoint is local", so the labels show LOW · 2048 etc. there.
- Test: off/low/no cap on a local server, and the same request to api.openai.com (fetch redirected to the fake server) carries no kwarg or budget.
- Checked live (rpc, MiniCPM on :8085): off 0 thinking chars, low/medium/extreme think; `--thinking-budget 40` cut the thinking at ~40 tokens and it answered.
- Not done: Strata was not running, so "off" + the kwarg and -1 were not tried against it (its doc says "off" is its switch; -1 is llama.cpp's no cap). A switch from /models to another endpoint keeps the starting endpoint's `budgets`.

## feat/tool-lines: each call of a reply on its own row (branch feat/tool-lines, on top of fix/thinking-levels)
- Asked by the user: with several calls in one reply only one line showed, its text replaced as each call streamed and then as each ran (the transcript was right afterwards).
- `tool_pending` carries `index` (which call of the reply; openai-compat's tool_calls index). The TUI keeps the reply's calls not started yet (`#calls`): a row each while they stream (the newest pulsing), then from message_end all of them as written; tool_start takes its call out (by id) and it runs on the top row, pulsing with "…", the rest dim under it; each finished one goes to the scrollback as before. request_start, retry and run_end clear the list (an unknown tool's call never starts).
- view.ts: RegionInput `tool` became `tools: ToolLine[]` ({name, args, live}).
- Tests: view (three rows, only the live one pulses and trails …), app 8g (rows while streaming; bash running with read waiting under it; nothing left after); the providers' pending events with their index.
- Checked live (tmux, MiniCPM on :8085): three bash calls: a row each as written, then a/b/c ran in turn with the others waiting under the running one.
- Not done: app.ts was already past the ~300-line rule (1705 lines); this adds ~25.

## feat/latex: math handed to renderers (branch feat/latex, on top of feat/tool-lines; kinoko-extensions feat/latex)
- Asked by the user: LaTeX like mermaid. Models write math as `$$…$$`, `\[…\]` and inline `$…$` / `\(…\)`, rarely as a fence, so the fence hook alone would not reach it.
- markdown.ts: a closed `$$` or `\[` block (one line or several) goes to the `math` renderer and is drawn like a fence (Math label, /copy copies the TeX); inline `$…$`, `$$…$$` and `\(…\)` go to `math-inline` and are kept when it answers one row. A `$` opens only before a non-space and closes after one, not before a digit ("$5 and $10" stays money); `\$` is a literal $. With no renderer, or when it gives up, the text is as before.
- view.ts splitStable: an open `$$`/`\[` block is not cut, like a fence (committed half-written it would never be drawn).
- The extension API is unchanged: renderers are looked up by name ("math", "math-inline").
- The `latex` extension (kinoko-extensions): parser + box layout in Unicode; installed by hand in ~/.kinoko/ext/latex for now.
- Checked live (tmux, MiniCPM on :8085): inline `x² + bx + c`, `∑ₖ₌₁ⁿ k`, θ; `$$` blocks stacked (quadratic formula, Gauss's sum with its limits, a pmatrix with tall brackets).
- Not done: thinking blocks keep the TeX as written; no colour for math.
- Then, from the user's own session ("still ugly"): every formula sat in a full-width code panel with a Math label, six rows for one line of math. Now a `$$`/`\[` block or a math/latex/tex fence is set centred on the text, in cream, no panel (and so no /copy for it); the extension's root bar is a low line on the radicand.
- Then the user missed the Math label and copying it: a formula now has the Math ⧉ label above it on the right (no panel), a click copies the TeX (code.ts formulaBlock, kept like a panel's rows), and /copy lists `$$`/`\[` formulas (snippets.ts). Checked live: /copy offered the quadratic formula's TeX and copied it.
- Docs: CHANGELOG (Unreleased: thinking, tool rows, math), README (math renderer names, latex in the list, thinkingBudget for local engines), protocol.md (tool_pending's index).

## release/v0.2.2: thinking levels on llama.cpp, a row per tool call, LaTeX math (branch release/v0.2.2)
- package.json 0.2.2; the CHANGELOG's Unreleased section became 0.2.2 (thinking levels, tool rows, math; the latex extension).
- Tag v0.2.2 on main: release.yml builds and publishes.

## feat/history-arrows: ↑ and ↓ reach the messages you sent (branch feat/history-arrows)
- Asked by the user: walk the messages sent with the arrows, as in a shell, from the start of the cursor (or the end when there is text).
- editor.ts `#arrow`: Up/Down still move between lines; on the first (last) line the cursor goes to its start (end); from either end of the text the arrow goes to the previous (next) message, Ctrl-P/Ctrl-N as before. A recalled one-line message keeps going with ↑ (its cursor sits at the end); one of several lines is walked line by line first. The draft being typed comes back past the newest one.
- Tests: editor 5 (the edges now go to the line's start/end instead of staying put), 12b (empty, several lines, mid-text, the draft back). Help page and README say it.
- Not done: the history is still this kinoko's only (not kept across runs nor taken from a resumed session).

## fix/agent-model: the phone's agents list follows a switched model (branch fix/agent-model)
- Reported by the user: after switching the model (from the app or the TUI) the app's agents list kept the one the agent started with.
- The hub asked the agent for its model once, when it adopted it. Now `Agent.setModel` tells a new event `{ type: "model", model }` when it changes (not when it is the same); the hub takes it like `jobs`: updates `AgentInfo.model`, sends the list again, never replays it. Both an rpc agent and a TUI linked to the hub pass it on (their events go through Rpc). protocol.md lists it.
- Tests: loop (told once, not for the same model), server (the list carries the new model).
- Checked live (test hub on 7880, emulator): /models → MiniCPM from the app; back on the list the card said MiniCPM-V-4.7-35B-A3B.
- No app change: it already draws AgentInfo.model from each list.
- Then, asked by the user on the same branch: the TUI's note after picking a model had the inverse (white) band instead of the cream of the notes that only inform. The model's notes (picked, saved, removed, window unknown) and the thinking level's are quiet now; "could not …" ones keep the band. Test: the models pick writes its note in cream, never inverse.

## feat/default-model: D in /models makes a model the default (branch feat/default-model)
- Asked by the user: choose the default model from the menu. Their config.json named the Qwen3.6 file while :8085 served MiniCPM, so every new agent (the phone's too) started as "Qwen3.6".
- models-menu.ts: the default (the configured model) is marked "default" (with "in use" when both); D on a model makes it the default (a `keys` map on list pages, the selected item handed over; menu.ts/app.ts route it). The hint says so.
- config.ts `setDefaultModel`: model, baseUrl, apiKey, provider, contextWindow and label into ~/.kinoko/config.json, the rest of the file kept; a field the new one lacks (window, label) is removed, so the old model's never applies; chmod 0600 (it holds the key, and writeFile's mode only applies to a new file).
- main.ts host `setDefault`: the old default saved into models.json (still in the list), the new one out of it (it lives in config.json now), `configured` and `fixed` follow. The model in use does not change until one is picked (Enter).
- Tests: the page (marks, D, hint), the file (kept keys, dropped window/label, 0600, a new file), the app (D on a model: the host told, the page redrawn with it still selected, the note).
- Checked live (tmux, a test HOME): D on MiniCPM wrote config.json (600), the old Qwen moved to models.json, a new kinoko started with MiniCPM.
- Not done: a default whose window the endpoint does not tell starts at the 128k default until used (the TUI learns it then, as before). A project's ./.kinoko/config.json still wins over the home one.
- Then, from the user's test: switching Qwen (131k) → MiniCPM kept 131k until kinoko restarted. A model whose endpoint does not tell its window (or does not answer) now gets the default window, as a fresh start does, instead of the last model's; the note says so. Test: a pick without a window shows 128,000.

## release/v0.2.3: arrows through the sent messages, the default model, the phone's model (branch release/v0.2.3)
- package.json 0.2.3; CHANGELOG 0.2.3 (history arrows, D for the default model, unknown window → default, cream notes; the phone's agents list follows the model, LaTeX in the app).
- Tag v0.2.3 on main: release.yml builds and publishes.

## feat/model-mismatch: at start, a configured model its endpoint does not serve is told (branch feat/model-mismatch)
- Idea 1 of the 0.3.0 list, chosen by the user: their config.json named the Qwen3.6 file while :8085 served MiniCPM, and nothing said so (a local engine answers any name with what it has loaded).
- src/tui/model-check.ts (new, pure): `mismatchNote(model, served, host)`: nothing when the endpoint serves it or does not say; else the note with up to three names it serves and "D in /models". App.checkModel asks the endpoint in use (5 s) once at start (main.ts, after the intro) and prints it in cream, wrapped by words (and again on a resize); a model picked meanwhile wins.
- Tests: model-check (served, silent endpoint, one name, several), app (told with what it serves; nothing when it is served).
- Checked live (tmux, the test HOME with Qwen3.6 in config, :8085 serving MiniCPM): the note under the intro.
- Not done: only the TUI says it (an rpc agent from the phone does not).

## feat/persistent-history: the messages you sent, kept across runs (branch feat/persistent-history)
- Idea 2 of the 0.3.0 list: ↑ only remembered this kinoko's messages.
- src/tui/prompt-history.ts (new): ~/.kinoko/history.jsonl, one JSON string per line (a message may hold newlines), 0600. `loadPromptHistory` gives the newest 200 (a line cut short is skipped; past 1000 lines the file is cut back to 200 when read); `addToPromptHistory` appends one.
- Editor: `onRemember` is told each line it adds (not a blank, not a repeat). App option `history: { sent, add }`; main.ts loads it at start and appends without waiting (a failed write only loses that line).
- Global like a shell's, not per project: a resumed session's prompts are in it because they were sent from here. Several kinokos at once each append; each reads the file only at start.
- Tests: prompt-history (order, several lines, 0600, a cut line, the cut back), editor 11b (told once, earlier runs reachable with ↑).
- Checked live (tmux, test HOME): sent a message, quit, a new kinoko brought it back with ↑.
- Not done: messages typed on the phone are not in it (they never pass the editor).

## feat/stop-shell: stop a background shell from the phone (branch feat/stop-shell; kinoko-android feat/stop-shell)
- Idea 3 of the 0.3.0 list: the app could see the shells but not stop them.
- commands.ts `/jobs stop #ID`: stops it with Jobs.kill (its whole process group, as the TUI's jobs page), then answers with its window ("killed after …"); an ended one is left as it is; an unknown id says so. The model is told as for any stopped job. protocol.md says it.
- App: a running shell's window (title "#N · running") has a red Stop; the first tap arms it ("Tap again to stop"), the second sends `stop #N`. The window then follows "#N" (not the stop again). `runningShell` is pure and tested on the JVM.
- Tests: commands (stop → killed and the window, again → nothing more, unknown), app (which window can be stopped).
- Checked live (test hub 7880, emulator, local Qwen): the model started `ping` in the background; the window's Stop, twice: "#1 · killed after 1m 8s", the ⚙ label gone, no ping left on the machine.

## refactor/split-app: src/tui/app.ts in parts a person can read (branch refactor/split-app)
- Idea 5 of the 0.3.0 list, the one the user cared about most: app.ts had grown to 1,770 lines, one class doing ten jobs. They want the code pleasant to read for a person, with good names.
- No behaviour changed: ten steps, one commit each, every one with `bun run check` green. app.ts is now 648 lines: the parts wired together (its constructor reads as a map: the screen, the run, what is switched on, what you type), the key routing, the live region. Its header lists the parts:
  - marker.ts (the note above the editor; its tone is said: warn, inform, alert, instead of two strings compared and an "Interrupted" prefix), scrollback.ts (printing in order, the block being streamed, prints held while the terminal is the shell's), run-view.ts (agent events → tool rows, queue, approval, compaction, tokens, how a run ended), prompt-input.ts (prompt, steer, follow-up, command, shell; images; queued messages taken back), slash-menu.ts (the menu and the @ list, their keys and mouse), slash-pages.ts (where each menu item leads; jobs, integrations, copy), slash-commands.ts (typed commands; what the phone acts on), model-switch.ts (model, endpoint, window, the /models page; ModelsHost lives here, re-exported by app.ts), extensions-menu.ts (/extensions, /skills, /profile), session-actions.ts (/new, resume, /fork), startup-panel.ts (the panel and its [Capabilities] lines), thinking-level.ts, app-options.ts (AppOptions, re-exported).
- New tests: marker, scrollback (order and gaps, the open block, prints held while the shell has the terminal). The 538 before pass unchanged.
- Checked live (tmux, test HOME): a reply with thinking and a bash call, the root menu, /models, /extensions, /help, ↑, Esc mid-run (Interrupted in red), /sessions. Ctrl+O at 110 columns behaves as main's build does (compared side by side).
- Not done: app.ts is still over the ~300 rule (its constructor alone is ~190 lines of wiring); run-view.ts is 324. Splitting further would hide the map rather than clarify it.

## release/v0.3.0: history across runs, the model check, stopping a shell from the phone, app.ts in parts (branch release/v0.3.0)
- package.json 0.3.0; CHANGELOG 0.3.0 (the four branches of the 0.3.0 list the user chose).
- Tag v0.3.0 on main: release.yml builds and publishes.

## docs/visualizer: the flow visualizer's design document (branch docs/visualizer)
- The next item of the handoff: docs/visualizer.md, a draft for the owner to review before any code. It settles the machines (17, each with its one-line "why" and its source), the events (five new small ones: request, prefill, gate, appended, guard; contents fetched with `inspect` instead of streamed), where it lives (recommended: a page served by `kinoko serve` at /flow, a client of the hub like the phone app; replay of a saved run for the world), clicking a machine, breakpoints (approvals-like waits at four phase boundaries, abortable, no cost when unset), the look (Factorio-like SVG board, the TUI's palette, a vertical layout on the phone) and the order of work (events → live page → replay → breakpoints).
- Not done: no code. Five open questions at its end are the owner's (hub page or own repo, name, live or replay first, caption language, breakpoints in the TUI).

## feat/lab-events: the events Kinoko Lab draws from, and inspect (branch feat/lab-events)
- Step 1 of docs/visualizer.md. The agent's event vocabulary moved to src/agent-events.ts (one commit, no behaviour changed), then grew:
  - `request_start` carries the request's size: `model`, `messages`, `tools`, `chars`, `tokens` (an estimate: the server's count of the last reply when there is one, chars/4 otherwise; src/inspect.ts `requestSize`).
  - `prefill {done, total}`: llama.cpp's prompt progress, which the providers already yielded and the loop dropped; at most every 250 ms, the last one always.
  - `gate {call, decision, by?, reason?, rewritten?, skipped?}`: the extensions' word on every call (pass too, and without extensions), between tool_start and tool_output. `Extensions.beforeTool` now says which extension decided (`by`). The loop's gate is its own method, `#gate`.
  - `appended {role, kind, chars, text?}`: every message joining the history and why (prompt, steer, follow_up, reply, result, note, nudge); the text only for what the harness wrote itself.
  - `guard {what, detail}`: repeat, empty, length (before the nudge), same_call, same_error, unknown_tool.
- `run_start` is now told before the run's first message is appended (it was after): a run opens, then things join it. The TUI and the hub key nothing on that order (checked live).
- `inspect` (rpc and the hub, `inspect` → `inspected`): the last request as sent (`Agent.inspect`, a copy of the history as it was, no signal, no tool code, no image bytes), the system prompt, or the tools. The hub's `light` became inspect.ts `withoutImageBytes`, shared.
- protocol.md lists them all; visualizer.md says what was built differently (request_start grew instead of a new `request` event).
- Tests: loop-events (10: size, prefill throttle, gate pass/block/ask/rewritten/skipped with its extension, appended kinds and the harness's text, steer, guards, inspect before/after, plain JSON), rpc (inspect), server (inspect relayed, an unknown agent), approvals (beforeTool's `by`).
- Checked live (rpc against MiniCPM on :8085, a test HOME with permission-gate): request_start 4,806 chars / ~1,203 tokens (the engine counted 1,635: chars/4 runs short on a first request, as known), prefill 1025→1635, gate pass for `cat`, gate ask by permission-gate for `rm -rf`, inspect gave the 3 messages, the system prompt and 6 tools. TUI in tmux: a run with a bash call looks as before.
- Not done: no page yet (step 2). The prompt's blocks (persona, AGENTS.md, skills) are not labelled in `inspect system`: the page will split them. Which extension brought each tool is not told. loop.ts is 686 lines (659 before; the gate and the events added ~50).

## feat/lab-page: Kinoko Lab, live in the browser (branch feat/lab-page)
- Step 2 of docs/visualizer.md. `kinoko serve` serves a page at `/lab`: one agent drawn as a factory floor, 16 machines (Inbox, History, Compactor, Context filter, Prompt press, Toolbox, Request, Prefill, Stream, Guards, Dispatcher, Gate, Approval desk, Workbench, Shell yard, Exit) joined by belts, items riding them as the agent's events come, a sentence under the header saying what is happening and why, and a drawer per machine with what it holds (the system prompt in labelled parts, the tools' schemas, the exact request as JSON, the history, the calls, the gate's decisions, the guards' log, the engine's token and cache counts). Slow phases say how long they have taken ("12s").
- `kinoko serve lab`: a link for this computer and a QR code for the phone, each with a one-time pairing code in its fragment; the page pairs as "Kinoko Lab (browser)" and keeps its token in localStorage. It reconnects by itself and re-attaches (checked by restarting the hub under an open page).
- Code: src/serve/lab/ is pure and tested (machines.ts: the two floors and their belts; factory.ts: events → the floor's state and the items to send; tiles.ts: what each tile says; words.ts: every sentence, one table for a later i18n; prompt-parts.ts: the system prompt in parts, byte for byte). src/serve/lab/page/ runs in the browser (hub.ts, board.ts SVG, drawer.ts + contents.ts, icons.ts pixel signs, mascot.ts the profile's mushroom, main.ts). Bun bundles index.html (TypeScript and CSS) itself, into the binary on `bun build --compile` (checked: the compiled hub serves it). The page has its own tsconfig (DOM types; the root one leaves page/ out, since DOM types break Bun's in the core); `bun run check` runs both.
- The phone gets its own floor, two machines across (the wide one transposed was unreadable at 4 across). Items ride under the machines (they vanish into one and come out of the next).
- Small core changes: mushroom-art.ts exports `mushroomGrid` and `MUSHROOM_RGB`; agent-events.ts holds `RequestSize`; the hub's Bun.serve runs with `development: false` (no dev error pages; the page is bundled once).
- Tests: factory (fed by a real Agent with a scripted model: the history it rebuilds equals the agent's; the exact belt routes of a run with a call; approval waiting then allowed; block from the gate, deny from the desk; unknown tool; nudge; steer and follow-up texts; compaction; context filter; every route the factory sends has a belt on the floor), machines (both floors: own cells, straight belts, the same belts), prompt-parts (the real buildSystemPrompt with context files and skills), server (/lab served).
- Checked by eye (a test hub on 7880 with a test HOME, a linked test TUI, headless Chromium over CDP, the local MiniCPM): a run with bash and read, a call blocked by permission-gate (its drawer shows the reason and who), an rm -rf asked and allowed from the TUI (the desk waits in yellow, then the call reaches the workbench), the Prompt press drawer, the phone floor and its bottom-sheet drawer, the compiled binary.
- Not done: replay and breakpoints (steps 3 and 4). No Allow/Deny buttons on the page (the desk says to answer in the terminal, phone or Telegram). factory.ts is ~325 lines. Items can lag behind a fast local model: the floor's state is always current, the animations follow.
- Then, from the user's test (their tablet has no Tailscale): `kinoko serve lab` also prints a QR code for the local network (`https://<LAN IP>:7879/lab#c=…`, the hub's TLS listener already served /lab). A browser cannot pin the certificate as the app does, so it warns once; the command prints the certificate's SHA-256 as a browser shows it (AB:12:…) to check before going on. Checked: a LAN test hub on 7881, the printed fingerprint equal to openssl's, Chromium paired and connected over wss.
- Then the tablet still could not pair. Reproduced on the emulator's Chrome: the LAN link works (warning, Proceed, paired, connected), so the code was not lost; the likely cause was the terminal: each QR's title was printed under it, so "At home" sat right above the Tailscale QR. Now each title is above its QR ("▼ AT HOME …", "▼ ANYWHERE …"), the links carry the code as `?c=` (some readers drop a fragment; `#c=` is still read), and the page says why it is not signed in when a code was refused ("already used, or it expired") instead of only the generic card. Checked: emulator Chrome paired over the LAN with `?c=`; the same link again in another browser shows the refusal.

## fix/lab-lit-belts: a lit belt shows whole (Kinoko Lab)
- Belts that share a lane (stream, workbench, gate and guards → history) were drawn in order, each
  bed covering the belts laid before it, so a lit belt's cream path looked cut in places. Each belt is
  now its own group (bed + line) and a lit one is raised above the rest; its cream is brighter (75%).
- Checked live in headless Chromium at ¼×. Not done: no unit test (SVG drawing order, checked by eye).

## docs/lab-done: Kinoko Lab is done
- handoff.md and visualizer.md: steps 1 and 2 shipped; replay dropped (the owner does not miss it);
  breakpoints left as an idea, not a to-do. Also removed music-watch from kinoko-extensions (and from
  ~/.kinoko/ext and disabled.json), at the owner's request.

## docs/voice: dictation and speech, the design
- docs/voice.md: what the spike measured (Qwen3-TTS via qwentts.cpp: CPU too slow beside the LLM,
  CUDA ~6× real time in ~2.6 GB with the LLM at NCMOE 36; whisper.cpp large-v3-turbo for Spanish),
  the shape (one `voice` extension, three core hooks: agent_event, interrupt, registerKey), the
  backends (OpenAI-compatible HTTP or a command), the order of work, three open questions.
- Then, from the owner: a listening mode while kinoko is open, and barge-in (speaking over kinoko
  cuts it and becomes a steer at once): section 4b, core hook `send`, step 5.
- Then the owner's decisions: Ctrl+Space turns voice mode on/off (all off at start), the wake word
  is "kinoko", no separate dictation key. Spike: whisper large-v3-turbo on the CPU always encodes
  30 s (~9.5 s a phrase); small q5_1 with the window sized to the clip and primed with "Kinoko":
  0.2–0.35 s, the name right 4 of 4 (synthesized audio; a real microphone still to test).
- Not built: anything. The spike's builds and samples live in the session scratchpad only.

## feat/ext-voice-hooks: what the voice extension needs from the core (docs/voice.md step 1)
- Extensions hear `agent_event` (every AgentEvent, from the loop's #emit: the reply streaming in)
  and `interrupt` (Esc or Ctrl-C in the TUI, also while idle: before, Esc idle did nothing).
- `registerKey("ctrl-space", handler, description)`: the key parser knows Ctrl+Space (NUL, and
  CSI 32;5u with the kitty protocol); an extension's key goes before the core's actions; /help lists it.
- `send(text, {as: "prompt" | "steer_now"})`: as Enter, or as Alt+X (cuts the reply, the steer goes
  in now); false in print/rpc mode or with no model. `status(text)`: in cream at the start of the
  status line.
- ext.ts split: loading moved to src/ext-load.ts (ext.ts was going past 300 lines).
- kinoko-extensions (branch feat/api-voice-hooks): api.ts and the test Bus with the new calls.
- Checked live in tmux with a throwaway extension: Ctrl+Space sent a prompt, a second one a
  steer_now that cut the thinking, Esc running and idle fired interrupt, the status showed.
- Not done: the voice extension itself (steps 2–5).

## fix/voice-status-on-rule: the voice's word sits still, above the input
- The owner saw "● listening" blink: every sound in the room (people talking behind) became an
  utterance, and the extension flashed "● transcribing…" for each. The extension (kinoko-extensions,
  feat/voice-hear) no longer shows "transcribing": the word stays "● listening".
- At the owner's request, an extension's status moved from the start of the status line to the rule
  above the input, right side, leftmost of the labels (its leading ● in red).

## feat/steer-now-cuts-tools: Alt+X (and the voice) cut the tools running too
- The owner found Alt+X "not instant". In the core it was: checked live, the reply is cut and the
  steer delivered in ~2 s; LFM2.5 then thinks ~10 s before answering, which reads as slow. But with
  a tool running Alt+X did nothing (the steer waited for the batch). Now `sendNow` also stops the
  tools running: the call running answers "ERROR: stopped: the user sent a message, read it next",
  the calls after it "ERROR: not run: …", and the steer is the next message. Background jobs are
  untouched. Test in loop.test.ts; live with MiniCPM: `sleep 25` cut, "CORTADO" 2 s after Alt+X.
- The voice extension sends what it hears as `steer_now` (a prompt when idle).

## Voice, step 3: kinoko talks (kinoko-extensions feat/voice-speak; docs/voice.md)
- In voice mode (Ctrl+Space) the reply is read aloud as it streams, sentence by sentence (code
  blocks, tables, addresses and markdown marks left out), in a cloned voice; Esc, a new run, an
  abort or talking to it stop it; `/voice <name>`, `/voice quiet`, `/voice talk`.
- This machine: ~/Projects/qwentts.cpp (CUDA) and ~/bin/tts-serve.sh (port 8091); the Wheatley clip
  in ~/.kinoko/voices (with .spk/.rvq encoded ahead on the CPU); "tts" in ~/.kinoko/voice.json;
  minicpm-serve.sh and lfm-serve.sh say which NCMOE leaves room for it (38, 36).
- Checked: a real reply recorded from the speakers' output and transcribed back: said once, whole.
- Not done: barge-in that lowers the voice the moment you start speaking (step 5), echo cancellation
  (step 4); without it, kinoko's own voice is filtered by words, not removed from the microphone.
- Then, before the owner tested it (they wanted echo cancelling first): PipeWire's WebRTC echo
  canceller as a separate pipewire process (~/.config/pipewire/kinoko-echo-cancel.conf, user service
  kinoko-echo-cancel, source kinoko-aec-source; the default microphone unchanged) and voice.json
  recording from it. Checked: a whole reply spoken with the microphone open, the plain microphone
  transcribed it (its own name included), the cancelled one none of it. And barge-in: speech
  starting while kinoko talks lowers it to 20 % at once, then it stops (said "kinoko…") or comes
  back. Not checked: a real voice in the room through the canceller (needs the owner).
- Then, from the owner's test: their voice got through, but people talking nearby left no silence
  before it, so "Kinoko, …" arrived mid-utterance: the name is now looked for at the start of any
  sentence; utterances are cut at 15 s; /voice lists what it heard lately. The volume dip on any
  speech is gone (it dipped for everyone in the room): only "kinoko, …" stops it. TTS "temperature"
  and the model's own voice (/voice none), because the Wheatley clone sounded overdone.
- Then the voice went silent for good after kinoko switched the output to a Bluetooth speaker
  mid-conversation (the owner asked it to; the STT went on). Not reproduced exactly (switching the
  default sink mid-sentence did not hang), but two waits had no limit: a player is now killed once
  its audio should have been heard plus 3 s, and a sentence may take 60 s from the backend; /voice
  shows the last problem (the TUI shows no extension's log). Checked on the Bluetooth speaker: the
  voice plays, and the echo canceller's reference followed the new output (its monitor).
- Then, from the owner: the wake word can be switched off for a quiet room ("wake": false in
  voice.json, or /voice wake off|on while kinoko runs); everything said goes in then, except
  whisper's inventions on noise ("¡Suscríbete!", "Gracias.", subtitle credits).

## release/v0.4.0: Kinoko Lab and the voice (branch release/v0.4.0)
- package.json 0.4.0, CHANGELOG 0.4.0 (Kinoko Lab; the voice extension; Alt+X stops tools; the
  extension hooks; the new events and inspect), README lists voice, handoff.md's next steps (the APK's
  size, the voice on the phone). 0.4.0 and not 0.3.1: two new features and a changed key.

## docs/phone-voice: the voice on the phone, the design
- docs/phone-voice.md: the app asks the hub for each sentence's audio (POST /v1/speech, raw PCM
  streamed from the computer's TTS backend, the same "tts" of ~/.kinoko/voice.json), plays it with
  an AudioTrack while the reply streams; a speaker button, the stops, audio focus, the cost. Option
  B, chosen by the owner. Not built.
- Decisions in: the speaker button in each chat's bar; terminal agents read too.

## The voice ducks again (kinoko-extensions feat/voice-duck)
- At the owner's request, back: the moment anyone speaks while kinoko talks, its voice drops to 15 %
  (the player fed a quarter of a second ahead), until they stop; then it stops (said "kinoko…") or
  comes back up. Without it, its own voice covered the owner's. Kept the hang protection (end waits
  the last quarter second plus 3 s). Checked: a whole reply recorded from the output, transcribed
  whole.

## fix/bash-leftovers: a server started with & no longer holds bash for five minutes
- `cd app && bun server.ts > log 2>&1 &` (what models write to start a server) hung bash until its
  5-minute timeout, and the timeout then killed the server: `&` puts the whole `cd && …` list in a
  subshell that waits on the server with bash's output pipes still open. Same with `server &` and
  no redirect. Now the shell's end is the command's end: the output gets 200 ms more to arrive, the
  answer goes back with the existing "left processes running (& or nohup)" note, and whatever the
  leftovers still write is read and dropped (a full pipe would block them).
- NOT done: a command that truly never ends in the foreground (`torrente-cli get` with no Torrente
  open: a download that runs for hours) still waits for the timeout or Esc. The torrente skill
  already says `--detach`; the model did not read it.

## feat/hub-speech: the hub speaks for the phone (step 1 of docs/phone-voice.md)
- src/serve/speech.ts: `GET /v1/speech` (available, voice, language; or why not) and `POST
  /v1/speech` `{"text"}` → the sentence's raw PCM streamed from the "tts" of ~/.kinoko/voice.json
  (http or command), `audio/pcm; rate=24000`. A voice qwentts.cpp forgot is taught again from
  ~/.kinoko/voices and asked once more. Paired devices only. docs/protocol.md has it.
- Checked live against qwentts.cpp with Wheatley: first audio at 0.2 s, 3.6 s of speech in 0.75 s,
  whisper hears the sentence back word for word.
- NOT done: the app (step 2, kinoko-android feat/voice). The teach-again path is tested with a fake
  server only (restarting the real one was not worth it).

## docs/phone-voice-app: the phone reads replies aloud (step 2, kinoko-android feat/voice, merged)
- The app: a speaker in each chat's bar (only when GET /v1/speech says the computer can speak; off
  by default, remembered). On, the open chat's live reply is read sentence by sentence through
  POST /v1/speech, terminal agents included; music ducks; Stop, sending, leaving the chat or the
  speaker off is silence at once. The sentence cut is sentences.ts ported to Kotlin, same tests.
- Checked on the emulator through Android's audio state, then by the owner on the phone.
- NOT done: speaking to the phone (STT on the phone), history read aloud.

## fix/tool-band-control-chars: tool output with \r no longer breaks its band
- A CRLF page (curl to the router) left a \r in each row: the cursor went home and the band's
  padding painted over the text, so rows showed half-erased and the band went ragged. tools.ts
  `printable` now keeps what follows the last \r (also right for progress bars), turns tabs into
  spaces and drops other control characters and non-colour escapes; colours stay.
- NOT done: errorBlock (provider errors) is not cleaned the same way; nothing seen there yet.

## fix/edit-model-contract: edit tolerates the names models actually send
- `edit` now accepts `old`/`new` plus the aliases Qwen and others use (`old_text`, `new_text`,
  `old_string`, `new_string`, `oldText`, `newText`), canonical names first. Across the saved
  sessions, 18 of 73 edit errors were this contract mismatch alone (14 in December, all Qwen).
- Every edit error now says which edit of the batch failed (`edit #2/7`) and which keys arrived.
  Not-found also shows the first differing line with both strings; overlap names the two edits and
  the line. All batch errors say "no changes applied"; the call is still all-or-none.
- Checked: `bun run check` (585 tests, lint and both tsc passes clean); three new tool tests cover
  aliases, missing keys, and the first-difference hint.
- NOT done: no auto-retry or partial application of a failed batch (atomicity kept), and no
  line-number edit variant.
- Assumption: aliases are only a compatibility shim; the tool's schema and description still teach
  `{old,new}`.

## Release 0.4.1
- Cut the phone's `/v1/speech` read-aloud plus the bash-leftover, tool-band and edit-contract fixes.
  `bun run check` green (585 tests); package.json and CHANGELOG at 0.4.1; tag `v0.4.1`.
- NOT done: no new runtime changes in this branch beyond the version bump.

## docs/memory: the design for durable memory (approved)
- docs/memory.md: memory as an extension (no core changes): pinned facts injected into the system
  prompt through `before_provider_request` (~500 tokens, oldest demoted), plus an append-only JSONL
  archive searched lexically with a `memory` tool and `/memory`, plus past-session search over
  compaction summaries and the owner's prompts. No RAG, no embeddings, explicit writes only.
- NOT done: the extension itself lives in kinoko-extensions (feat/memory) and is not merged yet;
  no end-of-run LLM extraction (the extension API has no provider access), no memory-log compaction,
  no cross-machine sync.
- Assumption: project memory at `<cwd>/.kinoko/memory.jsonl` (committable), global at
  `~/.kinoko/memory/global.jsonl`.

## feat/memory-global: memory is global by default (kinoko-extensions, merged)
- The `memory` extension now stores new facts in `~/.kinoko/memory/global.jsonl` unless the call
  passes `scope: "project"`; `/memory add` goes to global. Project facts are still read and injected
  when they exist. docs/memory.md says the same (default global, project opt-in).
- Checked: `bun run check` in both repos (kinoko 585 tests; extensions 148 tests), lint and tsc clean.
  `docs/memory.md` is the only core change: no runtime code touched.
- NOT done: the `/memory` command has no scoped add (`/memory add project <fact>`); use the tool or
  ask the model. Past-session search still scans the current project's sessions only.
- Assumption: the owner updates the installed extension from main (`/extensions`); the copy in
  `~/.kinoko/ext/memory` was already in sync at commit time.

## Release 0.4.2
- Bumped package.json and CHANGELOG to 0.4.2 for the global-memory default (extension change; no
  core runtime change). Rebuilt and reinstalled `~/.local/bin/kinoko`.
- NOT done: no tag and no GitHub release cut (not asked); say the word and the tag is pushed.

## feat/edit-diff-view: an edit reads as a diff, not as the file's new lines
- `src/tools/diff.ts`: a small line diff (LCS, common head/tail trimmed, a bounded table for huge
  rewrites) producing a unified diff with three context lines and `@@` hunks; CRLF read as LF.
- The edit tool now answers with a `ToolResult`: the same text the model saw before, plus a
  display-only `diff` of the whole file before/after. The loop carries it on `tool_output` and
  stores it on the tool message (`Message.diff`), so a resumed session draws the same change; no
  provider sends it (their wire builders read fields explicitly).
- TUI: `ToolView.diff` is drawn by `toolBlock` as the existing diff code panel (syntax coloured,
  word marks inside changed lines, +green/−red rows) under the edit head, which also shows `+N −M`.
  At 100 columns or wider the panel splits into two panes (old and new side by side, no divider,
  the k-th removed paired with the k-th added and context on both); narrower it keeps one column.
  The edit view has a line-number gutter on each side (old on the left, new on the right; one
  relevant number per row in the narrow view). Folded it shows 12 diff rows and the usual
  `ctrl+t` hint; errors keep the red band. `ctrl+t` now draws the printed blocks again from their
  sources, so a block already in the scrollback expands or folds too (the same for the generic
  tool bands and for a resumed session's replay, whose sources read the flag at each draw).
- Tests: the diff walk/hunks/stat, an edit's diff in the event and the history, the panel, its
  side-by-side threshold, line numbers and folding, Ctrl+T redrawing a printed block, replaying a
  stored diff and expanding it. `bun run check` green (596 tests); rebuilt and reinstalled
  `~/.local/bin/kinoko` (a running `kinoko serve` keeps the old binary until restarted).
- NOT done: no user toggle for side-by-side (the width decides), no click-to-expand for one block
  (ctrl+t remains global), no diff for write or for bash-made changes, a pruned history (past the
  renderer's kept rows) is not expanded while off screen.

## Release 0.4.3
- Bumped package.json and CHANGELOG to 0.4.3 for the edit diff view. docs/protocol.md documents the
  display-only `diff` on `tool_output` and on a tool `Message` (optional, no protocol version bump).
  `bun run check` green (596 tests); rebuilt and reinstalled `~/.local/bin/kinoko`.
- NOT done: no tag nor GitHub release cut (not asked).

## fix/ctrl-t-hover-block: Ctrl+T folds the block under the pointer
- Printed blocks now carry a key (`tool:<call id>`) and the renderer says which key is on a screen
  row (`keyAt`). Motion tracking (1003) stays on without a menu, so the app knows where the pointer
  is; Ctrl+T over a tool block folds only that block, and anywhere else (or over the side column)
  it keeps the old global fold. Each block's source reads its own fold on every redraw, live and in
  a resumed session; a global Ctrl+T clears the per-block overrides.
- Tests: keyAt maps printed rows to keys, replay asks the fold callback per call id, and the mouse
  mode test now expects motion to stay on. `bun run check` green (598 tests).
- Checked live in tmux by injecting SGR motion: hovering the first of two bands expands only it,
  then the second, and folding the first leaves the second whole.
- NOT done: the pointer is the last motion event, so a keyboard scroll after hovering leaves it
  pointing at the old row; version 0.4.4 is not done yet (waiting for the owner's validation).

## Release 0.4.4
- Bumped package.json and CHANGELOG to 0.4.4 for the pointer-aware Ctrl+T (no protocol change).
  `bun run check` green (598 tests); rebuilt and reinstalled `~/.local/bin/kinoko`.
- NOT done: no tag nor GitHub release cut (not asked).

## fix/session-permissions: the transcript is private to its user
- Session logs held whole conversations but were written with the process umask (0644 files, 0755 folders on
  a typical Linux). `src/session.ts` now creates `~/.kinoko/sessions` and each project folder at 0700 and the
  JSONL at 0600 (`appendFile` mode, plus `chmod` after the first write); `Session.load` fixes a log an older
  kinoko left readable. Other sensitive files (`config.json`, `history.jsonl`, `serve.json`) were already 0600.
- Tests: session.test.ts 8 -> 9 (the folder and file modes, and a 0644 log made private when loaded).
- NOT done: `~/.kinoko` itself stays 0755 (its file names are not secret); a one-time sweep of sessions never
  loaded again is not done.
## fix/project-extensions: a project's extensions run only when trusted
- `./.kinoko/ext` is code the checked-out project supplies, and kinoko ran it at start: opening kinoko in
  an untrusted clone executed that clone's TypeScript. `loadExtensions` now takes `project` (off unless
  `projectExtensions: true` in config; default `false`), and logs one line when it skips a non-empty
  project folder. `src/main.ts` reads the config before loading extensions (a slash command still works
  without an engine) and passes the flag; user extensions in `~/.kinoko/ext` are unaffected.
- Config: `projectExtensions` (boolean; `true`/`false`/`1`/`0` from a flag), sanitized like the rest.
- Tests: config.test (default false, type check, flag), ext.test 1b (untrusted project skipped, logged)
  and the existing order/broken tests explicitly trust their project. `bun run check` green.
- NOT done: no per-directory trust list (a project is trusted by config, not by a prompt); `/extensions`
  installs into `~/.kinoko/ext` and never writes a project folder.
## feat/click-to-expand: a click opens or closes a block (Ctrl+T is gone)
- Ctrl+T's global/per-block fold is replaced by a click on the block itself. Tool bands (output and edit
  diffs) keep their fold; a click anywhere on one toggles that block's key (`tool:<call id>`), live or in
  a resumed session. Fenced code panels fold too: a long fence shows `CODE_FOLD_ROWS` rows and a
  `… N more lines (click to expand)` row, and a click anywhere on the panel (except its ⧉) toggles it.
  Short blocks (<= 8 lines) have nothing to hide and do not fold; a click on ⧉ still copies.
- `code.ts`: the copy registry now keeps whether a block is foldable, plus `foldKeyFor`, `isCodeRow`,
  `toggleCodeFold` and `resetCodeFolds`; `codeBlock` takes `fold` (the code) and reads the state on every
  draw, so a redraw or a resize keeps it. `markdown.ts` passes each closed fence's code. `app.ts` handles
  the click (`#clickBlock`: jobs label, ⧉ copy, a tool block's key, then a code panel) and drops the
  pointer tracking. `keys.ts` no longer binds Ctrl+T; `/help`, the README table and the hints say click.
- Tests: view.test (a long fence folds and unfolds; the state is read at draw time), app.test 9 (a click
  opens and closes a printed tool block; the next one arrives folded) and a click on a code panel
  (folds, then opens); replay.test uses the new wording. `bun run check` green.
- NOT done: prose (user, assistant, thinking) does not fold; a click there does nothing. The fold is
  keyed by the block's code/id, so two identical code blocks fold together. No keyboard equivalent was
  kept (redo one if the owner misses it).

## TUI: the engine's tokens/s in the status line
- `src/tui/backend-stats.ts` reads `${baseUrl without /v1}/metrics` for a local endpoint only
  (`isLocal`), every 5 s: Strata's JSON `live.tok_s` while it generates, else `live.tok_s_mean` or the
  newest request's `decode_tok_s`; the request asks for JSON, and a Prometheus answer is read too (llama.cpp's
  `predicted_tokens_seconds`, or vLLM/Strata's `generation_tokens_total` counter, diffed into a rate by the
  watcher). It returns undefined for cloud endpoints and endpoints without metrics, so nothing is sent off
  the machine or LAN.
- `main.ts` watches the App's current endpoint (`ModelSwitch.endpoint`) and hands the result to
  `App.setBackendStats`; `statusLine` adds `🍄 50.4 tok/s` (live) or `~ 50.4 tok/s` (last request) after
  the model. The TUI's 33 ms render loop shows the new value as soon as it arrives.
- Tests: backend-stats.test (Strata live/idle fallbacks, llama.cpp text, cloud never asked, status line
  live/last/none) and app.test 8d. `bun run check` green (607 tests).
- NOT done: no config knob for the interval; a Strata behind Tailscale (not `isLocal`) is not polled,
  by design; the metrics body is requested whole (Strata has no lighter endpoint known).

## fix/read-images: the model can read a picture
- `read` refused every binary, so a vision model asked for a screenshot got `ERROR: ... looks binary` and fell
  back to ImageMagick pixel/ASCII analysis (the blackhole session shows exactly that). `src/tools/read.ts` now
  sniffs the first bytes: a PNG/JPEG/GIF/WebP comes back as a `ToolResult` with the text `read image ...` and
  the picture in `images`, which the loop puts on the tool message; both providers already carry tool images
  (openai-compat as a user message after the results). Over 3.75 MB it asks
  for a resize; other binaries are still refused.
- `MAX_IMAGE_BYTES`, `sniffMime` and `toImage` moved to `src/images.ts` (the clipboard and the read tool share
  them); `src/tui/images.ts` re-exports them, so its tests did not change.
- Tests: tools.test (a 1×1 PNG returns its mime and base64; the text says it is attached). `bun run check` green.
- NOT done: no automatic downscale (no image library in the core); a text-only model that calls read on an
  image gets the provider's own error.
## feat/write-code-block: a written file is a code panel, folded until a click
- The `write` tool answered only with "wrote N lines...", so its block was a short band. It now also returns
  the content (display-only, like the edit tool's diff): `ToolResult.code` -> `tool_output.code` ->
  `Message.code` -> `ToolView.code`. `src/tui/tools.ts` draws it as a `codeBlock` panel (the file's language
  from its extension, syntax colours, line numbers, `+N` in the head), the first `WRITE_ROWS` (12) rows
  folded with `… N more lines (click to expand)`. A click toggles the block's existing `tool:<id>` fold, so
  live and resumed sessions both work; the panel's `⧉` still copies the whole file.
- `langOfPath` picks the extension; GLSL shaders (`frag`, `vert`, ...) got aliases and names in the
  highlighter. `replay.ts` carries `code` so a resumed session draws the same panel.
- Tests: tools.test (write returns its content), eol.test (CRLF write keeps its text and code), view.test
  (the panel, its label, the fold and the full view), replay.test (a resumed write keeps its panel).
  `bun run check` green.
- NOT done: no diff for an overwritten file (the panel shows the new content, not what changed); a very
  long single line still wraps inside the panel.
## fix/status-mushroom: the live tokens/s shows a mushroom
- The status line's live speed is `🍄 50.4 tok/s` instead of a lightning bolt; `~` still means the last
  request's rate. Tests, README and the stats entry above say the same. `bun run check` green.

## Release 0.4.5
- Cut the six changes of this cycle: session privacy, project-extension trust, click-to-expand (with
  code panels for `write`), the engine's tokens/s in the status line (mushroom), image reads and the
  write code panel. package.json and CHANGELOG at 0.4.5; `bun run check` green (611 tests); rebuilt and
  reinstalled `~/.local/bin/kinoko`.
- NOT done: no protocol version change (none needed); the release workflow builds the five binaries.

## feat/omarchy-agents: Kinoko in Omarchy's Agents panel, with online API savings
- `src/omarchy.ts` keeps `~/.local/state/omarchy/agents/usage/kinoko.json` in Omarchy's record
  format by scanning the append-only session logs (with a per-file cache in
  `~/.cache/kinoko/omarchy-usage-cache.json`): tokens today/by day/by model, sessions, active
  days, pipeline of fresh input/output/cache read/cache write, and `savings` priced at Qwen4
  35B-A3B's Alibaba Cloud Model Studio rates ($0.06 input / $0.36 output / $0.003 cache hit per
  1M tokens, Singapore, Dec 2026). It writes only when Omarchy's state folder exists; writes are
  serialized per home and atomic.
- `Agent` gained an optional `onUsage(model, usage, at)` hook; `main.ts` calls it on every reply
  with usage and once at startup to import existing sessions. `Session.append` stores a top-level
  `at` timestamp so new replies land on their own day (older sessions without it fall back to
  their creation date).
- Local Omarchy setup (outside this repo): cloned `omarchy.agents` to
  `~/.config/omarchy/plugins/enterprise.agents`, added the APK's mushroom as a transparent,
  tightly cropped `assets/kinoko.svg` (no dark background, larger mark), added a SAVED ONLINE API
  section to the clone's panel, and disabled other providers in the widget settings so
  Kinoko is the only tab. Verified live with screenshots.
- Tests: omarchy.test (record fields, per-model buckets, savings, old-session dates, no write
  without Omarchy, cache picks up appended reply) and loop.test (onUsage reports model and usage).
  `bun run check` green (616 tests); binary rebuilt and reinstalled.
- NOT done: no `omarchy-default-agent` entry or system collector (system files are root-owned; a
  collector would need an Omarchy package change); compaction summary requests are still not
  recorded as usage; historical non-Qwen4 tokens are priced at Qwen4 35B rates as an estimate.

## Release 0.5.0
- Cut `feat/omarchy-agents`: Kinoko now publishes the Omarchy Agents usage record with tokens by
  day/model and online API savings. Version 0.5.0 in package.json and CHANGELOG; `bun run check`
  green (616 tests); rebuilt and reinstalled `~/.local/bin/kinoko`.
- Omarchy local panel: mushroom icon is now transparent and larger; verified with a screenshot.
- NOT done: icon and SAVED section live in the cloned user plugin, not in Omarchy's stock plugin, so
  another machine gets the Kinoko record but not the custom mark/section without that clone.

## fix/tui-batch: compact note, copy mark, image previews, wheel scroll (cleanup pass)
- Kept the 10 s timed compacted marker (`fix/compaction-note-10s`).
- Reverted `feat/copy-icon-double` (`📋` → `⧉`): terminals cannot scale a single-cell glyph up in place,
  and an emoji looked out of place.
- Reverted `fix/wheel-scroll`: sending `CSI 3T`/`CSI 3S` (SD/SU) shifts the screen buffer instead of
  moving scrollback, desyncing the renderer and duplicating streamed output. Without an alternate
  screen + virtual scrollback, mouse tracking for clicks/copying leaves wheel scrolling on `Shift + wheel`.
- Fixed `feat/show-read-images` Sixel previews (split encoder into `src/tui/sixel.ts`, 228 lines;
  `src/tui/image-display.ts`, 187 lines):
  - Added the missing `$` (graphics carriage return) between colours in each 6-row Sixel band — without
    it, every colour shifted horizontally by `width`, turning images monochrome and stretched wide.
  - Replaced the grey-biased 6×6×6+40-grey fixed palette with an adaptive 256-colour median-cut palette
    (range-midpoint splits) + Floyd-Steinberg dithering, transparent 0-bits (`P2=1`), trimmed trailing
    empty columns, and no trailing `-` after the final band. Verified via independent Sixel decode
    round-trip against ImageMagick (RMSE 0.032, exact 560×350 proportions, JPEG/WebP/GIF/PNG8 tested).
  - Queried exact terminal cell pixel size via `CSI 16 t` (`SIZE_QUERY`), dropped the hardcoded `0.625`
    foot scale fudge factor, and accounted for cell aspect ratio in the half-block fallback.
  - Removed `\x1b7...\x1b8` + `"\r\n".repeat(rows)` in `Renderer.printImage` and `#redraw` (which broke
    when a picture scrolled the bottom of the screen), letting Sixel advance the cursor naturally and
    calling `requestPosition()` to keep `#top` synced; also fixed `#remember` history eviction for images.
- Fixed a critical event-loop freeze in `src/tui/scrollback.ts`: while `#deferred` was draining an async
  image preview, any subsequent `Scrollback.print(...)` (e.g. a second `read` image call in the same
  turn, or following messages on session `replay`) queued `() => this.print(...)` instead of
  `() => this.#printNow(...)`. Because `#deferred` stayed set while draining, the queued callback
  re-enqueued itself on every microtask tick forever, pinning Bun at 100% CPU and freezing all TUI output
  and stdin. Now calls `#printNow` directly (still honoring `#held` for `/shell`), resolves `gap` at
  print time, and is covered by a multi-image + replay regression test.
- Raised Sixel preview bounds to 900×540 / 22 rows (still capped by transcript width) so widescreen
  screenshots use more of the window cleanly.
- `bun run check` green (627 tests, 0 warnings); binary rebuilt and installed at `~/.local/bin/kinoko`.
- NOT done: normal wheel scrolling without `Shift` (would require either disabling mouse clicks outside
  the menu or switching to an alternate screen with a virtual scrollback buffer).

## feat/psychedelic-rules: flowing psychedelic input bars while the model reads the initial prompt
- Added `src/tui/rule-glow.ts` (128 lines): `RuleGlowState` runs strictly during the run's initial
  prompt read (first `request_start` after submit until `first_token` / first delta / `retry` /
  `run_end`) with a smooth 320 ms bloom-in and a 600 ms tide-dissolve fade back to amanita red
  `rgb(232, 36, 36)`. Subsequent tool rounds within the same run stay calm red (no disco flicker).
  Two interfering truecolor HSL waves drift in counter-motion across the top rule (including `──`
  connectors between labels) and the bottom rule, settling back to plain `ANSI.amanita` with zero
  repaint overhead once work starts or idle.
- Wired into `src/tui/run-view.ts`, `src/tui/view.ts`, and `src/tui/app.ts`; also fixed `labelledRule`
  connector spacing for three simultaneous labels.
- Tests: `src/testing/tui/rule-glow.test.ts` (3 tests) + app integration test in
  `src/testing/tui/app.test.ts` (initial prompt blooms, fades to red on first token, later tool
  round stays plain red). `bun run check` green (631 tests, 0 warnings); binary rebuilt and
  installed at `~/.local/bin/kinoko`.
- Assumptions: branched off `feat/tui-batch` so the testable binary keeps the validated TUI fixes.

## Release 0.5.1
- Cut `feat/tui-batch` and `feat/psychedelic-rules`: terminal image previews (Sixel with adaptive
  256-colour median-cut + Floyd-Steinberg dithering, `CSI 16 t` cell sizing, truecolor half-block
  fallback), 10 s timed compaction note, and flowing psychedelic input bars while reading the
  initial prompt. Version 0.5.1 in `package.json` and `CHANGELOG.md`; `bun run check` green (631
  tests); rebuilt and reinstalled `~/.local/bin/kinoko`.
- NOT done: no protocol version change (none needed); the release workflow builds the five binaries.

## feat/omarchy-icon: bundle and install the Omarchy Agents mushroom icon
- Added `assets/kinoko.svg` (the transparent, tightly cropped mushroom mark from the Omarchy plugin)
  and `src/svg.d.ts`, imported as text into `src/omarchy-icon.ts` so the compiled `kinoko` binary
  carries the SVG directly with no extra release asset or download.
- `src/omarchy-icon.ts` (`installOmarchyIcon`): when Omarchy is present for the user, places
  `assets/kinoko.svg` atomically (skipping writes when already identical) into every user plugin
  cloned from `omarchy.agents` (and into a writable stock `omarchy.agents` dir if any). With
  `allowClone: true` (install time), if no user clone exists yet and stock `omarchy.agents` is
  read-only, runs `omarchy plugin clone omarchy.agents` asynchronously (with timeout and
  AbortSignal) before writing the icon, returning a non-fatal note if cloning cannot run (e.g.
  headless).
- Wired `kinoko --install-omarchy-icon` in `src/main.ts`, called on Linux from `install.sh` (with
  `|| true` so installs never fail), and wired non-cloning icon sync into `publishOmarchyUsage` in
  `src/omarchy.ts` so local rebuilds/startups keep existing clones up to date too.
- Tests: `src/testing/omarchy-icon.test.ts` (7 tests) + publish sync test in
  `src/testing/omarchy.test.ts`. `bun run check` green (639 tests, 0 warnings); binary rebuilt,
  reinstalled at `~/.local/bin/kinoko`, and `install.sh` verified end-to-end against a local HTTP
  server.
- NOT done: no Omarchy panel UI changes (such as the SAVED ONLINE API section), only the icon asset
  and its placement.
- Assumptions: on a fresh Omarchy install with only the root-owned stock `omarchy.agents`, cloning
  it via `omarchy plugin clone omarchy.agents` during `install.sh` is the sanctioned user-writable
  way to display `assets/kinoko.svg` without requiring `sudo`.

## feat/persist-thinking: remember the user's thinking level across restarts
- `src/config.ts`: added `loadSavedThinking` / `saveThinking` storing the chosen thinking profile
  name (`off | low | medium | high | extreme`) in `~/.kinoko/thinking.json`.
- `src/tui/thinking-level.ts`, `src/tui/app-options.ts`, `src/tui/app.ts`, `src/main.ts`: picking
  a thinking level from `/thinking` (TUI or phone/RPC) persists it to `~/.kinoko/thinking.json`.
  On startup (TUI and RPC), explicit CLI flags (`--reasoning-effort` / `--thinking-budget`) still
  win; otherwise the saved preference overrides the active profile's default, falling back to the
  active profile only when no saved preference exists yet.
- `src/profiles.ts`: `applyProfile` writes `profile.thinking` into `~/.kinoko/thinking.json` when
  present, so applying or reapplying a profile resets thinking to that profile's default; profiles
  without `thinking` leave the saved preference untouched.
- Tests: `src/testing/config.test.ts`, `src/testing/profiles.test.ts`,
  `src/testing/tui/thinking-level.test.ts`.
- NOT done: `print` mode intentionally ignores `thinking.json` (stays driven by config and CLI flags).
- Assumptions: storing the thinking profile name (rather than raw `reasoningEffort` in `config.json`)
  preserves `high` vs `extreme` and adapts budgets automatically across local and cloud endpoints.

## fix/context-window: read live context window from local endpoints at startup and on default save
- `src/providers/openai-compat.ts`: `windowOf` now also reads `max_model_len`, `context_length`,
  `max_context_length`, and `limit.context` in addition to `meta.n_ctx` and llama.cpp router args
  (still ignoring `n_ctx_train`).
- `src/main.ts`: on startup against a local OpenAI-compatible server (when `--context-window` was
  not explicitly passed on the CLI), queries `listModels` (1.5 s timeout) and uses the server's
  actual runtime `contextWindow` (e.g. `262,144` instead of falling back to the `128,000` default
  when `config.json` omits `contextWindow` or the server restarted with a different `n_ctx`).
- `src/tui/model-switch.ts`: pressing `D` in `/models` (`#makeDefault`) resolves the model's
  `contextWindow` via `host.discover` before writing `~/.kinoko/config.json` when the entry lacked
  one, and updates the live status bar if it is the active model.
- Tests: `src/testing/providers/openai-compat.test.ts` (new fields).
- NOT done: remote (non-local) endpoints are not probed synchronously at startup so startup never
  blocks on the network.
- Assumptions: for local servers (`isLocal`), the live endpoint's reported `n_ctx` is authoritative
  over `config.json` unless `--context-window` was explicitly passed on the command line.

## Release 0.5.2
- Cut `release/v0.5.2` on `main`: bundles `feat/omarchy-icon`, `feat/persist-thinking`, and
  `fix/context-window`. Version `0.5.2` in `package.json`, new `CHANGELOG.md` section,
  `bun run check` green (641 tests, 0 warnings), rebuilt and reinstalled `~/.local/bin/kinoko`,
  tagged `v0.5.2` and pushed to `origin`.
- NOT done: no protocol version change needed.


## feat/kino-runtime: port Kinoko 100% natively to the Kino JavaScript runtime
- `src/kino.d.ts`: added complete ambient TypeScript declarations for `Kino.*` (`Kino.file`, `Kino.write`, `Kino.spawn`, `Kino.serve`, `Kino.listen`, `Kino.connect`, `Kino.Image`, `Kino.Glob`, `Kino.CryptoHasher`, `Kino.hash`, `Kino.which`, `Kino.sleep`, `Kino.main`, `Kino.version`).
- Ported all 39 production modules across `src/`, `src/tools/`, `src/tui/`, and `src/serve/` from `Bun.*` / `from "bun"` to native `Kino.*` APIs (zero `Bun` references in production code).
- `src/main.ts`: `systemLine()` now reports `runtime: Kino ${Kino.version}` so the model knows its runtime without guessing, and `kinoko serve` spawns uncompiled `.ts` children via `[process.execPath, "run", Kino.main]`.
- `package.json` & `AGENTS.md`: updated `start` (`kino run src/main.ts`) and `build` (`kino build --compile --outfile kinoko-out/kinoko src/main.ts`, pure Kino without `--compat-bun`).
- `bunfig.toml` & `src/testing/kino-preload.ts`: minimal test-only preload mapping `Kino` to `Bun` so all 77 `bun:test` files continue to pass until `kino test` exists.
- Verified: `bun run check` (lint, `tsc --noEmit`, `tsc --noEmit -p src/serve/lab`, 641 tests / 0 failures / 0 warnings), compiled `kinoko-out/kinoko` natively with Kino in ~26 ms, verified live RPC and print modes, and installed `~/.local/bin/kinoko`.
- NOT done: `src/testing/` still runs on `bun test` (no `kino test` runner yet); `Kino.serve` server-side TLS (`lan` HTTPS listener in `kinoko serve`) is not yet implemented in `kino-runtime` (Tailscale/localhost HTTP+WS and Unix socket terminal linking work natively).
- Assumptions: keeping `src/testing/` on `bun test` via `bunfig.toml` preload preserves 100% of the existing 641-test suite while production code and compiled binary are 100% pure Kino.

## feat/jesuscript: migrate Kinoko to JesuScript (.king) and fix runtime/language bugs
- Migrated the whole source tree, tests, examples and scripts from `.ts` to JesuScript `.king`
  (ambient declarations `src/kino.d.ts` and `src/svg.d.ts` remain `.d.ts` for optional TypeScript checks).
  Rewrote relative import specifiers to `.king`, switched tests to `kino:test` and `Kino.*` APIs, removed
  `bunfig.toml`/`src/testing/kino-preload.ts`, and updated `package.json` scripts (`start`, `build`, `test`
  and `check` use `kino` on `src/main.king`). Updated AGENTS.md, README.md and key docs.
- Extensions: loader and catalog prefer `name.king` / `name/index.king` and stay backward-compatible with
  legacy `name.ts` / `name/index.ts`; installs filter both `.test.king` and `.test.ts`; `main.king` picks
  the existing entry when reloading an extension and detects compiled vs source runs via `Kino.argv[0]`.
- Kinoko Lab: page files are `.king`, `machines.king` links to `.king` sources, the page HTML points at
  `page/main.king`, and the lab-only `tsconfig.json` (no `.ts` inputs left) was removed.
- Search: removed the blocking synchronous `kino:code.grep` content path from the search backend so
  AbortSignal and token-budget early exit stay first-class (rg streaming or the Kino file-glob fallback).
- Kino runtime fixes (in ~/Projects/kino-runtime, rebuilt and installed): `kino_test.js` now runs module-level
  beforeAll/afterAll when matching tests live in nested describe suites; `kino test` exits even when tests
  leave handles open; `node:fs(.promises)` `access`/`accessSync` honor F_OK/R_OK/W_OK/X_OK via `libc::access`;
  `node:fs/promises cp` honors `filter`; HTTP responses keep arbitrary status codes/reason phrases instead of
  falling back to 200 OK; `Request.headers` snapshots its headers so they remain readable after the handler.
- JesuScript language fixes (in ~/Projects/jesuscript): fixed enum/comment/collision and duplicate-merge
  handling; template expressions and angle type assertions; namespace self-references, merging, abstract
  exports and destructuring; constructor parameter properties with comments/defaults; import rewriting that
  ignores `.import`/object keys and prefers files over `index.king`; Node/Deno loaders for `index.king` and
  query/hash suffixes plus Deno wrapper `Deno.args`; Unicode identifiers. All 54 node tests, 6 conformance
  fixtures and the 8-runtime matrix pass.
- Tests: `kino test src/testing` 645 pass / 0 fail; `bun run check` green; `kino build --compile` produced
  `kinoko-out/kinoko`, verified `--version`, print mode with a `.king` extension, rpc startup and serve startup.
- NOT done: GitHub release/check workflows still invoke Bun build/test and need a Kino setup step; Kinoko Lab's
  browser page is not re-bundled by Kino's HTML handling (existing Kino limitation); no migration of the
  separate kinoko-extensions repo (legacy `.ts` extension loading is kept).
- Assumptions: keeping `.d.ts` ambient files and `tsconfig.json` is useful for optional editor/tsc checks even
  though kinoko itself now runs from `.king` sources on Kino; extension discovery supports both old and new files.

## feat/backend-stats-refresh: live tokens/s refresh and idle/endpoint cleanup
- `src/tui/backend-stats.king`: polls `/metrics` every 1 s (timeout 1.5 s), reads llama.cpp's
  `predicted_tokens_total` counter to diff the real-time rate (falling back to
  `predicted_tokens_seconds` as the last reported speed), marks the last rate as `~` when the
  counter stops moving (idle/end of run), resets state and clears the status line immediately on
  endpoint change or when the backend stops answering. `watchBackendStats` accepts an optional
  interval for tests; it ignores in-flight answers after stop or an endpoint switch.
- `src/tui/model-switch.king` + `src/tui/app.king`: switching to a different endpoint clears the
  old endpoint's stats at once (`endpointChanged` -> `setBackendStats(undefined)`).
- Tests: `src/testing/tui/backend-stats.test.king` (llama.cpp counter + speed read, watcher
  live -> idle `~` -> endpoint switch clears -> new Strata live/idle -> failure clears, 1 s
  interval) and `src/testing/tui/app.test.king` (endpoint switch drops old tok/s). `bun run check`
  green (647 tests, 0 warnings).
- NOT done: no config knob for the interval; speed-only Prometheus metrics without a counter
  (unusual llama.cpp variants) keep the reported value as live until the endpoint changes.
- Assumptions: branch based on `feat/jesuscript` (the `.king` migration is not in `main` yet);
  polling every second is cheap for a local `/metrics` request and stays non-blocking/abortable.

## feat/typescript: migrate Kinoko back from JesuScript (.king) to TypeScript (.ts)
- Migrated all 210 `.king` files (source, tests, examples, scripts) back to `.ts`, rewrote
  relative imports and active doc references to `.ts`, restored the Lab-only
  `src/serve/lab/tsconfig.json`, and switched the test suite to `Kino.*` APIs.
- Removed every Bun runtime/test reference: tests import `kino:test` with `Kino.serve`,
  `Kino.sleep`, `Kino.file`, `Kino.write` and `Kino.spawnSync`; the search backend's fallback is
  `"kino"` (`KINOKO_RG_BACKEND=kino`); extension dependency installs run `kino install`; deleted
  `bunfig.toml`, `src/testing/kino-preload.ts`, `bun.lock` and `@types/bun` (replaced by
  `@types/node` + Kino ambient declarations including `kino:test`); `package.json` scripts use
  `kino run` / `kino test` with no `--compat-bun`.
- Removed the JesuScript-specific dual-extension support from `src/catalog.ts`, `src/ext-load.ts`,
  `src/ext.ts`, `src/main.ts`, and the related dual-format tests; extension loading is `.ts` /
  `index.ts` only again. Preserved current improvements: backend stats poll every second with idle
  rate marking and endpoint-change cleanup, search without the blocking synchronous `kino:code`
  content backend, and the expanded test-suffix install filter in catalog.
- Active docs, README, AGENTS and the check/release workflows now use Kino only: workflows install
  Kino from `LaraGuardiola/kino-runtime`, run `kino install` / `kino run check`, and build each
  release target natively with `kino build --compile` (the release matrix now runs per OS/arch).
  Historical records (`docs/PROGRESS.md` earlier entries, `docs/phases/`, `strata-probe.txt` and the
  unrelated harness benchmark note) keep their original Bun mentions as history.
- Checks: `kino run check` green (645 tests, 0 failures, 0 warnings). Rebuilt and reinstalled
  `kinoko-out/kinoko` -> `~/.local/bin/kinoko` (`kinoko 0.5.2`).
- NOT done: external `kinoko-extensions` repo untouched; legacy external `.king` extensions are no
  longer loaded.
- Assumptions: JesuScript and Bun support are intentionally dropped entirely in this repo (no
  `.king` or Bun extension, catalog, test, runtime or source-run branches remain). CI assumes the
  Kino runtime source is reachable at the `LaraGuardiola/kino-runtime` URL documented in README.

## Release 0.5.3
- Bumped `package.json` to `0.5.3` and added the `CHANGELOG.md` section for the Kino-only
  TypeScript migration, removal of Bun/JesuScript support, and the live backend speed refresh.
- Stabilized the Telegram bridge approval test to read the `sendMessage` call instead of
  racing the next `getUpdates` poll.
- `kino run check` green (645 tests, 0 warnings); rebuilt and reinstalled
  `kinoko-out/kinoko` -> `~/.local/bin/kinoko` (`kinoko 0.5.3`).
- NOT done: no protocol version change needed; release not merged or tagged yet.

## Release 0.6.0
- Bumped `package.json` to `0.6.0` and added the `## 0.6.0` `CHANGELOG.md` entry covering the
  100% Kino ecosystem migration (`kino-lint` via `kino.json`, `kino fmt`, full `src/kino.d.ts`,
  Mycelium AOT validation), the native `kino:db` + Post-Quantum `X25519-ML-KEM-768` storage layer
  (`src/db/` + `docs/ecosystem-db-serve-plan.md`), and removal of the legacy Anthropic provider
  and `CLAUDE.md` fallback.
- Verification: `kino-lint src` (0 errors, 0 warnings), `tsc --noEmit`, `tsc --noEmit -p src/serve/lab`,
  and `kino test src/testing` (633 pass, 0 fail across 76 files).
- Next: wire `src/db/` (`KinokoDB` + `migrateJsonlSessions`) into live `src/session.ts` and
  implement Hub-First `kinoko serve` per `docs/ecosystem-db-serve-plan.md`.

## feat/db-sessions-hub: db/memory CLI, memory tools, Hub-First readiness & flags
- Added `src/db/cli.ts`: `runDbCommand` (`stats [--plain]`, `migrate [--wipe]`, `rekey`, `backup <dest>`, `studio [--port 4200]`) and `runMemoryCommand` (`list`, `search`, `save`, `delete`) with lazy `KinokoDB` loading and a clear message when run outside Mycelium AOT.
- Added `src/tools/memory.ts`: `memoryTools()` exporting `memory_save` and `memory_search` following `Tool` in `src/types.ts`, with graceful V8 fallback when `Kino.Database` is absent.
- Added `src/serve/auto.ts`: `hubSocketPath`, `hubPidPath`, and `isHubAlive` checking `$XDG_RUNTIME_DIR/kinoko/hub.sock` -> `~/.kinoko/serve.sock`, `serve.pid`, `process.kill(pid, 0)`, and optional `serve-info.json`.
- Wired `--no-serve`, `--standalone`, `--ephemeral`, `--plain`, and `--db <path>` into `src/args.ts`, and `db` / `memory` subcommands + usage lines into `src/main.ts`.
- Added `src/testing/db/ecosystem.test.ts`; verified `kino-lint`, `tsc`, `kino test src/testing`, and end-to-end `mycelium run src/main.ts db|memory` commands against a temporary `HOME`.
- NOT done: full `Session` persistence migration (`src/session.ts` -> `KinokoDB`), automatic hub daemon spawn on TUI startup, and adding `memoryTools()` to `defaultTools()`.
- Assumptions: `kino:db` requires Mycelium AOT (`mycelium run` / `mycelium build`), so V8 `kino test` imports `store.ts` lazily only when `Kino.Database` exists.

## Release 0.7.0 — DONE
- Done: Post-Quantum DB-backed sessions (`src/session.ts` ↔ `KinokoDB` with FTS5 + lazy JSONL migration + backward-compatible fallback), `kinoko db` / `kinoko memory` CLI subcommands (`src/db/cli.ts`), `memory_save` / `memory_search` tools (`src/tools/memory.ts`), Hub-First helpers (`src/serve/auto.ts` + `~/.kinoko/hub.json` + `ensureHubRunning`), real-time WebSocket pub/sub `/ws` + `GET /api/hub/status` (`src/serve/server.ts`), CLI flags (`--db`, `--plain`, `--ephemeral`, `--no-serve`, `--standalone`), synced `src/kino.d.ts` (Batch 9–10 types), compiled natively with Mycelium AOT (`mycelium build`).
- Verification: `kino-lint src` (0 errors, 0 warnings), `tsc --noEmit` & `tsc --noEmit -p src/serve/lab` (0 errors), `kino test src/testing` (651 pass, 0 fail).

## fix/tui-rendering-0.7: Mycelium core fixes for the 0.7.0 AOT TUI
- Fixed the Mycelium AOT semantics that broke the TUI built with `mycelium build` (0.7.0): regex `String.split` capture groups/limits/empty-match rules, `startsWith`/`endsWith`/`includes` position args (ANSI width parsing), `Number.toLocaleString` (`undefined/undefined tok`), `String.lastIndexOf`/`normalize`/`toLocale*Case`, `slice` vs `substring`, `trim` BOM, code-point iteration (`codePointAt`/`fromCodePoint`/`fromCharCode`) for emoji widths, `Date.toLocale*String`, URI encode/decode, and `parseInt`/`parseFloat` edge cases.
- Verified `tests/mycelium/run.sh` (new `tui_fixes.ts` suite), `cargo test -p mycelium-runtime --release` (61 pass), `kino run check` (651 pass, 0 warnings), and tmux screen diffs between V8 and AOT (startup, slash menu, emoji input, `/sessions`, `/profile`, `/thinking`, `/models`, error band) identical.
- Rebuilt and reinstalled via `mycelium build src/main.ts -o kinoko-out/kinoko` -> `~/.local/bin/kinoko` (`kinoko 0.7.0`).
- NOT done: full Unicode normalization for `String.normalize` (returns input unchanged; smart quotes already mapped by the edit tool), Intl/locale nuances in Date formatting, V8 UTF-16 string indexing (Mycelium stays code-point indexed), and unrelated AOT gaps from the audit (`Function.call/apply/bind`, JSON replacer/indent, prototype methods).
- Assumptions: 0.7.0's broken binary was the Mycelium AOT build; 0.6.0 shipped with V8 (`kino build --compile`). A running `kinoko serve` keeps the old binary until restarted.

## Release 0.7.1
- Bumped `package.json` to `0.7.1` and added the `## 0.7.1` `CHANGELOG.md` section covering the Mycelium AOT TUI fixes (regex split captures/limits, ANSI position args, `toLocaleString`, `lastIndexOf`, `slice`/`substring`, trim BOM, emoji code points, Date/URI/parse fixes).
- Merged `fix/tui-rendering-0.7` and `fix/mycelium-tui-rendering` into their `main` branches; rebuilt the release workspace (`kino` V8 + `mycelium` + Kino tools) and Kino/Mycelium AOT Kinoko binary.
- Verification: `kino run check` (651 pass, 0 warnings), `cargo test -p mycelium-runtime --release` (61 pass), `tests/mycelium/run.sh` green, TUI V8 vs AOT screen diffs identical; installed `kinoko 0.7.1` to `~/.local/bin/kinoko`.
- NOT done: GitHub release workflow still installs `kino-runtime` from `LaraGuardiola/kino-runtime`, which does not exist publicly, so CI runs continue to fail at that step (same as 0.7.0).

## feat/tui-blood: Kinoko interactive TUI in Blood (`pkgs/tui`)
- Implemented the Blood TUI package on `core`, `kterm`, `render`, `store` and the `agent`
  boundary: `App` state + 33ms live-region rendering loop (`run_tui`, `run_tui_state`),
  scrollback/transcript, streaming markdown/thinking/tool blocks (output, edit diff and write
  code panels, images as half blocks/sixel), rule glow, marker, sprout compaction note, queue
  and interruption semantics (Enter/steer, Alt+Enter follow-up, Esc, Ctrl-C ladder, Ctrl-D,
  Alt+Up/Alt+X/Alt+C, Shift+Enter/Ctrl-J, Ctrl-V, Ctrl-T, Ctrl-O), slash menu/pages
  (thinking, models/add-provider, extensions/skills, profile, sessions, jobs, copy, help,
  clear, new, fork, compact, shell, quit), @ file picker, side panel (todos + git changes),
  approvals (y/n/a/Esc), startup/mushroom panel with capabilities refresh, replay, model
  health check, backend stats/status line, extension commands/keys and hub link service.
- Added the `TuiHost` service + `TuiHub` service as the thin boundary for root main; documented
  `run_tui(TuiOptions) -> u8` exit behavior in `pkgs/tui/src/main.blood`. Added
  `Dep { name: "kinoko_term", allow_ffi: true }` to `pkgs/tui/package.blood` so lint accepts the
  transitive terminal FFI edge.
- Tests: 47 Blood tests in `pkgs/tui/src/tui_tests.blood` and `app_tests.blood` (pure rendering,
  menus, panels, replay, files, backend stats, mushroom art and headless App flows).
- Verification: `blood check pkgs/tui` ok; `blood test pkgs/tui/src --engine native --release`
  47 pass / 0 fail; `blood lint pkgs/tui` exit 0, 0 warnings (204 advice); `blood build tui.main`
  ok. Default dev native test link fails outside this package with the pre-existing std archive
  TLS symbol mismatch, so tests were run in release native mode.
- NOT done / blockers: root `src/main.blood` still needs to provide a `TuiHost` layer wiring the
  concrete Agent/store/shell (agent API is in progress); the host layer should keep `discover`,
  `models`, `paste_image` non-blocking (spawn/async) for the strictest interruption guarantee.
  Built-in click-expansion redraws the transcript from an App-side copy because kterm/render
  `SourceKind` has no per-block redraw callback; this clears/reprints the screen on toggle.
  Inline code block folding uses render's state, not yet wired to clicks in the App.

## feat/tui-blood: root TUI host wiring (`src/tui_host.blood`)
- Added concrete root adapters in `src/tui_host.blood`: `HostConfig`/`HostState`, `TuiHost.Kinoko`
  (Agent/store/config/catalogs/extensions/skills/profiles/sessions/models/discovery/backend
  metrics/clipboard/images/shell handover/Telegram settings/files/capabilities/farewell/link JSONL),
  `TuiHub.Kinoko` (Unix socket link to `~/.kinoko/serve.sock` polled from `poll_events`),
  `ExtUiHost.Kinoko` (queues extension messages for the worker) and `CommandActions.Tui` (phone/RPC
  slash commands). Added `host_run_tui(HostConfig) -> u8` which builds the shared state, provides
  the layers, runs `host_worker_loop` in a `scope`, stops/joins it and releases state; lower-level
  `host_state_new`/`host_state_share`/`host_worker_loop`/`host_startup_parts`/`host_tui_options`
  remain available for a caller-owned scope.
- Added `src/testing/tui_host_tests.blood` (3 tests): helper/URL/model-window/JSON/image mapping,
  `ExtUiHost` queue+status, state options/socket path/commands, no-model refusal.
- Verification in an isolated copy of the workspace/package with expanded root deps:
  `blood check` ok; `blood test src/testing/tui_host_tests.blood --engine native --release`
  3 pass / 0 fail; `blood lint src/tui_host.blood src/testing/tui_host_tests.blood` has no
  warnings except expected `unwired_export` for public root entrypoints while `src/main.blood` is
  still a stub.
- NOT done / assumptions: root `package.blood` still needs `tui`, `kinoko_term`, `render`,
  `http` (`source: .Blood`) and `integrations` dependencies + grants before the root package
  compiles with this file; `src/main.blood` must construct `HostConfig` and call `host_run_tui`
  (or wire the lower-level helpers). TUI surface gaps remain: no initial saved-model list/status
  channel, no host reset callback for `/new` from a phone/linked command, no extension status text
  in the TUI, and link sends are best-effort non-blocking. The new file is larger than the ~300
  line guideline because the follow-up scoped the wiring to one new root file.

## feat/blood-root-main: Blood root entrypoint and mode wiring
- Added `src/main.blood` and helpers (`src/main_support.blood`, `src/print_mode.blood`,
  `src/rpc_actions.blood`): version/icon/serve/db/memory subcommands, argument/config/model/session
  setup (last-added fallback, no-model handling, session lookup/continue, live local context-window
  discovery, saved/configured/resumed model selection, profile/thinking/auto-approve initialization),
  extension slash commands and loading, print/RPC/TUI mode dispatch, signal handlers (INT abort,
  TERM/HUP kill jobs + exit 143/129), RPC command actions/lifecycle, and TUI host state/config.
- Root package wiring: added `sse`, `integrations`, `db`, `tui`, `kinoko_term`, `render`, `server`,
  `http` and `http.tls` dependencies; added root `.` to workspace members; exported
  `kinoko_db.run_cli`; added initial saved models and extension status/commands to the TUI host
  surface; updated `tui_host.blood` with session route for new TUI sessions, skill refresh, session
  model persistence on model switch, and `host_run_tui_state`.
- Tests: added `src/testing/main_setup_tests.blood` (2 tests); `blood check` ok; full
  `blood test --engine native --release` 452 pass / 0 fail; new/modified files have zero lint
  warnings (the 10 remaining workspace lint warnings are pre-existing in other root/package files);
  built `kinoko.main` and smoke-tested `--version`, no-model error, unknown extension slash,
  extension `/hello`, print mode with a fake SSE server, `--continue`/`--session`, RPC
  `get_state`/`get_commands`/`thinking`/`new`, `db stats`, `memory list`, `serve` health + `/lab`,
  and TUI startup under a pty.
- NOT 1-1 / assumptions: DB-backed sessions are not wired because Blood's agent writes through
  `store.session.Session.append`, which rejects the `.Db` backend (DB CLI works; non-ephemeral
  sessions fall back to JSONL; ephemeral uses memory); `serve` child command assumes the compiled
  binary (`[self]`), while `blood run src/main.blood serve` cannot respawn itself; TUI shell
  hand-over still runs while kterm raw mode is active; extension markdown fence renderers are not
  connected to the TUI host surface; TUI SIGINT from outside is handled as agent abort rather than
  an app ctrl-c key.

## feat/written-in-blood: extension fence/math renderer service hooks
- Added `render.FenceHooks` (`default FenceHooks.None`) and service-driven Markdown APIs:
  `render_inline_hooked`, `render_markdown_hooked`, `markdown_text_hooked`,
  `render_table_hooked`, plus `md_check_drawn` width validation shared with callback hooks;
  existing callback APIs stay unchanged and math-inline uses width `1000`.
- Added `render.FenceHooks.Kinoko` (`needs { ExtHost }`, forwarding to `ExtHost.render`) and
  provided it in `host_run_tui_state`; propagated `needs { render.FenceHooks }` through TUI
  finalized blocks, replay, input and run paths. Updated TUI tests to provide
  `render.FenceHooks.None` and added a hooked `TuiTestFenceHooks` test covering finalized
  assistant output and replay, including fence, math, inline-math in tables and fallback cases.
- Verification: `blood check` ok; `blood lint` exit 0, 0 warnings; full
  `blood test --engine native --release` 457 pass / 0 fail; built `kinoko.main` release to
  `kinoko-out/kinoko`, smoke-tested `--version` and isolated no-model print mode, installed
  `~/.local/bin/kinoko` (`kinoko 0.7.1`).
- NOT done / assumptions: live-region streaming keeps the existing `format_block` callback path;
  hooks apply to finalized assistant/markdown blocks and replay. `render.FenceHooks` is
  synchronous and delegates extension rendering to `ExtHost.render`; no new RAG/agent features.

## feat/written-in-blood: Kinoko migrated from Kino/TypeScript to Blood — DONE

- Replaced the Kino + strict TypeScript codebase entirely with a Blood workspace (`workspace.blood`,
  `package.blood`, `pkgs/*/package.blood`): core types/protocol JSON, agent loop (abort/steer/follow-up,
  guards, compaction, approvals, jobs, extensions hooks, retries), OpenAI-compatible SSE provider,
  six tools + memory tools, renderer (markdown/code/tables/diffs/trees/extension fence+máth hooks),
  raw TUI, `serve` hub (HTTP/WebSocket protocol v1, devices/pairing, LAN TLS, Tailscale, Telegram,
  voice/speech, uploads, projects, QR, embedded Kinoko Lab assets/JS page), config/store/sessions,
  CLI (`tui`|`print`|`rpc`|`serve`|`db`|`memory`|`session`), extension system (Blood executable
  JSONL protocol with registry/hooks/tools/commands/renderers/keys/live reload), Omarchy usage/icon,
  shell helpers and docs/CI/install workflows. Removed all old `.ts`/Kino files, configs and tests.
- KinokoDB post-quantum layer in Blood: pure-Blood ML-KEM-768 (FIPS 203, verified against OpenSSL/
  `cryptography` vectors) + X25519-ML-KEM-768 hybrid KEM and `KPQ1` seals; `KBDB` encrypted container
  over an in-memory SQLite image with chunk AEAD (AES-256-GCM/ChaCha20-Poly1305), passphrase
  PBKDF2-HMAC-SHA512, identity file `~/.kinoko/identity.pq.json`, modes `private-pq`/`passphrase`/
  `ephemeral`/`plain`, schema/FTS5/memory ranking with local hashed embeddings + cosine RRF,
  stats/migrate/backup/rekey/vault/studio CLI, lazy project JSONL import for DB routes, DB-backed
  sessions end to end, and a sibling `.lock` advisory lock serializing whole-image container
  read/modify/write across processes.
- Verification: `blood check` ok; `blood lint` exit 0 / 0 warnings; `blood test --engine native --release`
  460/460; `blood build kinoko.main -o kinoko-out/kinoko`; smokes: `--version`, no-model/usage errors,
  extension `/hello`, print mode against fake SSE, `--session`/`--continue` JSONL and DB routes
  including lazy migration, RPC `get_state`/`get_commands`/`thinking`/`new`, `db`/`memory`/`session`
  CLI and PQ roundtrip/rekey/tamper tests, `serve` `/v1/health` + `/lab` + embedded assets from `/tmp`,
  TUI startup/keys/rendering under PTY.
- NOT done / unavoidable changes: legacy TypeScript `.ts` extensions are skipped (Blood cannot
  dynamically import JS/TS; extensions must be ported to `index.blood` per `src/ext_plugin.blood`);
  old Kino `KNDB` database files are not binary-compatible with the Blood `KBDB` container (export via
  JSONL/`db migrate`); `serve` child agents assume the compiled `kinoko` binary (source-run
  `kinoko serve` cannot respawn itself); encrypted store writes whole-image snapshots under a lock
  rather than a page-level SQLite VFS; Blood's TLS/crypto are pre-alpha/unaudited; Windows CI is
  experimental under Blood. Old history entries above describe the Kino/TS era.

## feat/written-in-blood: fix TUI catalog/integrations loading and glow/stream freeze

- TUI catalog pages now load asynchronously through `TuiHost` (`CatalogLoad`/`CatalogListing`,
  local snapshot first then repository refresh); empty GitHub catalogs show
  `nothing in <repo> yet` instead of staying on `fetching …`. Legacy `.ts` extension catalog
  entries remain skipped per Blood-only extension rule.
- Integrations page now reads `integrations.json` state via `TuiHost.integrations_state()` so
  Telegram pairing/toggles reflect disk immediately instead of stale defaults.
- Fixed `rule_glow` hang: `sin_approx`/`frame_mod` no longer loop over epoch-scale phase values
  (`std.f64.sin` + floor-based frame reduction); verified `Say OK` → `OK` with qwen4/SSE.
- Switched TUI/serve HTTP client from fail-closed `Client.Live` to `Client.Reactor` allowing
  local HTTP/private IPs, restoring model stats/discovery and Telegram calls.
- Verification: `blood check` ok; `blood lint` exit 0 / 0 warnings; 460/460 tests; rebuilt and
  installed binary; tmux smokes for `/skills`, `/extensions`, `/integrations` with paired
  Telegram state, and qwen4 streaming.
- NOT done / assumptions: extension catalog repo currently has only legacy TS extensions, so
  the Blood extensions page is intentionally empty; no new extension support added.

## feat/written-in-blood: extension parity — all catalog extensions ported to Blood

- Core extension host: per-extension `timeout_ms` registration, `background` action +
  `ExtUiHost.background` (starts a tracked host job for delegate), host process `pid` in every
  request, and an extension daemon action queue (`ExtHost.set_ui_queue`/`ui_queue`; request JSON
  `ui_queue`). The TUI host drains `~/.kinoko/ext-ui-queue-<cwdhash>.jsonl` (rename-drain, then
  `send`/`status`/`log` actions) from `poll_events`, so long-lived extension processes (voice) can
  prompt/status asynchronously without blocking the loop.
- Ported all 15 catalog extensions to standalone Blood extension packages in the
  `kinoko-extensions` worktree branch `feat/blood-extensions` (`~/Projects/kinoko-extensions-blood`):
  check-early, cliamp, delegate, github, herdr, latex, memory, mermaid, notify, permission-gate,
  plan-mode, telegram, vision, voice, web. Each folder has `index.blood`, `package.blood` (+
  `package.lock` where it uses Blood's `regex`/`http` packages) and copied `protocol.blood`;
  legacy TS files remain for reference.
- Voice architecture: stateless protocol bridge + `--voice-daemon` controller + `--voice-mic`
  VAD/WAV worker + `--voice-stt` worker + `--voice-speaker` worker, coordinated by JSONL files
  and the host `ui_queue`; daemon exits when its host kinoko process dies. Supports command and
  HTTP STT/TTS, wake word, follow-up window, echo drop, `/voice` commands, autostart, and VAD
  overrides from `voice.json`; per-sentence `pw-play` (not overlapped) and parsed-but-unused
  `bargeInMs` are assumptions.
- Verification: kinoko `blood check` ok; `blood lint` exit 0 / 0 warnings; `blood test --engine
  native --release` 461/461; every extension folder `blood check`/`blood lint` ok and builds
  standalone; `mermaid` 12, `web` 15, `voice` 9 Blood tests pass; temp-HOME TUI loads all 15
  extensions, `/memory add` works, `/voice` reports status, fake STT/VAD voice flow sends a
  spoken prompt as `steer_now` and sets `● listening`, and the daemon exits after the TUI exits.
  Rebuilt and installed `~/.local/bin/kinoko`; Blood files installed in `~/.kinoko/ext`.
- NOT done / assumptions: `feat/blood-extensions` is not merged/pushed to the catalog repo yet
  (all 15 are installed locally in `~/.kinoko/ext`); the unmerged `feat/skydive` branch was not
  ported; legacy `.ts` sources remain alongside Blood; voice barge-in volume ducking is not
  implemented.

## feat/written-in-blood: fix transcript reflow on resize and startup extension discovery

- Renderer resize: transcript blocks now retain their raw `source` (assistant Markdown, system,
  thinking, replay blocks) and tool blocks retain their `ToolView`; on a width change `App.resize`
  redraws the transcript at the new width (`redraw_transcript`), so code panels, assistant
  Markdown, thinking and tool output all reflow together instead of only thinking stretching via
  terminal reflow. Capabilities rewrites update the stored transcript source too. Added an App
  test for width-change reflow and `blood test` is now 462/462.
- Startup `Extensions: none`: extension compilation now falls back to `~/.blood/bin/blood` or
  `~/.local/bin/blood` when `blood` is not on `PATH` (GUI/Omarchy launches), so Blood extensions
  compile and appear in the startup panel in minimal environments. Verified with `PATH=/usr/bin:/bin`
  in a temp HOME: the enabled extensions appear in `[Capabilities]`.
- Verification: `blood check` ok; `blood lint` 0 warnings; 462/462 tests; rebuilt and installed
  `~/.local/bin/kinoko`; tmux resize from 100→150 columns re-renders the Python code block and
  tool output wider.

## fix/extensions-runtime: tool dispatch, mermaid fit/labels and cache invalidation

- Extension tools were listed in the agent's tool specs (`root_sync_agent_tools`) but
  `agent.ToolHost.Kinoko` only knew the six core tools, so every extension tool call returned
  `ERROR: unknown tool <name>` (this was why the `memory` tool failed). Added
  `ToolHost.WithExtensions` in `src/main_support.blood` (core tools first, then
  `ExtHost.run_tool`, unknown otherwise) and provide it in print/TUI/RPC branches; added a test
  for extension tool dispatch plus unknown-tool fallback (`blood test` now 463/463).
- Mermaid renderer: compact layout attempts now tighten gaps/labels and drop group frames before
  falling back to an edge list, so diagrams (including the 24-node architecture) draw boxes at
  typical transcript widths (84+ columns instead of only 180+); labels wrap at `/`, `_`, `-`,
  `.`, `,`, `:` before cutting mid-word (no more `pkgs/integrati ons`). Direct extension checks:
  `/tmp/arch.mmd` now produces boxes from 74 columns up; TUI rendering keeps ANSI colors.
- Extension cache: `ext_load.compile_blood` now hashes every non-test `.blood` file in a folder
  (not just `index.blood` + `package.blood`), so updating helper files (mermaid graph/labels,
  voice modules, etc.) invalidates the cached binary.
- Verification: `blood check`, `blood lint` 0 warnings, 463/463 tests; extension mermaid
  check/lint/tests/build ok; rebuilt and installed `~/.local/bin/kinoko`; updated mermaid copied
  into `~/.kinoko/ext` and registry. `REPORTS.md` left untracked as the owner's report.

## fix/unicode-highlight-click: Vue crash and replayed click-to-expand

- Crash on a Vue answer at 190 columns (`utf8_boundary` in `find_sub_from`): callers passed
  byte offsets inside multibyte chars (e.g. `→`), and `find_sub_from` sliced from them. It now
  uses `floor_char_boundary` + `find_from` with absolute offsets; `markdown.md_find_opt` is
  hardened the same way. A highlight fuzz pass also found `shell_var_end` returning a relative
  offset for quoted `${...}`, which could bounds-fail in `string_run`; fixed to absolute.
- Click-to-expand in replayed/resumed sessions: `replay_blocks` keyed tool blocks as `tool|<id>`
  while `click_block`/`toggle_tool` require the `tool:<id>` key; replay now emits `tool:<id>`.
  `mouse_enable` also enables 1000/1002 tracking and `Renderer.clear` resets `rows_out`.
- Tests: added Unicode-punctuation highlight/markdown-fence and braced `$VAR` assertions plus
  replay key check; `blood check`, `blood lint` 0 warnings, 463/463 tests, 8000-line highlight
  fuzz; rebuilt and installed `~/.local/bin/kinoko`. Repeated the Vue composables prompt at 190
  columns with the real extensions: survived to IDLE.

## fix/diff-stack-narrow: edit diffs go vertical on narrow screens

- Raised the split-diff breakpoint (`render.SPLIT_DIFF_MIN`) from 100 to 150 columns. A
  fullscreen terminal still shows old/new side by side; a half-screen terminal (~110 columns in
  the user's foot setup) now uses the unified one-column view so removed/added lines accumulate
  vertically. Resize already redraws stored tool sources, so an open edit block reflows between
  both layouts when the window narrows/widens.
- Added a regression test: side-by-side at `SPLIT_DIFF_MIN`, stacked at `SPLIT_DIFF_MIN - 1`,
  and an App resize from wide to narrow that redraws the stored edit diff stacked.
  `blood check`, `blood lint` 0 warnings, 464/464 tests; rebuilt and installed `~/.local/bin/kinoko`.
- Assumption: 150 columns is the threshold separating fullscreen split from narrow stacked; no
  manual toggle was added.

## Release 0.8.0
- Bumped `package.blood` (root and package manifests) and `src/version.blood`/defaults to `0.8.0`; added the `## 0.8.0` CHANGELOG section covering the Blood migration, KinokoDB, extension host, TUI/resize/click/highlight fixes and compact diffs/Mermaid.
- Merged `feat/written-in-blood` into `main` and the `release/v0.8.0` bump branch into `main`; tagged `v0.8.0`.
- Verification: `blood check`, `blood lint` (0 warnings), 464/464 tests; rebuilt and installed `~/.local/bin/kinoko` (`kinoko 0.8.0`).

## fix/tui-profiles: the /profile page loads its profiles

- The TUI's `/profile` page showed `reading…` forever: `App.profiles` was never populated by the
  root host (only tests called `set_profiles`). `HostState` now builds `tui.ProfileRow` entries from
  `store.profiles.read_profiles` plus the current profile marker and passes them in `TuiOptions`;
  `App.new` copies them into `App.profiles`. The empty fallback is `no profiles` instead of
  `reading…`.
- Added tests: host rows from built-in profiles with the active profile marked
  (`src/testing/tui_host_tests.blood`) and the profile page rendering `TuiOptions.profiles` without
  `reading…` (`pkgs/tui/src/app_tests.blood`).
- Verification: `blood check` ok; `blood lint` exit 0, zero warnings (advice-only lines remain in
  unrelated files); `blood test --engine native --release` 466/466 with `~/.blood/bin` on PATH;
  rebuilt and installed `~/.local/bin/kinoko`; tmux test with a temp HOME shows all six profiles
  under `/profile`.
- Assumption: the profile list is snapshotted at TUI startup (and current flags update after
  applying one); edits to `~/.kinoko/profiles.json` while kinoko is running are picked up on the
  next launch.

## fix/edit-utf8-closest: edit tool no longer traps on multibyte text

- The `edit` tool crashed with `utf8_boundary` when an `old` string was not found and `closest`
  scored bigrams by slicing `str` every byte on lines with UTF-8 (`→`, `·`, `ñ`, `…`, as in the
  bay-arena `client.ts` edit). `overlap_score` and `closest` now require both slice edges
  (`i` and `i + 2`) to be char boundaries, and `preview` cuts long lines at
  `floor_char_boundary(160)`.
- Added a regression test in `pkgs/tools/read_write_edit_tests.blood` covering UTF-8 closest hints
  and a long line whose preview cut lands inside a multibyte scalar.
- Verification: `blood check`, `blood lint` exit 0 with zero warnings,
  `blood test --engine native --release` 467/467; rebuilt and installed `~/.local/bin/kinoko`.
  A running `kinoko serve` keeps the old binary until restarted.

## fix/hub-auto-start: `kinoko` starts `kinoko serve` underneath and links terminals

- Reported by the owner: launching `kinoko` no longer ran the hub underneath, so pairing with
  `kinoko serve pair` found the device but the phone saw no terminal sessions.
- Added `src/serve_auto.blood` (`root_ensure_hub`) called from the TUI startup in `src/main.blood`
  when linking is enabled (`--no-serve`/`--standalone`/`--ephemeral`/`KINOKO_LINK=0` opt out): it
  probes `~/.kinoko/serve.sock`, reuses a live hub, removes a stale socket and spawns a detached
  `kinoko serve` (logs to `~/.kinoko/serve.log`, default Tailscale/LAN exposure), waiting until
  the socket accepts connections before the TUI's first link poll.
- Fixed the hub-side bug that prevented linked terminals from appearing even with `serve` running:
  `hub_enqueue_link` pushed the accepted fd onto an unused `link_conns` queue while
  `link_conn_task` claimed from `claimed_links`, so every connection got `fd = -1` and exited
  without sending a `hello`. It now registers directly in `claimed_links`; removed the dead queue
  and `hub_claim_link`.
- Tests: `src/testing/main_setup_tests.blood` covers hub state pid resolution; verified live with
  the installed binary — opening `kinoko` auto-started `kinoko serve` on 7878/Tailscale 8443/LAN
  7879 and `/v1/agents` listed the terminal with its cwd, model and session id.
  `blood check`, `blood lint` exit 0 with zero warnings, `blood test --engine native --release`
  468/468; rebuilt and installed `~/.local/bin/kinoko`.
- Assumption: auto-start uses plain `kinoko serve` flags (same exposure as running it by hand);
  a hub already running in the foreground is reused, not replaced.

## fix/hub-wall-clock: epoch timestamps in the hub and LAN certs

- Reported by the owner: the detected terminal session showed an age of ~20841 days, and LAN
  needed Tailscale up even on the same network. `server.now_ms()` used monotonic
  `std.sys.Clock.now()` instead of wall-clock `std.sys.Clock.wall()`, so every `started`,
  `activity`, `created`, `seen`, `expires`, `startedAt` and event `at` was uptime milliseconds
  (~1970 as epoch), and newly generated TLS identities got a 1970–1990 validity window (expired
  on phones, forcing the app to fall back to Tailscale).
- `now_ms()` now returns wall-clock epoch ms; `routes.blood` uses it for `/api/hub/status`,
  `auth_device` and `handle_pair`. Also repaired the two already-corrupted device timestamps in
  the owner's `~/.kinoko/serve.json`.
- Added a regression test in `pkgs/server/src/server_tests.blood` asserting `now_ms()` is near
  wall-clock epoch. Verified live with a simulated offline Tailscale: auto-hub started LAN-only
  on `https://192.168.1.44:7879`, generated a cert valid 2026–2046, paired over LAN and listed
  the linked terminal with an epoch `started` timestamp.
- `blood check`, `blood lint` exit 0 with zero warnings, `blood test --engine native --release`
  469/469; rebuilt and installed `~/.local/bin/kinoko` (hub running as pid 88824).

## Release 0.8.1
- Bumped `package.blood` (root and packages), `src/version.blood` and all version defaults/tests to
  `0.8.1`; added the `## 0.8.1` CHANGELOG section covering hub auto-start, linked terminals,
  wall-clock timestamps/LAN certs, UTF-8-safe edit hints and the `/profile` page fix.
- Merged `fix/tui-profiles` into `main` and `release/v0.8.1` into `main` (`--no-ff`), tagged
  `v0.8.1`, pushed main and the tag; rebuilt and installed `~/.local/bin/kinoko` (`kinoko 0.8.1`).
- Verification: `blood check`, `blood lint` (0 warnings), 469/469 tests; live smoke test of
  TUI auto-hub, linked terminal over LAN without Tailscale and epoch timestamps.

## fix/hub-ws-flicker-crash: hub IDs, bounded outbox, non-blocking TUI link, and LAN WSS
- Fixed the phone flicker + crash + CPU/RAM burn chain:
  - `pkgs/server/src/hub.blood`: `hub_add_app_agent` and `hub_add_terminal_agent` now use monotonic
    `st.next_agent` instead of `st.agents.len() + 1` (which reused ID `"2"` after a disconnect and
    crashed Compose's `LazyColumn` with `IllegalArgumentException: Key "2" was already used`).
  - `pkgs/server/src/hub.blood`: bounded `st.outbox` (cap 2048, trim to 1024) and changed
    `hub_out_since` to an O(1) idle check + binary search (fixing ~30% CPU and ~380 MB RAM growth).
    Guarded `cap_title`/`gist` with `floor_char_boundary` for multibyte UTF-8 and wired `__title`
    replies from linked terminals to populate `title` and `last`.
  - `src/tui_host.blood`: replaced one-shot non-blocking `host_raw_send` with a queued `link_tx` /
    `link_flush` write buffer handling partial writes and `WouldBlock`, added 3s reconnect backoff
    in `link_close`, drained readable chunks in `host_link_poll`, and stripped image base64 bytes
    in `host_link_messages_json` (stopping the 30x/sec reconnect/flicker storm on large sessions).
  - `pkgs/server/src/agents.blood` & `pkgs/server/src/ws.blood`: added writable poll + full read
    drain in `link_conn_task`, and fixed `/ws` pubsub direct replies (`m.kind == 2`).
  - `pkgs/server/src/lan_server.blood` (`tls.io` dep): replaced `BoundServer.run_tls` (which
    refused WebSocket upgrades with `501`) with a non-blocking TLS 1.3 -> loopback proxy into an
    internal `is_lan = true` server so `wss://<lan-ip>:7879/v1/ws` works natively over LAN.
- Companion Android fix on `kinoko-android` branch `fix/ws-stability`: synchronized `HubClient`
  WebSocket state across OkHttp and Main threads, stopped `nudge()` from cancelling an in-flight
  socket, and deduplicated `agents` by `id` in `HubCore`.
- Verification: `blood check`, `blood lint` (0 warnings), `blood test --engine native --release`
  471/471 (2 new tests in `pkgs/server/src/server_tests.blood`); rebuilt and installed
  `~/.local/bin/kinoko`; `kinoko-android` `./gradlew testDebugUnitTest assembleDebug` passed and
  installed onto OnePlus (`df6030eb`). Live verified on the phone: connected directly via
  `192.168.1.44 · LAN`, survived multi-terminal add/remove/re-add with zero flicker and zero
  crashes, and `kinoko serve` dropped from ~378 MB / 30% CPU to ~17 MB / ~2% CPU.
- NOT done / assumptions: branches `fix/hub-ws-flicker-crash` (`kinoko`) and `fix/ws-stability`
  (`kinoko-android`) are ready for owner testing and not merged into `main` yet; `lan_server`
  proxy tasks are joined on hub shutdown (same pattern as `ws_supervisor`).

## Release 0.8.2
- Bumped `package.blood` (root and package manifests), `src/version.blood` and version defaults/tests to `0.8.2`; added the `## 0.8.2` CHANGELOG section covering unique agent IDs, bounded outbox, non-blocking TUI link, and native LAN TLS WebSockets.
- Merged `fix/hub-ws-flicker-crash` and `release/v0.8.2` into `main` (`--no-ff`), tagged `v0.8.2`, pushed `main` and the tag; rebuilt and installed `~/.local/bin/kinoko` (`kinoko 0.8.2`) and restarted `kinoko serve`.
- Verification: `blood check`, `blood lint` (0 warnings), 471/471 tests.

## feat/studio-palette-and-media: Kinoko Studio palette, /v1/file previews, and host/harness metadata
- Aligned `pkgs/render/` (`style.blood`, `code.blood`, `diffview.blood`, `highlight.blood`,
  `markdown.blood`, `table.blood`, `tree.blood`) and `pkgs/tui/src/panel.blood` to the official
  Kinoko Studio (`:4200`) botanical-psychedelic palette: deep cosmic plum-indigo (`#13111C` /
  `#1B1828`), warm cream ink (`#F6ECD5`), coral (`#FF5A5F`), mint (`#6EE7A8`), honey (`#FFD75F`),
  lavender (`#C09EFF`), cyan (`#6EE7F9`), and peach (`#FF9EBB`).
- Upgraded `pkgs/server/`:
  - Added authenticated `GET /v1/file?agent=<id>&path=<path>` in `routes.blood` (device-token
    protected, strictly limited to image MIME types up to 10 MB) so the Android app can display
    `read` photo thumbnails even in resumed history sessions.
  - Kept small live `tool_output` images (<= 700 KB base64) inline in `sanitize_event`.
  - Replaced `render_simple_lines` in `ws.blood` with real `render.render_markdown(text, width, true)`
    using the Kinoko Studio ANSI palette.
  - Added `host: { name }` to `hello` and `kind: "kinoko"` / `harness: "kinoko"` to agent records
    for multi-PC and future universal terminal/harness support.
- Companion Android revamp on `kinoko-android` branch `feat/blood-studio-revamp`: native Blood
  `android-arm64` cdylib (`blood-core/`, `libkinoko_blood.so` + `libkinoko_jni.so`), official
  Kinoko Studio (`:4200`) palette, 4-corner ambient radial auras, coral→honey→mint brand gradient,
  coral→amanita primary actions, and typography (Plus Jakarta Sans + JetBrains Mono; Amanita
  launcher icon untouched), rich interactive Tool Cards (`write` code, `edit` colored diff + stats,
  `read` photo thumbnails + zoomable lightbox, `bash` command + ANSI + exit code, `search`, `todo`),
  and multi-PC host strip (`HubStore` multi-host migration + `+ PC` pairing).
- Verification: `blood check`, `blood lint` (0 warnings), `blood test --engine native --release`
  472/472; rebuilt and installed `~/.local/bin/kinoko`; `blood-core/build.sh` (5/5 Blood tests,
  arm64-v8a + linux-x64 `.so`); `kinoko-android` `./gradlew testDebugUnitTest assembleDebug` passed
  with native Blood core executing in JVM tests; installed and live-verified on OnePlus (`df6030eb`)
  with `libkinoko_blood.so` + `libkinoko_jni.so` loading cleanly over `omarchy · LAN`.
- NOT done / next branch: universal PTY/tmux terminal bridge (`kinoko attach -- <cmd>`) for
  non-Kinoko harnesses (Claude/Codex/OpenCode/bash) and cross-PC/cross-session messaging bus.

## feat/universal-terminals: universal terminal/harness discovery, tmux attach & inter-session bus
- Added `pkgs/server/src/discover.blood` and `discover_supervisor` in `kinoko serve`:
  - Periodically scans live `tmux` panes (`kind: "tmux"`, `interactive: true`) and external
    coding-agent harnesses running on interactive PTYs (`opencode`, `claude`, `codex`, `gemini`,
    `copilot`, `crush`, `pi`, `aider`; `kind: "external"`, `interactive: false`).
  - Idempotent reconciliation (`hub_sync_discovered`) broadcasts `agents` only on actual changes.
  - Streams live `tmux capture-pane` updates to attached devices, forwards `prompt`/`steer` via
    `tmux send-keys`, `abort` via `C-c`, and reads recent Claude Code `.jsonl` messages for
    external Claude sessions.
- Added local/authenticated inter-session bus endpoints in `pkgs/server/src/routes.blood`:
  - `GET /api/hub/agents`, `POST /api/hub/send` (dispatches to Kinoko RPC, linked Kinoko TUI, or
    `tmux` panes and publishes on `hub:bus`), and `GET /api/hub/capture?agent=<id>`.
- Added `src/bridge_cli.blood` and root CLI subcommands in `src/main.blood`:
  - `kinoko agents [--json]`
  - `kinoko send <agent-id> <message...>`
  - `kinoko attach [--name <label>] [--] <cmd...>` (transparent `tmux` session bridged to hub).
- Companion `kinoko-android` branch `feat/universal-terminals`:
  - Parses `interactive`, `pid`, `tty`, `pane` in `Protocol.kt`; replaces live `tmux` console
    snapshots in place in `Transcript.kt`.
  - Color-coded Kinoko Studio harness pills (`opencode` mint, `claude` coral, `codex` lavender,
    `gemini` honey, `kinoko` cyan, `copilot`/`crush`/`pi`/`aider` peach) + harness filter strip in
    `AgentsScreen.kt`.
  - Refresh button, `Send Ctrl+C` safely in top-right overflow menu (never beside composer), direct
    `Mono` box-drawing rendering for `console`/`terminal` code blocks, and observe-only banner in
    `ChatScreen.kt`.
- Structured OpenCode SQLite reader (`pkgs/server/src/opencode_read.blood`): queries indexed
  `session`/`message`/`part` tables in ~3ms via `sqlite3 -readonly -json`, extracts clean model
  IDs (never raw JSON), detects live busy/idle state (`running` when tool parts are active, user
  turn pending, or assistant unfinished), enriches OpenCode cards with real title/model/state,
  and streams real structured messages (reasoning + Rich Tool Cards) via outbox `kind == 5`.
- TUI 1-1 Kinoko Studio (`:4200`) alignment: added per-tool colors in `pkgs/tui/src/tools.blood`
  matching Android `ToolCard.kt` (`write`/`todo` mint, `edit` honey, `read` cyan, `bash` lavender,
  `search` peach, failed coral), bold colored `[Capabilities]` labels (`Profile:` coral, `Context:`
  cyan, `Skills:` mint, `Extensions:` lavender, `Integrations:` peach) in `startup_panel.blood`,
  and true-color Studio honey in `menu.blood`/`view.blood`.
- Persistent one-time shims (`kinoko attach <harness>`, `kinoko attach --install <harness>`,
  `kinoko attach --list`, `kinoko detach <harness> | --all`): writes executable shim under
  `~/.kinoko/shims/<harness>` and registers `~/.kinoko/shims` in `~/.bashrc`/`~/.zshrc` so future
  terminals auto-bridge without re-typing `kinoko attach`.
- Attached-harness session launcher (`pkgs/server/src/discover.blood`, `hub.blood`, `ws.blood`):
  lists strictly `~/.kinoko/shims/` (`list_attached_harnesses`, rejecting path traversal and
  non-attached binaries), advertises `attachedHarnesses` in `hello` and `harnesses` in `projects`,
  and lets `start` with `"harness"` spawn a detached transparent `tmux` session for any attached
  harness right from the mobile app.
- Verification: `blood check`, `blood lint` (0 warnings), `blood test --engine native --release`
  475/475.

## release/v0.8.3 — DONE
- Merged `feat/universal-terminals` (`--no-ff`), bumped package/CLI/server/TUI versions to `0.8.3`, added `## 0.8.3` entry to `CHANGELOG.md`, tagged `v0.8.3`, pushed `main` and `v0.8.3`.
- Built optimized release binary with `blood build kinoko.main --release --opt z --lto full` (14 MB -> 11 MB), installed `~/.local/bin/kinoko`, restarted `kinoko serve`.
- Verification: `blood check`, `blood lint` (0 warnings), `blood test --engine native --release` 475/475.

## feat/eval-and-tools-batching — DONE
- Hub crash fix (`pkgs/server/src/projects.blood`): merges duplicate session directories sharing the same `cwd` (e.g. legacy TS + Blood hashes) into a single `ProjectSummary`, eliminating duplicate `LazyColumn` keys in the Android `+ New session` modal.
- Companion `kinoko-android` (`feat/universal-terminals`, commit `3e184a5`): eliminated 5s ANR freezes and 341 MB RSS bloat by replacing O(N²) Main-Thread JNI JSON round-trips on every streamed token with O(1) incremental updates on a serialized background worker + 40ms UI coalescing + tiny single-tool Blood enrichment; switched `kinoko_jni.c` from `NewStringUTF` (Modified UTF-8 hazard on 4-byte emojis) to raw UTF-8 `jbyteArray`; deduplicated `LazyColumn` keys in `AgentsScreen.kt` and `Transcript.kt`; stopped `.animateContentSize()` thrashing during live thinking. Installed on OnePlus 12R via ADB and sent to both devices via Flux (2.9 MB release APK).
- Validated `report_nemochonk.md` against the codebase and applied the two requested upgrades:
  - Tools & batching (`pkgs/tools/registry.blood`, `write.blood`, `edit.blood`, `pkgs/agent/src/prompt.blood`): fixed `read` schema (`required: ["path"]` was blocking `paths: [...]`), added `write.files: [{path, content}]` multi-file batching while keeping exactly 6 core tools, accepted shorthand single-edit `{path, old, new}` alongside `edits: [...]`, and sharpened `PERSONA_5` (still 10 lines) to guide batching.
  - Reusable benchmark runner (`src/eval_cli.blood`, `src/main.blood`): added `kinoko eval` (`--task`/`--task-file`, `--harnesses`, `--model`, `--repo`, `--check`, `--out`, `--timeout`, `--json`, `--dry-run`) running isolated workspaces, extracting Kinoko JSONL session metrics, and writing `report.md` + `report.json`.
- Verification: `blood check`, `blood lint` (0 warnings), `blood test --engine native --release` 478/478; rebuilt and installed `~/.local/bin/kinoko` (11 MB opt-z release); restarted `kinoko serve`; `kinoko eval --dry-run` verified.
- Not done: left `REPORTS.md` and `report_nemochonk.md` untracked; branch `feat/eval-and-tools-batching` (kinoko) and `feat/universal-terminals` (kinoko-android) committed and ready to merge once verified.

## fix/harness-close-and-usage-model — DONE
- Closed third-party harness cleanup (`src/bridge_cli.blood`, `pkgs/server/src/discover.blood`): added `set-option -t <sess> destroy-unattached on` to terminal-attached `kinoko attach` tmux sessions so closing a terminal window terminates the harness immediately instead of detaching an orphaned background process; renamed headless Studio/APK-launched sessions to `kinoko-app-<harness>-<ts>`, extended `tmux list-panes` with `#{session_attached}` and `#{pane_dead}`, and auto-pruned/reaped detached orphaned terminal `kinoko-<harness>-<pid>` sessions.
- Accurate per-turn model & speed usage tracking (`pkgs/core/src/types.blood`, `protocol.blood`, `pkgs/sse/parse.blood`, `pkgs/agent/src/engine.blood`, `src/omarchy.blood`): extended `Usage` with optional `model`, `tok_per_sec`, `prompt_per_sec`, and `duration_ms`; captured backend-reported `model` and `timings` (`predicted_per_second`, `prompt_per_second`, `prompt_ms`, `predicted_ms`) in `StreamParser`, stamped real per-turn model & elapsed speed in `engine.blood`, made `omarchy.blood` prefer per-turn `usage.model` and dynamic `tierLabel` instead of hardcoded `"Local · Qwen4 35B"`.
- Verification: `blood check`, `blood lint` (0 warnings), `blood test --engine native --release` 478/478; rebuilt and installed `~/.local/bin/kinoko` (`--release`); restarted `kinoko serve`.
- Not done: branch `fix/harness-close-and-usage-model` committed and ready to merge to `main` once confirmed.

## fix/serve-ws-keepalive — DONE
- Hardened `pkgs/server/src/ws.blood` (`ws_conn_task`): added server-side RFC 6455 Ping keepalive every 30s (`WS_PING_MS`), 90s dead-peer idle timeout (`WS_IDLE_TIMEOUT_MS`), and an 8 MiB stalled outbox queue cap (`WS_MAX_TX_QUEUE`) so half-open overnight mobile sockets are cleanly reaped instead of holding `max_conns` slots or bloating memory.
- Verification: `blood check`, `blood lint` (0 warnings), `blood test --engine native --release` 478/478 passed; rebuilt and installed `~/.local/bin/kinoko`.
- Not done: branch `fix/serve-ws-keepalive` committed and ready to merge into `main` once confirmed; `kinoko serve` left stopped post-reboot for the user to start when ready (or let us know).

## feat/nemochonk-stability — DONE
- Added `ThinkingReplay.Last` (`"thinkingReplay": "last"`) across `pkgs/core/src/types.blood`, `pkgs/sse/options.blood`, `pkgs/sse/body.blood`, and `pkgs/store/src/config.blood`: replays `reasoning_content` only on the single newest assistant message in the current turn, saving context and preventing multi-turn reasoning contamination. Enabled `"thinkingReplay": "last"` in `~/.kinoko/config.json` (keeping `contextWindow: 131072`).
- Hardened loop guards (`pkgs/agent/src/guard.blood`, `engine.blood`):
  - `RepeatGuard`: detects bold-word spam degeneration (`**word** **word**`, >=25% bold pairs over 60+ non-code words) on both complete lines and long streaming partial lines.
  - `CallGuard.same_output`: catches consecutive identical non-trivial outputs (`>= 16` trimmed bytes) from the same tool even when args vary slightly (e.g. `tail -220`, `tail -230`, `tail -240`).
- Added unit tests in `pkgs/sse/config_body_tests.blood` and `pkgs/agent/src/guard_tests.blood`.
- Companion updates: added yellow background shell jobs badge (`agent.jobs`) to Native Blood Kinoko Studio (`feat/native-blood-ui`, commit `4796353`), tuned NemoChonk IQ2_XXS sampling (`temperature: 0.8, top_p: 0.95, min_p: 0.03`) in Amanita config, and added `~/.kinoko/skills/opencode-cli/SKILL.md`.
- Verification: `blood check`, `blood lint` (0 warnings), `blood test --engine native --release` **481/481 passed**; rebuilt and installed `~/.local/bin/kinoko`.
- Not done: branch `feat/nemochonk-stability` (based on `fix/serve-ws-keepalive`) committed and ready to merge once verified; running `ncx` (`:8084`), `kinoko serve`, and open Studio window were not restarted so the user's live environment wasn't interrupted.

## feat/nemochonk-stability (update: RPC/TUI background jobs + live wake-up) — DONE
- Fixed root cause of missing background jobs badge (`jobs` count) and missing idle auto-wake in RPC & TUI modes:
  - Added `ToolHost.WithJobs` (`src/main_support.blood`) and wired it into both `ArgsMode.Tui` and `ArgsMode.Rpc` (`src/main.blood`), routing `bash(background: true)` through `agent.jobs_start(jobs_h, ...)` instead of untracked `ktools.bash_background_try`.
  - Added a single continuous event pump in `src/rpc.blood` (`serve_stdio`) so `AgentEvent.Jobs { running }` and autonomous job-completion wake-up turns stream live to `kinoko serve`, Kinoko Studio, and the Android APK even while stdin is idle.
- Verification: `blood check`, `blood lint` (0 warnings), `blood test --engine native --release` **481/481 passed**, rebuilt & installed `~/.local/bin/kinoko`, plus live E2E RPC test confirming `jobs: 1 -> 0` events and automatic idle wake-up on job completion.

## feat/nemochonk-stability (update: instant jobs badge, non-blocking wake loop, compaction hardening) — DONE
- Fixed delayed background-shell badge & burst-flicker in RPC mode:
  - `ToolHost.WithJobs` (`src/main_support.blood`, `src/main.blood`) now calls `agent.jobs_sync_count(agent_h, jobs)` right after `agent.jobs_start`, emitting `AgentEvent.Jobs { running }` immediately (<1 ms) instead of waiting for the next poll tick.
  - Added `agent.jobs_sync_count` and non-blocking `agent.jobs_poll_and_deliver` (`pkgs/agent/src/jobs.blood`) and refactored `root_jobs_loop` (`src/main_support.blood`) to run idle wake-up prompts in a dedicated forked worker task (`root_jobs_wake_worker`), coalescing simultaneous job exits into a single prompt and never blocking the 250ms job-polling loop during long agent runs.
- Hardened compaction (`pkgs/agent/src/compact.blood`, `pkgs/store/src/session.blood`) to stop repeated 125k-token compaction loops and runaway summaries:
  - Cleared `thinking = .None` on compacted tail messages in both `apply_edits_none` and `clean_tail_message` so stale multi-turn reasoning blobs are never carried past compaction.
  - Capped compaction summary `max_output_tokens` to `SUMMARY_MAX_TOKENS` (3,072) and enforced `SUMMARY_MAX_CHARS` (16,000) in the stream callback, preventing 79–107 KB runaway summaries.
  - Capped kept tail length to `MAX_TAIL_MESSAGES` (32) alongside `TAIL_TOKENS` (20,000) in `split_index` so compaction always shrinks context cleanly instead of advancing by 2 messages per turn.
- Companion Native Blood Kinoko Studio (`feat/native-blood-ui`): made both header `N shells` and sidebar `N sh` pills clickable with an Amanita **Background Shells** inspector panel (live `/jobs` list, clickable shell log viewer showing last 300 lines, Refresh, and Stop action).
- Verification: `blood check`, `blood lint` (0 warnings), `blood test --engine native --release` **483/483 passed**; rebuilt & installed `~/.local/bin/kinoko`.


## feat/nemochonk-stability (update: hub running-state promotion on active events) — DONE
- Fixed `hub_apply_event` (`pkgs/server/src/hub.blood`) to promote `agent.state` to `"running"` (and broadcast `agents`) whenever any active run event arrives (`request_start`, `prefill`, `first_token`, `thinking_delta`, `message_delta`, `tool_pending`, `tool_start`, `tool_output`, `tool_end`, `compacting`, `compacted`, `retry`, `delivered`) rather than only `run_start`. Prevents green/idle LED and empty `live` replay when a run resumes or skips `run_start`.
- Companion updates in Native Blood Kinoko Studio (`feat/native-blood-ui` @ `58f074f`) and Kinoko Android APK (`fix/running-state-status` @ `5fecad2`) to sync running LEDs and show rich live tool/prefill/compacting/retry status alongside `tkn/s`.
- Verification: `blood check`, `blood lint` (0 warnings), `blood test --engine native --release` **483/483 passed**; rebuilt & installed `~/.local/bin/kinoko` (live `kinoko-serve.service` not restarted yet to preserve active sessions).

## fix/tui-jobs-click-and-link: TUI clickable jobs badge, live /jobs list, linked TUI /jobs, and UTF-8-safe job logs — DONE
- Root causes fixed after investigating a stuck/long-running background `opencode run` job (`j1798620258361-4`):
  - **TUI `/jobs` always empty**: `App.set_jobs` was never called and `TuiHost` lacked a `jobs()` method, so `/jobs` always showed empty even while `⚙ N shell` appeared on the rule. Added `TuiHost.jobs()`, `TuiCommand.RefreshJobs`, live 500ms refresh while `/jobs` is open (`pkgs/tui/src/host.blood`, `app.blood`, `input.blood`, `main.blood`), and `host_jobs_rows`/`host_stop_job` (`src/tui_host.blood`).
  - **TUI `⚙ N shell` badge not clickable**: wired `jobs_badge_hit` in `App.click_block` (`pkgs/tui/src/input.blood`) so clicking `⚙ N shell(s)` on the rule opens `/jobs` directly; flattened multi-line commands in the TUI jobs list and window.
  - **Linked TUI `/jobs` broken for APK & Studio**: `host_link_command` (`src/tui_host.blood`) had a stub returning only raw `text` (no `title`/`items`, ignoring `#N` and `stop #N`). Wired it to `pub fn jobs_command` (`src/commands.blood`) + immediate `agent.jobs_sync_count`, capped multi-line command previews, throttled TUI `jobs_poll` from 33ms to 250ms, and synced initial `jobs` count on hub link `hello` (`src/tui_host.blood`, `pkgs/server/src/agents.blood`).
  - **UTF-8 crash & kill timestamp in `pkgs/agent/src/jobs.blood`**: rewrote `last_lines` using raw bytes + `from_utf8_lossy` (was slicing 1 byte at a time, panicking on multibyte UTF-8), made `jobs_tail` tail-capped & lossy UTF-8, and recorded `ended` in `jobs_kill`.
- Companion Android APK (`kinoko-android` branch `fix/jobs-panel-and-badge`, commit `3c66b70`): clickable `[>_ N]` shell badge on `AgentCard` (`openJobs`), toggleable header badge + live auto-refresh while running in `ChatScreen.kt`, direct two-tap `Stop` action in the `/jobs` list, deduplicated `LazyColumn` keys, capped 3-line `hint` in `Commands.kt`, and fallback `CommandPanel` for plain-text `/jobs` responses. Built release APK (`2.9 MB`) and sent via Flux to OnePlus 12R and Lenovo Legion Tab 88 3.
- Verification: `blood check`, `blood lint` (0 warnings), `blood test --engine native --release` **484/484 passed** (new tests in `jobs_tests.blood`, `app_tests.blood`, `tui_host_tests.blood`); `./gradlew testDebugUnitTest assembleDebug assembleRelease` passed; rebuilt and installed `~/.local/bin/kinoko`.
- Not done / assumptions: branches `fix/tui-jobs-click-and-link` (`kinoko`, based on `feat/nemochonk-stability`) and `fix/jobs-panel-and-badge` (`kinoko-android`, based on `fix/running-state-status`) are committed and ready to merge once verified.

## fix/tui-jobs-click-and-link (update: preserve sessions on exit / `/new` / `/fork` and print farewell) — DONE
- Root cause of missing sessions (`kinoko -c` not resuming) and missing farewell resume line on TUI quit:
  - `HostState.session` (`src/tui_host.blood`) and `RpcActionState.session` (`src/rpc_actions.blood`) kept stale value-clones of the initial empty `store.session.Session` while `AgentState.session` received all appended messages. On quit (`TuiHost.farewell`), `/new`, or `/sessions` switch, `Session.is_empty(st.session)` evaluated `true`, called `Session.delete_if_empty` (deleting the entire `.jsonl` file from disk!), and suppressed the farewell `resume this session with kinoko --session <id>` line.
  - `host_fork_impl` (`src/tui_host.blood`) also read the stale clone (failing with `"fork: the session is empty"`), and `rpc_actions.blood` called `set_head(mut sess.clone(), ...)` mutating a temporary clone instead of `sess`.
- Fixes:
  - Added `agent.agent_session` (`pkgs/agent/src/api.blood`) and updated `host_farewell_impl`, `host_new_session_impl`, `host_load_session_impl`, `host_fork_impl` (`src/tui_host.blood`) and `new_session` / `fork` (`src/rpc_actions.blood`) to use the live session from `AgentState`.
  - Added defense-in-depth in `Session.delete_if_empty` (`pkgs/store/src/session.blood`): for `.Jsonl`, checks `Session.load(s.path)` on disk before unlinking so no stale clone can ever delete a non-empty session file.
  - Moved TUI farewell output (`pkgs/tui/src/main.blood`) to print in `run_tui` right after `run_interactive` returns (after `defer stop_term` restores cooked terminal mode), so `resume this session with  kinoko --session <id>` renders cleanly.
- Verification: added regression tests in `pkgs/store/src/session_tests.blood` and `src/testing/tui_host_tests.blood`; `blood check`, `blood lint` (0 warnings), `blood test --engine native --release` **485/485 passed**; rebuilt and installed `~/.local/bin/kinoko`.

## fix/tui-jobs-click-and-link (update: fresh app-launched OpenCode sessions & discovered idle state) — DONE
- Root causes fixed after investigating an app-launched `opencode` session in `/home/enterprise/Projects` (`tmux:%0`, `kinoko-app-opencode-<ts>`):
  - **Fresh app-launched OpenCode inheriting old/other-dir sessions**: `opencode_latest_session` (`pkgs/server/src/opencode_read.blood`) had no lower-bound timestamp and fell back to the global latest session across all directories when `cwd` had no match. Added `min_created: u64` filtering (derived via `infer_app_session_launch_ts` in `pkgs/server/src/discover.blood` from `kinoko-app-<harness>-<ts>`) and removed the cross-directory fallback so a newly started OpenCode pane stays clean until it creates its own session.
  - **Hub broadcast gaps for discovered OpenCode**: included `session` and `model` in `discovered_same` (`pkgs/server/src/hub.blood`) and exposed `hub_broadcast_agents` so OpenCode DB updates between ticks still broadcast fresh `idle`/activity updates to detached clients.
  - **Android APK stuck in `working` on idle discovered agents** (`kinoko-android` branch `fix/jobs-panel-and-badge`, commit `fd6b44b`): `HubCore.kt` optimistically set `running = true` in `say()` and `Incoming.Agents` forced `IDLE -> RUNNING` whenever `ended == null && workingTranscripts[gk].running == true`, trapping discovered harnesses (which never emit `run_end` or `ended`) in `working` forever. Fixed `reconcileAgentState` to trust hub state for `discovered` agents, cleared stale `workingTranscripts` running flags on `Hello`/`Agents`, synced `agents` state on `Incoming.History`, and disabled optimistic `running = true` in `say()` for `discovered` agents.
- Verification: added tests in `pkgs/server/src/server_tests.blood` and `kinoko-android` `ProtocolTest.kt`; `blood check`, `blood lint` (0 warnings), `blood test --engine native --release` **486/486 passed**; rebuilt and installed `~/.local/bin/kinoko` (`kinoko-serve.service` not restarted yet while active `qwen` session is running); `./gradlew testDebugUnitTest assembleDebug assembleRelease` passed; installed APK on OnePlus 12R via ADB (verified live UI now shows `hy4-flash · waiting`) and delivered release APK to Lenovo Legion Tab 88 3 via Flux.

## fix/tui-jobs-click-and-link (update: allow stopping app-launched tmux sessions + chat input radius) — DONE
- **App-launched tmux harnesses couldn't be stopped from the phone**: `parse_tmux_panes` and `start_attached_harness` (`pkgs/server/src/discover.blood`) tagged `kinoko-app-<harness>-<ts>` sessions as `origin: "discovered"`, causing both the Android UI (`agent.terminal`) and `ws.blood` (`kind == "stop"`) to refuse stopping them with `"Runs in a terminal: stop it there"`.
  - Tagged `kinoko-app-*` tmux targets as `origin: "app"` while introducing `is_external_agent(rec)` (`origin == "discovered" || kind != "kinoko"`) across `hub.blood`, `ws.blood`, and `routes.blood` so external tmux/OpenCode sync, history, commands, and prompts continue working without duplicating entries.
  - Added `stop_tmux_agent` (`pkgs/server/src/discover.blood`) and wired `ws.blood` `kind == "stop"` to kill the `kinoko-app-*` tmux session/pane and remove it from `HubState` immediately.
  - Updated `kinoko-android` (`Protocol.kt`: `discovered = origin == "discovered" || kind != "kinoko"`, keeping `terminal = origin == "terminal" || origin == "discovered"`) so app-launched tmux sessions show "Stop this session/agent" (and no terminal icon) while still trusting hub idle state and showing refresh.
- **Chat composer input border radius** (`kinoko-android` `ui/ChatScreen.kt`): aligned `Composer` `TextField` shape and border from `24.dp` to `16.dp` to match `ToolCard`, `CommandPanel`, FAB, and Kinoko Studio's `.composer-box`.
- Verification: added tests in `pkgs/server/src/server_tests.blood` and `kinoko-android` `ProtocolTest.kt`; `blood check`, `blood lint` (0 warnings), `blood test --engine native --release` **487/487 passed**; rebuilt/installed `~/.local/bin/kinoko` and restarted `kinoko-serve.service`; `./gradlew testDebugUnitTest assembleDebug assembleRelease` passed; installed release APK on OnePlus 12R via ADB and sent `kinoko.apk` to Lenovo Legion Tab 88 3 via Flux.

## feat/gpu-balancer-model-switch: single-GPU load balancer, Squad x2/x4, and dynamic thinking — DONE
- **Single-GPU Load Balancer (`pkgs/server/src/balancer.blood`, `hub.blood`, `routes.blood`, `ws.blood`, `main.blood`)**:
  - Serializes exclusive local GPU backends (`qwen4` 1x Turbo 262K, `qwen4-x2` Squad x2 128K, `qwen4-x4` Squad x4 128K, `qwen4-swarm4` 32K, `nemochonk` Amanita 95B 131K, `kinoko-gen` Qwen-Image/LTX-Video) via `~/.kinoko/backends.json` on the single RTX 4070 Laptop 8 GB GPU.
  - Live probing via `nvidia-smi`, `/v1/models`, `/slots`, and `:8189`; atomic switch lock + active-run drain guard (`hub_running_agent_count` + `/slots` busy + `:8189`), stops conflicting engines, waits for VRAM ≤ 2500 MiB, launches target detached, updates `~/.kinoko/config.json`, and broadcasts `{"type":"backends",...}` frames over WebSocket.
  - Exposed via `GET /v1/backends`, `POST /v1/backends/switch`, `POST /v1/backends/stop`, loopback `/api/hub/backends*`, and WebSocket frames `backends` / `backend_switch` / `backend_stop`.
- **CLI, TUI & Agent handoff (`src/engine_cli.blood`, `src/commands.blood`, `~/.kinoko/skills/gpu-balancer/SKILL.md`)**:
  - Added `kinoko engine status|switch|stop|media|ask` so an agent (e.g. Qwen4) can safely drain/stop its own LLM, run `kinoko-gen` (image/video) or ask `nemochonk`, and restore its previous engine automatically.
  - Added `/backend` (alias `/engine`) slash command in TUI & RPC.
- **Dynamic Thinking fix (`pkgs/sse/body.blood`, `src/args.blood`, `src/main.blood`)**:
  - Added `--thinking <off|low|medium|high|extreme>` CLI flag and honored `~/.kinoko/thinking.json` in all modes including `ArgsMode.Print` (previously Print mode skipped `thinking.json`, leaving Studio workflows on unlimited server defaults).
  - Omitted `"reasoning_budget_tokens": -1` when `effort == "off"` so Golden Teacher and Amanita disable thinking cleanly per request.
- Verification: added `gpu balancer matches backend profiles by port/slots/context and serializes switches` in `pkgs/server/src/server_tests.blood` and updated `src/testing/commands_tests.blood`; `blood check`, `blood lint` (0 warnings), `blood test --engine native --release` **488/488 passed**; rebuilt & installed `~/.local/bin/kinoko`.

## feat/gpu-balancer-model-switch (update: zombie-proof jobs, editable steer queue, OpenCode SQLite efficiency) — DONE
- **Zombie-proof background jobs (`pkgs/agent/src/jobs.blood`, `jobs_tests.blood`)**: replaced `kill -0 -<pgid>` (which returned alive forever for dead/killed `Z` zombie processes like `kill -9`'d workers) with `ps -eo pgid=,stat=` + `ps_pgid_has_live`, re-reads `.status-*` after `!alive` to avoid exit races, and escalates `jobs_kill` from `SIGTERM` to `SIGKILL` after 200ms.
- **Editable/deletable live steer queue (`pkgs/agent/src/engine.blood`, `api.blood`, `src/rpc.blood`, `src/tui_host.blood`, `pkgs/server/src/ws.blood`)**: added `edit_queued` / `remove_queued` + `queue_edit` / `queue_remove` RPC/WS frames that update `st.steer` / `st.follow_up` atomically and broadcast `queue_change` to all connected clients.
- **OpenCode SQLite read efficiency (`pkgs/server/src/opencode_read.blood`)**: added `PRAGMA mmap_size=0; PRAGMA cache_size=-1000;` and narrowed `m.data` projection to `json_object(...)` so bloated `summary.diffs` can never stall or OOM `sqlite3` reads.
- **Companion Kinoko Studio (`feat/gpu-balancer-model-switch`, commits `e150243`, `b6204e2`)**: added inline read-tool image previews in Native Blood Studio (via Blood `image.decode` + `sh.upload_image` Vulkan textures) + preserved large OpenCode read-image tool paths in `server/history.ts`, and added live queued steer comments right above the composer with Pencil (edit) and Trash (delete) actions in both Web and Native Studio.
