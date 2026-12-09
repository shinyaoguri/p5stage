/**
 * 作品の情報の「保存」1 回で、ライセンスと説明・タグを送る順序 (#289)。
 *
 * ライセンスは Gist にも書くエンドポイントなので断られやすい (規約への同意・縛り・
 * GitHub に届かない)。先に送り、断られたら説明とタグ (PATCH) は送らない。逆だと説明と
 * タグだけ書けてライセンスが断られた半端な状態を残す。通信は fetch の差し替えで実物の
 * 関数 (`saveLicenseAfterTerms` / `saveSketchInfo`) を通し、送った順を見る。
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { LICENSES, type License } from "../src/lib/sketches/license";
import {
  saveLicenseAfterTerms,
  type LicenseState,
} from "../src/scripts/sketch/license-change";
import { saveSketchInfo } from "../src/scripts/sketch/save-sketch-info";
import {
  submitSketchInfo,
  type SketchInfo,
} from "../src/scripts/sketch/sketch-info-panel";

const SKETCH_ID = "SKETCH0000000000";
const INFO: SketchInfo = {
  description: "説明",
  tags: ["generative"],
  aiInvolvement: null,
};

interface Call {
  readonly method: string;
  readonly url: string;
}

/** 応答を順に返す fetch に差し替え、送った順を記録する。 */
function stubFetch(responses: (() => Response)[]): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url });
      const next = responses.shift();
      if (next === undefined) throw new Error(`想定外の送信: ${url}`);
      return next();
    })
  );
  return calls;
}

/** エディタ (`edit.astro`) と同じ形で、2 つの関数を「保存」へつなぐ。 */
function senders(confirm: (version: string) => Promise<boolean>) {
  return {
    onSave: (info: SketchInfo, previous: SketchInfo) =>
      saveSketchInfo(SKETCH_ID, info, previous),
    onSaveLicense: async (license: License): Promise<LicenseState | string> => {
      const result = await saveLicenseAfterTerms(SKETCH_ID, license, confirm);
      return result.ok
        ? { license: result.license, options: result.options ?? LICENSES }
        : result.message;
    },
  };
}

const termsRequired = () =>
  Response.json(
    {
      error: "terms_required",
      message: "利用規約への同意が必要です",
      version: "2027-01-15",
    },
    { status: 403 }
  );
const licenseSaved = () =>
  Response.json({ license: "MIT", options: LICENSES, revision: "rev-2" });
const infoSaved = () => Response.json({ sketch: { id: SKETCH_ID } });

const LICENSE_PUT: Call = {
  method: "PUT",
  url: `/api/sketches/${SKETCH_ID}/license`,
};
const INFO_PATCH: Call = { method: "PATCH", url: `/api/sketches/${SKETCH_ID}` };

describe("submitSketchInfo (作品の情報の「保存」)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("ライセンスを先に送り、通ってから説明とタグを送る", async () => {
    const calls = stubFetch([licenseSaved, infoSaved]);

    const result = await submitSketchInfo(
      { info: INFO, previous: INFO, license: "MIT" },
      senders(async () => true)
    );

    expect(calls).toEqual([LICENSE_PUT, INFO_PATCH]);
    expect(result).toEqual({
      ok: true,
      licenseState: { license: "MIT", options: LICENSES },
    });
  });

  it("ライセンスが断られたら、説明とタグは送らない", async () => {
    const calls = stubFetch([
      () =>
        Response.json(
          {
            error: "license_locked",
            message:
              "派生元の作品のライセンスにより、この作品はそのライセンスに変えられません",
          },
          { status: 409 }
        ),
    ]);

    const result = await submitSketchInfo(
      { info: INFO, previous: INFO, license: "MIT" },
      senders(async () => true)
    );

    expect(calls).toEqual([LICENSE_PUT]);
    expect(result).toEqual({
      ok: false,
      message:
        "派生元の作品のライセンスにより、この作品はそのライセンスに変えられません",
      licenseState: null,
    });
  });

  it("規約への同意が要れば尋ね、同意の後にやり直してから説明とタグを送る", async () => {
    const calls = stubFetch([termsRequired, licenseSaved, infoSaved]);
    const confirm = vi.fn(async () => true);

    const result = await submitSketchInfo(
      { info: INFO, previous: INFO, license: "MIT" },
      senders(confirm)
    );

    expect(confirm).toHaveBeenCalledWith("2027-01-15");
    expect(calls).toEqual([LICENSE_PUT, LICENSE_PUT, INFO_PATCH]);
    expect(result.ok).toBe(true);
  });

  it("規約に同意してもらえなければ、説明とタグも送らない", async () => {
    const calls = stubFetch([termsRequired]);

    const result = await submitSketchInfo(
      { info: INFO, previous: INFO, license: "MIT" },
      senders(async () => false)
    );

    expect(calls).toEqual([LICENSE_PUT]);
    expect(result).toMatchObject({
      ok: false,
      message: "利用規約への同意が必要です",
    });
  });

  it("説明とタグが断られても、通ったライセンスは新しい状態として返す", async () => {
    // 返さないと画面は古い値のままで、もう一度「保存」を押すと二重に送る。
    stubFetch([
      licenseSaved,
      () => Response.json({ message: "タグは 5 個までです" }, { status: 400 }),
    ]);

    const result = await submitSketchInfo(
      { info: INFO, previous: INFO, license: "MIT" },
      senders(async () => true)
    );

    expect(result).toEqual({
      ok: false,
      message: "タグは 5 個までです",
      licenseState: { license: "MIT", options: LICENSES },
    });
  });

  it("ライセンスを変えていなければ、説明とタグだけを送る", async () => {
    const calls = stubFetch([infoSaved]);

    const result = await submitSketchInfo(
      { info: INFO, previous: INFO, license: null },
      senders(async () => true)
    );

    expect(calls).toEqual([INFO_PATCH]);
    expect(result).toEqual({ ok: true, licenseState: null });
  });
});
