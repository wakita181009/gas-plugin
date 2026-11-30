import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import type { PluginBuild as EsbuildPluginBuild } from "esbuild";
import { createUnplugin, type UnpluginContextMeta, type UnpluginOptions } from "unplugin";
import type { BuildEnvironmentOptions, UserConfig as ViteUserConfig } from "vite";
import { LOG_PREFIX, PLUGIN_NAME } from "./core/constants.js";
import { bundleDialogs, createSingleFileHtmlPlugin, resolveDialogEntries } from "./core/dialog.js";
import { detectNamesToProtect } from "./core/globals.js";
import { copyFilesFlat, resolveIncludeFiles } from "./core/include.js";
import { postProcessBundle } from "./core/post-process.js";
import { removeExportBlocks, stripExportKeywords } from "./core/transforms.js";
import type { GasPluginOptions, RspackCompiler, WebpackCompiler } from "./core/types.js";
import { extractFirstInput, findRootDir, processBundle } from "./core/utils.js";
import { bundlerOptionsKey, parseViteMajor, singleChunkOutput } from "./core/vite-compat.js";

export type { GasPluginOptions, UnpluginContextMeta, UnpluginOptions };
export {
  bundleDialogs,
  createSingleFileHtmlPlugin,
  postProcessBundle,
  removeExportBlocks,
  resolveDialogEntries,
  stripExportKeywords,
};

const GLOBALS_MARKER = "/* __GAS_GLOBALS__ */";

