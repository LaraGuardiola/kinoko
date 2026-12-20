// The one-line note above the editor: what just happened, until something else does. Its tone
// says how it is drawn: a warning on an inverse band ("a run is going: Esc it first"), a note that
// only informs in cream ("copied: 3 lines"), an interruption in red. A note may carry a lifetime:
// it goes on its own after that many milliseconds.

export type MarkerTone = "warning" | "info" | "alert";

export class Marker {
  #text = "";
  #tone: MarkerTone = "warning";
  #expiresAt: number | undefined;
  #now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.#now = now;
  }

  get text(): string {
    this.#expire();
    return this.#text;
  }

  get tone(): MarkerTone {
    this.#expire();
    return this.#tone;
  }

  /** Something the user should notice: it did not work, or not yet. */
  warn(text: string): void {
    this.#set(text, "warning");
  }

  /** Something that went as asked: a model picked, an extension installed. `ttlMs`: gone after that. */
  inform(text: string, ttlMs?: number): void {
    this.#set(text, "info", ttlMs);
  }

  /** The run was cut. */
  alert(text: string): void {
    this.#set(text, "alert");
  }

  clear(): void {
    this.#set("", "warning");
  }

  #set(text: string, tone: MarkerTone, ttlMs?: number): void {
    this.#text = text;
    this.#tone = tone;
    this.#expiresAt = ttlMs === undefined ? undefined : this.#now() + ttlMs;
  }

  #expire(): void {
    if (this.#expiresAt === undefined || this.#now() < this.#expiresAt) return;
    this.#text = "";
    this.#tone = "warning";
    this.#expiresAt = undefined;
  }
}
