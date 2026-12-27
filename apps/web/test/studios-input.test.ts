/**
 * スタジオの作成・編集の入力 (#207 / #282)。
 *
 * 揺れ (前後の空白・改行の混ざったタイトル・CRLF) は直し、直せないもの
 * (空のタイトル・長すぎる値・型の違う値) だけを断る。
 */

import { describe, expect, it } from "vitest";

import {
  DEADLINE_MAX,
  STUDIO_DESCRIPTION_MAX_LENGTH,
  STUDIO_TITLE_MAX_LENGTH,
  StudioInputError,
  parseCollectionInput,
  parseHideCode,
  parseHostChange,
  parseMemberUserId,
  parseSketchReference,
  parseStudioAccessInput,
  parseStudioArchived,
  parseStudioGistClone,
  parseStudioInput,
} from "../src/lib/studios/input";

describe("parseStudioInput", () => {
  it("2 つの項目を読む", () => {
    expect(
      parseStudioInput({
        title: "クリエイティブコーディング入門",
        description: "2027 前期\n毎週のお題に作品を出します。",
      })
    ).toEqual({
      title: "クリエイティブコーディング入門",
      description: "2027 前期\n毎週のお題に作品を出します。",
    });
  });

  it("説明は省ける", () => {
    expect(parseStudioInput({ title: "入門" })).toEqual({
      title: "入門",
      description: "",
    });
  });

  it("学期 (term) は読まない — 送られても項目にしない (ADR 0043 の決定 4)", () => {
    expect(parseStudioInput({ title: "入門", term: "2027 前期" })).toEqual({
      title: "入門",
      description: "",
    });
  });

  it("タイトルの改行と連続する空白は 1 つの空白に潰す", () => {
    const input = parseStudioInput({ title: "  入門\n  第 1 回 " });
    expect(input.title).toBe("入門 第 1 回");
  });

  it("説明の改行は残し、CRLF は LF に揃える", () => {
    expect(
      parseStudioInput({ title: "入門", description: "\n1 行目\r\n2 行目\r\n" })
        .description
    ).toBe("1 行目\n2 行目");
  });

  it("タイトルが無い・空白だけなら断る (既定の名前は付けない)", () => {
    expect(() => parseStudioInput({})).toThrow(StudioInputError);
    expect(() => parseStudioInput({ title: "   " })).toThrow(
      "タイトルを入れてください"
    );
  });

  it("上限ちょうどは通し、超えたら断る", () => {
    const at = (n: number) => "あ".repeat(n);
    expect(parseStudioInput({ title: at(STUDIO_TITLE_MAX_LENGTH) }).title).toBe(
      at(STUDIO_TITLE_MAX_LENGTH)
    );
    expect(() =>
      parseStudioInput({ title: at(STUDIO_TITLE_MAX_LENGTH + 1) })
    ).toThrow(StudioInputError);
    expect(
      parseStudioInput({
        title: "入門",
        description: at(STUDIO_DESCRIPTION_MAX_LENGTH),
      }).description
    ).toHaveLength(STUDIO_DESCRIPTION_MAX_LENGTH);
    expect(() =>
      parseStudioInput({
        title: "入門",
        description: at(STUDIO_DESCRIPTION_MAX_LENGTH + 1),
      })
    ).toThrow(StudioInputError);
  });

  it("型の違う値は断る", () => {
    expect(() => parseStudioInput(null)).toThrow(StudioInputError);
    expect(() => parseStudioInput(["入門"])).toThrow(StudioInputError);
    expect(() => parseStudioInput({ title: 1 })).toThrow(StudioInputError);
    expect(() =>
      parseStudioInput({ title: "入門", description: ["a"] })
    ).toThrow(StudioInputError);
  });
});

