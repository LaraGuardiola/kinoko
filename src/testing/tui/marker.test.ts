import { expect, test } from "kino:test";
import { Marker } from "../../tui/marker.ts";

test("the marker keeps the last note and how it is drawn", () => {
  const marker = new Marker();
  expect([marker.text, marker.tone]).toEqual(["", "warning"]);
  marker.inform("copied: 3 lines");
  expect([marker.text, marker.tone]).toEqual(["copied: 3 lines", "info"]);
  marker.alert("Interrupted");
  expect(marker.tone).toBe("alert");
  marker.warn("no plan yet");
  expect([marker.text, marker.tone]).toEqual(["no plan yet", "warning"]);
  marker.clear();
  expect(marker.text).toBe("");
});

test("a timed note lasts its lifetime, then goes by itself", () => {
  let now = 1000;
  const marker = new Marker(() => now);
  marker.inform("compacted · 3 messages kept as they were", 10_000);
  now += 9999;
  expect(marker.text).toBe("compacted · 3 messages kept as they were");
  expect(marker.tone).toBe("info");
  now += 1;
  expect([marker.text, marker.tone]).toEqual(["", "warning"]);
});

test("a new note replaces a timed one and drops its lifetime", () => {
  let now = 0;
  const marker = new Marker(() => now);
  marker.inform("compacted · 3 messages kept as they were", 10_000);
  marker.warn("no plan yet");
  now += 20_000;
  expect([marker.text, marker.tone]).toEqual(["no plan yet", "warning"]);
});
