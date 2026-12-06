/**
 * ライセンスを選ぶ・変える画面の側 (#289 / ADR 0044 の決定 2〜5)。
 *
 * 選べる範囲の判断そのものは `license.test.ts` が表ごと押さえている。ここで見るのは、
 * 画面が**サーバと同じ答えを出すか**と、選べないときに**理由を言えるか**。
 * 画面だけが別の答えを出すと、選ばせた値をサーバが断る (あるいはその逆に、選べる
 * はずの値が出ない) ことになる。
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { decideForkLicense } from "../src/lib/sketches/fork";
import { LICENSES, type License } from "../src/lib/sketches/license";
import { ForkError, forkSketch } from "../src/scripts/sketch/fork-sketch";
import {
  forkDialogChoices,
  licenseHint,
  licenseLockReason,
  loadLicenseState,
  readLicense,
  readLicenseOptions,
  saveLicense,
  shouldPromptLicense,
} from "../src/scripts/sketch/license-change";

describe("licenseLockReason (作品の情報で選べない理由)", () => {
  it("5 つから選べる作品には理由が無い", () => {
    expect(licenseLockReason({ license: "MIT", options: LICENSES })).toBeNull();
  });

  it("SA の作品からの派生は、固定されていることと何に固定かを言う", () => {
    expect(
      licenseLockReason({
        license: "CC-BY-SA-4.0",
        options: ["CC-BY-SA-4.0"],
      })
    ).toBe(
      "CC BY-SA 4.0 の作品からの派生なので、ライセンスは CC BY-SA 4.0 に固定です"
    );
    expect(
      licenseLockReason({
        license: "CC-BY-NC-SA-4.0",
        options: ["CC-BY-NC-SA-4.0"],
      })
    ).toContain("CC BY-NC-SA 4.0 に固定です");
  });

  it("未指定の親からの派生は、元の作者が選ぶまで未指定のままと言う", () => {
    expect(licenseLockReason({ license: null, options: [] })).toContain(
      "元の作品の作者がライセンスを選ぶまで未指定のままです"
    );
  });

  it("未指定の親の作者が後で選んだ (選べる先が 1 つだが今は未指定) なら選べる", () => {
    // 縛り直されて SA だけを選べるが、まだ選んでいない。固定ではなく、選ばせる。
    expect(
      licenseLockReason({ license: null, options: ["CC-BY-SA-4.0"] })
    ).toBeNull();
  });
});

describe("shouldPromptLicense (未指定の作品を開いたときの促し)", () => {
  it("未指定で、選べる先があり、凍結していなければ促す", () => {
    expect(
      shouldPromptLicense({ license: null, options: LICENSES, frozen: false })
    ).toBe(true);
  });

  it("もう選んでいる・凍結した・未指定に固定された作品には促さない", () => {
    expect(
      shouldPromptLicense({ license: "MIT", options: LICENSES, frozen: false })
    ).toBe(false);
    expect(
      shouldPromptLicense({ license: null, options: LICENSES, frozen: true })
    ).toBe(false);
    expect(
      shouldPromptLicense({ license: null, options: [], frozen: false })
    ).toBe(false);
  });
});

describe("forkDialogChoices (派生のダイアログの選択肢)", () => {
  it("他人の SA の作品からは SA に固定し、理由を言う", () => {
    const choices = forkDialogChoices({
      own: false,
      parentLicense: "CC-BY-SA-4.0",
      ownOptions: null,
    });
    expect(choices.choices).toEqual(["CC-BY-SA-4.0"]);
    expect(choices.initial).toBe("CC-BY-SA-4.0");
    expect(choices.lockReason).toBe(
      "元の作品が CC BY-SA 4.0 なので、派生も CC BY-SA 4.0 になります"
    );
  });

  it("他人の未指定の作品からは「未指定のまま」の 1 つだけ", () => {
    const choices = forkDialogChoices({
      own: false,
      parentLicense: null,
      ownOptions: null,
    });
    expect(choices.choices).toEqual([null]);
    expect(choices.initial).toBeNull();
    expect(choices.lockReason).toContain("元の作品の作者が選ぶまで");
  });

  it("他人の MIT の作品からは 5 つから選べ、初期値は親と同じ", () => {
    const choices = forkDialogChoices({
      own: false,
      parentLicense: "MIT",
      ownOptions: null,
    });
    expect(choices.choices).toEqual(LICENSES);
    expect(choices.initial).toBe("MIT");
    expect(choices.lockReason).toBeNull();
  });

  it("自分の作品からは、親自身が今変えられる範囲を使う", () => {
    // 親が他人の SA の作品からの派生 (系譜の縛りを引き継ぐ)。
    const locked = forkDialogChoices({
      own: true,
      parentLicense: "CC-BY-SA-4.0",
      ownOptions: ["CC-BY-SA-4.0"],
    });
    expect(locked.choices).toEqual(["CC-BY-SA-4.0"]);
    expect(locked.lockReason).not.toBeNull();

    // 親が自由に選べるのに未指定 (この仕組みより前の作品) なら既定から始める。
    const free = forkDialogChoices({
      own: true,
      parentLicense: null,
      ownOptions: LICENSES,
    });
    expect(free.choices).toEqual(LICENSES);
    expect(free.initial).toBe("CC-BY-SA-4.0");
  });

  it("自分の作品の範囲を引けなければ 5 つを並べる (範囲の外はサーバが断る)", () => {
    const choices = forkDialogChoices({
      own: true,
      parentLicense: "CC0-1.0",
      ownOptions: null,
    });
    expect(choices.choices).toEqual(LICENSES);
    expect(choices.initial).toBe("CC0-1.0");
    expect(choices.lockReason).toBeNull();
  });

  /**
   * 画面とサーバで答えが食い違わないこと。初期値のまま送れば必ず通り、並べた
   * 選択肢はどれもサーバが受け付ける。
   */
  it("並べる選択肢と初期値は、サーバの判定 (decideForkLicense) と一致する", () => {
    const parents: (License | null)[] = [...LICENSES, null];
    for (const parentLicense of parents) {
      const dialog = forkDialogChoices({
        own: false,
        parentLicense,
        ownOptions: null,
      });
      const parent = { kind: "other", license: parentLicense } as const;
      expect(decideForkLicense(parent, undefined)).toEqual({
        license: dialog.initial,
      });
      for (const choice of dialog.choices) {
        expect(decideForkLicense(parent, choice)).toEqual({ license: choice });
      }
    }
  });
});

