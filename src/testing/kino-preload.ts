// Preload for `bun test` while Kinoko's test suite runs under `bun:test`.
// Production code in `src/` targets Kino natively (`Kino.*`).
const g = globalThis as Record<string, unknown>;
if (!("Kino" in g) && typeof Bun !== "undefined") {
  g.Kino = Object.create(Bun, { version: { value: "0.1.0", enumerable: true } });
}
