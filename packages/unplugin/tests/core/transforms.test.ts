import { describe, expect, it } from "vitest";
import {
  removeExportBlocks,
  stripExportKeywords,
  stripExports,
  transformBigIntLiterals,
} from "../../src";

describe("stripExportKeywords", () => {
  it("strips export from function declarations", () => {
    const input = "export function onOpen() {\n  console.log('hello');\n}";
    const result = stripExportKeywords(input);
    expect(result).toBe("function onOpen() {\n  console.log('hello');\n}");
  });

  it("strips export from async function declarations", () => {
    const input = "export async function doPost(e) {\n  return e;\n}";
    const result = stripExportKeywords(input);
    expect(result).toBe("async function doPost(e) {\n  return e;\n}");
  });

  it("strips export from const declarations", () => {
    const input = "export const processData = () => { return 1; };";
    const result = stripExportKeywords(input);
    expect(result).toBe("const processData = () => { return 1; };");
  });

  it("strips export from let declarations", () => {
    const input = "export let counter = 0;";
    const result = stripExportKeywords(input);
    expect(result).toBe("let counter = 0;");
  });

  it("strips export from var declarations", () => {
    const input = "export var legacy = true;";
    const result = stripExportKeywords(input);
    expect(result).toBe("var legacy = true;");
  });

  it("handles multiple export declarations", () => {
    const input = [
      "export function foo() {}",
      "export const bar = 1;",
      "export async function baz() {}",
    ].join("\n");
    const result = stripExportKeywords(input);
    expect(result).toBe(
      ["function foo() {}", "const bar = 1;", "async function baz() {}"].join("\n"),
    );
  });

  it("returns code unchanged when no exports exist", () => {
    const input = "function foo() {}\nconst bar = 1;";
    const result = stripExportKeywords(input);
    expect(result).toBe(input);
  });

  it("does not modify export inside a string literal", () => {
    const input = 'const msg = "export function fake() {}";';
    const result = stripExportKeywords(input);
    expect(result).toBe(input);
  });

  it("does not modify export inside a comment", () => {
    const input = "// export function commented() {}";
    const result = stripExportKeywords(input);
    expect(result).toBe(input);
  });

  it("only strips export at the start of a line", () => {
    const input = "  export function indented() {}";
    const result = stripExportKeywords(input);
    // indented export is NOT stripped (only line-start exports)
    expect(result).toBe(input);
  });

  it("strips export from class declarations", () => {
    const input = "export class MyService {\n  run() {}\n}";
    const result = stripExportKeywords(input);
    expect(result).toBe("class MyService {\n  run() {}\n}");
  });

  it("strips export from abstract class declarations", () => {
    const input = "export abstract class Base {\n  abstract run(): void;\n}";
    const result = stripExportKeywords(input);
    expect(result).toBe("abstract class Base {\n  abstract run(): void;\n}");
  });
});

