/**
 * `check-rephrase.mjs` の判定 (#412)。
 *
 * 語の一覧 (`rephrase-terms.mjs`) は直すべき使われ方だけに当て、正しい用法 (書き写す・目印・
 * 画面・入口・折り畳み・ライブの印 など) には当てない。diff からは追加行と新しい側の行番号を取る。
 */

import { describe, expect, it } from "vitest";

// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import * as checker from "../check-rephrase.mjs";

interface Found {
  column: number;
  word: string;
  match: string;
  suggest: string;
}
interface AddedLine {
  file: string;
  line: number;
  text: string;
}
type Hit = Found & { file: string; line: number };

const findTerms: (text: string) => Found[] = checker.findTerms;
const parseAddedLines: (diff: string) => AddedLine[] = checker.parseAddedLines;
const findHits: (lines: AddedLine[]) => Hit[] = checker.findHits;
const formatHit: (hit: Hit, actions: boolean) => string = checker.formatHit;

/** 当たった語の表記だけを並べる。 */
const matches = (text: string): string[] =>
  findTerms(text).map((found) => found.match);

describe("findTerms", () => {
  it.each([
    ["正典 URL を返す", "正典"],
    ["表を頭から舐めない", "舐め"],
    ["削除済みは墓石の行で残す", "墓石"],
    ["Gist の写しを置く", "写し"],
    ["次の起動が続きを拾う。", "拾う"],
    ["注意書きは 1 か所に畳む", "畳む"],
    ["サーバが落ちた理由が握り潰される", "握り潰"],
    ["作品を出す口も見せない", "出す口"],
    ["認可の口を直に踏む", "の口"],
    ["スケッチの上に重なる面なので", "重なる面"],
    ["少し古い絵でも役に立つ", "古い絵"],
    ["一覧に出さないものには印も立てない", "印も立て"],
    ["仕事ごとに失敗を記録する", "仕事ごと"],
    ["保存の往復が長い", "保存の往復"],
  ])("「%s」から「%s」を見つける", (text, expected) => {
    expect(matches(text)).toContain(expected);
  });

  it.each([
    "Gist のハッシュを書き写した",
    "コードを描き写し、それを動かす",
    "自前で写し取ることが多い",
    "写真を撮る",
    "目印を付ける",
    "画面の直下に置く",
    "入口と出口と窓口",
    "折り畳みの見出し",
    "ライブの印と締切後の印",
    "相手の ADR にも追記で印を付ける",
    "実行面のレイアウト",
    "絵文字を出す",
    "回線は往復の遅れ 60ms",
    "止めるのは本体側の仕事",
    "塗りの面にする",
    "無料枠の中で済む",
  ])("正しい用法「%s」には当てない", (text) => {
    expect(matches(text)).toEqual([]);
  });

  it("1 行に複数あれば、出てくる順に桁を付けて返す", () => {
    const found = findTerms("正典 URL を舐める");
    expect(found.map((f) => [f.match, f.column])).toEqual([
      ["正典", 1],
      ["舐め", 9],
    ]);
  });

  it("同じ行を何度見ても同じ結果になる (正規表現の lastIndex を持ち越さない)", () => {
    expect(matches("正典 正典")).toEqual(["正典", "正典"]);
    expect(matches("正典 正典")).toEqual(["正典", "正典"]);
  });
});

describe("parseAddedLines", () => {
  it("追加行と新しい側の行番号を取り、消えた行は数えない", () => {
    const diff = [
      "diff --git a/docs/a.md b/docs/a.md",
      "--- a/docs/a.md",
      "+++ b/docs/a.md",
      "@@ -3 +3,2 @@",
      "-古い行",
      "+正典 URL",
      "+次の行",
      "@@ -10,0 +12 @@",
      "+後ろの行",
    ].join("\n");

    expect(parseAddedLines(diff)).toEqual([
      { file: "docs/a.md", line: 3, text: "正典 URL" },
      { file: "docs/a.md", line: 4, text: "次の行" },
      { file: "docs/a.md", line: 12, text: "後ろの行" },
    ]);
  });

  it("ファイルが変わると行番号も数え直す", () => {
    const diff = [
      "--- a/x.ts",
      "+++ b/x.ts",
      "@@ -0,0 +1 @@",
      "+// a",
      "--- /dev/null",
      "+++ b/y.ts",
      "@@ -0,0 +5 @@",
      "+// b",
    ].join("\n");

    expect(parseAddedLines(diff)).toEqual([
      { file: "x.ts", line: 1, text: "// a" },
      { file: "y.ts", line: 5, text: "// b" },
    ]);
  });

  it("消えたファイル (+++ /dev/null) の行は持たない", () => {
    const diff = [
      "--- a/gone.md",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-正典",
    ].join("\n");

    expect(parseAddedLines(diff)).toEqual([]);
  });
});

describe("findHits", () => {
  it("語の一覧そのものとこのテストは見ない", () => {
    const hits = findHits([
      { file: "scripts/rephrase-terms.mjs", line: 1, text: "正典" },
      { file: "scripts/test/check-rephrase.test.ts", line: 1, text: "正典" },
      { file: "docs/a.md", line: 7, text: "正典 URL" },
    ]);
    expect(hits.map((h) => `${h.file}:${h.line}`)).toEqual(["docs/a.md:7"]);
  });
});

describe("formatHit", () => {
  const hit = {
    file: "docs/a.md",
    line: 7,
    column: 1,
    word: "正典",
    match: "正典",
    suggest: "正規 URL / 正本",
  };

  it("GitHub Actions では差分の行に付く警告の注記にする", () => {
    expect(formatHit(hit, true)).toMatch(
      /^::warning file=docs\/a\.md,line=7,col=1,title=[^:]+::「正典」/
    );
  });

  it("手元では file:line:col と言い換えを出す", () => {
    expect(formatHit(hit, false)).toBe(
      "docs/a.md:7:1 「正典」は言い換え表の語 (正典)。→ 正規 URL / 正本"
    );
  });
});
