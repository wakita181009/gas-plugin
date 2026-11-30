import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { PluginBuild } from "esbuild";
import type { UnpluginOptions } from "unplugin";
import { afterEach, describe, expect, it, vi } from "vitest";
import { unpluginFactory } from "../src";

const TMP_BASE = resolve(tmpdir(), ".gas-plugin-index-test");

type ViteConfig = { config: (config: Record<string, unknown>) => unknown };
type RollupHooks = {
  options: (opts: Record<string, unknown>) => void;
  outputOptions: (opts: Record<string, unknown>) => void;
  closeBundle: () => void | Promise<void>;
};

function createTmpDir(name: string): string {
  const dir = resolve(TMP_BASE, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
}

function setupFixture(
  name: string,
  opts: { manifest?: boolean; outDir?: boolean; outFiles?: Record<string, string> } = {},
) {
  const dir = createTmpDir(name);
  mkdirSync(resolve(dir, "src"), { recursive: true });
  writeFileSync(resolve(dir, "src/main.ts"), "export function onOpen() {}");

  if (opts.manifest !== false) {
    writeFileSync(resolve(dir, "appsscript.json"), '{ "timeZone": "Asia/Tokyo" }');
  }

  const outDir = resolve(dir, "dist");
  if (opts.outDir) {
    mkdirSync(outDir, { recursive: true });
  }

  if (opts.outFiles) {
    if (!opts.outDir) mkdirSync(outDir, { recursive: true });
    for (const [file, content] of Object.entries(opts.outFiles)) {
      writeFileSync(resolve(outDir, file), content);
    }
  }

  return { dir, outDir };
}

function callEsbuildSetup(plugin: UnpluginOptions, opts: Record<string, unknown>) {
  const setup = (plugin.esbuild as { setup: (b: PluginBuild) => void }).setup;
  setup({ initialOptions: opts } as unknown as PluginBuild);
}

function callWebpack(plugin: UnpluginOptions, compiler: Record<string, unknown>) {
  (plugin.webpack as (compiler: unknown) => void)(compiler);
}

function callRspack(plugin: UnpluginOptions, compiler: Record<string, unknown>) {
  (plugin.rspack as (compiler: unknown) => void)(compiler);
}

function callWriteBundle(plugin: UnpluginOptions) {
  (plugin as { writeBundle: () => void }).writeBundle();
}

afterEach(() => {
  rmSync(TMP_BASE, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("unpluginFactory", () => {
  describe("webpack hook", () => {
    it("registers afterEmit hook and processes output on callback", () => {
      const { dir, outDir } = setupFixture("webpack-basic", {
        outDir: true,
        outFiles: {
          "Code.js":
            "export function onOpen() {}\n/* __GAS_GLOBALS__ */ globalThis.__gas_keep__ = [onOpen];\n",
        },
      });

      const plugin = unpluginFactory();

      let capturedCb: ((compilation: unknown, callback: () => void) => void) | undefined;
      const mockCompiler = {
        options: {
          context: dir,
          output: { path: outDir },
        },
        hooks: {
          afterEmit: {
            tapAsync: vi.fn(
              (_name: string, cb: (compilation: unknown, callback: () => void) => void) => {
                capturedCb = cb;
              },
            ),
          },
        },
      };

      callWebpack(plugin, mockCompiler);
      expect(mockCompiler.hooks.afterEmit.tapAsync).toHaveBeenCalledWith(
        "@gas-plugin/unplugin",
        expect.any(Function),
      );

      // Invoke the afterEmit callback
      const done = vi.fn();
      capturedCb?.(null, done);

      expect(done).toHaveBeenCalled();
      expect(existsSync(resolve(outDir, "appsscript.json"))).toBe(true);

      // Post-processing should strip globals marker and export keyword
      const output = readFileSync(resolve(outDir, "Code.js"), "utf-8");
      expect(output).not.toContain("__GAS_GLOBALS__");
      expect(output).not.toContain("__gas_keep__");
    });

    it("passes dialog build failures to the webpack callback", async () => {
      const { dir, outDir } = setupFixture("webpack-dialog-error", { outDir: true });
      const plugin = unpluginFactory({
        dialogs: [{ entry: "src/missing/index.html", name: "missing" }],
      });

      let capturedCb: ((compilation: unknown, callback: (err?: Error) => void) => void) | undefined;
      callWebpack(plugin, {
        options: { context: dir, output: { path: outDir } },
        hooks: {
          afterEmit: {
            tapAsync: (_name: string, cb: typeof capturedCb) => {
              capturedCb = cb;
            },
          },
        },
      });

      const err = await new Promise<Error | undefined>((done) => capturedCb?.(null, done));
      expect(err).toBeInstanceOf(Error);
    });

    it("calls the webpack callback without an error once dialogs finish", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { dir, outDir } = setupFixture("webpack-dialog-ok", { outDir: true });
      const plugin = unpluginFactory({ dialogs: "src/no-dialogs/*.html" });

      let capturedCb: ((compilation: unknown, callback: (err?: Error) => void) => void) | undefined;
      callWebpack(plugin, {
        options: { context: dir, output: { path: outDir } },
        hooks: {
          afterEmit: {
            tapAsync: (_name: string, cb: typeof capturedCb) => {
              capturedCb = cb;
            },
          },
        },
      });

      const err = await new Promise<Error | undefined>((done) => capturedCb?.(null, done));
      expect(err).toBeUndefined();
      expect(existsSync(resolve(outDir, "appsscript.json"))).toBe(true);
    });

    it("handles missing context and output.path gracefully", () => {
      const plugin = unpluginFactory();

      const mockCompiler = {
        options: {
          context: undefined,
          output: { path: undefined },
        },
        hooks: {
          afterEmit: { tapAsync: vi.fn() },
        },
      };

      // Should not throw
      callWebpack(plugin, mockCompiler);
      expect(mockCompiler.hooks.afterEmit.tapAsync).toHaveBeenCalled();
    });

    it("processes assets in-memory via thisCompilation processAssets hook", () => {
      const { dir, outDir } = setupFixture("webpack-in-memory", {
        outDir: true,
      });

      const plugin = unpluginFactory();

      let compilationCb: ((compilation: unknown) => void) | undefined;
      let afterEmitCb: ((compilation: unknown, callback: () => void) => void) | undefined;
      let processAssetsCb: ((assets: Record<string, unknown>) => void) | undefined;

      const mockAsset = {
        source: () =>
          "export function onOpen() {}\n/* __GAS_GLOBALS__ */ globalThis.__gas_keep__ = [onOpen];\n",
      };
      const updateAssetMock = vi.fn();

      const mockCompilation = {
        // biome-ignore lint/style/useNamingConvention: Webpack constant name
        PROCESS_ASSETS_STAGE_OPTIMIZE: 100,
        hooks: {
          processAssets: {
            tap: vi.fn((_opts: unknown, cb: (assets: Record<string, unknown>) => void) => {
              processAssetsCb = cb;
            }),
          },
        },
        updateAsset: updateAssetMock,
      };

      const mockCompiler = {
        options: {
          context: dir,
          output: { path: outDir },
        },
        hooks: {
          thisCompilation: {
            tap: vi.fn((_name: string, cb: (compilation: unknown) => void) => {
              compilationCb = cb;
            }),
          },
          afterEmit: {
            tapAsync: vi.fn(
              (_name: string, cb: (compilation: unknown, callback: () => void) => void) => {
                afterEmitCb = cb;
              },
            ),
          },
        },
      };

      callWebpack(plugin, mockCompiler);

      // Trigger compilation hook
      compilationCb?.(mockCompilation);
      expect(mockCompilation.hooks.processAssets.tap).toHaveBeenCalled();

      // Trigger processAssets hook
      processAssetsCb?.({ "Code.js": mockAsset });
      expect(updateAssetMock).toHaveBeenCalledWith(
        "Code.js",
        expect.objectContaining({
          source: expect.any(Function),
        }),
      );

      // Check updated source content and size
      const updatedAsset = updateAssetMock.mock.calls[0][1];
      const updatedCode = updatedAsset.source();
      expect(updatedCode).not.toContain("__GAS_GLOBALS__");
      expect(updatedCode).not.toContain("__gas_keep__");
      expect(updatedCode).toContain("function onOpen()");
      expect(updatedAsset.size()).toBe(Buffer.byteLength(updatedCode));

      // Trigger afterEmit
      const done = vi.fn();
      afterEmitCb?.(null, done);
      expect(done).toHaveBeenCalled();
      expect(existsSync(resolve(outDir, "appsscript.json"))).toBe(true);
    });

    it("uses compilation fallback hook and RawSource when available", () => {
      const plugin = unpluginFactory();
      let compilationCb: ((compilation: unknown) => void) | undefined;
      let processAssetsCb: ((assets: Record<string, unknown>) => void) | undefined;
      const updateAssetMock = vi.fn();

      class FakeRawSource {
        readonly text: string;
        constructor(text: string) {
          this.text = text;
        }
      }

      const mockCompiler = {
        // biome-ignore lint/style/useNamingConvention: webpack sources API
        webpack: { sources: { RawSource: FakeRawSource } },
        hooks: {
          compilation: {
            tap: (_name: string, cb: (compilation: unknown) => void) => {
              compilationCb = cb;
            },
          },
        },
      };

      callWebpack(plugin, mockCompiler);

      compilationCb?.({
        hooks: {
          processAssets: {
            tap: (_opts: unknown, cb: (assets: Record<string, unknown>) => void) => {
              processAssetsCb = cb;
            },
          },
        },
        updateAsset: updateAssetMock,
      });

      processAssetsCb?.({
        "Code.js": { source: () => "export function onOpen() {}" },
      });

      expect(updateAssetMock).toHaveBeenCalledWith("Code.js", expect.any(FakeRawSource));
    });

    it("shares setup with rspack hook", () => {
      const plugin = unpluginFactory();
      expect(typeof plugin.rspack).toBe("function");
      expect(plugin.rspack).toBe(plugin.webpack);

      const mockCompiler = {
        options: {
          context: undefined,
          output: { path: undefined },
        },
        hooks: {
          afterEmit: { tapAsync: vi.fn() },
        },
      };

      callRspack(plugin, mockCompiler);
      expect(mockCompiler.hooks.afterEmit.tapAsync).toHaveBeenCalled();
    });
  });

  describe("writeBundle (esbuild/Bun fallback)", () => {
    it("warns for unmatched globals", () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { dir, outDir } = setupFixture("warn-globals", { outDir: true });

      const plugin = unpluginFactory({ globals: ["nonExistent"] });

      callEsbuildSetup(plugin, {
        entryPoints: [resolve(dir, "src/main.ts")],
        outdir: outDir,
      });

      callWriteBundle(plugin);

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("nonExistent"));
    });

    it("warns when manifest is not found", () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { dir, outDir } = setupFixture("no-manifest", { manifest: false, outDir: true });

      const plugin = unpluginFactory({ manifest: "missing.json" });

      callEsbuildSetup(plugin, {
        entryPoints: [resolve(dir, "src/main.ts")],
        outdir: outDir,
      });

      callWriteBundle(plugin);

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("manifest not found"));
    });

    it("creates output directory if it does not exist for manifest copy", async () => {
      const { dir } = setupFixture("mkdir-out");
      // Use a nested outDir that doesn't exist yet
      const outDir = resolve(dir, "build/output");

      const plugin = unpluginFactory();

      // Use rollup hook (which calls copyFiles in closeBundle, not postProcessOutputFiles)
      const rollupHooks = plugin.rollup as unknown as RollupHooks;
      rollupHooks.options({ input: resolve(dir, "src/main.ts") });
      rollupHooks.outputOptions({ dir: outDir });

      expect(existsSync(outDir)).toBe(false);

      // closeBundle calls copyFiles which creates the directory
      await rollupHooks.closeBundle();

      expect(existsSync(outDir)).toBe(true);
      expect(existsSync(resolve(outDir, "appsscript.json"))).toBe(true);
    });

    it("copies the manifest in the rolldown closeBundle hook", async () => {
      const { dir, outDir } = setupFixture("rolldown-close");
      const plugin = unpluginFactory();

      const hooks = plugin.rolldown as unknown as RollupHooks;
      hooks.options({ input: resolve(dir, "src/main.ts") });
      hooks.outputOptions({ dir: outDir });
      await hooks.closeBundle();

      expect(existsSync(resolve(outDir, "appsscript.json"))).toBe(true);
    });

    it("skips non-JS files during post-processing", () => {
      const { dir, outDir } = setupFixture("non-js", {
        outFiles: {
          "data.json": '{"key": "value"}',
          "Code.js": "function onOpen() {}",
        },
      });

      const plugin = unpluginFactory();

      callEsbuildSetup(plugin, {
        entryPoints: [resolve(dir, "src/main.ts")],
        outdir: outDir,
      });

      callWriteBundle(plugin);

      expect(readFileSync(resolve(outDir, "data.json"), "utf-8")).toBe('{"key": "value"}');
    });

    it("is skipped when handledByFramework is true", () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

      const plugin = unpluginFactory({ globals: ["test"] });

      // webpack sets handledByFramework = true
      callWebpack(plugin, {
        options: { context: undefined, output: { path: undefined } },
        hooks: { afterEmit: { tapAsync: vi.fn() } },
      });

      callWriteBundle(plugin);

      // Should NOT warn since writeBundle is a no-op
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it("is skipped when meta.framework handles lifecycle hooks natively", () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

      for (const framework of ["vite", "rollup", "rolldown", "webpack", "rspack"] as const) {
        warnSpy.mockClear();
        const plugin = unpluginFactory({ globals: ["test"] }, { framework });
        callWriteBundle(plugin);
        expect(warnSpy).not.toHaveBeenCalled();
      }
    });

    it("executes writeBundle when meta.framework is esbuild or bun", () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { dir, outDir } = setupFixture("meta-fallback", { outDir: true });

      for (const framework of ["esbuild", "bun"] as const) {
        warnSpy.mockClear();
        const plugin = unpluginFactory({ globals: ["test"] }, { framework });
        callEsbuildSetup(plugin, {
          entryPoints: [resolve(dir, "src/main.ts")],
          outdir: outDir,
        });
        callWriteBundle(plugin);
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("test"));
      }
    });
  });

  describe("esbuild outfile support", () => {
    it("resolves outDir from outfile path", () => {
      const { dir, outDir } = setupFixture("esbuild-outfile", { outDir: true });

      const plugin = unpluginFactory();

      callEsbuildSetup(plugin, {
        entryPoints: [resolve(dir, "src/main.ts")],
        outfile: resolve(dir, "dist/bundle.js"),
      });

      callWriteBundle(plugin);

      expect(existsSync(outDir)).toBe(true);
      expect(existsSync(resolve(outDir, "appsscript.json"))).toBe(true);
    });
  });

  describe("vite config", () => {
    it("returns Vite 8 config with rolldownOptions", () => {
      const plugin = unpluginFactory();

      const viteConfig = (plugin.vite as unknown as ViteConfig).config;
      const result = viteConfig({});

      // With Vite 8 installed, should return rolldownOptions-based config
      expect(result).toHaveProperty("build");
      const build = (result as { build: Record<string, unknown> }).build;
      expect(build.minify).toBe(false);
      expect(build).toHaveProperty("rolldownOptions");
    });

    it("handles build config with existing rolldownOptions and lib", () => {
      const plugin = unpluginFactory();
      const viteConfig = (plugin.vite as unknown as ViteConfig).config;
      const result = viteConfig({
        build: {
          lib: { entry: "src/main.ts" },
          rolldownOptions: {
            input: ["src/main.ts"],
            output: { format: "es" },
          },
        },
      });

      const build = (result as { build: Record<string, unknown> }).build;
      // When lib or array input is set, codeSplitting should be undefined (not false)
      const rolldownOutput = (build.rolldownOptions as Record<string, unknown>).output as Record<
        string,
        unknown
      >;
      expect(rolldownOutput.codeSplitting).toBeUndefined();
    });
  });

  describe("transform", () => {
    it("tracks matched explicit globals across modules", () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { dir, outDir } = setupFixture("matched-globals", { outDir: true });

      const plugin = unpluginFactory({ globals: ["getData", "missing"] });

      // Simulate transform calls
      const handler = (plugin.transform as { handler: (code: string) => string | undefined })
        .handler;
      handler("function getData() { return 1; }");

      callEsbuildSetup(plugin, {
        entryPoints: [resolve(dir, "src/main.ts")],
        outdir: outDir,
      });

      callWriteBundle(plugin);

      // "getData" was matched, so no warn for it. "missing" was never matched.
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("missing"));
    });
  });
});
