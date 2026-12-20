export type Role = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}

export interface Usage {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  cost?: number;
}

export type StopReason = "end" | "tool_use" | "length" | "aborted" | "error";

/** An image the user attached or a tool returned: raw bytes as base64, and their media type (image/png...). */
export interface Image {
  mime: string;
  data: string;
}

export interface Message {
  id: string;
  parentId?: string;
  role: Role;
  content: string;
  // Shown, logged, and sent back where the wire has a field for it (openai-compat `reasoning_content`:
  // chat templates that preserve thinking render it into the prompt). Anthropic uses `replay` instead.
  thinking?: string;
  toolCalls?: ToolCall[];
  toolCallId?: string; // toolCallId only on role "tool"
  images?: Image[]; // role "user" (the text refers to them as [Image #N]) or "tool" (a vision tool's result)
  // Display-only, never sent to the provider: the edit tool's change as a unified diff, kept with
  // the result so a resumed session can draw it again exactly as it was.
  diff?: string;
  // Display-only: the write tool's content, drawn as a code panel (also kept with the result).
  code?: string;
  stop?: StopReason;
  usage?: Usage;
  // Provider-opaque content replayed unchanged to the provider that produced it (Anthropic's signed
  // thinking blocks). Never shown, never edited; dropped when the history is rewritten.
  replay?: unknown;
}

export type StreamEvent =
  | { type: "text"; delta: string }
  | { type: "thinking"; delta: string }
  // A tool call is streaming: its name, then again each time one of its string args completes
  // (for display only: the call itself is the later tool_call).
  // `index`: which call of the reply, when several are written in one.
  | { type: "tool_pending"; name: string; args?: Record<string, string>; index?: number }
  | { type: "tool_call"; call: ToolCall } // emitted ONLY when its JSON args are complete
  | { type: "replay"; data: unknown } // the finished message as the provider wants it back
  | { type: "progress"; done: number; total: number } // prompt tokens read so far (llama.cpp's return_progress)
  | { type: "done"; stop: StopReason; usage?: Usage }
  // `retry`: transient (no answer, a 429/5xx, the connection lost mid-reply): the same request may work.
  | { type: "error"; message: string; retry?: boolean };

export interface ToolSpec {
  name: string;
  description: string;
  schema: object;
}

export interface ProviderRequest {
  model: string;
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  signal: AbortSignal;
  effort?: "off" | "low" | "medium" | "high"; // overrides the provider's configured reasoning effort
  budget?: number; // overrides the configured thinking budget (tokens; 0 = no cap)
}

export interface Provider {
  stream(req: ProviderRequest): AsyncIterable<StreamEvent>;
  /** The models this endpoint serves, for a picker. Optional: not every engine can say. */
  models?(signal: AbortSignal): Promise<string[]>;
}

export interface ToolContext {
  signal: AbortSignal;
  cwd: string;
  onOutput?: (chunk: string) => void;
  /** Starts a command as a background job (TUI and rpc modes): nothing waits for it. */
  background?: (command: string) => { id: number; pid: number; log: string };
}

/** A tool's answer with images for the model to look at (a picture, a video's frames, a screenshot). */
export interface ToolResult {
  text: string;
  images?: Image[];
  /** Display-only patch (the edit tool): shown as a diff, never sent to the model. */
  diff?: string;
  /** Display-only content (the write tool): shown as a code panel, never sent to the model. */
  code?: string;
}

export interface Tool extends ToolSpec {
  readOnly?: boolean;
  // oxlint-disable-next-line typescript/no-explicit-any -- Tool.run args are validated by schema, so the wire type stays open.
  run(args: any, ctx: ToolContext): Promise<string | ToolResult>;
}