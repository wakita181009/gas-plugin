import { describe, expect, it } from "vitest";
import { bundlerOptionsKey, parseViteMajor, singleChunkOutput } from "../../src/core/vite-compat";

describe("parseViteMajor", () => {
  it.each([
    ["8.0.0", 8],
    ["5.4.11", 5],
    ["8.0.0-beta.3", 8],
  ])("parses %s as %i", (version, major) => {
    expect(parseViteMajor(version)).toBe(major);
  });

  it("returns 0 when the version is unknown", () => {
    expect(parseViteMajor(undefined)).toBe(0);
  });
});

describe("bundlerOptionsKey", () => {
  it("uses rolldownOptions from Vite 8", () => {
    expect(bundlerOptionsKey(8)).toBe("rolldownOptions");
    expect(bundlerOptionsKey(9)).toBe("rolldownOptions");
  });

  it("uses rollupOptions before Vite 8", () => {
    expect(bundlerOptionsKey(7)).toBe("rollupOptions");
    expect(bundlerOptionsKey(0)).toBe("rollupOptions");
  });
});

describe("singleChunkOutput", () => {
  it("disables code splitting via codeSplitting on Vite 8+", () => {
    expect(singleChunkOutput(8)).toEqual({ codeSplitting: false });
  });

  it("disables code splitting via inlineDynamicImports before Vite 8", () => {
    expect(singleChunkOutput(5)).toEqual({ inlineDynamicImports: true });
  });
});
