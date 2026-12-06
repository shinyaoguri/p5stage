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
  DEADLINE_MAX,
  parseClassInput,
  parseCollectionInput,
  parseSketchReference,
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

describe("parseCollectionInput", () => {
  it("4 つの項目を読む", () => {
    expect(
      parseCollectionInput({
        title: "第 1 回 円を描く",
        description: "円を 3 つ\r\n描いてください",
        deadlineAt: 1_800_000_000_000,
        draft: true,
      })
    ).toEqual({
      title: "第 1 回 円を描く",
      description: "円を 3 つ\n描いてください",
      deadlineAt: 1_800_000_000_000,
      draft: true,
    });
  });

  it("説明・締切・準備中は省ける (締切なし・学生に見せる)", () => {
    expect(parseCollectionInput({ title: "第 1 回" })).toEqual({
      title: "第 1 回",
      description: "",
      deadlineAt: null,
      draft: false,
    });
    expect(
      parseCollectionInput({ title: "第 1 回", deadlineAt: null }).deadlineAt
    ).toBeNull();
  });

  it("タイトルが無ければ断る", () => {
    expect(() => parseCollectionInput({ title: " " })).toThrow(
      "タイトルを入れてください"
    );
  });

  it("締切は整数のミリ秒だけを受ける (文字列・小数・負・遠すぎる未来は断る)", () => {
    for (const deadlineAt of [
      "2027-04-10T23:59",
      1.5,
      -1,
      DEADLINE_MAX + 1,
      Number.NaN,
    ]) {
      expect(() => parseCollectionInput({ title: "t", deadlineAt })).toThrow(
        "締切の日時が読めません"
      );
    }
    expect(
      parseCollectionInput({ title: "t", deadlineAt: DEADLINE_MAX }).deadlineAt
    ).toBe(DEADLINE_MAX);
  });

  it("準備中は真偽値だけを受ける", () => {
    expect(() => parseCollectionInput({ title: "t", draft: "true" })).toThrow(
      ClassInputError
    );
  });

  it("本文がオブジェクトでなければ断る", () => {
    expect(() => parseCollectionInput(null)).toThrow(ClassInputError);
    expect(() => parseCollectionInput([])).toThrow(ClassInputError);
  });
});

describe("parseSketchReference", () => {
  const ORIGIN = "https://p5stage.example";
  const ID = "AbCdEfGhIjKl_-12";

  it("作品 ID をそのまま受ける", () => {
    expect(parseSketchReference(` ${ID} `, ORIGIN)).toBe(ID);
  });

  it("作品ページ・恒久リンク・エディタ・過去の版の URL から ID を取り出す", () => {
    for (const url of [
      `${ORIGIN}/@someone/${ID}`,
      `${ORIGIN}/@someone/${ID}?rev=abc123`,
      `${ORIGIN}/s/${ID}`,
      `${ORIGIN}/edit?sketch=${ID}`,
      `/@someone/${ID}`,
    ]) {
      expect(parseSketchReference(url, ORIGIN)).toBe(ID);
    }
  });

  it("別のオリジンの URL は、同じ形のパスでも断る", () => {
    expect(() =>
      parseSketchReference(`https://evil.example/@someone/${ID}`, ORIGIN)
    ).toThrow("このサイトの作品の URL を入れてください");
    expect(() =>
      parseSketchReference(`//evil.example/s/${ID}`, ORIGIN)
    ).toThrow(ClassInputError);
  });

  it("作品を指さない URL や値は断る", () => {
    for (const value of [
      "",
      `${ORIGIN}/@someone`,
      `${ORIGIN}/c/${ID}`,
      `${ORIGIN}/@someone/${ID}/extra`,
      `${ORIGIN}/edit`,
      "short",
      42,
    ]) {
      expect(() => parseSketchReference(value, ORIGIN)).toThrow(
        ClassInputError
      );
    }
  });
});