describe("removeExportBlocks", () => {
  it("removes single named export block", () => {
    const input = "function foo() {}\nexport { foo };";
    const result = removeExportBlocks(input);
    expect(result).toBe("function foo() {}\n");
  });

  it("removes multi-name export block", () => {
    const input = "function foo() {}\nfunction bar() {}\nexport { foo, bar };";
    const result = removeExportBlocks(input);
    expect(result).toBe("function foo() {}\nfunction bar() {}\n");
  });

  it("keeps a renamed function export callable under its exported name", () => {
    const input = "function foo() {}\nexport { foo as bar };";
    const result = removeExportBlocks(input);
    expect(result).toBe(
      "function foo() {}\nfunction bar(...args) { return foo.apply(this, args); }",
    );
  });

  it("keeps a renamed async function export callable under its exported name", () => {
    const input = "async function foo() {}\nexport { foo as bar };";
    const result = removeExportBlocks(input);
    expect(result).toContain("function bar(...args) { return foo.apply(this, args); }");
  });

  it("aliases a renamed non-function export with a var binding", () => {
    const input = "const config = { a: 1 };\nexport { config as CONFIG };";
    const result = removeExportBlocks(input);
    expect(result).toBe("const config = { a: 1 };\nvar CONFIG = config;");
  });

  it("handles bundler-renamed exports mixed with plain ones", () => {
    const input = [
      "function onOpen$1() {}",
      "function helper() {}",
      "export {",
      "  helper,",
      "  onOpen$1 as onOpen",
      "};",
    ].join("\n");
    const result = removeExportBlocks(input);
    expect(result).toContain("function onOpen(...args) { return onOpen$1.apply(this, args); }");
    expect(result).not.toContain("export");
    expect(result).not.toMatch(/function helper\(\.\.\.args\)/);
  });

  it("does not alias exports renamed to default", () => {
    const input = "function foo() {}\nexport { foo as default };";
    const result = removeExportBlocks(input);
    expect(result).toBe("function foo() {}\n");
  });

  it("throws when the exported name collides with another top-level declaration", () => {
    const input = [
      "function doPost() {}",
      "function handlePost() { return doPost(); }",
      "export { handlePost as doPost };",
    ].join("\n");
    expect(() => removeExportBlocks(input)).toThrow(/another top-level "doPost"/);
  });

  it("throws when the exported name collides with a top-level const", () => {
    const input = "const SETTINGS = {};\nconst settings = {};\nexport { settings as SETTINGS };";
    expect(() => removeExportBlocks(input)).toThrow(/"SETTINGS"/);
  });

  it("ignores nested declarations when checking for collisions", () => {
    const input = [
      "function handlePost() {",
      "  function doPost() {}",
      "  return doPost();",
      "}",
      "export { handlePost as doPost };",
    ].join("\n");
    expect(removeExportBlocks(input)).toContain(
      "function doPost(...args) { return handlePost.apply(this, args); }",
    );
  });

  it("does not treat a name prefix as a collision", () => {
    const input =
      "function doPostHelper() {}\nfunction handlePost() {}\nexport { handlePost as doPost };";
    expect(removeExportBlocks(input)).toContain("function doPost(...args)");
  });

  it("uses a var alias when only a nested function shares the local name", () => {
    const input = [
      "const handler = { run() {} };",
      "function wrap() {",
      "  function handler() {}",
      "}",
      "export { handler as HANDLER };",
    ].join("\n");
    expect(removeExportBlocks(input)).toContain("var HANDLER = handler;");
  });

  it("removes export default prefix", () => {
    const input = "export default function handler() {}";
    const result = removeExportBlocks(input);
    expect(result).toBe("function handler() {}");
  });

  it("removes export default from expression", () => {
    const input = "export default 42;";
    const result = removeExportBlocks(input);
    expect(result).toBe("const __gas_default__ = 42;");
  });

  it("converts anonymous default function export to a valid assignment", () => {
    const input = "export default function () {}";
    const result = removeExportBlocks(input);
    expect(result).toBe("const __gas_default__ = function () {}");
  });

  it("converts default object literal export to a valid assignment", () => {
    const input = "export default { value: 1 };";
    const result = removeExportBlocks(input);
    expect(result).toBe("const __gas_default__ = { value: 1 };");
  });

  it("removes multiple export blocks", () => {
    const input = [
      "function foo() {}",
      "function bar() {}",
      "export { foo };",
      "export { bar };",
    ].join("\n");
    const result = removeExportBlocks(input);
    expect(result.trim()).toBe("function foo() {}\nfunction bar() {}");
  });

  it("returns code unchanged when no export blocks exist", () => {
    const input = "function foo() {}\nconst bar = 1;";
    const result = removeExportBlocks(input);
    expect(result).toBe(input);
  });

  it("removes export block without semicolon", () => {
    const input = "function foo() {}\nexport { foo }";
    const result = removeExportBlocks(input);
    expect(result).toBe("function foo() {}\n");
  });

  it("removes multiline export block correctly", () => {
    const input = [
      "function foo() {}",
      "function bar() {}",
      "export {",
      "  foo,",
      "  bar as baz,",
      "};",
    ].join("\n");
    const result = removeExportBlocks(input);
    expect(result.trim()).toBe(
      "function foo() {}\nfunction bar() {}\nfunction baz(...args) { return bar.apply(this, args); }",
    );
  });

  it("removes export all declaration", () => {
    const input = "function foo() {}\nexport * from './other';";
    const result = removeExportBlocks(input);
    expect(result.trim()).toBe("function foo() {}");
  });
});

