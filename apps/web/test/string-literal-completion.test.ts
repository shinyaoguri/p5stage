/**
 * 文字列リテラルの型を持つ引数の候補を、引用符を打った時点で出す (Issue #221)。
 *
 * 候補が実際にリストへ出るかは E2E (e2e/completion.spec.ts) が見る。ここで固定するのは
 * ブラウザを立てずに確かめられる 2 つの境界。
 *
 * - **いつ言語サービスに訊くか**。引用符は文字列を閉じるときにも打つ。開いた文字列の
 *   中にいないときに訊くと、打つたびにワーカーへ往復する
 * - **何を返すか**。言語サービスは文字列の中でもパスや property 名を返しうる。
 *   文字列リテラルの型から来たもの以外を出すと、`text("` の入力を邪魔する
 */

import { describe, expect, it } from "vitest";

import {
  shouldAskLanguageService,
  stringLiteralCandidates,
  type LanguageServiceEntry,
} from "../src/scripts/editor/string-literal-completion";

function entry(
  name: string,
  kind: string,
  extra: Partial<LanguageServiceEntry> = {}
): LanguageServiceEntry {
  return { name, kind, sortText: "11", ...extra };
}

describe("shouldAskLanguageService", () => {
  it.each([
    ['textAlign("', "開いたばかりの文字列"],
    ["textAlign('", "単引用符"],
    ["textAlign(`", "テンプレート"],
    ['textAlign("le', "打ちかけ"],
    ['createCanvas(100, 100, "', "2 つ目以降の引数"],
  ])("%s → 訊く (%s)", (before) => {
    expect(shouldAskLanguageService(before)).toBe(true);
  });

  it.each([
    ["textAlign(", "文字列の外"],
    ['textAlign("left"', "閉じた文字列の後ろ"],
    ['// textAlign("', "行コメントの中"],
    ['/* textAlign("', "閉じていないブロックコメントの中"],
    ["textAlign(`${x}", "式を含むテンプレート"],
    ["", "空行"],
  ])("%s → 訊かない (%s)", (before) => {
    expect(shouldAskLanguageService(before)).toBe(false);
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

  it("並び順・sortText・置き換える範囲はそのまま渡す", () => {
    const span = { start: 10, length: 2 };
    expect(
      stringLiteralCandidates([
        entry("right", "string", { sortText: "11", replacementSpan: span }),
        entry("left", "string", { sortText: "10" }),
      ])
    ).toEqual([
      { name: "right", sortText: "11", replacementSpan: span },
      { name: "left", sortText: "10", replacementSpan: undefined },
    ]);
  });

  it("答えが無ければ空", () => {
    expect(stringLiteralCandidates(undefined)).toEqual([]);
    expect(stringLiteralCandidates([])).toEqual([]);
  });
});
