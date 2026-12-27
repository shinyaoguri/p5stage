import { describe, expect, it } from "vitest";

import {
  indentCode,
  parseReference,
} from "../src/scripts/editor/reference-doc";

describe("資料の説明文 (#1378)", () => {
  it("要約・本文・例・引数・戻り値に分ける", () => {
    const doc = parseReference(`Draws it.

See [fill()](https://p5js.org/reference/p5/fill/)
or <a href="https://example.com">MDN</a> and <code>x</code>.
- one \`<div>\`
- two

\`draw(() => {
go();
});\`\`it()\` works.
@param x first
line.
@param y
@returns the result.`);
    expect(doc.summary).toEqual([{ kind: "text", text: "Draws it." }]);
    expect(doc.blocks).toEqual([
      {
        kind: "paragraph",
        content: [
          { kind: "text", text: "See " },
          {
            kind: "link",
            text: "fill()",
            href: "https://p5js.org/reference/p5/fill/",
          },
          { kind: "text", text: " or MDN and " },
          { kind: "code", text: "x" },
          { kind: "text", text: "." },
        ],
      },
      {
        kind: "list",
        items: [
          [
            { kind: "text", text: "one " },
            { kind: "code", text: "<div>" },
          ],
          [{ kind: "text", text: "two" }],
        ],
      },
      { kind: "code", text: "draw(() => {\n  go();\n});" },
      {
        kind: "paragraph",
        content: [
          { kind: "code", text: "it()" },
          { kind: "text", text: " works." },
        ],
      },
    ]);
    expect([...doc.parameters]).toEqual([
      ["x", [{ kind: "text", text: "first line." }]],
    ]);
    expect(doc.returns).toEqual([{ kind: "text", text: "the result." }]);
  });

  it("公式の資料のほかへのリンクは作らない", () => {
    const doc = parseReference("[a](https://example.com/) [b](javascript:1)");
    expect(doc.summary.map((part) => part.kind)).toEqual(["text"]);
  });

  it("バッククォートの閉じ忘れで、文章をコードにしない", () => {
    const doc = parseReference("A.\n\nB `one\n\nC `two` d\ne");
    expect(doc.blocks.map((entry) => entry.kind)).toEqual([
      "paragraph",
      "paragraph",
    ]);
  });
});

describe("コード例の字下げ (#1378)", () => {
  it("1 行で開いた括弧は 1 段とし、文字列とコメントの中は数えない", () => {
    const code = [
      "if (a) {",
      "log('}'); // it's {",
      "f({",
      "a: 1",
      "});",
      "}",
      "b()",
      ".c();",
    ];
    expect(indentCode(code.join("\n")).split("\n")).toEqual([
      "if (a) {",
      "  log('}'); // it's {",
      "  f({",
      "    a: 1",
      "  });",
      "}",
      "b()",
      "  .c();",
    ]);
  });

  it("字下げが残っている例は触らない", () => {
    expect(indentCode("a {\n   b\n}")).toBe("a {\n   b\n}");
  });
});
