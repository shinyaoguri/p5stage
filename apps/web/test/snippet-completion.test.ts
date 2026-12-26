/**
 * p5.js のスニペット (Issue #194) の一覧と、出す場所の読み取り。
 *
 * 候補が実際にリストへ出て、選ぶと入るかは E2E (e2e/completion.spec.ts) が見る。
 * ここで固定するのはブラウザを立てずに確かめられる 3 つ。
 *
 * - **一覧そのもの**。挿入した結果が構文として読めること、載せた名前が手元の p5 で
 *   本当に呼ばれる関数であること (p5 の版が上がって消えたら、ここが落ちる)
 * - **どこで出すか**。関数の中や行の途中に骨組みが出ると、型定義の候補を選ぶ邪魔に
 *   なる。出るべき場所で出ないのは気付けるが、こちらは気付きにくい
 * - **何を出すか**。既に書いてある `draw` の骨組みをもう一度出さない
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Script } from "node:vm";

import { DEFAULT_SKETCH_FILES } from "@p5stage/shared";
import { describe, expect, it } from "vitest";

import {
  SNIPPETS,
  codePositionAt,
  definesFunction,
  snippetContext,
  snippetInsertText,
  snippetPlainText,
  snippetsAt,
  usesInstanceMode,
  type Snippet,
  type SnippetContext,
} from "../src/scripts/editor/snippet-completion";
import { resolveP5PackageDirectory } from "../vite/p5-types";

/** 一覧のうち、p5 が呼ぶ関数の骨組み。 */
const ENTRY_POINTS = SNIPPETS.filter(
  (snippet) => snippet.role === "entry-point"
);

/** 手元の p5 の型定義 (グローバル)。補完の候補もここから出る (ADR 0030)。 */
const P5_GLOBALS = readFileSync(
  join(resolveP5PackageDirectory(), "types", "global.d.ts"),
  "utf8"
);

/** 型定義が、その名前のグローバル関数を宣言しているか。 */
function p5Declares(name: string): boolean {
  return new RegExp(`^function ${name}\\(`, "m").test(P5_GLOBALS);
}

/** 構文として読めるか (実行はしない)。 */
function parses(code: string): boolean {
  try {
    new Script(code);
    return true;
  } catch {
    return false;
  }
}

function snippet(body: readonly string[]): Snippet {
  return {
    label: "test",
    role: "statement",
    description: { en: "", ja: "" },
    body,
  };
}