describe("parseCollectionInput", () => {
  const ORIGIN = "https://p5stage.example";
  const ID = "AbCdEfGhIjKl_-12";

  it("5 つの項目を読む", () => {
    expect(
      parseCollectionInput(
        {
          title: "第 1 回 円を描く",
          description: "円を 3 つ\r\n描いてください",
          deadlineAt: 1_800_000_000_000,
          draft: true,
          hostsOnly: true,
        },
        ORIGIN
      )
    ).toEqual({
      title: "第 1 回 円を描く",
      description: "円を 3 つ\n描いてください",
      deadlineAt: 1_800_000_000_000,
      draft: true,
      hostsOnly: true,
      templateSketchId: null,
      opensAt: null,
      closeAtDeadline: false,
      entryLimit: null,
      playSeconds: null,
      publicOnly: false,
      shareWork: false,
    });
  });

  it("説明・締切・準備中・主催だけは省ける (締切なし・メンバーに見せる)", () => {
    expect(parseCollectionInput({ title: "第 1 回" }, ORIGIN)).toEqual({
      title: "第 1 回",
      description: "",
      deadlineAt: null,
      draft: false,
      hostsOnly: false,
      templateSketchId: null,
      opensAt: null,
      closeAtDeadline: false,
      entryLimit: null,
      playSeconds: null,
      publicOnly: false,
      shareWork: false,
    });
    expect(
      parseCollectionInput({ title: "第 1 回", deadlineAt: null }, ORIGIN)
        .deadlineAt
    ).toBeNull();
  });

  it("タイトルが無ければ断る", () => {
    expect(() => parseCollectionInput({ title: " " }, ORIGIN)).toThrow(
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
      expect(() =>
        parseCollectionInput({ title: "t", deadlineAt }, ORIGIN)
      ).toThrow("締切の日時が読めません");
    }
    expect(
      parseCollectionInput({ title: "t", deadlineAt: DEADLINE_MAX }, ORIGIN)
        .deadlineAt
    ).toBe(DEADLINE_MAX);
  });

  it("受付の開始と、締切で受付を止めるかを読む (#530)", () => {
    const parsed = parseCollectionInput(
      { title: "t", opensAt: 1000, deadlineAt: 2000, closeAtDeadline: true },
      ORIGIN
    );
    expect(parsed.opensAt).toBe(1000);
    expect(parsed.closeAtDeadline).toBe(true);
    expect(
      parseCollectionInput({ title: "t", opensAt: null }, ORIGIN).opensAt
    ).toBeNull();
  });

  it("受付の開始は締切と同じく整数のミリ秒だけを受ける (#530)", () => {
    for (const opensAt of ["2027-04-10T23:59", 1.5, -1, DEADLINE_MAX + 1]) {
      expect(() =>
        parseCollectionInput({ title: "t", opensAt }, ORIGIN)
      ).toThrow("受付の開始の日時が読めません");
    }
  });

  it("受付の開始は締切より前でなければ断る (ちょうど同じも断る) (#530)", () => {
    expect(() =>
      parseCollectionInput(
        { title: "t", opensAt: 2000, deadlineAt: 2000 },
        ORIGIN
      )
    ).toThrow("受付の開始は締切より前にしてください");
    expect(() =>
      parseCollectionInput(
        { title: "t", opensAt: 2001, deadlineAt: 2000 },
        ORIGIN
      )
    ).toThrow("受付の開始は締切より前にしてください");
    expect(
      parseCollectionInput(
        { title: "t", opensAt: 1999, deadlineAt: 2000 },
        ORIGIN
      ).opensAt
    ).toBe(1999);
  });

  it("締切が無いのに締切で受付を止めるのは断る (#530)", () => {
    expect(() =>
      parseCollectionInput({ title: "t", closeAtDeadline: true }, ORIGIN)
    ).toThrow("締切で受付を止めるには締切を入れてください");
    expect(() =>
      parseCollectionInput({ title: "t", closeAtDeadline: "true" }, ORIGIN)
    ).toThrow(StudioInputError);
  });

  it("1 人が出せる作品の数は 1〜99 の整数で読み、空・省略は無制限 (#531)", () => {
    const read = (entryLimit: unknown) =>
      parseCollectionInput({ title: "t", entryLimit }, ORIGIN).entryLimit;
    expect(read(1)).toBe(1);
    expect(read(99)).toBe(99);
    expect(read(null)).toBeNull();
    expect(read(undefined)).toBeNull();
    for (const entryLimit of [0, 100, 1.5, -1, "1", Number.NaN]) {
      expect(() =>
        parseCollectionInput({ title: "t", entryLimit }, ORIGIN)
      ).toThrow(
        "1 人が出せる作品の数は 1 から 99 までの整数で指定してください"
      );
    }
  });

  it("公開作品だけを受け付けるかを真偽値で読み、省略は受け付ける (#532)", () => {
    expect(
      parseCollectionInput({ title: "t", publicOnly: true }, ORIGIN).publicOnly
    ).toBe(true);
    expect(parseCollectionInput({ title: "t" }, ORIGIN).publicOnly).toBe(false);
    expect(() =>
      parseCollectionInput({ title: "t", publicOnly: "true" }, ORIGIN)
    ).toThrow("公開作品だけを受け付けるかは true か false で指定してください");
  });

  it("作業中を見せ合うかを真偽値で読み、省略は見せ合わない (#859)", () => {
    expect(
      parseCollectionInput({ title: "t", shareWork: true }, ORIGIN).shareWork
    ).toBe(true);
    expect(
      parseCollectionInput({ title: "t", shareWork: false }, ORIGIN).shareWork
    ).toBe(false);
    expect(parseCollectionInput({ title: "t" }, ORIGIN).shareWork).toBe(false);
    for (const shareWork of ["true", 1, null]) {
      expect(() =>
        parseCollectionInput({ title: "t", shareWork }, ORIGIN)
      ).toThrow("作業中を見せ合うかは true か false で指定してください");
    }
  });

  it("準備中・主催だけは真偽値だけを受ける", () => {
    expect(() =>
      parseCollectionInput({ title: "t", draft: "true" }, ORIGIN)
    ).toThrow(StudioInputError);
    expect(() =>
      parseCollectionInput({ title: "t", hostsOnly: "true" }, ORIGIN)
    ).toThrow(StudioInputError);
  });

  it("本文がオブジェクトでなければ断る", () => {
    expect(() => parseCollectionInput(null, ORIGIN)).toThrow(StudioInputError);
    expect(() => parseCollectionInput([], ORIGIN)).toThrow(StudioInputError);
  });

  it("雛形は作品の URL か ID で読み、空なら雛形なし", () => {
    const read = (template: unknown) =>
      parseCollectionInput({ title: "t", template }, ORIGIN).templateSketchId;
    expect(read(ID)).toBe(ID);
    expect(read(`${ORIGIN}/@someone/${ID}`)).toBe(ID);
    expect(read("")).toBeNull();
    expect(read("  ")).toBeNull();
    expect(read(null)).toBeNull();
    expect(read(undefined)).toBeNull();
  });

  it("ほかのサイトの URL・文字列でない雛形は断る", () => {
    expect(() =>
      parseCollectionInput(
        { title: "t", template: `https://evil.example/@someone/${ID}` },
        ORIGIN
      )
    ).toThrow("このサイトの作品の URL を入れてください");
    expect(() =>
      parseCollectionInput({ title: "t", template: 1 }, ORIGIN)
    ).toThrow(StudioInputError);
  });
});

