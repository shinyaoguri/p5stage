/**
 * クラスの作成・編集の入力 (#207)。
 *
 * 揺れ (前後の空白・改行の混ざったタイトル・CRLF) は直し、直せないもの
 * (空のタイトル・長すぎる値・型の違う値) だけを断る。
 */

import { describe, expect, it } from "vitest";

import {
  CLASS_DESCRIPTION_MAX_LENGTH,
  CLASS_TERM_MAX_LENGTH,
  CLASS_TITLE_MAX_LENGTH,
  ClassInputError,
  parseClassInput,
} from "../src/lib/classes/input";

describe("parseClassInput", () => {
  it("3 つの項目を読む", () => {
    expect(
      parseClassInput({
        title: "クリエイティブコーディング入門",
        term: "2027 前期",
        description: "毎週の課題を出します。",
      })
    ).toEqual({
      title: "クリエイティブコーディング入門",
      term: "2027 前期",
      description: "毎週の課題を出します。",
    });
  });

  it("学期と説明は省ける", () => {
    expect(parseClassInput({ title: "入門" })).toEqual({
      title: "入門",
      term: "",
      description: "",
    });
  });

  it("タイトルと学期の改行と連続する空白は 1 つの空白に潰す", () => {
    const input = parseClassInput({
      title: "  入門\n  第 1 回 ",
      term: "2027\t前期",
    });
    expect(input.title).toBe("入門 第 1 回");
    expect(input.term).toBe("2027 前期");
  });

  it("説明の改行は残し、CRLF は LF に揃える", () => {
    expect(
      parseClassInput({ title: "入門", description: "\n1 行目\r\n2 行目\r\n" })
        .description
    ).toBe("1 行目\n2 行目");
  });

  it("タイトルが無い・空白だけなら断る (既定の名前は付けない)", () => {
    expect(() => parseClassInput({})).toThrow(ClassInputError);
    expect(() => parseClassInput({ title: "   " })).toThrow(
      "タイトルを入れてください"
    );
  });

  it("上限ちょうどは通し、超えたら断る", () => {
    const at = (n: number) => "あ".repeat(n);
    expect(parseClassInput({ title: at(CLASS_TITLE_MAX_LENGTH) }).title).toBe(
      at(CLASS_TITLE_MAX_LENGTH)
    );
    expect(() =>
      parseClassInput({ title: at(CLASS_TITLE_MAX_LENGTH + 1) })
    ).toThrow(ClassInputError);
    expect(() =>
      parseClassInput({ title: "入門", term: at(CLASS_TERM_MAX_LENGTH + 1) })
    ).toThrow(ClassInputError);
    expect(
      parseClassInput({
        title: "入門",
        description: at(CLASS_DESCRIPTION_MAX_LENGTH),
      }).description
    ).toHaveLength(CLASS_DESCRIPTION_MAX_LENGTH);
    expect(() =>
      parseClassInput({
        title: "入門",
        description: at(CLASS_DESCRIPTION_MAX_LENGTH + 1),
      })
    ).toThrow(ClassInputError);
  });

  it("型の違う値は断る", () => {
    expect(() => parseClassInput(null)).toThrow(ClassInputError);
    expect(() => parseClassInput(["入門"])).toThrow(ClassInputError);
    expect(() => parseClassInput({ title: 1 })).toThrow(ClassInputError);
    expect(() => parseClassInput({ title: "入門", term: 2027 })).toThrow(
      ClassInputError
    );
    expect(() =>
      parseClassInput({ title: "入門", description: ["a"] })
    ).toThrow(ClassInputError);
  });
});
