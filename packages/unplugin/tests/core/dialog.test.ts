import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bundleDialogs,
  createSingleFileHtmlPlugin,
  resolveDialogEntries,
} from "../../src/core/dialog.js";

const TMP_BASE = resolve(process.cwd(), "tests/.tmp-dialog-tests");

beforeEach(() => {
  rmSync(TMP_BASE, { recursive: true, force: true });
  mkdirSync(TMP_BASE, { recursive: true });
});

afterEach(() => {
  rmSync(TMP_BASE, { recursive: true, force: true });
});

describe("resolveDialogEntries", () => {
  it("resolves single file string", () => {
    const htmlFile = resolve(TMP_BASE, "modal.html");
    writeFileSync(htmlFile, "<html></html>");

    const entries = resolveDialogEntries(htmlFile, TMP_BASE);
    expect(entries).toHaveLength(1);
    expect(entries[0].entry).toBe(htmlFile);
    expect(entries[0].name).toBe("modal");
  });

  it("infers name from parent directory when entry is index.html", () => {
    const dialogDir = resolve(TMP_BASE, "dialog-pointage");
    mkdirSync(dialogDir, { recursive: true });
    const indexHtml = resolve(dialogDir, "index.html");
    writeFileSync(indexHtml, "<html></html>");

    const entries = resolveDialogEntries(indexHtml, TMP_BASE);
    expect(entries).toHaveLength(1);
    expect(entries[0].name).toBe("dialog-pointage");
  });

  it("resolves glob patterns", () => {
    const dirA = resolve(TMP_BASE, "dialog-a");
    const dirB = resolve(TMP_BASE, "dialog-b");
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });
    writeFileSync(resolve(dirA, "index.html"), "<html>A</html>");
    writeFileSync(resolve(dirB, "index.html"), "<html>B</html>");

    const entries = resolveDialogEntries("*/index.html", TMP_BASE);
    expect(entries).toHaveLength(2);
    const names = entries.map((e) => e.name).sort();
    expect(names).toEqual(["dialog-a", "dialog-b"]);
  });

  it("supports object format with custom name and plugins", () => {
    const dummyPlugin = { name: "test-plugin" };
    const htmlFile = resolve(TMP_BASE, "entry.html");
    writeFileSync(htmlFile, "<html></html>");

    const entries = resolveDialogEntries(
      [
        {
          entry: htmlFile,
          name: "custom-modal",
          plugins: [dummyPlugin],
        },
      ],
      TMP_BASE,
    );

    expect(entries).toHaveLength(1);
    expect(entries[0].name).toBe("custom-modal");
    expect(entries[0].plugins).toEqual([dummyPlugin]);
  });

  it("supports config object with shared plugins", () => {
    const dummyPlugin = { name: "shared-plugin" };
    const htmlFile = resolve(TMP_BASE, "entry.html");
    writeFileSync(htmlFile, "<html></html>");

    const entries = resolveDialogEntries(
      {
        entries: [htmlFile],
        plugins: [dummyPlugin],
      },
      TMP_BASE,
    );

    expect(entries).toHaveLength(1);
    expect(entries[0].plugins).toEqual([dummyPlugin]);
  });
});

