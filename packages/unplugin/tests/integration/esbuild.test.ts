import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTestContext } from "./helpers.js";

const FIXTURES_DIR = resolve(import.meta.dirname, ".fixtures-esbuild");
const { createFixture, readOutput, outputExists, cleanup } = createTestContext(FIXTURES_DIR);

afterEach(() => cleanup());

async function buildWithEsbuild(fixtureDir: string, pluginOptions: Record<string, unknown> = {}) {
  const esbuild = await import("esbuild");
  const gasPlugin = (await import("../../src/esbuild.js")).default;

  await esbuild.build({
    entryPoints: [resolve(fixtureDir, "src/main.ts")],
    bundle: true,
    outdir: resolve(fixtureDir, "dist"),
    entryNames: "Code",
    format: "esm",
    plugins: [gasPlugin(pluginOptions)],
    logLevel: "silent",
  });
}

describe("esbuild integration", () => {
  it("builds a basic GAS project and strips exports", async () => {
    const dir = createFixture("basic", {
      "src/main.ts": `
export function onOpen() {
  console.log("open");
}

export function sayHello() {
  return "hello";
}
`,
      "appsscript.json": '{ "timeZone": "Asia/Tokyo", "runtimeVersion": "V8" }',
    });

    await buildWithEsbuild(dir);
    const output = readOutput(dir);

    expect(output).not.toMatch(/^export\s/m);
    expect(output).toContain("onOpen");
    expect(output).toContain("sayHello");
  });

  it("copies appsscript.json manifest to output", async () => {
    const dir = createFixture("manifest", {
      "src/main.ts": `export function onOpen() {}`,
      "appsscript.json": '{ "timeZone": "Asia/Tokyo", "runtimeVersion": "V8" }',
    });

    await buildWithEsbuild(dir);
    expect(outputExists(dir, "appsscript.json")).toBe(true);
  });

  it("fails the build when a renamed export collides with an internal top-level name", async () => {
    const dir = createFixture("export-alias-collision", {
      "src/lib.ts": `
export function doPost() {
  return "lib";
}
export function useLib() {
  return doPost();
}
`,
      "src/main.ts": `
import { useLib } from "./lib";
function handlePost() {
  return useLib();
}
export { handlePost as doPost };
`,
      "appsscript.json": '{ "timeZone": "Asia/Tokyo", "runtimeVersion": "V8" }',
    });

    await expect(buildWithEsbuild(dir)).rejects.toThrow(/another top-level "doPost"/);
  });

  it("removes globals markers from output", async () => {
    const dir = createFixture("globals", {
      "src/main.ts": `
export function getData() {
  return [1, 2, 3];
}
`,
      "appsscript.json": '{ "timeZone": "Asia/Tokyo", "runtimeVersion": "V8" }',
    });

    await buildWithEsbuild(dir, { globals: ["getData"] });
    const output = readOutput(dir);

    expect(output).not.toContain("__gas_keep__");
    expect(output).not.toContain("__GAS_GLOBALS__");
  });

  it("defaults format to esm when omitted and strips exports without IIFE wrapper", async () => {
    const esbuild = await import("esbuild");
    const gasPlugin = (await import("../../src/esbuild.js")).default;

    const dir = createFixture("default-format", {
      "src/main.ts": `
export function onOpen() {
  console.log("auto format");
}
`,
      "appsscript.json": '{ "timeZone": "Asia/Tokyo", "runtimeVersion": "V8" }',
    });

    await esbuild.build({
      entryPoints: [resolve(dir, "src/main.ts")],
      bundle: true,
      outdir: resolve(dir, "dist"),
      entryNames: "Code",
      // format intentionally omitted
      plugins: [gasPlugin()],
      logLevel: "silent",
    });

    const output = readOutput(dir);
    expect(output).not.toMatch(/^export\s/m);
    expect(output).toMatch(/^function onOpen\(\)/m);
    expect(output).not.toMatch(/^\(\(\) => \{/m);
  });

  it("supports outfile destination option", async () => {
    const esbuild = await import("esbuild");
    const gasPlugin = (await import("../../src/esbuild.js")).default;

    const dir = createFixture("outfile", {
      "src/main.ts": `
export function onOpen() {
  console.log("outfile test");
}
`,
      "appsscript.json": '{ "timeZone": "Asia/Tokyo", "runtimeVersion": "V8" }',
    });

    await esbuild.build({
      entryPoints: [resolve(dir, "src/main.ts")],
      bundle: true,
      outfile: resolve(dir, "dist/CustomCode.js"),
      plugins: [gasPlugin()],
      logLevel: "silent",
    });

    const output = readOutput(dir, "CustomCode.js");
    expect(output).not.toMatch(/^export\s/m);
    expect(output).toMatch(/^function onOpen\(\)/m);
    expect(outputExists(dir, "appsscript.json")).toBe(true);
  });

  it("downlevels ES2021+ syntax via default es2020 target", async () => {
    const dir = createFixture("es2020-downlevel", {
      "src/main.ts": `
export function compute(input?: number) {
  let value = input;
  value ??= 1_000_000;
  return value;
}
`,
      "appsscript.json": '{ "timeZone": "Asia/Tokyo", "runtimeVersion": "V8" }',
    });

    await buildWithEsbuild(dir);
    const output = readOutput(dir);

    expect(output).toContain("function compute(");
    expect(output).not.toContain("??=");
    expect(output).not.toContain("1_000_000");
  });

  it("downlevels BigInt literals to BigInt() constructor calls", async () => {
    const dir = createFixture("bigint-downlevel", {
      "src/main.ts": `
export function getBig(offset: bigint) {
  const a = 12345678901234567890n;
  return a + offset + 10n;
}
`,
      "appsscript.json": '{ "timeZone": "Asia/Tokyo", "runtimeVersion": "V8" }',
    });

    await buildWithEsbuild(dir);
    const output = readOutput(dir);

    expect(output).toContain("function getBig(");
    expect(output).toContain('BigInt("12345678901234567890")');
    expect(output).toContain('BigInt("10")');
    expect(output).not.toMatch(/\b\d+n\b/);
  });
});
