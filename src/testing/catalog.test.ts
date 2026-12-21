import { afterAll, beforeAll, describe, expect, test } from "kino:test";
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { discoverSkills } from "../context.ts";
import { EXTENSIONS, SKILLS, catalog, spawnRun } from "../catalog.ts";
import type { Run } from "../catalog.ts";

// A real git repository on disk stands in for kinoko-extensions; `kino install` is recorded instead
// of run, so no network is needed.
const ROOT = `${process.cwd()}/.tmp-extstore-test-${process.pid}`;
const REPO = join(ROOT, "repo");
const HOME = join(ROOT, "home");
const signal = new AbortController().signal;
const git = (...args: string[]): Promise<{ code: number; out: string }> => spawnRun(["git", "-C", REPO, ...args], REPO, signal);

function put(path: string, text: string): void {
  mkdirSync(join(REPO, path, ".."), { recursive: true });
  writeFileSync(join(REPO, path), text);
}

async function commit(message: string): Promise<void> {
  await git("add", "-A");
  await git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", message);
}

let installs: string[] = [];
let bunFails = false;
const run: Run = async (cmd, cwd, sig) => {
  if (cmd[0] !== "kino") return spawnRun(cmd, cwd, sig);
  installs.push(cwd);
  return bunFails ? { code: 1, out: "resolving\nerror: puppeteer not found" } : { code: 0, out: "" };
};

beforeAll(async () => {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(HOME, { recursive: true });
  mkdirSync(REPO, { recursive: true });
  await spawnRun(["git", "init", "--quiet", REPO], ROOT, signal);
  put("alpha/index.ts", "export default function (): void {}\n");
  put("alpha/index.test.ts", "// not shipped\n");
  put("alpha/package.json", JSON.stringify({ description: "The first one" }));
  put("beta/index.ts", "export default function (): void {}\n");
  put("beta/package.json", JSON.stringify({ description: "Needs a library", dependencies: { puppeteer: "^24.0.0" } }));
  put("testing/bus.ts", "// a helper, not an extension\n");
  put("notes/README.md", "no index.ts: not an extension\n");
  await commit("first");
});
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

describe("the extensions catalog", () => {
  const store = catalog({ kind: EXTENSIONS, home: HOME, repo: REPO, run });
  const ext = join(HOME, ".kinoko", "ext");

  test("lists the repository's folders with an index.ts, with their descriptions", async () => {
    expect(await store.list(signal)).toEqual([
      { name: "alpha", description: "The first one", installed: false, enabled: false },
      { name: "beta", description: "Needs a library", installed: false, enabled: false },
    ]);
    expect(existsSync(join(HOME, ".kinoko", "registry", "extensions", ".git"))).toBe(true);
  });

  test("installs a folder without its tests; an older single-file copy is replaced (an update)", async () => {
    mkdirSync(ext, { recursive: true });
    writeFileSync(join(ext, "alpha.ts"), "// the old copy\n");
    expect(await store.install("alpha", signal)).toEqual({ ok: true, note: "alpha updated" });
    expect(existsSync(join(ext, "alpha", "index.ts"))).toBe(true);
    expect(existsSync(join(ext, "alpha", "index.test.ts"))).toBe(false);
    expect(existsSync(join(ext, "alpha.ts"))).toBe(false);
    expect(installs).toEqual([]); // no dependencies, no kino install
    expect((await store.list(signal)).find((e) => e.name === "alpha")?.installed).toBe(true);
  });

  test("dependencies are installed in the extension's own folder; a failure says why", async () => {
    installs = [];
    expect(await store.install("beta", signal)).toEqual({ ok: true, note: "beta installed" });
    expect(installs).toEqual([join(ext, "beta")]);
    bunFails = true;
    expect(await store.install("beta", signal)).toEqual({ ok: false, note: "beta copied, but its dependencies did not install: error: puppeteer not found" });
    bunFails = false;
  });

  test("a listing brings the clone up to date", async () => {
    put("gamma/index.ts", "export default function (): void {}\n");
    await commit("gamma");
    expect((await store.list(signal)).map((e) => e.name)).toEqual(["alpha", "beta", "gamma"]);
  });

  test("removes an installed one; unknown names and paths are refused", async () => {
    expect(await store.remove("alpha")).toEqual({ ok: true, note: "alpha removed" });
    expect(existsSync(join(ext, "alpha"))).toBe(false);
    expect(await store.remove("alpha")).toEqual({ ok: false, note: "alpha is not installed" });
    expect(await store.install("nope", signal)).toEqual({ ok: false, note: `no extension called nope in ${REPO}` });
    expect(await store.install("../alpha", signal)).toEqual({ ok: false, note: `no extension called ../alpha in ${REPO}` });
    expect(await store.install("testing", signal)).toEqual({ ok: false, note: `no extension called testing in ${REPO}` });
  });

  test("local: no network, the last fetched copy plus installed ones it lacks, still removable", async () => {
    mkdirSync(join(ext, "mine"), { recursive: true });
    writeFileSync(join(ext, "mine", "index.ts"), "export default function (): void {}\n");
    writeFileSync(join(ext, "solo.ts"), "export default function (): void {}\n");
    const offline = catalog({ kind: EXTENSIONS, home: HOME, repo: REPO, run: async () => ({ code: 128, out: "fatal: unable to access" }) });
    await expect(offline.list(signal)).rejects.toThrow(/^could not update .*: fatal: unable to access$/);
    expect(await offline.local()).toEqual([
      { name: "alpha", description: "The first one", installed: false, enabled: false },
      { name: "beta", description: "Needs a library", installed: true, enabled: true },
      { name: "gamma", description: "", installed: false, enabled: false },
      { name: "mine", description: "installed, not in the repository", installed: true, enabled: true },
      { name: "solo", description: "installed, not in the repository", installed: true, enabled: true },
    ]);
    expect(await offline.remove("solo")).toEqual({ ok: true, note: "solo removed" });
  });

  test("another repository is cloned beside and swapped in; failing, the old copy stays", async () => {
    const moved = catalog({ kind: EXTENSIONS, home: HOME, repo: join(ROOT, "gone"), run });
    await expect(moved.list(signal)).rejects.toThrow(/^could not fetch .*gone/);
    expect((await moved.local()).map((e) => e.name)).toContain("alpha"); // still the old copy
    expect(existsSync(join(HOME, ".kinoko", "registry", "extensions.new"))).toBe(false);
  });

  test("a repository that cannot be fetched says so", async () => {
    const broken = catalog({ kind: EXTENSIONS, home: join(ROOT, "other"), repo: join(ROOT, "no-such-repo"), run });
    mkdirSync(join(ROOT, "other"), { recursive: true });
    await expect(broken.list(signal)).rejects.toThrow(/^could not fetch .*no-such-repo/);
  });
});

