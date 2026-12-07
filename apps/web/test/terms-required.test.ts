/**
 * 「利用規約への同意が要る」と断られたときのクライアント側の段取り (#290)。
 *
 * 断られた操作 (保存・派生・取り込み・スタジオに出す) は同意の後に**同じ操作をやり直す**。
 * 応答の読み違いは「尋ねるべきときに尋ねない」(操作が黙って失敗し続ける) か
 * 「尋ねなくてよいときに尋ねる」のどちらかに倒れ、やり直しの回数を誤ると輪になる。
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  acceptTerms,
  readApiFailure,
  retryAfterTerms,
  TERMS_ACCEPTANCES_URL,
} from "../src/scripts/legal/terms-required";
import { ForkError, forkSketch } from "../src/scripts/sketch/fork-sketch";
import { adoptGist, GistAdoptError } from "../src/scripts/sketch/gist-adopt";

const TERMS_REQUIRED = {
  error: "terms_required",
  message: "利用規約への同意が必要です",
  version: "2027-01-15",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readApiFailure", () => {
  it("terms_required なら同意を求めている版を読む", () => {
    expect(readApiFailure(TERMS_REQUIRED)).toEqual({
      code: "terms_required",
      message: "利用規約への同意が必要です",
      termsVersion: "2027-01-15",
    });
  });

  it("ほかのエラーでは version があっても版として読まない", () => {
    expect(
      readApiFailure({ error: "conflict", message: "衝突", version: "x" })
    ).toEqual({ code: "conflict", message: "衝突", termsVersion: null });
  });

  it("版が無い・空の terms_required は、同意しようがないので版を返さない", () => {
    expect(
      readApiFailure({ error: "terms_required", message: "m" }).termsVersion
    ).toBeNull();
    expect(
      readApiFailure({ ...TERMS_REQUIRED, version: "  " }).termsVersion
    ).toBeNull();
    expect(
      readApiFailure({ ...TERMS_REQUIRED, version: 20270115 }).termsVersion
    ).toBeNull();
  });

  it("形の違う本文でも投げず、読めないところは null にする", () => {
    const empty = { code: null, message: null, termsVersion: null };
    expect(readApiFailure(null)).toEqual(empty);
    expect(readApiFailure("oops")).toEqual(empty);
    expect(readApiFailure({ error: "", message: "" })).toEqual(empty);
  });
});

describe("retryAfterTerms", () => {
  /** 決まった順に結果を返す試行。呼ばれた回数も数える。 */
  function attempts(results: (string | null)[]): {
    attempt: () => Promise<string | null>;
    count: () => number;
  } {
    let calls = 0;
    return {
      attempt: () => Promise.resolve(results[calls++] ?? null),
      count: () => calls,
    };
  }
  /** 結果の文字列をそのまま「同意を求めている版」と見なす。 */
  const versionOf = (result: string | null) => result;

  it("断られなければ尋ねずにそのまま返す", async () => {
    const { attempt, count } = attempts([null]);
    const confirm = vi.fn(() => Promise.resolve(true));

    expect(await retryAfterTerms(attempt, versionOf, confirm)).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    expect(count()).toBe(1);
  });

  it("断られたら版を渡して尋ね、同意したらやり直す", async () => {
    const { attempt, count } = attempts(["2027-01-15", null]);
    const confirm = vi.fn(() => Promise.resolve(true));

    expect(await retryAfterTerms(attempt, versionOf, confirm)).toBeNull();
    expect(confirm).toHaveBeenCalledWith("2027-01-15");
    expect(count()).toBe(2);
  });

  it("同意してもらえなければ、やり直さずに断られた結果を返す", async () => {
    const { attempt, count } = attempts(["2027-01-15", null]);
    const confirm = vi.fn(() => Promise.resolve(false));

    expect(await retryAfterTerms(attempt, versionOf, confirm)).toBe(
      "2027-01-15"
    );
    expect(count()).toBe(1);
  });

  it("同意の後にまた断られても、尋ね直さない (輪にしない)", async () => {
    const { attempt, count } = attempts(["2027-01-15", "2027-01-15", null]);
    const confirm = vi.fn(() => Promise.resolve(true));

    expect(await retryAfterTerms(attempt, versionOf, confirm)).toBe(
      "2027-01-15"
    );
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(count()).toBe(2);
  });
});

describe("acceptTerms", () => {
  function stubFetch(response: () => Response): { body: unknown }[] {
    const calls: { body: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init: RequestInit = {}) => {
        expect(url).toBe(TERMS_ACCEPTANCES_URL);
        expect(init.method).toBe("POST");
        calls.push({ body: JSON.parse(String(init.body)) });
        return Promise.resolve(response());
      })
    );
    return calls;
  }

  it("版を送り、204 なら成功", async () => {
    const calls = stubFetch(() => new Response(null, { status: 204 }));

    expect(await acceptTerms("2027-01-15")).toEqual({ ok: true });
    expect(calls).toEqual([{ body: { version: "2027-01-15" } }]);
  });

  it("版が今のものと違う (409) なら、読み込み直しを促す", async () => {
    stubFetch(() =>
      Response.json(
        { error: "terms_version_mismatch", message: "版が違います" },
        { status: 409 }
      )
    );

    const result = await acceptTerms("2027-01-15");
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain("読み込み直して");
  });

  it("未ログイン (401) なら、ログインし直しを促す", async () => {
    stubFetch(() =>
      Response.json(
        { error: "unauthorized", message: "ログインが必要です" },
        { status: 401 }
      )
    );

    const result = await acceptTerms("2027-01-15");
    expect(!result.ok && result.message).toContain("ログイン");
  });

  it("規約が取り下げられていた (terms_disabled) なら、同意は要らないので成功として扱う", async () => {
    stubFetch(() =>
      Response.json(
        { error: "terms_disabled", message: "規約は公開されていません" },
        { status: 404 }
      )
    );

    expect(await acceptTerms("2027-01-15")).toEqual({ ok: true });
  });

  it("ほかの 404 は成功にしない", async () => {
    stubFetch(() => new Response(null, { status: 404 }));

    expect((await acceptTerms("2027-01-15")).ok).toBe(false);
  });

  it("通信できなくても投げず、失敗の文言を返す", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("offline")))
    );

    const result = await acceptTerms("2027-01-15");
    expect(!result.ok && result.message).toContain("接続");
  });
});

describe("入口ごとの失敗が同意の版を運ぶ", () => {
  const refuse = () =>
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(Response.json(TERMS_REQUIRED, { status: 403 }))
      )
    );

  it("派生 (forkSketch) の ForkError", async () => {
    refuse();

    const error = await forkSketch("SKETCH0000000000", null).catch(
      (caught: unknown) => caught
    );
    expect(error).toBeInstanceOf(ForkError);
    expect(error).toMatchObject({
      code: "terms_required",
      termsVersion: "2027-01-15",
      message: "利用規約への同意が必要です",
    });
  });

  it("Gist の取り込み (adoptGist) の GistAdoptError", async () => {
    refuse();

    const error = await adoptGist("abc123").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GistAdoptError);
    expect(error).toMatchObject({
      code: "terms_required",
      termsVersion: "2027-01-15",
    });
  });

  it("通信の失敗には版が付かない", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("offline")))
    );

    const error = await forkSketch("SKETCH0000000000", null).catch(
      (caught: unknown) => caught
    );
    expect(error).toMatchObject({ code: null, termsVersion: null });
  });
});
