import { afterAll, describe, expect, test } from "kino:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KINOKO_ICON_SVG, installOmarchyIcon } from "../omarchy-icon.ts";

const ROOTS: string[] = [];
afterAll(() => {
  for (const root of ROOTS) {
    // Restore permissions on any read-only test fixture before removal.
    const stock = join(root, "stock-agents");
    if (existsSync(stock)) {
      chmodSync(stock, 0o755);
      const assets = join(stock, "assets");
      if (existsSync(assets)) chmodSync(assets, 0o755);
    }
    rmSync(root, { recursive: true, force: true });
  }
});

function freshRoot(withOmarchy = true): string {
  const root = mkdtempSync(join(tmpdir(), "kinoko-omarchy-icon-"));
  ROOTS.push(root);
  if (withOmarchy) mkdirSync(join(root, ".config", "omarchy", "plugins"), { recursive: true });
  return root;
}

function addPlugin(home: string, folder: string, manifest: object): string {
  const dir = join(home, ".config", "omarchy", "plugins", folder);
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(dir, "Panel.qml"), "// custom panel\n");
  return dir;
}

function addReadOnlyStock(root: string): string {
  const stock = join(root, "stock-agents");
  const assets = join(stock, "assets");
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(stock, "manifest.json"), JSON.stringify({ id: "omarchy.agents" }));
  chmodSync(assets, 0o555);
  chmodSync(stock, 0o555);
  return stock;
}

describe("Omarchy Agents icon installer", () => {
  test("bundles assets/kinoko.svg verbatim", () => {
    const onDisk = readFileSync(join(import.meta.dir, "..", "..", "assets", "kinoko.svg"), "utf8");
    expect(KINOKO_ICON_SVG).toBe(onDisk);
    expect(KINOKO_ICON_SVG).toContain('viewBox="23 25 62 63"');
  });

  test("does nothing when Omarchy is not installed", async () => {
    const home = freshRoot(false);
    let clonedCalled = false;
    const result = await installOmarchyIcon({
      home,
      allowClone: true,
      cloneAgents: async () => {
        clonedCalled = true;
        return true;
      },
    });
    expect(result).toEqual({ installed: [], unchanged: [], cloned: false });
    expect(clonedCalled).toBe(false);
  });

  test("places kinoko.svg in cloned omarchy.agents plugins and ignores others", async () => {
    const home = freshRoot();
    const agents = addPlugin(home, "enterprise.agents", {
      id: "enterprise.agents",
      omarchy: { clonedFrom: "omarchy.agents" },
    });
    const monitor = addPlugin(home, "enterprise.monitor", {
      id: "enterprise.monitor",
      omarchy: { clonedFrom: "omarchy.monitor" },
    });
    const tempClone = addPlugin(home, ".clone.abc", {
      id: "temp.agents",
      omarchy: { clonedFrom: "omarchy.agents" },
    });

    const first = await installOmarchyIcon({ home, allowClone: true });
    const expectedPath = join(agents, "assets", "kinoko.svg");
    expect(first).toEqual({ installed: [expectedPath], unchanged: [], cloned: false });
    expect(readFileSync(expectedPath, "utf8")).toBe(KINOKO_ICON_SVG);
    expect(readFileSync(join(agents, "Panel.qml"), "utf8")).toBe("// custom panel\n");
    expect(existsSync(join(monitor, "assets", "kinoko.svg"))).toBe(false);
    expect(existsSync(join(tempClone, "assets", "kinoko.svg"))).toBe(false);

    // Running again is a no-op when the asset is already identical.
    const second = await installOmarchyIcon({ home, allowClone: true });
    expect(second).toEqual({ installed: [], unchanged: [expectedPath], cloned: false });
  });

  test("updates an outdated kinoko.svg in a cloned plugin", async () => {
    const home = freshRoot();
    const agents = addPlugin(home, "user.agents", {
      id: "user.agents",
      omarchy: { clonedFrom: "omarchy.agents" },
    });
    const dest = join(agents, "assets", "kinoko.svg");
    writeFileSync(dest, "<svg>old</svg>");

    const result = await installOmarchyIcon({ home });
    expect(result).toEqual({ installed: [dest], unchanged: [], cloned: false });
    expect(readFileSync(dest, "utf8")).toBe(KINOKO_ICON_SVG);
  });

  test("clones omarchy.agents on install when no user clone exists", async () => {
    const home = freshRoot();
    const stockDir = addReadOnlyStock(home);

    // Without allowClone (normal startup), never attempts to clone.
    let cloneCalls = 0;
    const silent = await installOmarchyIcon({
      home,
      allowClone: false,
      stockDir,
      cloneAgents: async () => {
        cloneCalls++;
        return true;
      },
    });
    expect(silent).toEqual({ installed: [], unchanged: [], cloned: false });
    expect(cloneCalls).toBe(0);

    // With allowClone (install.sh), clones omarchy.agents and places kinoko.svg inside the clone.
    let createdDir = "";
    const result = await installOmarchyIcon({
      home,
      allowClone: true,
      stockDir,
      cloneAgents: async () => {
        cloneCalls++;
        createdDir = addPlugin(home, "alice.agents", {
          id: "alice.agents",
          omarchy: { clonedFrom: "omarchy.agents" },
        });
        return true;
      },
    });
    expect(cloneCalls).toBe(1);
    const dest = join(createdDir, "assets", "kinoko.svg");
    expect(result).toEqual({ installed: [dest], unchanged: [], cloned: true });
    expect(readFileSync(dest, "utf8")).toBe(KINOKO_ICON_SVG);
  });

  test("returns a non-fatal note when cloning fails", async () => {
    const home = freshRoot();
    const stockDir = addReadOnlyStock(home);
    const result = await installOmarchyIcon({
      home,
      allowClone: true,
      stockDir,
      cloneAgents: async () => false,
    });
    expect(result.installed).toEqual([]);
    expect(result.cloned).toBe(false);
    expect(result.note).toContain("omarchy plugin clone omarchy.agents");
  });

  test("supports symlinked cloned plugin directories", async () => {
    const home = freshRoot();
    const target = join(home, "external-agents-plugin");
    mkdirSync(join(target, "assets"), { recursive: true });
    writeFileSync(
      join(target, "manifest.json"),
      JSON.stringify({ id: "linked.agents", omarchy: { clonedFrom: "omarchy.agents" } }),
    );
    const link = join(home, ".config", "omarchy", "plugins", "linked.agents");
    symlinkSync(target, link);

    const result = await installOmarchyIcon({ home });
    expect(result.installed).toEqual([join(link, "assets", "kinoko.svg")]);
    expect(readFileSync(join(target, "assets", "kinoko.svg"), "utf8")).toBe(KINOKO_ICON_SVG);
  });
});