describe("the skills catalog", () => {
  const SKILL_REPO = join(ROOT, "skills-repo");
  const home = join(ROOT, "skills-home");
  const skills = catalog({ kind: SKILLS, home, repo: SKILL_REPO, run });

  test("folders with a SKILL.md, described by its frontmatter, installed into ~/.kinoko/skills", async () => {
    mkdirSync(join(SKILL_REPO, "write-ext"), { recursive: true });
    mkdirSync(home, { recursive: true });
    writeFileSync(join(SKILL_REPO, "write-ext", "SKILL.md"), "---\nname: write-ext\ndescription: >\n  Write an extension\n  for kinoko.\n---\n\n# Body\n");
    mkdirSync(join(SKILL_REPO, "half"), { recursive: true }); // no SKILL.md: not a skill
    writeFileSync(join(SKILL_REPO, "half", "notes.md"), "x");
    await spawnRun(["git", "init", "--quiet", SKILL_REPO], ROOT, signal);
    await spawnRun(["git", "-C", SKILL_REPO, "add", "-A"], ROOT, signal);
    await spawnRun(["git", "-C", SKILL_REPO, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "s"], ROOT, signal);
    expect(await skills.list(signal)).toEqual([{ name: "write-ext", description: "Write an extension for kinoko.", installed: false, enabled: false }]);
    expect(await skills.install("write-ext", signal)).toEqual({ ok: true, note: "write-ext installed" });
    expect(existsSync(join(home, ".kinoko", "skills", "write-ext", "SKILL.md"))).toBe(true);
    expect(await skills.install("half", signal)).toEqual({ ok: false, note: `no skill called half in ${SKILL_REPO}` });
    writeFileSync(join(home, ".kinoko", "skills", "loose.ts"), "x"); // single files mean nothing to skills
    expect((await skills.local()).map((e) => e.name)).toEqual(["write-ext"]);
  });

  test("the shared ~/.agents/skills ones are listed too, marked shared, and left alone", async () => {
    mkdirSync(join(home, ".agents", "skills", "omarchy"), { recursive: true });
    writeFileSync(join(home, ".agents", "skills", "omarchy", "SKILL.md"), "---\nname: omarchy\ndescription: Omarchy config\n---\n");
    mkdirSync(join(home, "elsewhere", "linked"), { recursive: true }); // a linked skill, as Omarchy installs them
    writeFileSync(join(home, "elsewhere", "linked", "SKILL.md"), "---\nname: linked\ndescription: through a link\n---\n");
    symlinkSync(join(home, "elsewhere", "linked"), join(home, ".agents", "skills", "linked"));
    mkdirSync(join(home, ".agents", "skills", "write-ext"), { recursive: true }); // same name as an installed one: listed once
    writeFileSync(join(home, ".agents", "skills", "write-ext", "SKILL.md"), "---\nname: write-ext\ndescription: x\n---\n");
    expect(await skills.local()).toEqual([
      { name: "linked", description: "through a link", installed: true, shared: true, enabled: true },
      { name: "omarchy", description: "Omarchy config", installed: true, shared: true, enabled: true },
      { name: "write-ext", description: "Write an extension for kinoko.", installed: true, enabled: true },
    ]);
    expect(await skills.install("omarchy", signal)).toEqual({ ok: false, note: "omarchy lives in ~/.agents/skills, shared with other agents: kinoko leaves it alone" });
    expect(await skills.remove("omarchy")).toEqual({ ok: false, note: "omarchy is not installed" });
    expect(existsSync(join(home, ".agents", "skills", "omarchy", "SKILL.md"))).toBe(true);

    // Switched off and on again: still installed, kinoko skips it while off, the shared folder untouched.
    expect(await skills.enable("omarchy", false)).toEqual({ ok: true, note: "omarchy off" });
    expect((await skills.local()).find((e) => e.name === "omarchy")?.enabled).toBe(false);
    expect((await discoverSkills(home, home)).map((s) => s.name)).not.toContain("omarchy");
    expect(await skills.enable("omarchy", true)).toEqual({ ok: true, note: "omarchy on" });
    expect((await discoverSkills(home, home)).map((s) => s.name)).toContain("omarchy");
    expect(await skills.enable("nope", false)).toEqual({ ok: false, note: "nope is not installed" });
  });
});
