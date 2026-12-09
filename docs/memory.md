# Memory: durable memory for kinoko's agents (design)

kinoko's history is the model's only memory, and it dies with the session (or is summarised by
compaction). This is about the other kind: a few durable facts that survive between sessions and
projects, cost almost nothing, and are easy for the owner to see and correct. Reviewed and approved
by the owner on 2026-12-09: the full pack — pinned facts, an archive searched on demand, and past
sessions — built as an extension.

## 1. What it is, and what it is not

- **It is** prior context: the owner's preferences, a project's conventions, decisions already taken,
  environment quirks (ports, model files, paths), recurring gotchas, where things live.
- **It is not** working memory (session.ts already keeps the transcript; compact.ts summarises it),
  not code (the files are the source of truth), and not a searchable copy of every message.
- **No RAG, no embeddings, no database.** Hard rule in AGENTS.md, and a local engine prices every
  token of prefill: memory must stay small or it makes the harness worse.

## 2. Where it lives: an extension, not the core, not a skill

`memory` is an extension in kinoko-extensions. The core needs no change:

| Need | What already exists |
|---|---|
| Inject memory before a request | `on("before_provider_request", (req) => { req.system += … })` |
| Read/write memory while the model works | `registerTool` |
| Show, search, forget, pin from the TUI | `registerCommand("/memory")` |
| Know the project and the mode | `on("session_start", { cwd, model, mode })` |
| Work from the phone | extensions load in rpc, and the hub's agents are rpc children |

A skill alone cannot do this: no hooks, no persistence, and it depends on the model remembering to
read and write a file. A skill could only document the convention.

## 3. Two channels

### Pinned: always in the prompt, tiny

Facts marked `pinned` are rendered into the **system prompt** through `before_provider_request`, as a
short `<memory>` block after the discovered context. Budget: **~500 tokens, hard cap**; when it
overflows, the oldest pinned facts are demoted to the archive (still searchable, no longer injected).

For llama.cpp this is the cheap place: the system prompt is a stable prefix, so the block rides the
KV cache. Writing a fact invalidates the prefix once; not writing one costs nothing. The block is
ordered by creation time so it does not churn.

### Archive: on demand, zero cost when unused

Everything else (and demoted pinned facts) stays in an append-only log, reachable through the
`memory` tool. The model asks when it needs it; the answer is a few short lines in a tool result, at
the tail of the context, so earlier cache is untouched.

## 4. Storage: append-only JSONL, one event per line

Two files, both next to the owner's data and never inside kinoko's source:

- Project: `<cwd>/.kinoko/memory.jsonl` (can be committed with the project: team knowledge).
- Global: `~/.kinoko/memory/global.jsonl` (the owner's, across projects).

Events, appended with O_APPEND so two agents (a TUI and the hub) never lose each other's writes:

```json
{"op":"add","id":"…","text":"The owner talks in Spanish; code, commits and docs in English","tags":["preference","language"],"scope":"global","key":"language","pinned":true,"created":1765300000000,"updated":1765300000000,"source":"tui"}
{"op":"pin","id":"…","pinned":false,"updated":1765300100000}
{"op":"forget","id":"…"}
```

State is a fold of the log: `add` with the same `key` supersedes the earlier fact, `pin` flips one,
`forget` removes one. Bad lines (a killed process) are skipped. No locks, no rewrite, no vector
store. The log is small enough for a person; a `/memory` view renders it, and a later `compact`
subcommand can rewrite it if it ever grows.

## 5. What gets remembered

The model writes through `memory add`; the tool description carries the policy:

- One durable, reusable fact per entry, one line, with `tags`, an optional `key` (for upserts), and
  a `scope` (default: global; `project` for facts only that project should see).
- Record preferences, conventions, decisions, environment facts, and gotchas. Not transient task
  state, not speculation, not secrets (keys, tokens, passwords).
- A fact that changed is added again with the same `key`; the old one is superseded.
- The owner can correct or drop anything with `/memory`: memory is visible, not a black box.

Explicit writes only, by default. An end-of-run "what should I remember?" pass would need a provider
call the extension API does not expose, and on a local model an extra prefill per run is not worth
the false positives. Fase 2 may add an opt-in review: the command asks the model to propose facts
and the owner confirms them.

## 6. Retrieval: lexical, not semantic

`memory search <query>` scores current facts by how many distinct query tokens (accent-folded,
lowercased) appear in the text or tags; ties break by recency. It returns the top `maxResults`
(default 5) with id, scope, age and tags — never the whole archive. Project facts rank over global
ones when the scores tie.

**Past sessions** (same tool, `sessions` action): kinoko already writes every session to
`~/.kinoko/sessions/<hash>/<id>.jsonl`. The extension scans those whose `meta.cwd` matches the
project, and searches two cheap sources: compaction summaries and the owner's prompts. Results are
snippets with date and session id. No new storage, no summarising pass.

## 7. The model's and the owner's side

- Tool `memory`, actions: `search` (query, max, sessions), `add` (text, tags, key, scope, pinned),
  `forget` (id), `list` (scope, pinned only).
- Command `/memory`: `list`, `search <q>`, `sessions <q>`, `pin <id>`, `unpin <id>`, `forget <id>`,
  `add <text>`. The owner edits memory with the same tool the model uses.
- Config `~/.kinoko/memory.json` (optional): `{ "pinBudget": 500, "maxResults": 5, "sessions": true,
  "projectMemory": true }`. Missing file: the defaults above.

## 8. Efficiency, in one place

- Pinned memory: at most ~500 tokens, in the system prefix, cached; changes only when a fact is
  written.
- Archive: costs nothing until a `memory` call; results are a few lines, appended at the tail.
- No embeddings, no extra LLM calls, no heavy scans: sessions are read only on `sessions` queries,
  newest first, with a file-size cap.
- Deterministic rendering (stable order, no timestamps inside the injected block) so the prefix only
  moves when memory actually changes.

## 9. Risks and deliberate limits

- **Prompt injection through memory**: anything pinned reaches the system prompt. Auto-captured
  content is therefore not pinned without going through the tool/review; global memory gets the same
  care. `/memory forget` is the escape hatch.
- **Stale facts**: every fact carries its date and its age is shown; upserts by `key` and `/memory`
  keep it tidy. No automatic decay in v1.
- **Concurrency**: append-only writes; last writer wins per event, nothing is lost.
- **Scope of v1**: no cross-machine sync, no shared memory between agents beyond the two files, no
  automatic end-of-run extraction, no memory log compaction yet.

## 10. Order of work

1. `store.ts`: paths, log fold, add/pin/forget, search, pinned selection, render.
2. `sessions.ts`: scan, score and snippet past sessions for the project.
3. `index.ts`: the `memory` tool, `/memory`, `before_provider_request` injection, config.
4. Tests with temp HOME/cwd: fold, upsert, cap, search, sessions, injection, no secrets.
5. README row and install instructions; check in `kinoko-extensions`.

## 11. Decisions taken

- Extension, not core; no change to kinoko's loop or prompt.
- Full pack: pinned facts + archive + past sessions. Explicit writes; no automatic LLM pass.
- Append-only JSONL per scope; lexical search only.
- Pinned budget ~500 tokens, oldest demoted to the archive.