describe("createSingleFileHtmlPlugin", () => {
  it("inlines css and script into html asset and deletes external files", () => {
    const plugin = createSingleFileHtmlPlugin();

    const bundle: Record<string, { type: string; source?: string | Buffer; code?: string }> = {
      "index.html": {
        type: "asset",
        source:
          '<!DOCTYPE html><html><head><link rel="stylesheet" href="assets/style-123.css"><link rel="modulepreload" href="assets/vendor.js"></head><body><script type="module" src="assets/main-456.js"></script></body></html>',
      },
      "assets/style-123.css": {
        type: "asset",
        source: "body { background: blue; }",
      },
      "assets/main-456.js": {
        type: "chunk",
        code: 'console.log("running </script>");',
      },
    };

    plugin.generateBundle.handler(null, bundle);

    expect(bundle["assets/style-123.css"]).toBeUndefined();
    expect(bundle["assets/main-456.js"]).toBeUndefined();
    expect(bundle["index.html"]).toBeDefined();

    const resultHtml = bundle["index.html"].source as string;
    expect(resultHtml).toContain("<style>body { background: blue; }</style>");
    expect(resultHtml).toContain(
      '<script type="module">console.log("running \\x3C/script>");</script>',
    );
    expect(resultHtml).not.toContain("modulepreload");
    expect(resultHtml).not.toContain('src="assets/main-456.js"');
    expect(resultHtml).not.toContain('href="assets/style-123.css"');
  });

  it("keeps module semantics and drops crossorigin when inlining a head script", () => {
    const plugin = createSingleFileHtmlPlugin();
    const bundle: Record<string, { type: string; source?: string | Buffer; code?: string }> = {
      "index.html": {
        type: "asset",
        source:
          '<html><head><script type="module" crossorigin src="/assets/index-abc.js"></script></head><body><div id="app"></div></body></html>',
      },
      "assets/index-abc.js": { type: "chunk", code: "mount();" },
    };

    plugin.generateBundle.handler(null, bundle);

    expect(bundle["index.html"].source).toBe(
      '<html><head><script type="module">mount();</script></head><body><div id="app"></div></body></html>',
    );
  });

  it("inserts code containing $ replacement patterns verbatim", () => {
    const plugin = createSingleFileHtmlPlugin();
    const js = 's.replace(a, "$\'") + "$&" + "$`" + "$$";';
    const css = '.a::after{content:"$&"}';
    const bundle: Record<string, { type: string; source?: string | Buffer; code?: string }> = {
      "index.html": {
        type: "asset",
        source:
          '<html><head><link rel="stylesheet" href="/assets/a.css"><script type="module" src="/assets/a.js"></script></head></html>',
      },
      "assets/a.css": { type: "asset", source: css },
      "assets/a.js": { type: "chunk", code: js },
    };

    plugin.generateBundle.handler(null, bundle);

    expect(bundle["index.html"].source).toBe(
      `<html><head><style>${css}</style><script type="module">${js}</script></head></html>`,
    );
  });

  it.each([
    ["has no HTML asset", {}],
    [
      "only has a non-string HTML source",
      { "index.html": { type: "asset", source: Buffer.from("<html></html>") } },
    ],
  ])("leaves the bundle untouched when it %s", (_label, html) => {
    const plugin = createSingleFileHtmlPlugin();
    const bundle: Record<string, { type: string; source?: string | Buffer; code?: string }> = {
      ...html,
      "assets/a.css": { type: "asset", source: "body{}" },
      "assets/a.js": { type: "chunk", code: "run();" },
    };
    const before = Object.fromEntries(Object.entries(bundle).map(([k, v]) => [k, { ...v }]));

    plugin.generateBundle.handler(null, bundle);

    expect(bundle).toEqual(before);
  });
});

