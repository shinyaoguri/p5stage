/**
 * 外部の Gist を作品として受け入れてよいかの判断 (Phase 2-6)。
 *
 * 受け入れた Gist は**そのまま正本になる**ので、断る側の判断がそのまま安全性に
 * なる。見るのは「誰のものか」「全部読めているか」「スケッチとして成り立つか」
 * 「アセットの一覧が読めるか」の 4 つと、受け入れたときに作品へ移す値
 * (タイトル・公開範囲・**所有を確かめる相手の sha256**)。
 */

import { MAX_USER_FILE_COUNT } from "@p5stage/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  hasAuthorLicense,
  planGistAdoption,
  type AdoptionSource,
} from "../src/lib/sketches/gist-adopt";
import { adoptGist } from "../src/scripts/sketch/gist-adopt";

const VIEWER_ID = 4242;
const DIGEST = "a".repeat(64);
const OTHER_DIGEST = "b".repeat(64);

/** アセット 1 件を持つ assets.json。 */
function manifest(entries: Record<string, string>): string {
  return JSON.stringify({
    version: 1,
    assets: Object.fromEntries(
      Object.entries(entries).map(([name, sha256]) => [
        name,
        { sha256, size: 70, mime: "image/png" },
      ])
    ),
  });
}

function source(overrides: Partial<AdoptionSource> = {}): AdoptionSource {
  return {
    ownerId: VIEWER_ID,
    isPublic: false,
    description: "波紋 — p5stage",
    files: { "index.html": "<!doctype html>", "sketch.js": "// hi" },
    truncated: [],
    ...overrides,
  };
}

describe("planGistAdoption", () => {
  it("自分の Gist は受け入れる", () => {
    expect(planGistAdoption(source(), VIEWER_ID)).toEqual({
      kind: "accept",
      title: "波紋",
      visibility: "unlisted",
      // アセットを使わない作品。台帳へ聞きに行く相手がいない。
      digests: [],
    });
  });

  it("他人の Gist は断る", () => {
    // 他人の Gist を正本にすると、書き込めないので保存できない作品ができる
    // (書けるのは本人のトークンだけ — 要件 5.2)。
    const decision = planGistAdoption(source({ ownerId: 9999 }), VIEWER_ID);

    expect(decision).toMatchObject({ kind: "reject", reason: "not_owner" });
  });

  it("持ち主の分からない Gist も断る", () => {
    // 匿名 Gist には owner が無い。読めないことを「自分のもの」に倒さない。
    const decision = planGistAdoption(source({ ownerId: null }), VIEWER_ID);

    expect(decision).toMatchObject({ kind: "reject", reason: "not_owner" });
  });

  it("中身を全部読めていない Gist は断る", () => {
    // 欠けたままコピーを作ると、次の保存で読めなかったファイルだけが取り残される。
    const decision = planGistAdoption(
      source({ truncated: ["big.json"] }),
      VIEWER_ID
    );

    expect(decision).toMatchObject({ kind: "reject", reason: "incomplete" });
    expect(decision).toHaveProperty(
      "message",
      expect.stringContaining("big.json")
    );
  });

  it("実行の起点が無い Gist は断る", () => {
    const decision = planGistAdoption(
      source({ files: { "sketch.js": "// hi" } }),
      VIEWER_ID
    );

    expect(decision).toMatchObject({ kind: "reject", reason: "invalid_files" });
  });

  it("読めない assets.json を持つ Gist は断る", () => {
    // 受け入れると、次の保存が必ず断られる作品ができる (保存経路は同じ検査を通す)。
    // 取り込む前なら、利用者は手元の Gist を直せる。
    const decision = planGistAdoption(
      source({
        files: { "index.html": "<!doctype html>", "assets.json": "{ 壊れた" },
      }),
      VIEWER_ID
    );

    expect(decision).toMatchObject({
      kind: "reject",
      reason: "invalid_manifest",
    });
    expect(decision).toHaveProperty(
      "message",
      expect.stringContaining("assets.json")
    );
  });

  it("アセットとコードの名前がぶつかる Gist は断る", () => {
    // 実行時の名前解決は 1 つの表で引くので (3-3)、同じ名前が両方にあると
    // どちらが返るか決まらない。保存経路と同じ理由で断る。
    const decision = planGistAdoption(
      source({
        files: {
          "index.html": "<!doctype html>",
          "cat.png": "これはコード側のファイル",
          "assets.json": manifest({ "cat.png": DIGEST }),
        },
      }),
      VIEWER_ID
    );

    expect(decision).toMatchObject({
      kind: "reject",
      reason: "invalid_manifest",
    });
  });

  it("受け入れるときは参照している実体を出す (所有の確認は台帳を持つ側)", () => {
    // ここは D1 に触らない純ロジック。「誰の所有を確かめればよいか」までを出し、
    // 引くのは呼び出し側 (ADR 0003 の 3-2 補足)。
    const decision = planGistAdoption(
      source({
        files: {
          "index.html": "<!doctype html>",
          "assets.json": manifest({
            "cat.png": DIGEST,
            "same.png": DIGEST,
            "cube.obj": OTHER_DIGEST,
          }),
        },
      }),
      VIEWER_ID
    );

    expect(decision).toMatchObject({ kind: "accept" });
    // 同じ実体を 2 つの名前で使っても、聞くのは 1 回でよい。
    expect(decision).toHaveProperty("digests", [DIGEST, OTHER_DIGEST]);
  });

  it("公開 Gist は公開の作品になる", () => {
    // 公開範囲は Gist の側で決まっていて、後から変えられない (ADR 0010)。
    expect(
      planGistAdoption(source({ isPublic: true }), VIEWER_ID)
    ).toMatchObject({ visibility: "public" });
  });

  it("p5stage 以外の description はそのまま作品名になる", () => {
    expect(
      planGistAdoption(source({ description: "my p5 sketch" }), VIEWER_ID)
    ).toMatchObject({ title: "my p5 sketch" });
  });

  it("description が空なら既定の名前を付ける", () => {
    expect(
      planGistAdoption(source({ description: "" }), VIEWER_ID)
    ).toMatchObject({ title: "無題のスケッチ" });
  });

  it("長すぎる description は切って作品名にする (断らない)", () => {
    const decision = planGistAdoption(
      source({ description: "あ".repeat(200) }),
      VIEWER_ID
    );

    expect(decision).toMatchObject({ kind: "accept" });
    expect(decision).toHaveProperty("title", "あ".repeat(100));
  });
});