describe("SNIPPETS (一覧)", () => {
  it("名前が重ならない", () => {
    const labels = SNIPPETS.map((entry) => entry.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("名前は英字だけ", () => {
    // 打っている途中の単語 (英字) と照らし、定義済みかを探す正規表現にもそのまま
    // 埋める。記号や数字が混ざると、どちらも黙って合わなくなる。
    for (const entry of SNIPPETS) {
      expect(entry.label, entry.label).toMatch(/^[A-Za-z]+$/);
    }
  });

  it("説明を持つ", () => {
    // 型定義の同じ名前の候補と並んだとき、見分けはこの説明に懸かっている。
    for (const entry of SNIPPETS) {
      for (const text of Object.values(entry.description)) {
        expect(text.trim(), entry.label).not.toBe("");
      }
    }
  });

  it("挿入してすぐの姿が、どれも JavaScript として読める", () => {
    for (const entry of SNIPPETS) {
      expect(parses(snippetPlainText(entry)), entry.label).toBe(true);
    }
  });

  it("構文の検査は、壊れたコードを通さない", () => {
    // 上のテストが何も見ていない (何でも通す) なら、ここが落ちる。
    expect(parses("function draw() {")).toBe(false);
    expect(parses("for (let i = 0; i < 10; i++ {\n}")).toBe(false);
  });

  it("カーソルの止まる場所 ($0) を、ちょうど 1 つ持つ", () => {
    for (const entry of SNIPPETS) {
      const stops = snippetInsertText(entry).match(/\$0|\$\{0\}/g) ?? [];
      expect(stops, entry.label).toHaveLength(1);
    }
  });

  it("タブストップのほかに `$` を持たない", () => {
    // Monaco は `$` を書式の一部として読む。対応していない形 (`${TM_FILENAME}` や
    // テンプレート文字列の `${x}`) が紛れると、挿入される文字が黙って変わる。
    for (const entry of SNIPPETS) {
      expect(snippetPlainText(entry), entry.label).not.toContain("$");
    }
  });

  it("タブストップの番号は 1 から続く", () => {
    for (const entry of SNIPPETS) {
      const numbers = [...snippetInsertText(entry).matchAll(/\$\{?(\d+)/g)].map(
        (match) => Number(match[1])
      );
      const used = [...new Set(numbers)]
        .filter((number) => number !== 0)
        .sort((a, b) => a - b);
      expect(used, entry.label).toEqual(
        used.map((_number, index) => index + 1)
      );
    }
  });

  it("字下げはタブで書いてある", () => {
    // 空白で書くと、Monaco がタブ幅の設定に合わせて直せない。
    for (const entry of SNIPPETS) {
      for (const line of entry.body) {
        expect(line, entry.label).not.toMatch(/^\t* /);
      }
    }
  });

  it("p5 が呼ぶ関数の骨組みは、名前と同じ関数を定義する", () => {
    expect(ENTRY_POINTS).not.toHaveLength(0);
    for (const entry of ENTRY_POINTS) {
      expect(entry.body[0], entry.label).toBe(`function ${entry.label}() {`);
      // 選んだ直後に、その骨組みはもう出なくなる。
      expect(definesFunction(snippetPlainText(entry), entry.label)).toBe(true);
    }
  });

  it("載せた名前は、手元の p5 が呼ぶ関数として型定義にある", () => {
    for (const entry of ENTRY_POINTS) {
      expect(p5Declares(entry.label), entry.label).toBe(true);
    }
  });

  it("p5 2 系で呼ばれなくなった関数は、型定義に無い (上の突き合わせが効く)", () => {
    // `preload` は 2 系で廃止、`touchStarted` はポインタイベントに統一されて消えた。
    // これらを一覧に足すと、上のテストが落ちる。
    expect(p5Declares("preload")).toBe(false);
    expect(p5Declares("touchStarted")).toBe(false);
  });

  it("骨組みの中で呼ぶ p5 の関数も、型定義にある", () => {
    for (const entry of ENTRY_POINTS) {
      const calls = [...snippetPlainText(entry).matchAll(/^\t+(\w+)\(/gm)].map(
        (match) => match[1] ?? ""
      );
      for (const name of calls) {
        expect(p5Declares(name), `${entry.label} の ${name}`).toBe(true);
      }
    }
  });
});

describe("snippetPlainText", () => {
  it("初期値つきのタブストップは、初期値になる", () => {
    expect(
      snippetPlainText(snippet(["for (let ${1:i} = 0; ${1:i} < ${2:10};) {"]))
    ).toBe("for (let i = 0; i < 10;) {");
  });

  it("初期値の無いタブストップは、何も残さない", () => {
    expect(snippetPlainText(snippet(["a($1, ${2});", "\t$0"]))).toBe(
      "a(, );\n\t"
    );
  });

  it("行は改行でつなぎ、字下げのタブはそのまま", () => {
    expect(snippetPlainText(snippet(["{", "\tx;", "}"]))).toBe("{\n\tx;\n}");
  });
});

describe("codePositionAt", () => {
  it("何も無ければ、どの括弧の中でもない", () => {
    expect(codePositionAt("")).toEqual({
      depth: 0,
      innermost: null,
      last: null,
    });
  });

  it("開いたままの括弧を数え、すぐ外側の種類を返す", () => {
    expect(codePositionAt("function draw() {\n")).toEqual({
      depth: 1,
      innermost: "block",
      last: "{",
    });
    expect(codePositionAt("function draw() {\n  rect(\n")).toEqual({
      depth: 2,
      innermost: "(",
      last: "(",
    });
    expect(codePositionAt("const xs = [\n")?.innermost).toBe("[");
  });

  /** その `{` で終わるソースの、すぐ外側の括弧。 */
  const innermostAfter = (source: string) =>
    codePositionAt(`${source}\n`)?.innermost;

  it("関数や制御構文の本体は、文を並べるブロック", () => {
    for (const source of [
      "function draw() {",
      "async function setup() {",
      "if (mouseIsPressed) {",
      "for (let i = 0; i < 10; i++) {",
      "while (true) {",
      "switch (key) {",
      "p.setup = function () {",
      "new p5((p) => {",
      "const step = () => {",
      "if (a) {\n} else {",
      "if (a) {\n} else if (b) {",
      "do {",
      "try {",
      "try {\n} catch (error) {",
      "try {\n} finally {",
      "class Ball {\n  move() {",
      "const o = {\n  move() {",
    ]) {
      expect(innermostAfter(source), source).toBe("block");
    }
  });

  it("裸のブロックも、文を並べるブロック", () => {
    expect(innermostAfter("{")).toBe("block");
    expect(innermostAfter("let x = 1;\n{")).toBe("block");
    expect(innermostAfter("function draw() {\n  {")).toBe("block");
    expect(innermostAfter("function draw() {\n}\n{")).toBe("block");
  });

  it("クラスの本体は、文を並べる場所ではない", () => {
    expect(innermostAfter("class Ball {")).toBe("members");
    expect(innermostAfter("class Ball extends Shape {")).toBe("members");
    expect(innermostAfter("const Ball = class {")).toBe("members");
  });

  it("オブジェクトリテラルと分割代入は、文を並べる場所ではない", () => {
    for (const source of [
      "const o = {",
      "o = {",
      "foo({",
      "foo(1, {",
      "const xs = [{",
      "return {",
      "const {",
      "let a = b ? {",
      "const f = (a = {",
    ]) {
      expect(innermostAfter(source), source).toBe("members");
    }
  });

  it("`:` の後ろは、外側が文を並べる場所のときだけブロック", () => {
    // `case 1: {` とラベル。
    expect(innermostAfter("switch (key) {\n  case 1: {")).toBe("block");
    expect(innermostAfter("outer: {")).toBe("block");
    // オブジェクトリテラルの中の `key: {` は、入れ子のオブジェクト。
    expect(innermostAfter("const o = {\n  position: {")).toBe("members");
    expect(innermostAfter("foo(a ? b : {")).toBe("members");
  });

  it("ブロックを開く語は、語の切れ目から始まるものだけ", () => {
    // `redo`・`retry` で終わる名前の後ろはブロックではない (`class Undo extends Redo {`)。
    expect(innermostAfter("class Undo extends redo {")).toBe("members");
    expect(innermostAfter("const o = retry {")).toBe("members");
    expect(innermostAfter("o.do {")).toBe("members");
    expect(innermostAfter("$else {")).toBe("members");
    // いちばん長い語でも、手前の 1 文字まで見ている。
    expect(innermostAfter("class Last extends Xfinally {")).toBe("members");
    // 対照: ファイルの頭にあっても、語そのものなら開く。
    expect(innermostAfter("try {")).toBe("block");
    expect(innermostAfter("do {")).toBe("block");
    // 間にコメントを挟んでも変わらない。
    expect(innermostAfter("if (a) {\n} else /* それ以外 */ {")).toBe("block");
  });

  it("比較の `>` の後ろは、アロー関数の本体と読まない", () => {
    expect(innermostAfter("const o = a > {")).toBe("members");
  });

  it("閉じた括弧は数えない", () => {
    expect(
      codePositionAt("function draw() {\n  circle(1, 2, 3);\n}\n")
    ).toEqual({ depth: 0, innermost: null, last: "}" });
  });

  it("文字列の中の括弧は数えない", () => {
    expect(codePositionAt('text("{ (", 0, 0);\n')?.depth).toBe(0);
    expect(codePositionAt("text('[', 0, 0);\n")?.depth).toBe(0);
    expect(codePositionAt("const s = `{\n(`;\n")?.depth).toBe(0);
  });

  it("エスケープした引用符では、文字列が閉じない", () => {
    expect(codePositionAt('text("\\"{", 0, 0);\n')?.depth).toBe(0);
  });

  it("コメントの中の括弧は数えない", () => {
    expect(codePositionAt("// {\n")?.depth).toBe(0);
    expect(codePositionAt("/* { ( */\n")?.depth).toBe(0);
    expect(codePositionAt("/*\n * {\n */\n")?.depth).toBe(0);
  });

  it("コメントは「手前の最後の 1 文字」に数えない", () => {
    expect(codePositionAt("let f = // 後で決める\n")?.last).toBe("=");
    expect(codePositionAt("let f = 1; /* x */\n")?.last).toBe(";");
  });

  it("文字列の中で終われば null", () => {
    expect(codePositionAt('text("abc')).toBeNull();
    expect(codePositionAt("const s = `1 行目\n")).toBeNull();
  });

  it("コメントの中で終われば null", () => {
    expect(codePositionAt("// メモ")).toBeNull();
    expect(codePositionAt("/*\n * メモ\n")).toBeNull();
  });

  it("閉じ忘れた引用符は、その行で打ち切る", () => {
    // 打ち切らないと、引用符 1 つの閉じ忘れで後ろのファイル全部が文字列になり、
    // 以降どこでもスニペットが出なくなる。
    expect(codePositionAt("let s = 'abc\nfunction draw() {\n")).toEqual({
      depth: 1,
      innermost: "block",
      last: "{",
    });
  });

  it("文字列で終われば、手前の最後の 1 文字は閉じの引用符", () => {
    expect(codePositionAt('let s = "abc"\n')?.last).toBe('"');
    expect(codePositionAt("let s = `a\nb`\n")?.last).toBe("`");
  });

  it("閉じ括弧が余っていれば null (読み違えている)", () => {
    expect(codePositionAt("}\n")).toBeNull();
    expect(codePositionAt("function draw() {\n}\n}\n")).toBeNull();
  });

  it("割り算は、コメントの始まりと読まない", () => {
    expect(codePositionAt("let half = width / 2;\n{\n")?.depth).toBe(1);
  });
});

/**
 * カーソルの位置を `|` で書いたソースから、文脈を判定する。`|` より前は全部、
 * 後ろはその行の終わりまでを渡す (Monaco から渡すものと同じ切り方)。
 */
function contextAt(source: string): SnippetContext | null {
  const cursor = source.indexOf("|");
  if (cursor === -1) throw new Error("カーソル (|) がありません");
  const rest = source.slice(cursor + 1);
  const lineEnd = rest.indexOf("\n");
  return snippetContext(
    source.slice(0, cursor),
    lineEnd === -1 ? rest : rest.slice(0, lineEnd)
  );
}

describe("snippetContext", () => {
  it("関数の外の行頭で打っている単語は、関数の外の文の頭", () => {
    expect(contextAt("mouse|")).toEqual({ start: 0, topLevel: true });
  });

  it("何も打っていない空行でも出せる (Ctrl+Space で呼んだとき)", () => {
    expect(contextAt("|")).toEqual({ start: 0, topLevel: true });
    expect(contextAt("let x = 1;\n|\n")).toEqual({ start: 0, topLevel: true });
  });

  it("関数を閉じた後は、関数の外", () => {
    expect(contextAt("function setup() {\n  noLoop();\n}\n\nmouse|")).toEqual({
      start: 0,
      topLevel: true,
    });
  });

  it("関数の中は、文の頭ではあるが関数の外ではない", () => {
    expect(contextAt("function draw() {\n  fo|\n}")).toEqual({
      start: 2,
      topLevel: false,
    });
  });

  it("関数の中の、字下げの無い行頭も関数の外ではない", () => {
    // 関数の中の空行をクリックすると、カーソルは行頭 (字下げなし) に立つ。
    // 字下げだけを見ていると、ここで `mouse` と打ったときに骨組みが出る。
    expect(contextAt("function draw() {\n  background(0);\nmouse|\n}")).toEqual(
      { start: 0, topLevel: false }
    );
  });

  it("instance mode の関数の中も、関数の外ではない", () => {
    expect(contextAt("new p5((p) => {\n  set|\n});")).toEqual({
      start: 2,
      topLevel: false,
    });
  });

  it("字下げのある行は、括弧の外でも関数の外と見なさない", () => {
    expect(contextAt("let x = 1;\n  mouse|")).toEqual({
      start: 2,
      topLevel: false,
    });
    expect(contextAt("\tmouse|")).toEqual({ start: 1, topLevel: false });
  });

  it("行の途中には出さない", () => {
    expect(contextAt("let f = mouse|")).toBeNull();
    expect(contextAt("circle(mouse|")).toBeNull();
    expect(contextAt("} for|")).toBeNull();
  });

  it("メンバアクセスの後ろには出さない", () => {
    expect(contextAt("this.for|")).toBeNull();
    expect(contextAt("  p.setup|")).toBeNull();
  });

  it("同じ行の後ろにコードがあれば出さない", () => {
    expect(contextAt("mouse|X + 1")).toBeNull();
    expect(contextAt("for| (const x of xs) {}")).toBeNull();
    expect(contextAt("|circle(1, 2, 3);")).toBeNull();
  });

  it("後ろが空白だけなら出す", () => {
    expect(contextAt("mouse|   \nlet x;")).toEqual({
      start: 0,
      topLevel: true,
    });
  });

  it("文字列・コメントの中には出さない", () => {
    expect(contextAt('text("mouse|')).toBeNull();
    expect(contextAt("// mouse|")).toBeNull();
    expect(contextAt("/*\nmouse|\n*/")).toBeNull();
    expect(contextAt("const s = `\nmouse|\n`;")).toBeNull();
  });

  it("コメントの次の行には出す", () => {
    expect(contextAt("// マウスを押したら\nmouse|")).toEqual({
      start: 0,
      topLevel: true,
    });
    expect(contextAt("/* メモ */\nmouse|")).toEqual({
      start: 0,
      topLevel: true,
    });
  });

  it("引数や配列を折り返した途中には出さない", () => {
    expect(contextAt("circle(\n  mouse|")).toBeNull();
    expect(contextAt("const xs = [\n  for|")).toBeNull();
  });

  it("クラスの本体・オブジェクトリテラルの中には出さない", () => {
    // メソッドの名前やキーを打つ場所。クラスの本体では言語サービスが何も出さない
    // ので、ここで答えると `fo` と打っただけで `for` の骨組みがリストに立つ。
    expect(contextAt("class Ball {\n  fo|\n}")).toBeNull();
    expect(
      contextAt("class Ball {\n  constructor() {\n  }\n  fo|\n}")
    ).toBeNull();
    expect(contextAt("const o = {\n  fo|\n};")).toBeNull();
    expect(
      contextAt("const o = {\n  x: 1,\n  position: {\n    fo|")
    ).toBeNull();
    expect(contextAt("createButton({\n  fo|")).toBeNull();
  });

  it("クラスのメソッドの中は、文の頭", () => {
    expect(contextAt("class Ball {\n  move() {\n    fo|\n  }\n}")).toEqual({
      start: 4,
      topLevel: false,
    });
    expect(contextAt("class Ball {\n  constructor() {\n    fo|")).toEqual({
      start: 4,
      topLevel: false,
    });
  });

  it("クラスを閉じた後は、関数の外", () => {
    expect(contextAt("class Ball {\n  move() {\n  }\n}\n\nmouse|")).toEqual({
      start: 0,
      topLevel: true,
    });
  });

  it("前の行から式が続いていれば出さない", () => {
    // Monaco はこの続きの行を字下げしない。
    expect(contextAt("let f =\nmouse|")).toBeNull();
    expect(contextAt("let f = 1 +\nmouse|")).toBeNull();
    expect(contextAt("let f = // 後で決める\nmouse|")).toBeNull();
    expect(contextAt("let a = 1,\nkey|")).toBeNull();
  });

  it("`case` の次の行は文の頭", () => {
    expect(
      contextAt("function draw() {\n  switch (key) {\n    case 1:\n      fo|")
    ).toEqual({ start: 6, topLevel: false });
  });

  it("セミコロンの無い文の次の行は文の頭", () => {
    expect(contextAt("let x = 1\nmouse|")).toEqual({
      start: 0,
      topLevel: true,
    });
    expect(contextAt("noLoop()\nmouse|")).toEqual({ start: 0, topLevel: true });
  });

  it("英字でないものが混ざった単語には出さない", () => {
    // 一覧の名前は英字だけ。数字や記号まで単語に入れると、置き換える範囲が
    // 名前と合わなくなる。
    expect(contextAt("mouse1|")).toBeNull();
    expect(contextAt("$mouse|")).toBeNull();
  });
});

describe("definesFunction", () => {
  it("関数宣言を定義と読む", () => {
    expect(definesFunction("function draw() {\n}", "draw")).toBe(true);
    expect(definesFunction("function draw () {}", "draw")).toBe(true);
    expect(definesFunction("async function setup() {}", "setup")).toBe(true);
  });

  it("変数への代入の形も定義と読む", () => {
    expect(definesFunction("const draw = () => {};", "draw")).toBe(true);
    expect(definesFunction("let draw;\ndraw = function () {};", "draw")).toBe(
      true
    );
    expect(definesFunction("window.draw = () => {};", "draw")).toBe(true);
    expect(definesFunction("globalThis.draw = draw2;", "draw")).toBe(true);
  });

  it("名前が一部だけ重なる関数は、定義と読まない", () => {
    expect(definesFunction("function drawCircle() {}", "draw")).toBe(false);
    expect(definesFunction("function redraw() {}", "draw")).toBe(false);
    expect(definesFunction("const drawing = 1;", "draw")).toBe(false);
    expect(
      definesFunction("function mousePressedOnce() {}", "mousePressed")
    ).toBe(false);
  });

  it("呼び出しや比較は、定義と読まない", () => {
    expect(definesFunction("draw();", "draw")).toBe(false);
    expect(definesFunction("redraw();", "draw")).toBe(false);
    expect(definesFunction("if (window.draw === undefined) {}", "draw")).toBe(
      false
    );
    expect(definesFunction("btn.mousePressed(() => {});", "mousePressed")).toBe(
      false
    );
  });

  it("空のソースは何も定義していない", () => {
    expect(definesFunction("", "draw")).toBe(false);
  });
});

describe("usesInstanceMode", () => {
  it("`new p5(` があれば instance mode", () => {
    expect(usesInstanceMode("new p5((p) => {\n});")).toBe(true);
    expect(usesInstanceMode("const app = new p5 (sketch, 'box');")).toBe(true);
  });

  it("p5 のクラスを作るだけなら instance mode ではない", () => {
    expect(usesInstanceMode("const v = new p5.Vector(1, 2);")).toBe(false);
    expect(usesInstanceMode("function setup() {}")).toBe(false);
    expect(usesInstanceMode("const x = renew.p5(1);")).toBe(false);
  });
});

/** その場所で出すスニペットの名前。 */
function labelsAt(context: SnippetContext, scripts: readonly string[]) {
  return snippetsAt(context, scripts).map((entry) => entry.label);
}

const TOP_LEVEL: SnippetContext = { start: 0, topLevel: true };
const IN_FUNCTION: SnippetContext = { start: 2, topLevel: false };

describe("snippetsAt", () => {
  it("何も書いていない作品の関数の外では、一覧の全部を順のまま出す", () => {
    expect(labelsAt(TOP_LEVEL, [""])).toEqual(
      SNIPPETS.map((entry) => entry.label)
    );
  });

  it("関数の中では、どこでも書ける文だけを出す", () => {
    expect(labelsAt(IN_FUNCTION, [""])).toEqual(["for"]);
  });

  it("既に定義してある関数の骨組みは出さない", () => {
    const labels = labelsAt(TOP_LEVEL, ["function draw() {\n}\n"]);
    expect(labels).not.toContain("draw");
    // 対照: 定義していないものは出る。
    expect(labels).toContain("setup");
    expect(labels).toContain("mousePressed");
  });

  it("別のファイルで定義してある関数の骨組みも出さない", () => {
    // p5 が呼ぶ関数はファイルを跨いで 1 つ。2 つ目を書くと後ろが前を上書きする。
    const labels = labelsAt(TOP_LEVEL, ["", "function mousePressed() {}"]);
    expect(labels).not.toContain("mousePressed");
    expect(labels).toContain("mouseReleased");
  });

  it("既定のテンプレートでは、まだ書かれていない骨組みだけが残る", () => {
    const sketch = DEFAULT_SKETCH_FILES["sketch.js"] ?? "";
    expect(labelsAt(TOP_LEVEL, [sketch])).toEqual([
      "mousePressed",
      "mouseDragged",
      "mouseReleased",
      "keyPressed",
      "class",
      "for",
    ]);
  });

  it("instance mode の作品では、p5 が呼ぶ関数の骨組みを出さない", () => {
    // 関数の外に `function setup() {` と書いても、instance mode では呼ばれない。
    expect(labelsAt(TOP_LEVEL, ["new p5((p) => {\n});\n"])).toEqual([
      "class",
      "for",
    ]);
  });

  it("instance mode かどうかは、別のファイルも見る", () => {
    expect(labelsAt(TOP_LEVEL, ["", "new p5(sketch);"])).toEqual([
      "class",
      "for",
    ]);
  });

  it("ファイルが 1 つも無くても落ちない", () => {
    expect(labelsAt(TOP_LEVEL, [])).toEqual(
      SNIPPETS.map((entry) => entry.label)
    );
  });
});