describe("parseStudioAccessInput", () => {
  it("見える範囲と参加の仕方を対で読む", () => {
    expect(
      parseStudioAccessInput({ visibility: "members", joinPolicy: "invite" })
    ).toEqual({ visibility: "members", joinPolicy: "invite" });
    expect(
      parseStudioAccessInput({ visibility: "unlisted", joinPolicy: "invite" })
    ).toEqual({ visibility: "unlisted", joinPolicy: "invite" });
    expect(
      parseStudioAccessInput({ visibility: "unlisted", joinPolicy: "open" })
    ).toEqual({ visibility: "unlisted", joinPolicy: "open" });
  });

  it("public は invite とも open とも組める (#455)", () => {
    expect(
      parseStudioAccessInput({ visibility: "public", joinPolicy: "invite" })
    ).toEqual({ visibility: "public", joinPolicy: "invite" });
    expect(
      parseStudioAccessInput({ visibility: "public", joinPolicy: "open" })
    ).toEqual({ visibility: "public", joinPolicy: "open" });
  });

  it("open は members 以外のときだけ (所属者にしか見えないページは誰も参加できない)", () => {
    expect(() =>
      parseStudioAccessInput({ visibility: "members", joinPolicy: "open" })
    ).toThrow(/URL を知る人/);
  });

  it("片方だけ・知らない値は断る", () => {
    expect(() => parseStudioAccessInput({ visibility: "unlisted" })).toThrow(
      StudioInputError
    );
    expect(() => parseStudioAccessInput({ joinPolicy: "invite" })).toThrow(
      StudioInputError
    );
    expect(() =>
      parseStudioAccessInput({ visibility: "listed", joinPolicy: "invite" })
    ).toThrow(StudioInputError);
    expect(() =>
      parseStudioAccessInput({ visibility: "PUBLIC", joinPolicy: "invite" })
    ).toThrow(StudioInputError);
    expect(() =>
      parseStudioAccessInput({ visibility: "unlisted", joinPolicy: "anyone" })
    ).toThrow(StudioInputError);
  });

  it("本文がオブジェクトでなければ断る", () => {
    expect(() => parseStudioAccessInput(null)).toThrow(StudioInputError);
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
      // 言語の付いた URL (ADR 0971)
      `${ORIGIN}/ja/@someone/${ID}`,
      `${ORIGIN}/ja/edit?sketch=${ID}`,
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
    ).toThrow(StudioInputError);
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
        StudioInputError
      );
    }
  });
});