describe("bundleDialogs", () => {
  it("compiles dialog HTML and inlines assets into outDir", async () => {
    const dialogDir = resolve(TMP_BASE, "my-dialog");
    const outDir = resolve(TMP_BASE, "dist");
    mkdirSync(dialogDir, { recursive: true });
    mkdirSync(outDir, { recursive: true });

    writeFileSync(
      resolve(dialogDir, "index.html"),
      '<!DOCTYPE html><html><head><link rel="stylesheet" href="./style.css"></head><body><h1>Dialog</h1><script type="module" src="./main.ts"></script></body></html>',
    );
    writeFileSync(resolve(dialogDir, "main.ts"), 'console.log("dialog loaded");');
    writeFileSync(resolve(dialogDir, "style.css"), "h1 { color: green; }");

    await bundleDialogs(
      [
        {
          entry: resolve(dialogDir, "index.html"),
          name: "dialog-pointage",
        },
      ],
      { rootDir: TMP_BASE, outDir },
    );

    const generatedFile = resolve(outDir, "dialog-pointage.html");
    expect(existsSync(generatedFile)).toBe(true);

    const content = readFileSync(generatedFile, "utf-8");
    expect(content).toContain("<style>h1{color:green}");
    expect(content).toMatch(/console\.log\(["`']dialog loaded["`']\)/);
    expect(content).not.toContain('src="./main.ts"');
    expect(content).not.toContain('href="./style.css"');
    expect(content).toMatch(/<script type="module">[^<]*dialog loaded/);

    // Ensure temp build directory is removed
    expect(existsSync(resolve(outDir, ".tmp-dialogs"))).toBe(false);
  });

  it("inlines dynamically imported modules instead of emitting separate chunks", async () => {
    const dialogDir = resolve(TMP_BASE, "lazy-dialog");
    const outDir = resolve(TMP_BASE, "dist");
    mkdirSync(dialogDir, { recursive: true });
    mkdirSync(outDir, { recursive: true });

    writeFileSync(
      resolve(dialogDir, "index.html"),
      '<!DOCTYPE html><html><body><script type="module" src="./main.ts"></script></body></html>',
    );
    writeFileSync(resolve(dialogDir, "main.ts"), 'import("./lazy.ts").then((m) => m.run());');
    writeFileSync(
      resolve(dialogDir, "lazy.ts"),
      'export function run() { console.log("lazy loaded"); }',
    );

    await bundleDialogs([resolve(dialogDir, "index.html")], { rootDir: TMP_BASE, outDir });

    const content = readFileSync(resolve(outDir, "lazy-dialog.html"), "utf-8");
    expect(content).toMatch(/console\.log\(["`']lazy loaded["`']\)/);
    expect(content).not.toMatch(/import\(\s*["`']\.\/[^"`']+\.js["`']\s*\)/);
    expect(content).not.toContain("__VITE_PRELOAD__");
  });

  it("rejects when a dialog entry does not exist", async () => {
    const outDir = resolve(TMP_BASE, "dist");
    mkdirSync(outDir, { recursive: true });

    await expect(
      bundleDialogs([{ entry: "nope/index.html", name: "nope" }], { rootDir: TMP_BASE, outDir }),
    ).rejects.toThrow();
    expect(existsSync(resolve(outDir, ".tmp-dialogs"))).toBe(false);
  });

  it("warns when a glob pattern matches no dialog entries", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await bundleDialogs("nothing/*/index.html", { rootDir: TMP_BASE, outDir: TMP_BASE });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("nothing/*/index.html"));
    warn.mockRestore();
  });

  /** Runs bundleDialogs against a mocked "vite" module. */
  async function bundleWithMockedVite(viteFactory: () => unknown, dialogName: string) {
    const outDir = resolve(TMP_BASE, "dist");
    const dialogDir = resolve(TMP_BASE, dialogName);
    mkdirSync(dialogDir, { recursive: true });
    writeFileSync(resolve(dialogDir, "index.html"), "<html></html>");

    vi.resetModules();
    vi.doMock("vite", viteFactory);
    try {
      const { bundleDialogs: bundle } = await import("../../src/core/dialog.js");
      await bundle([resolve(dialogDir, "index.html")], { rootDir: TMP_BASE, outDir });
    } finally {
      vi.doUnmock("vite");
      vi.resetModules();
    }
    return outDir;
  }

  function fakeBuild(files: string[]) {
    return vi.fn((config: { build: { outDir: string } }) => {
      mkdirSync(config.build.outDir, { recursive: true });
      for (const file of files) {
        writeFileSync(resolve(config.build.outDir, file), `<html>${file}</html>`);
      }
      return Promise.resolve();
    });
  }

  it("rejects when vite cannot be imported", async () => {
    await expect(
      bundleWithMockedVite(() => {
        throw new Error("Cannot find package 'vite'");
      }, "no-vite"),
    ).rejects.toThrow(/requires "vite"/);
  });

  it("falls back to the first emitted HTML file when index.html is absent", async () => {
    const build = fakeBuild(["page.html"]);
    const outDir = await bundleWithMockedVite(() => ({ build, version: "8.0.0" }), "renamed");

    expect(readFileSync(resolve(outDir, "renamed.html"), "utf-8")).toBe("<html>page.html</html>");
  });

  it("rejects when the dialog build emits no HTML", async () => {
    const build = fakeBuild([]);

    await expect(
      bundleWithMockedVite(() => ({ build, version: "8.0.0" }), "empty"),
    ).rejects.toThrow(/produced no HTML output/);
  });

  it.each([
    ["7.3.0", "rollupOptions", { inlineDynamicImports: true }],
    ["8.0.0", "rolldownOptions", { codeSplitting: false }],
  ])("disables code splitting for vite %s", async (version, key, output) => {
    const build = fakeBuild(["index.html"]);
    await bundleWithMockedVite(() => ({ build, version }), "split-dialog");

    expect(build).toHaveBeenCalledWith(
      expect.objectContaining({
        build: expect.objectContaining({ [key]: expect.objectContaining({ output }) }),
      }),
    );
  });
});
