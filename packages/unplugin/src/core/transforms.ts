import { LOG_PREFIX } from "./constants.js";

/**
 * Strip `export` keyword from inline declarations.
 *
 * Handles patterns like:
 *   export function foo() { ... }
 *   export async function bar() { ... }
 *   export const x = ...
 *   export let y = ...
 *   export var z = ...
 *   export class Foo { ... }
 *   export abstract class Bar { ... }
 *
 * These become bare top-level declarations that GAS can call.
 */
export function stripExportKeywords(code: string): string {
  let result = code;

  result = result.replace(/^export\s+(function\s)/gm, "$1");
  result = result.replace(/^export\s+(async\s+function\s)/gm, "$1");
  result = result.replace(/^export\s+(const\s)/gm, "$1");
  result = result.replace(/^export\s+(let\s)/gm, "$1");
  result = result.replace(/^export\s+(var\s)/gm, "$1");
  result = result.replace(/^export\s+(class\s)/gm, "$1");
  result = result.replace(/^export\s+(abstract\s+class\s)/gm, "$1");

  return result;
}

const IDENTIFIER = "[A-Za-z_$][\\w$]*";
const RENAMED_SPECIFIER_RE = new RegExp(`^(${IDENTIFIER})\\s+as\\s+(${IDENTIFIER})$`);

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Bundlers emit top-level declarations at column 0, so anchoring to line start
// keeps nested (indented) declarations from matching.
function isTopLevelFunction(name: string, code: string): boolean {
  return new RegExp(
    `^(?:export\\s+)?(?:async\\s+)?function\\s*\\*?\\s*${escapeRegExp(name)}\\s*\\(`,
    "m",
  ).test(code);
}

function isTopLevelDeclared(name: string, code: string): boolean {
  return new RegExp(
    `^(?:export\\s+)?(?:(?:async\\s+)?function\\s*\\*?|class|var|let|const)\\s*${escapeRegExp(name)}(?![\\w$])`,
    "m",
  ).test(code);
}

/**
 * Bundlers emit `export { local as exported }` when they rename a declaration
 * (e.g. Rollup's `onOpen$1 as onOpen` on name collisions). Dropping the block
 * would leave GAS with no top-level `exported`, so re-bind it.
 *
 * Functions get a declaration stub rather than a `var` alias because the GAS
 * editor only lists function declarations as runnable.
 *
 * esbuild and Rolldown do not reserve export names when deconflicting, so an
 * internal top-level binding may already own `exported`. GAS has a single
 * global scope, so that cannot be fixed by text rewriting — fail the build.
 */
function aliasRenamedExports(specifiers: string, code: string): string {
  const aliases: string[] = [];
  for (const raw of specifiers.split(",")) {
    const match = raw.trim().match(RENAMED_SPECIFIER_RE);
    if (!match) continue;
    const [, local, exported] = match;
    if (local === exported || exported === "default") continue;
    if (isTopLevelDeclared(exported, code)) {
      throw new Error(
        `${LOG_PREFIX} Cannot expose "${local}" as "${exported}": another top-level "${exported}" already exists in the bundle. GAS shares one global scope, so rename one of them in your source.`,
      );
    }
    aliases.push(
      isTopLevelFunction(local, code)
        ? `function ${exported}(...args) { return ${local}.apply(this, args); }`
        : `var ${exported} = ${local};`,
    );
  }
  return aliases.join("\n");
}

/**
 * Remove remaining export blocks from bundled output:
 *   - `export { foo, bar };`
 *   - `export default expression;`
 *
 * Vite library mode typically generates `export { ... }` blocks
 * at the end of the output after all declarations.
 */
export function removeExportBlocks(code: string): string {
  let result = code;
  const defaultExportBinding = "__gas_default__";

  // Replace `export { ... };`, keeping renamed specifiers reachable under their exported name
  result = result.replace(/^export\s*\{([^}]*)\}\s*;?\s*$/gm, (_match, specifiers: string) =>
    aliasRenamedExports(specifiers, code),
  );

  // Preserve named declarations as top-level function/class declarations.
  result = result.replace(
    /^export\s+default\s+((?:async\s+)?function(?:\s*\*)?\s+[A-Za-z_$][\w$]*)/gm,
    "$1",
  );
  result = result.replace(/^export\s+default\s+(class\s+[A-Za-z_$][\w$]*)/gm, "$1");

  // Convert remaining default exports into a valid assignment.
  result = result.replace(/^export\s+default\s+/gm, `const ${defaultExportBinding} = `);

  return result;
}
