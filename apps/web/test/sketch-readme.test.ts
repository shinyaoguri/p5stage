/** スケッチの解説の見つけ方 (#1403)。 */

import { describe, expect, it } from "vitest";

import { readmeName, readmeText } from "../src/lib/sketches/readme";

describe("readmeName", () => {
  it("README.md を選び、無ければ大文字と小文字の違いを無視して探す", () => {
    expect(readmeName(["readme.md", "README.md"])).toBe("README.md");
    expect(readmeName(["index.html", "Readme.md"])).toBe("Readme.md");
    expect(readmeName(["README.txt", "notes.md"])).toBeNull();
  });
});

describe("readmeText", () => {
  it("空白だけの解説は、無いのと同じに扱う", () => {
    expect(readmeText({ "README.md": "\n  \n" })).toBeNull();
    expect(readmeText({ "index.html": "x" })).toBeNull();
    expect(readmeText({ "README.md": "# 波" })).toBe("# 波");
  });
});