describe("parseHostChange", () => {
  it("role が host なら主催にする、member なら主催から外す", () => {
    expect(parseHostChange({ role: "host" })).toBe("promote");
    expect(parseHostChange({ role: "member" })).toBe("demote");
  });

  it("知らない役割・型の違う値・項目の無い本文は断る", () => {
    expect(() => parseHostChange({ role: "owner" })).toThrow(StudioInputError);
    expect(() => parseHostChange({ role: 1 })).toThrow(StudioInputError);
    expect(() => parseHostChange({})).toThrow(StudioInputError);
    expect(() => parseHostChange(null)).toThrow(StudioInputError);
  });
});

describe("parseMemberUserId", () => {
  it("正の整数の文字列を数に読む", () => {
    expect(parseMemberUserId("1")).toBe(1);
    expect(parseMemberUserId("123456")).toBe(123456);
  });

  it("0・負の数・小数・先頭の 0・数でない値・大きすぎる値は null", () => {
    for (const value of ["0", "-1", "1.5", "01", "abc", "", "1e3", undefined]) {
      expect(parseMemberUserId(value)).toBeNull();
    }
    expect(parseMemberUserId("9007199254740993")).toBeNull();
  });
});

describe("parseStudioArchived", () => {
  it("true は受付を閉じる、false は開け直す", () => {
    expect(parseStudioArchived({ archived: true })).toBe(true);
    expect(parseStudioArchived({ archived: false })).toBe(false);
  });

  it('真偽値でない値・項目の無い本文は断る (文字列の "false" で閉じてしまわないように)', () => {
    expect(() => parseStudioArchived({ archived: "false" })).toThrow(
      StudioInputError
    );
    expect(() => parseStudioArchived({ archived: 1 })).toThrow(
      StudioInputError
    );
    expect(() => parseStudioArchived({})).toThrow(StudioInputError);
  });
});

describe("parseHideCode", () => {
  it("項目が無ければ隠さない。真偽値ならそのまま", () => {
    expect(parseHideCode({ sketch: "x" })).toBe(false);
    expect(parseHideCode({ sketch: "x", hideCode: true })).toBe(true);
    expect(parseHideCode({ sketch: "x", hideCode: false })).toBe(false);
  });

  it("真偽値でない値は断る", () => {
    expect(() => parseHideCode({ hideCode: "true" })).toThrow(StudioInputError);
    expect(() => parseHideCode({ hideCode: 1 })).toThrow(StudioInputError);
  });
});

describe("parseStudioGistClone", () => {
  it("true は取得を許す、false は止める", () => {
    expect(parseStudioGistClone({ gistClone: true })).toBe(true);
    expect(parseStudioGistClone({ gistClone: false })).toBe(false);
  });

  it('真偽値でない値・項目の無い本文は断る (文字列の "false" で許してしまわないように)', () => {
    for (const body of [{ gistClone: "false" }, { gistClone: 1 }, {}, null]) {
      expect(() => parseStudioGistClone(body)).toThrow(StudioInputError);
    }
  });
});