export const unpluginFactory = (
  options: GasPluginOptions = {},
  meta: Partial<UnpluginContextMeta> = {},
): UnpluginOptions => {
  const {
    manifest = "appsscript.json",
    include = [],
    globals = [],
    autoGlobals = true,
    dialogs,
  } = options;

  let rootDir = process.cwd();
  let outDir = "dist";
  let outFile: string | undefined;
  // Frameworks with native lifecycle hooks (Vite, Rollup, Rolldown, webpack, rspack) handle
  // post-processing and file copy in their own hooks.
  // writeBundle is a universal fallback for esbuild and Bun only.
  let handledByFramework = Boolean(
    meta.framework && meta.framework !== "esbuild" && meta.framework !== "bun",
  );
  const matchedGlobals = new Set<string>();

  function resolveOutDir(): string {
    return resolve(rootDir, outDir);
  }

  function copyFiles() {
    const resolvedOutDir = resolveOutDir();

    if (!existsSync(resolvedOutDir)) {
      mkdirSync(resolvedOutDir, { recursive: true });
    }

    const src = resolve(rootDir, manifest);
    const dest = resolve(resolvedOutDir, "appsscript.json");

    if (existsSync(src)) {
      copyFileSync(src, dest);
    } else {
      console.warn(`${LOG_PREFIX} manifest not found: ${manifest}. Skipping copy.`);
    }

    if (include.length > 0) {
      const files = resolveIncludeFiles(include, rootDir);
      copyFilesFlat(files, resolvedOutDir);
    }
  }

  function detectViteMajor(build: BuildEnvironmentOptions): number {
    if (meta.versions?.vite) {
      return Number(meta.versions.vite.split(".")[0]);
    }
    try {
      const req = createRequire(import.meta.url);
      return parseViteMajor((req("vite/package.json") as { version: string }).version);
    } catch {
      // Fallback: if rolldownOptions exists on user config, assume Vite 8+
      return build.rolldownOptions === undefined ? 5 : 8;
    }
  }

  function buildViteConfig(build: BuildEnvironmentOptions, viteMajor: number) {
    const key = bundlerOptionsKey(viteMajor);
    const bundlerOptions = (build[key] ?? {}) as { input?: unknown; output?: object };
    const skipSplit = !(build.lib || Array.isArray(bundlerOptions.input));

    return {
      build: {
        minify: build.minify ?? false,
        [key]: {
          ...bundlerOptions,
          output: {
            ...bundlerOptions.output,
            ...(skipSplit ? singleChunkOutput(viteMajor) : {}),
          },
        },
      },
    };
  }

  function warnUnmatchedGlobals() {
    for (const name of globals) {
      if (!matchedGlobals.has(name)) {
        console.warn(`${LOG_PREFIX} globals: "${name}" was not found in any source module`);
      }
    }
  }

  function postProcessFile(filePath: string) {
    const content = readFileSync(filePath, "utf-8");
    const processed = postProcessBundle(content);
    if (processed !== content) {
      writeFileSync(filePath, processed, "utf-8");
    }
  }

  function postProcessOutputFiles() {
    if (outFile && existsSync(outFile)) {
      postProcessFile(outFile);
      return;
    }

    const resolvedOutDir = resolveOutDir();
    if (!existsSync(resolvedOutDir)) return;
    const files = readdirSync(resolvedOutDir);

    for (const file of files) {
      if (/\.[jt]sx?$/.test(file) && !file.endsWith(".d.ts")) {
        postProcessFile(resolve(resolvedOutDir, file));
      }
    }
  }

  function handleBundleClosing(): Promise<void> | void {
    warnUnmatchedGlobals();
    copyFiles();
    if (dialogs) {
      return bundleDialogs(dialogs, { rootDir, outDir: resolveOutDir() });
    }
  }

  // Shared hooks for Rollup-compatible bundlers (Rollup and Rolldown)
  const rollupCompatibleHooks = {
    options(inputOptions: { input?: unknown }) {
      handledByFramework = true;
      const firstInput = extractFirstInput(inputOptions.input);
      if (firstInput) {
        rootDir = findRootDir(firstInput, manifest);
      }
    },

    outputOptions(outputOptions: { dir?: string; inlineDynamicImports?: boolean }) {
      if (outputOptions.dir) {
        outDir = resolve(outputOptions.dir);
      }
      if (outputOptions.inlineDynamicImports === undefined) {
        outputOptions.inlineDynamicImports = true;
      }
    },

    generateBundle(_options: unknown, bundle: unknown) {
      processBundle(bundle);
    },

    async closeBundle() {
      await handleBundleClosing();
    },
  };

  function updateCompilationAsset(
    name: string,
    asset: { source: () => string | Buffer },
    compiler: {
      webpack?: { sources?: unknown };
      rspack?: { sources?: unknown };
    },
    compilation: {
      updateAsset?: (name: string, newSource: unknown) => void;
    },
  ) {
    if (!/\.[jt]sx?$/.test(name) || name.endsWith(".d.ts")) return;
    const source = asset.source();
    const content = typeof source === "string" ? source : source.toString("utf-8");
    const processed = postProcessBundle(content);
    if (processed === content) return;

    const sources = (compiler.webpack?.sources ?? compiler.rspack?.sources) as
      | Record<string, new (source: string) => unknown>
      | undefined;
    const RawSource = sources?.RawSource;
    if (RawSource) {
      compilation.updateAsset?.(name, new RawSource(processed));
    } else if (compilation.updateAsset) {
      compilation.updateAsset(name, {
        source: () => processed,
        size: () => Buffer.byteLength(processed),
      });
    }
  }

  function setupWebpackLikeCompiler(compiler: WebpackCompiler | RspackCompiler) {
    handledByFramework = true;
    const c = compiler as unknown as {
      options?: { context?: string; output?: { path?: string } };
      webpack?: { sources?: unknown };
      rspack?: { sources?: unknown };
      hooks?: {
        thisCompilation?: {
          tap: (name: string, cb: (compilation: Record<string, unknown>) => void) => void;
        };
        compilation?: {
          tap: (name: string, cb: (compilation: Record<string, unknown>) => void) => void;
        };
        afterEmit?: {
          tapAsync: (
            name: string,
            cb: (_compilation: unknown, callback: (err?: Error) => void) => void,
          ) => void;
        };
      };
    };

    if (c.options?.context) {
      rootDir = c.options.context;
    }
    if (c.options?.output?.path) {
      outDir = c.options.output.path;
    }

    let processedInCompilation = false;

    const tapProcessAssets = (compilation: Record<string, unknown>) => {
      const hooks = compilation.hooks as
        | {
            processAssets?: {
              tap: (
                options: { name: string; stage: number },
                fn: (assets: Record<string, { source: () => string | Buffer }>) => void,
              ) => void;
            };
          }
        | undefined;
      if (!hooks?.processAssets) return;
      const stage = (compilation.PROCESS_ASSETS_STAGE_OPTIMIZE as number | undefined) ?? 100;
      hooks.processAssets.tap(
        {
          name: PLUGIN_NAME,
          stage,
        },
        (assets: Record<string, { source: () => string | Buffer }>) => {
          for (const [name, asset] of Object.entries(assets)) {
            updateCompilationAsset(
              name,
              asset,
              c,
              compilation as { updateAsset?: (n: string, s: unknown) => void },
            );
          }
          processedInCompilation = true;
        },
      );
    };

    if (c.hooks?.thisCompilation) {
      c.hooks.thisCompilation.tap(PLUGIN_NAME, tapProcessAssets);
    } else if (c.hooks?.compilation) {
      c.hooks.compilation.tap(PLUGIN_NAME, tapProcessAssets);
    }

    c.hooks?.afterEmit?.tapAsync(
      PLUGIN_NAME,
      (_compilation: unknown, callback: (err?: Error) => void) => {
        if (!processedInCompilation) {
          postProcessOutputFiles();
        }
        const pending = handleBundleClosing();
        if (!pending) {
          callback();
          return;
        }
        pending.then(
          () => callback(),
          (err: unknown) => callback(err instanceof Error ? err : new Error(String(err))),
        );
      },
    );
  }

  return {
    name: PLUGIN_NAME,

    transform: {
      filter: {
        id: {
          include: [/\.[jt]sx?(\?|$)/],
          exclude: [/\0/],
        },
      },
      handler(code: string) {
        const toInject = detectNamesToProtect(code, globals, autoGlobals);

        // Track which explicit globals were matched across all modules
        for (const name of toInject) {
          if (globals.includes(name)) matchedGlobals.add(name);
        }

        if (toInject.length === 0) return;

        const refs = toInject.join(", ");
        return `${code}\n${GLOBALS_MARKER} globalThis.__gas_keep__ = [${refs}];\n`;
      },
    },

    // Vite-specific hooks
    vite: {
      enforce: "post" as const,
      apply: "build" as const,

      config(config: ViteUserConfig) {
        handledByFramework = true;
        const build: BuildEnvironmentOptions = config.build ?? {};
        return buildViteConfig(build, detectViteMajor(build));
      },

      configResolved(config: { root: string; build: { outDir: string } }) {
        rootDir = config.root;
        outDir = config.build.outDir;
      },

      generateBundle(_options: unknown, bundle: unknown) {
        processBundle(bundle);
      },

      async closeBundle() {
        await handleBundleClosing();
      },
    },

    // Rollup-specific hooks
    rollup: rollupCompatibleHooks,

    // Rolldown-specific hooks
    rolldown: rollupCompatibleHooks,

    webpack: setupWebpackLikeCompiler,

    rspack: setupWebpackLikeCompiler,

    // esbuild-specific hooks
    esbuild: {
      setup(build: EsbuildPluginBuild) {
        const opts = build.initialOptions;
        if (!opts.format) {
          opts.format = "esm";
        } else if (opts.format === "iife") {
          console.warn(
            `${LOG_PREFIX} esbuild format "iife" wraps output in a closure, preventing GAS from detecting global triggers. Consider using format "esm".`,
          );
        }

        const firstEntry = extractFirstInput(opts.entryPoints);
        if (firstEntry) {
          rootDir = findRootDir(firstEntry, manifest);
        }
        if (opts.outdir) {
          outDir = resolve(opts.outdir);
        } else if (opts.outfile) {
          outFile = resolve(opts.outfile);
          outDir = dirname(outFile);
        }
      },
    },

    // writeBundle: universal fallback for esbuild/Bun (skipped when framework handles it)
    async writeBundle() {
      if (handledByFramework) return;
      postProcessOutputFiles();
      await handleBundleClosing();
    },
  };
};

export const unplugin = /* @__PURE__ */ createUnplugin(unpluginFactory);

export default unplugin;