describe("応答の読み方", () => {
  it("readLicense は知らない値・形の違う応答を未指定として読む", () => {
    expect(readLicense({ license: "CC0-1.0" })).toBe("CC0-1.0");
    expect(readLicense({ license: "GPL-3.0" })).toBeNull();
    expect(readLicense({ license: null })).toBeNull();
    expect(readLicense(null)).toBeNull();
    expect(readLicense("MIT")).toBeNull();
  });

  it("readLicenseOptions は配列でなければ null", () => {
    expect(readLicenseOptions(undefined)).toBeNull();
    expect(readLicenseOptions("MIT")).toBeNull();
    expect(readLicenseOptions([])).toEqual([]);
  });

  it("licenseHint は向いている作品を言う", () => {
    expect(licenseHint("CC0-1.0")).toBe(
      "CC0 1.0 — 素材・テンプレートに向いています"
    );
  });
});

describe("saveLicense (PUT /api/sketches/:id/license)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch(response: () => Response): {
    calls: { url: string; method: string; body: unknown }[];
  } {
    const calls: { url: string; method: string; body: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({
          url,
          method: init?.method ?? "GET",
          body:
            typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        });
        return response();
      })
    );
    return { calls };
  }

  it("選んだライセンスを送り、応答の値と変えられる先を返す", async () => {
    const { calls } = stubFetch(() =>
      Response.json({ license: "MIT", options: LICENSES })
    );

    const result = await saveLicense("SKETCH0000000000", "MIT");

    expect(calls).toEqual([
      {
        url: "/api/sketches/SKETCH0000000000/license",
        method: "PUT",
        body: { license: "MIT" },
      },
    ]);
    expect(result).toEqual({ ok: true, license: "MIT", options: LICENSES });
  });

  it("応答の変えられる先が読めなければ null (呼び出し側が今までの範囲を使う)", async () => {
    stubFetch(() => Response.json({ license: "MIT" }));

    expect(await saveLicense("SKETCH0000000000", "MIT")).toEqual({
      ok: true,
      license: "MIT",
      options: null,
    });
  });

  it("利用規約への同意が要ると断られたら、版を返す", async () => {
    stubFetch(() =>
      Response.json(
        {
          error: "terms_required",
          message: "利用規約への同意が必要です",
          version: "2027-01-15",
        },
        { status: 403 }
      )
    );

    expect(await saveLicense("SKETCH0000000000", "MIT")).toEqual({
      ok: false,
      message: "利用規約への同意が必要です",
      termsVersion: "2027-01-15",
    });
  });

  it("縛りで断られたら、サーバの文言をそのまま見せる", async () => {
    stubFetch(() =>
      Response.json(
        {
          error: "license_locked",
          message:
            "派生元の作品のライセンスにより、この作品はそのライセンスに変えられません",
        },
        { status: 409 }
      )
    );

    const result = await saveLicense("SKETCH0000000000", "MIT");
    expect(result).toMatchObject({
      ok: false,
      message:
        "派生元の作品のライセンスにより、この作品はそのライセンスに変えられません",
      termsVersion: null,
    });
  });

  it("通信できなければ、接続を確かめるよう言う (投げない)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("offline");
      })
    );

    expect(await saveLicense("SKETCH0000000000", "MIT")).toMatchObject({
      ok: false,
      message: "ライセンスを変えられませんでした。接続を確認してください",
    });
  });
});

