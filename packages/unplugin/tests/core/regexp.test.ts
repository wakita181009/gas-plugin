import { describe, expect, it } from "vitest";
import { escapeRegExp } from "../../src/core/regexp";

describe("escapeRegExp", () => {
  it("escapes every regex metacharacter", () => {
    const special = [".", "*", "+", "?", "^", "$", "{", "}", "(", ")", "|", "[", "]", "\\"].join(
      "",
    );
    expect(new RegExp(`^${escapeRegExp(special)}$`).test(special)).toBe(true);
  });

  it("escapes only the metacharacters in bundler file and binding names", () => {
    expect(escapeRegExp("onOpen$1")).toBe("onOpen\\$1");
    expect(escapeRegExp("index-abc123.js")).toBe("index-abc123\\.js");
  });
});
