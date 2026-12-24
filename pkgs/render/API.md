# render API (Blood port of Kinoko TUI rendering)

Package `render`, namespace `render`. Modules are files in this directory.

## style.blood
- Palette: `ANSI_*` constants (`ANSI_BOLD`, `ANSI_DIM`, `ANSI_ITALIC`,
  `ANSI_RESET`, `ANSI_INVERSE`, `ANSI_USER`, `ANSI_AMANITA`, `ANSI_CREAM`,
  `ANSI_TOOL`, `ANSI_TOOL_DOT`, `ANSI_WHITE`, `ANSI_BG_OK`, `ANSI_BG_ERR`), plus
  `RESET/BOLD/DIM/ITALIC/UNDERLINE/STRIKE/FG_OFF/*_OFF` aliases.
- `rgb(r,g,b) -> str`, `bg_rgb(r,g,b) -> str`
- `char_width(code: u32) -> u64` (C0/C1/combining/ZWJ/selectors 0, East Asian/emoji 2)
- `Cell { text, width, seq }`, `cells(line) -> Vec<Cell>`
- `visible_length(line) -> u64`, `strip_ansi(text) -> str`
- `expand_tabs(text, tab_width) -> str`
- `wrap_ansi(line, max) -> Vec<str>`, `wrap_words(line, max, indent) -> Vec<str>`,
  `clip_ansi(line, max) -> str`

## highlight.blood
- Palette: `SYNTAX_KEYWORD/STRING/NUMBER/CONSTANT/COMMENT/FN/TYPE/PROPERTY/VARIABLE/INTERP/PUNCT/PLAIN/ADDED/REMOVED`.
- `HighlightState { in_block: bool = false, in_string: str = "" }`
- `highlight_line(line, lang, state = {}) -> (str, HighlightState)`
- `highlight_stream(lines, lang) -> Vec<str>`
- Languages: C-like (`ts/js/json/go/rust/c/cpp/...`), Python, Shell, SQL,
  Markup (`html/vue/svelte/astro/...`), Data (`yaml/toml/ini/dockerfile`), Diff/Patch;
  handles template `${...}` and shell `$VAR` interpolations, block comments across lines,
  JSON keys, calls, types and built-in lowercase types.

## table.blood
- `cells_of(line) -> Vec<str>`, `is_table_start(lines, i) -> bool`
- `render_table(rows, width, color) -> Vec<str>`
- `render_table_with(rows, width, color, hook) -> Vec<str>` (inline hook)

## tree.blood
- `is_tree_line(line) -> bool`, `is_tree(lines) -> bool`
- `tree_rows(lines, width, color = true) -> Vec<str>`

## code.blood
- `COPY`, `CODE_FOLD_ROWS = 8`, `SPLIT_DIFF_MIN = 100`
- `RenderCache`: explicit cross-call copy/fold state (Blood has no module globals):
  `RenderCache.new()`, `reset_code_folds(cache)`, `toggle_code_fold(cache, code)`,
  `cache.is_folded(code)`, `cache.keep(code, rows, under, foldable)`,
  `cache.copy_for(below)`, `cache.fold_key_for(below)`
- Stateless helpers: `copy_for(below)` (panel-background heuristic), `fold_key_for(below)`, `is_code_row(line)`
- `CodeOptions { lang, width, color=true, split=false, line_numbers=false, fold=None }`
- `DrawnOptions { lang, width, code }`, `FormulaOptions { width, code }`
- `language_name(lang) -> str`, `wrap_code(line, max, hang) -> Vec<str>`
- `code_block(lines, opts) -> Vec<str>`, `code_block_cached(lines, opts, cache) -> Vec<str>`
- `drawn_block` / `drawn_block_cached`, `formula_block` / `formula_block_cached`

## diffview.blood
- `ADDED_BG`, `REMOVED_BG`, `DiffLine { text, bg: Option<str> }`
- `is_diff(lang, lines) -> bool`
- `diff_lines(lines) -> Vec<DiffLine>` (headers, hunks, meta, context, +/- with
  per-line background fields and word-change marks, syntax language from headers)
- `render_diff(patch, color) -> Vec<str>`, `diff_text(patch, color) -> str`

## markdown.blood
- `STREAM_ROWS = 12`, `MarkdownOptions`, `MathBlock { source, end }`,
  `SplitStable { commit, rest, gap }`
- Hooks: `FenceHook` shape is `fn(lang: str, source: str, width: u64) -> Option<Vec<str>>`
  passed to `render_markdown_with` / `render_inline_with`; `math` and `math-inline`
  are dispatched through the same hook. (No global mutable setter in Blood.)
- `render_inline(text, outer="", color=true) -> str`,
  `render_inline_with(text, outer, color, hook) -> str`
- `fence_opener(line) -> Option<str>`, `is_closing(line, marker) -> bool`,
  `math_opener(line) -> Option<str>`, `math_block(lines, i) -> Option<MathBlock>`
- `render_markdown(text, width=80, color=true) -> Vec<str>`,
  `render_markdown_with(text, width, color, hook) -> Vec<str>`,
  `render_markdown_cached(text, width, color, cache) -> Vec<str>`,
  `render_markdown_full(text, width, color, hook, cache) -> Vec<str>`
- `markdown_text(text, width=80, color=true) -> str` (no trailing newline)
- `split_stable(text, cols=80, limit=STREAM_ROWS) -> Option<SplitStable>`

## tooldiff.blood (tools/diff.ts + tools/eol.ts)
- `DiffOpKind { Equal, Delete, Insert }`, `DiffOp { kind, text }`,
  `DiffStat { added, removed }`
- `line_diff(before, after) -> Vec<DiffOp>`
- `unified_diff(before, after, path, context=3) -> str`
- `diff_stat(patch) -> DiffStat`
- `is_crlf(text) -> bool`, `with_endings(text, crlf: bool) -> str`

## search.blood (tools search helpers)
- `SearchMode { Content, Files }`, `HitKind { Match, Context }`,
  `Hit { path, line, text, kind }`, `SearchQuery { pattern, mode, path, glob,
  context, max_tokens, hidden, no_ignore }`, `SearchOutput { text, truncated,
  aborted, error }`
- `estimate_tokens(text) -> u64`, `compile_smart(pattern) -> Option<regex.Matcher>`,
  `normalize_glob(raw) -> str`, `glob_matches(glob, rel) -> bool`
- `search(query, cancelled: fn() -> bool) -> SearchOutput needs { std.sys.Fs }`
