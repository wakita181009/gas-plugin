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
import { createUnplugin, type UnpluginOptions } from "unplugin";
import type { BuildEnvironmentOptions, UserConfig as ViteUserConfig } from "vite";
import { LOG_PREFIX, PLUGIN_NAME } from "./core/constants.js";
import { bundleDialogs, createSingleFileHtmlPlugin, resolveDialogEntries } from "./core/dialog.js";
import { detectNamesToProtect } from "./core/globals.js";
import { copyFilesFlat, resolveIncludeFiles } from "./core/include.js";
import { postProcessBundle } from "./core/post-process.js";
import { removeExportBlocks, stripExportKeywords } from "./core/transforms.js";
import type { GasPluginOptions, WebpackCompiler } from "./core/types.js";
import { extractFirstInput, findRootDir, processBundle } from "./core/utils.js";

export type { GasPluginOptions };
export {
  bundleDialogs,
  createSingleFileHtmlPlugin,
  postProcessBundle,
  removeExportBlocks,
  resolveDialogEntries,
  stripExportKeywords,
};

const GLOBALS_MARKER = "/* __GAS_GLOBALS__ */";

export const unpluginFactory = (options: GasPluginOptions = {}): UnpluginOptions => {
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
  // Vite/Rollup/webpack handle post-processing and file copy in their own hooks.
  // writeBundle is a universal fallback for esbuild/Bun only.
  let handledByFramework = false;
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
    try {
      const req = createRequire(import.meta.url);
      return Number((req("vite/package.json") as { version: string }).version.split(".")[0]);
    } catch {
      // Fallback: if rolldownOptions exists on user config, assume Vite 8+
      return build.rolldownOptions === undefined ? 5 : 8;
    }
  }

  function buildVite8Config(build: BuildEnvironmentOptions) {
    const rolldownOptions = build.rolldownOptions ?? {};
    const rolldownOutput = rolldownOptions.output ?? {};
    const skipSplit = !(build.lib || Array.isArray(rolldownOptions.input));

    return {
      build: {
        minify: build.minify ?? false,
        rolldownOptions: {
          ...rolldownOptions,
          output: {
            ...rolldownOutput,
            codeSplitting: skipSplit ? false : undefined,
          },
        },
      },
    };
  }

  function buildViteLegacyConfig(build: BuildEnvironmentOptions) {
    const rollupOptions = build.rollupOptions ?? {};
    const rollupOutput = rollupOptions.output ?? {};
    const skipSplit = !(build.lib || Array.isArray(rollupOptions.input));

    return {
      build: {
        minify: build.minify ?? false,
        rollupOptions: {
          ...rollupOptions,
          output: {
            ...rollupOutput,
            ...(skipSplit ? { inlineDynamicImports: true } : {}),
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
      if (/\.[jt]sx?$/.test(file)) {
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
        const viteMajor = detectViteMajor(build);
        return viteMajor >= 8 ? buildVite8Config(build) : buildViteLegacyConfig(build);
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
    rollup: {
      options(inputOptions: { input?: unknown }) {
        handledByFramework = true;
        const firstInput = extractFirstInput(inputOptions.input);
        if (firstInput) {
          rootDir = findRootDir(firstInput, manifest);
        }
      },

      outputOptions(outputOptions: { dir?: string }) {
        if (outputOptions.dir) {
          outDir = resolve(outputOptions.dir);
        }
      },

      generateBundle(_options: unknown, bundle: unknown) {
        processBundle(bundle);
      },

      async closeBundle() {
        await handleBundleClosing();
      },
    },

    // Rolldown-specific hooks
    rolldown: {
      options(inputOptions: { input?: unknown }) {
        handledByFramework = true;
        const firstInput = extractFirstInput(inputOptions.input);
        if (firstInput) {
          rootDir = findRootDir(firstInput, manifest);
        }
      },

      outputOptions(outputOptions: { dir?: string }) {
        if (outputOptions.dir) {
          outDir = resolve(outputOptions.dir);
        }
      },

      generateBundle(_options: unknown, bundle: unknown) {
        processBundle(bundle);
      },

      async closeBundle() {
        await handleBundleClosing();
      },
    },

    webpack(compiler: WebpackCompiler) {
      handledByFramework = true;
      if (compiler.options.context) {
        rootDir = compiler.options.context;
      }
      if (compiler.options.output.path) {
        outDir = compiler.options.output.path;
      }

      compiler.hooks.afterEmit.tapAsync(
        PLUGIN_NAME,
        (_compilation: unknown, callback: (err?: Error) => void) => {
          postProcessOutputFiles();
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
    },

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