/** `index.html` を含めて `count` 個のファイル。 */
function manyFiles(count: number): Record<string, string> {
  const files: Record<string, string> = { "index.html": "<!doctype html>" };
  for (let i = 1; i < count; i += 1) files[`f${i}.txt`] = "x";
  return files;
}

describe("ファイル数の上限 (#289)", () => {
  it("LICENSE の 1 ファイル分を空けた上限を超える Gist は断る", () => {
    // 300 ファイルの Gist を受け入れると、p5stage が LICENSE を足した時点で
    // Gist API の読み出し (300 まで) からあふれる。
    expect(
      planGistAdoption(
        source({ files: manyFiles(MAX_USER_FILE_COUNT + 1) }),
        VIEWER_ID
      )
    ).toMatchObject({ kind: "reject", reason: "invalid_files" });
    expect(
      planGistAdoption(
        source({ files: manyFiles(MAX_USER_FILE_COUNT) }),
        VIEWER_ID
      )
    ).toMatchObject({ kind: "accept" });
  });
});

describe("hasAuthorLicense (#289)", () => {
  const base = { files: { "index.html": "" }, truncated: [], license: null };

  it("LICENSE があれば作者自身のライセンスとみなす", () => {
    expect(hasAuthorLicense({ ...base, license: "MIT License" })).toBe(true);
  });

  it("license / license.* / copying / copying.* を大文字小文字を問わずに検出する", () => {
    for (const name of [
      "license",
      "License.md",
      "LICENSE.txt",
      "COPYING",
      "copying.lesser",
    ]) {
      expect(
        hasAuthorLicense({ ...base, files: { ...base.files, [name]: "x" } }),
        name
      ).toBe(true);
    }
  });

  it("ライセンスらしくない名前は検出しない", () => {
    for (const name of ["licenses.js", "my-license.txt", "sketch.js"]) {
      expect(
        hasAuthorLicense({ ...base, files: { ...base.files, [name]: "x" } }),
        name
      ).toBe(false);
    }
    expect(hasAuthorLicense(base)).toBe(false);
  });
});

describe("adoptGist (取り込んだ作品のライセンス — #289)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function respondWith(sketch: Record<string, unknown>): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          sketch: { id: "SKETCH0000000000", title: "波紋", ...sketch },
          gist: {
            id: "abc123",
            url: "https://gist.github.com/u/abc123",
            revision: "r1",
          },
          files: { "index.html": "" },
        })
      )
    );
  }

  it("変えられる先と、作者自身のライセンスのファイルがあるかを読む", async () => {
    // 取り込んだ直後に作品の情報を開いても選べるよう、応答が範囲を持ってくる。
    respondWith({
      license: null,
      licenseOptions: ["MIT", "CC-BY-SA-4.0"],
      authorLicenseFile: true,
    });

    const adopted = await adoptGist("abc123");

    expect(adopted.license).toBeNull();
    expect(adopted.licenseOptions).toEqual(["CC-BY-SA-4.0", "MIT"]);
    expect(adopted.authorLicenseFile).toBe(true);
  });

  it("範囲が読めなければ空 (変えさせない)、ファイルの有無は true のときだけ立てる", async () => {
    respondWith({ license: "CC-BY-SA-4.0" });

    const adopted = await adoptGist("abc123");

    expect(adopted.license).toBe("CC-BY-SA-4.0");
    expect(adopted.licenseOptions).toEqual([]);
    expect(adopted.authorLicenseFile).toBe(false);
  });
});
