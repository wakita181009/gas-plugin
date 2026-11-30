import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildWithVite, createTestContext } from "./helpers.js";

const FIXTURES_DIR = resolve(import.meta.dirname, ".fixtures-vite");
const { createFixture, readOutput, outputExists, cleanup } = createTestContext(FIXTURES_DIR);

afterEach(() => cleanup());

describe("Vite integration", () => {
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

    await buildWithVite(dir);
    const output = readOutput(dir);

    expect(output).not.toMatch(/^export\s/m);
    expect(output).toContain("function onOpen()");
    expect(output).toContain("function sayHello()");
  });

  it("copies appsscript.json manifest to output", async () => {
    const dir = createFixture("manifest", {
      "src/main.ts": `export function onOpen() {}`,
      "appsscript.json": '{ "timeZone": "Asia/Tokyo", "runtimeVersion": "V8" }',
    });

    await buildWithVite(dir);
    expect(outputExists(dir, "appsscript.json")).toBe(true);
  });

  it("protects globals from tree-shaking", async () => {
    const dir = createFixture("globals", {
      "src/main.ts": `
function getData() {
  return [1, 2, 3];
}

function saveData(data: unknown) {
  console.log(data);
}

export { getData };
`,
      "appsscript.json": '{ "timeZone": "Asia/Tokyo", "runtimeVersion": "V8" }',
    });

    await buildWithVite(dir, { globals: ["getData", "saveData"] });
    const output = readOutput(dir);

    expect(output).toContain("function getData()");
    expect(output).toContain("function saveData(");
    expect(output).not.toContain("__GAS_GLOBALS__");
    expect(output).not.toContain("__gas_keep__");
  });

  it("copies include files to output", async () => {
    const dir = createFixture("include", {
      "src/main.ts": `export function doGet() { return "ok"; }`,
      "appsscript.json": '{ "timeZone": "Asia/Tokyo", "runtimeVersion": "V8" }',
      "src/index.html": "<html><body>Hello</body></html>",
    });

    await buildWithVite(dir, { include: ["src/**/*.html"] });
    expect(outputExists(dir, "index.html")).toBe(true);
  });

  it("autoGlobals protects exported functions", async () => {
    const dir = createFixture("auto-globals", {
      "src/main.ts": `
export function onOpen() {
  console.log("open");
}

export function onEdit() {
  console.log("edit");
}
`,
      "appsscript.json": '{ "timeZone": "Asia/Tokyo", "runtimeVersion": "V8" }',
    });

    await buildWithVite(dir, { autoGlobals: true });
    const output = readOutput(dir);

    expect(output).toContain("function onOpen()");
    expect(output).toContain("function onEdit()");
    expect(output).not.toContain("__gas_keep__");
  });

  it("strips export default function", async () => {
    const dir = createFixture("export-default", {
      "src/main.ts": `
export default function doGet() {
  return "ok";
}
`,
      "appsscript.json": '{ "timeZone": "Asia/Tokyo", "runtimeVersion": "V8" }',
    });

    await buildWithVite(dir);
    const output = readOutput(dir);

    expect(output).not.toMatch(/^export\s/m);
    expect(output).toContain("function doGet()");
  });

  it("keeps renamed exports callable under their exported names", async () => {
    const dir = createFixture("export-alias", {
      "src/main.ts": `
function handlePost(e: unknown) {
  return "posted:" + String(e);
}
const settings = { sheet: "Main" };
export { handlePost as doPost, settings as SETTINGS };
`,
      "appsscript.json": '{ "timeZone": "Asia/Tokyo", "runtimeVersion": "V8" }',
    });

    await buildWithVite(dir);
    const output = readOutput(dir);

    expect(output).not.toMatch(/^export\s/m);
    const exported = new Function(`${output}\nreturn { doPost, SETTINGS };`)();
    expect(exported.doPost("x")).toBe("posted:x");
    expect(exported.SETTINGS).toEqual({ sheet: "Main" });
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

    await expect(buildWithVite(dir)).rejects.toThrow(/another top-level "doPost"/);
  });

  it("does not minify by default", async () => {
    const dir = createFixture("no-minify", {
      "src/main.ts": `
export function onOpen() {
  const greeting = "Hello, World!";
  console.log(greeting);
}
`,
      "appsscript.json": '{ "timeZone": "Asia/Tokyo", "runtimeVersion": "V8" }',
    });

    await buildWithVite(dir);
    const output = readOutput(dir);

    // Should not be minified — readable output (bundler may inline constants)
    expect(output).toContain("Hello, World!");
    // Should have readable function names (not mangled)
    expect(output).toContain("function onOpen()");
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

    await buildWithVite(dir);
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

    await buildWithVite(dir);
    const output = readOutput(dir);

    expect(output).toContain("function getBig(");
    expect(output).toContain('BigInt("12345678901234567890")');
    expect(output).toContain('BigInt("10")');
    expect(output).not.toMatch(/\b\d+n\b/);
  });
});
