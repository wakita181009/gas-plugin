// Vite 8 replaced Rollup with Rolldown: `build.rollupOptions` became
// `build.rolldownOptions`, and `output.inlineDynamicImports: true` became
// `output.codeSplitting: false`.
const ROLLDOWN_VITE_MAJOR = 8;

export type BundlerOptionsKey = "rolldownOptions" | "rollupOptions";

export function parseViteMajor(version: string | undefined): number {
  return Number(version?.split(".")[0] ?? 0);
}

export function bundlerOptionsKey(viteMajor: number): BundlerOptionsKey {
  return viteMajor >= ROLLDOWN_VITE_MAJOR ? "rolldownOptions" : "rollupOptions";
}

export function singleChunkOutput(viteMajor: number): Record<string, boolean> {
  return viteMajor >= ROLLDOWN_VITE_MAJOR
    ? { codeSplitting: false }
    : { inlineDynamicImports: true };
}
