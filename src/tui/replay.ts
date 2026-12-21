// A resumed session's conversation, as the blocks the live view would have printed: what you
// said, what the model answered, and each tool call with its result. Thinking is left out (it is
// not part of the conversation the model sees either).

import { isSummary } from "../compact.ts";
import type { Image, Message } from "../types.ts";
import { toolBlock, toolSummary } from "./tools.ts";
import { ABORTED, formatBlock } from "./view.ts";
import type { BlockKind } from "./view.ts";

/** The loop's own notes to the model (nudges): not something the user said. */
const NOTE = "[kinoko]";

/** One block as printed at `cols`, and how to draw it at another width (a resize). */
export interface ReplayBlock {
  kind: BlockKind;
  text: string;
  /** The renderer's key, when a click can act on it (a tool block's fold). */
  key?: string;
  render?: (cols: number) => string;
  /** Pictures attached to a tool result, shown below its block. */
  images?: Image[];
}

/** `cols` is the terminal width: text wraps two columns short of it, tool bands span it (as live).
 *  `full` is read again each draw, so a click expands a resumed tool block too. */
export function replayBlocks(messages: Message[], cols = 80, full: (id: string) => boolean = () => false): ReplayBlock[] {
  const results = new Map<string, { output: string; diff?: string; code?: string; images?: Image[] }>();
  for (const m of messages) if (m.role === "tool" && m.toolCallId) results.set(m.toolCallId, { output: m.content, ...(m.diff === undefined ? {} : { diff: m.diff }), ...(m.code === undefined ? {} : { code: m.code }), ...(m.images === undefined ? {} : { images: m.images }) });
  const out: ReplayBlock[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      if (isSummary(m)) out.push({ kind: "system", text: "(the conversation before this point was compacted into a summary)" });
      else if (!m.content.startsWith(NOTE)) out.push({ kind: "user", text: formatBlock("user", m.content) });
    } else if (m.role === "assistant") {
      const draw = (at: number): string => formatBlock("assistant", m.content, at - 2);
      if (m.content.trim() !== "") out.push({ kind: "assistant", text: draw(cols), render: draw });
      for (const call of m.toolCalls ?? []) {
        const result = results.get(call.id);
        const output = result?.output ?? "";
        const view = { id: call.id, name: call.name, args: toolSummary(call.name, call.args), output, aborted: output === ABORTED, ...(result?.diff === undefined ? {} : { diff: result.diff }), ...(result?.code === undefined ? {} : { code: result.code }) };
        out.push({ kind: "tool", key: `tool:${call.id}`, text: toolBlock(view, full(call.id), cols), render: (at) => toolBlock(view, full(call.id), at), ...(result?.images === undefined ? {} : { images: result.images }) });
      }
    }
  }
  return out;
}