describe("forkSketch (派生で選んだライセンスを送る)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("選んだライセンスを本文に載せる。未指定のままは null で明示する", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json(
          { sketch: { id: "CHILD00000000000" } },
          { status: 201 }
        );
      })
    );

    expect(await forkSketch("SKETCH0000000000", "MIT")).toBe(
      "CHILD00000000000"
    );
    await forkSketch("SKETCH0000000000", null);
    expect(bodies).toEqual([{ license: "MIT" }, { license: null }]);
  });

  it("範囲の外で断られたら (422)、サーバの文言を持って投げる", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            error: "license_not_allowed",
            message:
              "元の作品のライセンスにより、そのライセンスでは派生させられません",
          },
          { status: 422 }
        )
      )
    );

    const error = await forkSketch("SKETCH0000000000", "MIT").catch(
      (caught: unknown) => caught
    );
    expect(error).toBeInstanceOf(ForkError);
    expect(error).toMatchObject({
      code: "license_not_allowed",
      message:
        "元の作品のライセンスにより、そのライセンスでは派生させられません",
    });
  });
});

describe("loadLicenseState (GET /api/sketches/:id/license)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("今の値と変えられる先を読む", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ license: "CC-BY-SA-4.0", options: ["CC-BY-SA-4.0"] })
      )
    );

    expect(await loadLicenseState("SKETCH0000000000")).toEqual({
      license: "CC-BY-SA-4.0",
      options: ["CC-BY-SA-4.0"],
    });
  });

  it("持ち主でない (404)・形が違う応答は null", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "not_found" }, { status: 404 }))
    );
    expect(await loadLicenseState("SKETCH0000000000")).toBeNull();

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ license: "MIT" }))
    );
    expect(await loadLicenseState("SKETCH0000000000")).toBeNull();
  });
});