describe("stripExports (single-pass AST transformation)", () => {
  it("strips inline export keywords and removes export blocks in a single pass", () => {
    const input = [
      "export function onOpen() { console.log('open'); }",
      "export const API_KEY = 'secret';",
      "function helper() {}",
      "export { helper as doHelper };",
      "export default function main() {}",
    ].join("\n");

    const result = stripExports(input);
    expect(result).toBe(
      [
        "function onOpen() { console.log('open'); }",
        "const API_KEY = 'secret';",
        "function helper() {}",
        "function doHelper(...args) { return helper.apply(this, args); }",
        "function main() {}",
      ].join("\n"),
    );
  });

  it("handles anonymous default export expressions", () => {
    const input = "export default { hello: 'world' };";
    const result = stripExports(input);
    expect(result).toBe("const __gas_default__ = { hello: 'world' };");
  });

  it("removes globals marker injections in the same pass", () => {
    const input = [
      "export function doGet() {}",
      "/* __GAS_GLOBALS__ */ globalThis.__gas_keep__ = [doGet];",
      "export { doGet };",
    ].join("\n");
    const result = stripExports(input);
    expect(result.trim()).toBe("function doGet() {}");
  });

  it("strips exports and downlevels BigInt literals in the same pass", () => {
    const input = [
      "export const limit = 100n;",
      "export function check(x) { return x > 0n; }",
    ].join("\n");
    const result = stripExports(input);
    expect(result).toBe(
      ['const limit = BigInt("100");', 'function check(x) { return x > BigInt("0"); }'].join("\n"),
    );
  });

  it("handles empty or export-free code unchanged", () => {
    const input = "function foo() {}\nconst bar = 42;";
    expect(stripExports(input)).toBe(input);
    expect(stripExports("")).toBe("");
  });
});

describe("transformBigIntLiterals", () => {
  it("transforms decimal BigInt literals to BigInt() calls", () => {
    const input = "const a = 10n;\nconst b = 0n;";
    const result = transformBigIntLiterals(input);
    expect(result).toBe('const a = BigInt("10");\nconst b = BigInt("0");');
  });

  it("transforms large arbitrary-precision BigInt literals", () => {
    const input = "const big = 123456789012345678901234567890n;";
    const result = transformBigIntLiterals(input);
    expect(result).toBe('const big = BigInt("123456789012345678901234567890");');
  });

  it("normalizes BigInt literals with numeric separators", () => {
    const input = "const val = 1_000_000n;";
    const result = transformBigIntLiterals(input);
    expect(result).toBe('const val = BigInt("1000000");');
  });

  it("normalizes hex, octal, and binary BigInt literals", () => {
    const input = "const h = 0x10n;\nconst o = 0o12n;\nconst b = 0b1010n;";
    const result = transformBigIntLiterals(input);
    expect(result).toBe(
      'const h = BigInt("16");\nconst o = BigInt("10");\nconst b = BigInt("10");',
    );
  });

  it("transforms negative BigInt expressions", () => {
    const input = "const neg = -42n;";
    const result = transformBigIntLiterals(input);
    expect(result).toBe('const neg = -BigInt("42");');
  });

  it("transforms BigInt inside arithmetic and object expressions", () => {
    const input = 'const sum = 1n + 2n;\nconst map = { [1n]: "first" };';
    const result = transformBigIntLiterals(input);
    expect(result).toBe(
      'const sum = BigInt("1") + BigInt("2");\nconst map = { [BigInt("1")]: "first" };',
    );
  });

  it("returns code unchanged when no BigInt literals exist", () => {
    const input = "const a = 10;\nfunction test() { return 'not bigint'; }";
    expect(transformBigIntLiterals(input)).toBe(input);
    expect(transformBigIntLiterals("var a = 10;")).toBe("var a = 10;");
    expect(transformBigIntLiterals("// comment with n")).toBe("// comment with n");
  });

  it("removes bare __gas_keep__ with CRLF and ignores unrelated destructuring", () => {
    const input =
      'function doGet() {}\r\n__gas_keep__ = [doGet];\r\nglobalThis["__gas_keep__"] = [doGet];\r\n[a] = ["__gas_keep__"];';
    expect(stripExports(input)).toBe('function doGet() {}\r\n[a] = ["__gas_keep__"];');
  });
});
