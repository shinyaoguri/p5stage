/**
 * 型定義の説明文のリファレンスへのリンクを Markdown のリンクへ書き換える前処理
 * (vite/p5-reference-links.ts) の単体テスト (Issue #195)。
 *
 * ホバーにリンクが出て押せるかは E2E (e2e/completion.spec.ts) が見る。手元の p5 の
 * 型定義に書き換え漏れが無いかは p5-types.test.ts が見る。
 */

import { describe, expect, it } from "vitest";

import { linkP5References, p5ReferenceUrl } from "../vite/p5-reference-links";

describe("p5ReferenceUrl", () => {
  it.each([
    // 2 系の説明文の相対リンク
    ["#/p5/fill", "https://p5js.org/reference/p5/fill/"],
    ["#/p5.Vector/add", "https://p5js.org/reference/p5.Vector/add/"],
    ["#/p5.Color", "https://p5js.org/reference/p5/p5.Color/"],
    ["#/p5/p5.Color", "https://p5js.org/reference/p5/p5.Color/"],
    ["#/p5/DEGREES", "https://p5js.org/reference/p5/constants/DEGREES/"],
    ["#/p5/fill/", "https://p5js.org/reference/p5/fill/"],
    // サイトの根からのパス
    ["/reference/p5/angleMode/", "https://p5js.org/reference/p5/angleMode/"],
    [
      "/reference/p5.Element/size",
      "https://p5js.org/reference/p5.Element/size/",
    ],
    ["/reference/p5/P2D", "https://p5js.org/reference/p5/constants/P2D/"],
    [
      "/reference/p5/constants/PI/",
      "https://p5js.org/reference/p5/constants/PI/",
    ],
    // 公式サイトの絶対 URL
    [
      "https://p5js.org/reference/p5/setMoveThreshold",
      "https://p5js.org/reference/p5/setMoveThreshold/",
    ],
  ])("%s → %s", (href, url) => {
    expect(p5ReferenceUrl(href)).toBe(url);
  });

  it.each([
    // リファレンスの外
    "https://developer.mozilla.org/en-US/docs/Web/API/Event",
    "https://p5js.org/tutorials/intro-to-shaders/",
    "/learn/accessible-labels.html",
    "p5/fill",
    "http://p5js.org/reference/p5/fill/",
    "https://p5js.org.example.com/reference/p5/fill/",
    // クエリ・断片の付いた形 (どのページを指すか決められない)
    "#/p5/fill?x=1",
    "#/p5/fill#examples",
    "https://p5js.org/reference/#3D%20Primitives",
    // 壊れた形
    "#/",
    "#/p5",
    "#/fill",
    "#/Vector/add",
    "#/p5//fill",
    "#/p5/fill/extra",
    "#/p5.Vector/p5.Color",
    "#/p5/constants",
    "/reference/p5/constants/pi/",
    "#/p5/for loop",
    "javascript:alert(1)",
    "",
  ])("%s は書き換えない", (href) => {
    expect(p5ReferenceUrl(href)).toBeNull();
  });
});

describe("linkP5References", () => {
  it("相対リンクを Markdown のリンクにする", () => {
    expect(
      linkP5References(
        ' * the current <a href="#/p5/colorMode">colorMode()</a>. A <a href="#/p5.Color">p5.Color</a>'
      )
    ).toBe(
      " * the current [colorMode()](https://p5js.org/reference/p5/colorMode/). A [p5.Color](https://p5js.org/reference/p5/p5.Color/)"
    );
  });

  it("行をまたぐ文字は改行ごと残す", () => {
    // TypeScript が行頭の ` * ` を外すので、Markdown では 1 段落の中の改行になる。
    expect(
      linkP5References(
        ' * If the sketch <a href="#/p5/angleMode">\n * angleMode()</a> is set'
      )
    ).toBe(
      " * If the sketch [\n * angleMode()](https://p5js.org/reference/p5/angleMode/) is set"
    );
  });

  it("ほかの属性と空白の入ったタグも読む", () => {
    expect(
      linkP5References(
        '<a target="_blank" href = "/reference/p5/p5.Color/">color</a>'
      )
    ).toBe("[color](https://p5js.org/reference/p5/p5.Color/)");
  });

  it("文字が空なら名前を文字にする", () => {
    expect(linkP5References('<a href="#/p5.Vector/add"></a>')).toBe(
      "[add](https://p5js.org/reference/p5.Vector/add/)"
    );
  });

  it.each([
    // リファレンスの外の絶対 URL は文字のまま (押せるリンクを増やさない)
    '<a href="https://developer.mozilla.org/en-US/docs/Web/API/Event" target="_blank">Event</a>',
    // 引用符の欠けたタグ (上流の説明文に実在する)
    '<a href="#/p5/for>`for` loop,</a> but each',
    // シングルクォートの属性は読まない
    "<a href='#/p5/fill'>fill()</a>",
    // 文字に角括弧 (Markdown のリンクの境界と紛れる)
    '<a href="#/p5/fill">fill[0]</a>',
    // クエリの付いたリンク
    '<a href="#/p5/fill?x=1">fill()</a>',
  ])("%s は触らない", (source) => {
    expect(linkP5References(source)).toBe(source);
  });

  it("閉じていないタグから JSDoc の外の </a> までは検出しない", () => {
    const source = [
      '/** Use this when calling <a href="#/p5/createCanvas"> (for example,',
      " */",
      "declare const P2D: 'p2d';",
      "/** x </a> */",
    ].join("\n");

    expect(linkP5References(source)).toBe(source);
  });

  it("閉じていないタグから段落をまたいだ </a> までは検出しない", () => {
    const source = [
      ' * a <a href="#/p5.Color">p5.Color> object',
      " * ",
      " * next paragraph</a>",
    ].join("\n");

    expect(linkP5References(source)).toBe(source);
  });

  it("リンクを含まない文字は 1 文字も変わらない", () => {
    const source = "/**\n * Draws a circle.\n */\nfunction circle(): void;\n";

    expect(linkP5References(source)).toBe(source);
  });
});
