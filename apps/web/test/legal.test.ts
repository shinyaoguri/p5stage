/**
 * 規約の版と、同意を求めるかの判断 (#290 / ADR 0045)。
 *
 * どれも env にも D1 にも触らない純関数。`config.ts` (env を読む) と `api.ts`・
 * OAuth のコールバック (D1 を引く) は、ここで確かめた判断を組み合わせるだけにしてある。
 */

import { describe, expect, it, vi } from "vitest";

import {
  afterLoginPath,
  TERMS_ACCEPT_PATH,
} from "../src/lib/legal/after-login";
import {
  pendingTermsVersion,
  TERMS_REQUIRED_ERROR,
  termsRequiredBody,
} from "../src/lib/legal/gate";
import { resolveLegalVersion } from "../src/lib/legal/versions";
import { NEXT_PARAM, sanitizeReturnTo } from "../src/lib/session/return-to";

describe("resolveLegalVersion", () => {
  it("定数も上書きも無ければ null (未公開)", () => {
    expect(resolveLegalVersion(null, undefined)).toBeNull();
  });

  it("定数があればそれを使う", () => {
    expect(resolveLegalVersion("2027-01-15", undefined)).toBe("2027-01-15");
  });

  it("env の上書きが定数より優先される", () => {
    expect(resolveLegalVersion("2027-01-15", "2027-02-01")).toBe("2027-02-01");
    expect(resolveLegalVersion(null, "e2e")).toBe("e2e");
  });

  it("空文字・空白だけの上書きは未設定として扱い、定数に倒す", () => {
    expect(resolveLegalVersion(null, "")).toBeNull();
    expect(resolveLegalVersion(null, "   ")).toBeNull();
    expect(resolveLegalVersion("2027-01-15", " \t")).toBe("2027-01-15");
  });

  it("空白だけの定数も未公開として扱う", () => {
    expect(resolveLegalVersion("", undefined)).toBeNull();
    expect(resolveLegalVersion("  ", undefined)).toBeNull();
  });

  it("前後の空白は落とす", () => {
    expect(resolveLegalVersion(null, " 2027-01-15 ")).toBe("2027-01-15");
  });
});

describe("pendingTermsVersion", () => {
  it("版が無い (未公開の) 間は同意を求めず、同意の有無も引かない", async () => {
    const hasAccepted = vi.fn(() => Promise.resolve(false));

    expect(await pendingTermsVersion(null, hasAccepted)).toBeNull();
    expect(hasAccepted).not.toHaveBeenCalled();
  });

  it("今の版に同意していなければ、その版を返す", async () => {
    const hasAccepted = vi.fn(() => Promise.resolve(false));

    expect(await pendingTermsVersion("2027-01-15", hasAccepted)).toBe(
      "2027-01-15"
    );
    expect(hasAccepted).toHaveBeenCalledWith("2027-01-15");
  });

  it("今の版に同意していれば null", async () => {
    expect(
      await pendingTermsVersion("2027-01-15", () => Promise.resolve(true))
    ).toBeNull();
  });
});

describe("termsRequiredBody", () => {
  it("code・文言・今の版を載せる", () => {
    expect(termsRequiredBody("2027-01-15")).toEqual({
      error: TERMS_REQUIRED_ERROR,
      message: "利用規約への同意が必要です",
      version: "2027-01-15",
    });
    expect(TERMS_REQUIRED_ERROR).toBe("terms_required");
  });
});

describe("afterLoginPath", () => {
  /** 同意の画面の URL から、`next` を同意の画面と同じ検査で読み戻す。 */
  function readNext(path: string): string | null {
    const url = new URL(path, "https://example.test");
    expect(url.pathname).toBe(TERMS_ACCEPT_PATH);
    return sanitizeReturnTo(url.searchParams.get(NEXT_PARAM));
  }

  it("同意を求めないなら、戻り先へそのまま送る", () => {
    expect(afterLoginPath("/edit", null)).toBe("/edit");
    expect(afterLoginPath("/s/AAAAAAAAAAAAAAAA?x=1#y", null)).toBe(
      "/s/AAAAAAAAAAAAAAAA?x=1#y"
    );
  });

  it("同意していなければ、戻り先を next に載せて同意の画面へ送る", () => {
    expect(afterLoginPath("/edit", "2027-01-15")).toBe(
      "/terms/accept?next=%2Fedit"
    );
  });

  it("クエリやフラグメントの付いた戻り先も、同意の画面で元どおりに読み戻せる", () => {
    const returnTo = "/studios/abc?tab=members&x=a%20b#join";
    const path = afterLoginPath(returnTo, "2027-01-15");

    expect(readNext(path)).toBe(returnTo);
  });

  it("同意の画面への行き先は、戻り先の検査 (sanitizeReturnTo) を通る形", () => {
    const path = afterLoginPath("/edit", "2027-01-15");

    expect(sanitizeReturnTo(path)).toBe(path);
  });

  it("同意の画面は、ログインを始めた画面と同じ言語で出す (#1312)", () => {
    expect(afterLoginPath("/ja/explore", "2027-01-15")).toBe(
      "/ja/terms/accept?next=%2Fja%2Fexplore"
    );
    const returnTo = "/ja/terms/accept?next=%2Fja%2Fedit";
    expect(afterLoginPath(returnTo, "2027-01-15")).toBe(returnTo);
  });

  it("同意の画面からログインした人は、next を二重に包まずそのまま戻す", () => {
    const returnTo = "/terms/accept?next=%2Fedit";

    expect(afterLoginPath(returnTo, "2027-01-15")).toBe(returnTo);
  });
});
