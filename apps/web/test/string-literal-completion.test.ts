/**
 * 文字列リテラルの型を持つ引数の候補を、引用符を打った時点で出す (Issue #221)。
 *
 * 候補が実際にリストへ出るかは E2E (e2e/completion.spec.ts) が見る。ここで固定するのは
 * ブラウザを立てずに確かめられる 2 つの境界。
 *
 * - **いつ訊き、どこを置き換えるか**。引用符は文字列を閉じるときにも打つ。開いた
 *   文字列の中にいないときに訊くと、打つたびにワーカーへ問い合わせる
 * - **何を返すか**。言語サービスは文字列の中でもパスや property 名を返しうる。
 *   文字列リテラルの型から来たもの以外を出すと、`text("` の入力を邪魔する
 */

import { describe, expect, it } from "vitest";

import { stringContentAt } from "../src/scripts/editor/loader-completion";
import {
  stringLiteralCandidates,
  type LanguageServiceEntry,
} from "../src/scripts/editor/string-literal-completion";

function entry(name: string, kind: string): LanguageServiceEntry {
  return { name, kind, sortText: "11" };
}

/** カーソルの位置を `|` で書いた 1 行から、文字列の中身を判定する。 */
function contentAt(line: string) {
  const cursor = line.indexOf("|");
  if (cursor === -1) throw new Error("カーソル (|) がありません");
  return stringContentAt(line.slice(0, cursor), line.slice(cursor + 1));
}

/**
 * いつ訊くか・どこを置き換えるか (stringContentAt)。
 *
 * 置き換える範囲は**訊いた時点の行**から決める。言語サービスの答えに付く範囲
 * (`replacementSpan`) は、ワーカーが読んだ時点の中身から測られている。打つのが
 * 速いと答えが届く前に中身が伸びていて、その分だけ閉じの引用符と後ろのコードを
 * 消す (`textAlign("ri` で選ぶと `textAlign("right` になった — E2E で見つけた)。
 */
describe("stringContentAt", () => {
  it.each([
    ['textAlign("|', "開いたばかりの文字列"],
    ["textAlign('|", "単引用符"],
    ["textAlign(`|", "テンプレート"],
    ['createCanvas(100, 100, "|', "2 つ目以降の引数"],
  ])("%s → 文字列の中 (%s)", (line) => {
    expect(contentAt(line)).not.toBeNull();
  });

  it.each([
    ["textAlign(|", "文字列の外"],
    ['textAlign("left"|', "閉じた文字列の後ろ"],
    ['// textAlign("|', "行コメントの中"],
    ['/* textAlign("|', "閉じていないブロックコメントの中"],
    ["textAlign(`${x}|", "式を含むテンプレート"],
    ["|", "空行"],
  ])("%s → 訊かない (%s)", (line) => {
    expect(contentAt(line)).toBeNull();
  });

  it("中身を閉じの引用符の手前まで置き換える (閉じの引用符と後ろは残す)", () => {
    // `textAlign("` は 11 文字。中身 `ri` は 11〜13。
    expect(contentAt('textAlign("ri|");')).toMatchObject({
      quote: '"',
      start: 11,
      end: 13,
      typed: "ri",
    });
    // 名前の途中で選び直しても、後ろの残りまで置き換える。
    expect(contentAt('textAlign("le|ft")')).toMatchObject({
      start: 11,
      end: 15,
    });
  });
});

describe("stringLiteralCandidates", () => {
  it("文字列リテラルの型から来た候補だけを残す", () => {
    const entries = [
      entry("left", "string"),
      entry("center", "string"),
      entry("sketch.js", "script"),
      entry("assets", "directory"),
      entry("width", "property"),
      entry("draw", "function"),
      entry("x", "var"),
    ];
    expect(stringLiteralCandidates(entries).map((c) => c.name)).toEqual([
      "left",
      "center",
    ]);
  });

  it("並び順と sortText はそのまま渡す", () => {
    expect(
      stringLiteralCandidates([
        { name: "right", kind: "string", sortText: "11" },
        { name: "left", kind: "string", sortText: "10" },
      ])
    ).toEqual([
      { name: "right", sortText: "11" },
      { name: "left", sortText: "10" },
    ]);
  });

  it("答えが無ければ空", () => {
    expect(stringLiteralCandidates(undefined)).toEqual([]);
    expect(stringLiteralCandidates([])).toEqual([]);
  });
});
