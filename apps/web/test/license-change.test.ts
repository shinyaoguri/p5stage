/**
 * ライセンスを選ぶ・変える画面の側 (#289 / ADR 0044 の決定 2〜5)。
 *
 * 選べる範囲の判断そのものは `license.test.ts` が表ごと押さえている。ここで見るのは、
 * 選べないときに**理由を言えるか**と、サーバとのやり取り (送る形・断られたときの読み方)。
 * 選べる範囲は画面もサーバも同じ `forkLicenseChoices` で決めるので、両者の一致は
 * 確かめ直さない (同じ関数を 2 度呼ぶだけの同語反復になる)。古い値で選ばせてしまった
 * ときに行き止まりにならないことを、断られた後の読み方で確かめる。
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { LICENSES } from "../src/lib/sketches/license";
import {
  ForkError,
  forkSketch,
  LICENSE_CHANGED_MESSAGE,
} from "../src/scripts/sketch/fork-sketch";
import {
  forkDialogChoices,
  forkLockReason,
  licenseAssetNote,
  licenseHint,
  licenseLockReason,
  loadLicenseState,
  readForkLicenseRefusal,
  readLicense,
  readLicenseOptions,
  saveLicense,
  saveLicenseAfterTerms,
  shouldPromptLicense,
} from "../src/scripts/sketch/license-change";

describe("licenseLockReason (作品の情報で選べない理由)", () => {
  it("5 つから選べる作品には理由が無い", () => {
    expect(licenseLockReason({ license: "MIT", options: LICENSES })).toBeNull();
  });

  it("系譜に他人の SA の作品があれば、固定されていることと何に固定かを言う", () => {
    // 直の親が自分の作品でも、系譜をさかのぼった他人の作品で縛られる。理由はその
    // 他人の作品に置く (直の親の名を出すと、自分の作品が縛っているように読める)。
    expect(
      licenseLockReason({
        license: "CC-BY-SA-4.0",
        options: ["CC-BY-SA-4.0"],
      })
    ).toBe(
      "系譜の元にある他人の作品のライセンス (CC BY-SA 4.0) により、ライセンスは CC BY-SA 4.0 に固定です"
    );
    expect(
      licenseLockReason({
        license: "CC-BY-NC-SA-4.0",
        options: ["CC-BY-NC-SA-4.0"],
      })
    ).toContain("CC BY-NC-SA 4.0 に固定です");
  });

  it("系譜の他人の作品が未指定なら、その作者が選ぶまで未指定のままと言う", () => {
    expect(licenseLockReason({ license: null, options: [] })).toBe(
      "系譜の元にある他人の作品のライセンスが未指定のため、その作者が選ぶまで未指定のままです"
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
  const unspecified = {
    license: null,
    options: LICENSES,
    frozen: false,
    authorLicenseFile: false,
  } as const;

  it("未指定で、選べる先があり、凍結していなければ促す", () => {
    expect(shouldPromptLicense(unspecified)).toBe(true);
  });

  it("もう選んでいる・凍結した・未指定に固定された作品には促さない", () => {
    expect(shouldPromptLicense({ ...unspecified, license: "MIT" })).toBe(false);
    expect(shouldPromptLicense({ ...unspecified, frozen: true })).toBe(false);
    expect(shouldPromptLicense({ ...unspecified, options: [] })).toBe(false);
  });

  it("Gist に作者自身のライセンスのファイルがあれば促さない", () => {
    // 未指定でも、その作品はもう条件を持っている。促すと、選んだ時点でその
    // ファイルを p5stage の LICENSE で置き換えさせることになる。
    expect(
      shouldPromptLicense({ ...unspecified, authorLicenseFile: true })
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
    // 縛っているのは直の親 (自分の作品) ではなく系譜の他人の作品。
    expect(locked.lockReason).toBe(
      "系譜の元にある他人の作品のライセンス (CC BY-SA 4.0) により、派生も CC BY-SA 4.0 に固定です"
    );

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
});

describe("forkLockReason (固定の理由)", () => {
  it("選べるなら理由は無い", () => {
    expect(forkLockReason(LICENSES, false)).toBeNull();
    expect(forkLockReason(LICENSES, true)).toBeNull();
  });

  it("他人の作品からの派生は、元の作品の値を言う", () => {
    expect(forkLockReason([null], false)).toBe(
      "元の作品のライセンスが未指定なので、派生も未指定のままです (元の作品の作者が選ぶまで)"
    );
  });

  it("自分の作品からの派生は、系譜の他人の作品のせいと言う", () => {
    expect(forkLockReason([null], true)).toBe(
      "系譜の元にある他人の作品のライセンスが未指定のため、派生も未指定のままです (その作者が選ぶまで)"
    );
  });
});

describe("readForkLicenseRefusal (派生が範囲の外で断られたときの今の範囲)", () => {
  it("今の親の値・選べる先・初期値を読む。並びは決まった順で、未指定は最後", () => {
    expect(
      readForkLicenseRefusal({
        error: "license_not_allowed",
        parentLicense: "CC-BY-SA-4.0",
        choices: ["CC-BY-SA-4.0"],
        initial: "CC-BY-SA-4.0",
      })
    ).toEqual({
      parentLicense: "CC-BY-SA-4.0",
      choices: ["CC-BY-SA-4.0"],
      initial: "CC-BY-SA-4.0",
    });
    expect(
      readForkLicenseRefusal({
        parentLicense: null,
        choices: [null, "GPL-3.0"],
        initial: null,
      })
    ).toEqual({ parentLicense: null, choices: [null], initial: null });
    expect(
      readForkLicenseRefusal({
        parentLicense: "MIT",
        choices: ["MIT", "CC0-1.0", "CC-BY-SA-4.0"],
        initial: "MIT",
      })?.choices
    ).toEqual(["CC-BY-SA-4.0", "CC0-1.0", "MIT"]);
  });

  it("初期値が選べる先に無ければ先頭を使う", () => {
    expect(
      readForkLicenseRefusal({
        parentLicense: "CC-BY-4.0",
        choices: ["CC-BY-4.0", "MIT"],
        initial: "CC0-1.0",
      })?.initial
    ).toBe("CC-BY-4.0");
  });

  it("範囲が無い・形が違う本文は null (組み直す材料にならない)", () => {
    expect(readForkLicenseRefusal(null)).toBeNull();
    expect(readForkLicenseRefusal({ error: "license_not_allowed" })).toBeNull();
    expect(readForkLicenseRefusal({ choices: [] })).toBeNull();
    expect(readForkLicenseRefusal({ choices: ["GPL-3.0"] })).toBeNull();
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

  it("licenseAssetNote はアセットを使う作品にだけ数と出典の書き方を言う (#395)", () => {
    expect(licenseAssetNote(0)).toBeNull();
    expect(licenseAssetNote(-1)).toBeNull();
    expect(licenseAssetNote(Number.NaN)).toBeNull();
    expect(licenseAssetNote(3)).toBe(
      "この作品は画像などのファイルを 3 個使っています。他の人の素材は、説明に出典とライセンスを書いてください"
    );
  });

  it("licenseHint は向いている作品を言う", () => {
    expect(licenseHint("CC0-1.0")).toBe(
      "CC0 1.0: 条件なしで誰でも自由に使える。素材・テンプレートに向いています"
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

  it("選んだライセンスを送り、応答の値・変えられる先・Gist の版を返す", async () => {
    const { calls } = stubFetch(() =>
      Response.json({ license: "MIT", options: LICENSES, revision: "rev-2" })
    );

    const result = await saveLicense("SKETCH0000000000", "MIT");

    expect(calls).toEqual([
      {
        url: "/api/sketches/SKETCH0000000000/license",
        method: "PUT",
        body: { license: "MIT" },
      },
    ]);
    expect(result).toEqual({
      ok: true,
      license: "MIT",
      options: LICENSES,
      revision: "rev-2",
    });
  });

  it("応答の変えられる先・版が読めなければ null (呼び出し側が今までの値を使う)", async () => {
    stubFetch(() => Response.json({ license: "MIT", revision: "" }));

    expect(await saveLicense("SKETCH0000000000", "MIT")).toEqual({
      ok: true,
      license: "MIT",
      options: null,
      revision: null,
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

describe("saveLicenseAfterTerms (規約への同意を挟んでやり直す)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const termsRequired = () =>
    Response.json(
      {
        error: "terms_required",
        message: "利用規約への同意が必要です",
        version: "2027-01-15",
      },
      { status: 403 }
    );

  it("同意が要ると断られたら尋ね、同意してもらえたら一度だけやり直す", async () => {
    const responses = [
      termsRequired(),
      Response.json({ license: "MIT", options: LICENSES, revision: "rev-2" }),
    ];
    const fetchStub = vi.fn(async () => responses.shift() ?? termsRequired());
    vi.stubGlobal("fetch", fetchStub);
    const confirm = vi.fn(async () => true);

    const result = await saveLicenseAfterTerms(
      "SKETCH0000000000",
      "MIT",
      confirm
    );

    expect(confirm).toHaveBeenCalledWith("2027-01-15");
    expect(fetchStub).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ ok: true, license: "MIT" });
  });

  it("同意してもらえなければやり直さず、断られた結果を返す", async () => {
    const fetchStub = vi.fn(async () => termsRequired());
    vi.stubGlobal("fetch", fetchStub);

    const result = await saveLicenseAfterTerms(
      "SKETCH0000000000",
      "MIT",
      async () => false
    );

    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      ok: false,
      termsVersion: "2027-01-15",
    });
  });
});

describe("forkSketch (派生で選んだライセンスを送る)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("選んだライセンスを本文に載せる。未指定のままは null、選んでいない (固定) なら載せない", async () => {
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
    // 固定のときは送らない。ダイアログの固定が古くても、サーバの今の値で作れる。
    await forkSketch("SKETCH0000000000", undefined);
    expect(bodies).toEqual([{ license: "MIT" }, { license: null }, {}]);
  });

  it("範囲の外で断られたら (422)、選び直しを促し、今の範囲を持って投げる", async () => {
    // 作品ページの古い値で MIT を選んだが、元の作品はその間に SA になっていた。
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            error: "license_not_allowed",
            message:
              "元の作品のライセンスにより、そのライセンスでは派生させられません",
            parentLicense: "CC-BY-SA-4.0",
            choices: ["CC-BY-SA-4.0"],
            initial: "CC-BY-SA-4.0",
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
      message: LICENSE_CHANGED_MESSAGE,
      licenseRefusal: {
        parentLicense: "CC-BY-SA-4.0",
        choices: ["CC-BY-SA-4.0"],
        initial: "CC-BY-SA-4.0",
      },
    });
  });

  it("範囲を読めない 422 は、サーバの文言のまま (組み直す材料は無い)", async () => {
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
    expect(error).toMatchObject({
      message:
        "元の作品のライセンスにより、そのライセンスでは派生させられません",
      licenseRefusal: null,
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
