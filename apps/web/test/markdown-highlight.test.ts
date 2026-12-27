/** Markdown のコード例の色付け (#1406)。 */

import { describe, expect, it } from "vitest";

import {
  highlightCode,
  tokenizeJavaScript,
  type TokenKind,
} from "../src/lib/markdown/highlight";
import { renderDescription } from "../src/lib/studios/markdown";

const of = (code: string, kind: TokenKind): string[] =>
  tokenizeJavaScript(code)
    .filter((token) => token.kind === kind)
    .map((token) => token.text);

describe("tokenizeJavaScript", () => {
  it("予約語・数・文字列・コメントを分ける", () => {
    const code =
      "// 円を並べる\nfor (let x = 0; x < width; x += 80.5) {\n  text(`x: ${x}`, x, 0xff); /* 印 */\n}";
    expect(of(code, "keyword")).toEqual(["for", "let"]);
    expect(of(code, "number")).toEqual(["0", "80.5", "0xff"]);
    expect(of(code, "string")).toEqual(["`x: ${x}`"]);
    expect(of(code, "comment")).toEqual(["// 円を並べる", "/* 印 */"]);
  });

  it("名前の一部や、点の後ろの語は予約語にしない", () => {
    expect(of("format(letter); Array.of(1); a.default", "keyword")).toEqual([]);
    expect(of("[...new Set(a)]", "keyword")).toEqual(["new"]);
    expect(of("x1 + y2", "number")).toEqual([]);
  });

  it("割り算と正規表現を分ける", () => {
    expect(of("width / 2 + height / 2", "regexp")).toEqual([]);
    expect(of("(a + b) / 2 / c", "regexp")).toEqual([]);
    expect(of("s.split(/[/,]+/g)", "regexp")).toEqual(["/[/,]+/g"]);
    expect(of("return /a\\/b/.test(s)", "regexp")).toEqual(["/a\\/b/"]);
  });

  it.each([
    "'閉じない文字列\nlet a = 1;",
    "`閉じない",
    "/* 閉じない",
    "/[閉じない",
    "日本語 = \u{1F600} + '\\",
    "",
  ])("書きかけでも、つなげると元に戻る: %j", (code) => {
    expect(
      tokenizeJavaScript(code)
        .map((token) => token.text)
        .join("")
    ).toBe(code);
  });

  it("閉じない記号が続いても、すぐに終わる", () => {
    const started = performance.now();
    for (const part of ["/[", "/a", "`\\", "/*", "'"]) {
      tokenizeJavaScript(part.repeat(10_000));
    }
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("highlightCode", () => {
  const escape = (text: string): string => text.replaceAll("<", "&lt;");

  it("色を付けない言語と長すぎるコードは、描く側に任せる", () => {
    expect(highlightCode("let a", "", escape)).toBe("");
    expect(highlightCode("let a", "python", escape)).toBe("");
    expect(highlightCode("a".repeat(20_001), "js", escape)).toBe("");
  });

  it("どの種類の中身もエスケープする", () => {
    const html = highlightCode("'<b>' // <i>\nx < y", "js", escape);
    expect(html).toBe(
      '<span data-token="string">\'&lt;b>\'</span> <span data-token="comment">// &lt;i></span>\nx &lt; y'
    );
  });
});

describe("説明の中のコード例", () => {
  it("js と書いたコードに色が付き、書かなければ文字のまま出る", () => {
    expect(
      renderDescription("```js\nlet s = '<script>';\n```", { headingBase: 3 })
    ).toBe(
      '<pre><code class="language-js"><span data-token="keyword">let</span> s = ' +
        "<span data-token=\"string\">'&lt;script&gt;'</span>;\n</code></pre>\n"
    );
    expect(
      renderDescription("```\nlet s\n```", { headingBase: 3 })
    ).not.toContain("data-token");
  });
});
