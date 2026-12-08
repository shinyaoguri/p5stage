/**
 * フォークしてよいか、どの経路で作るかの判断 (Phase 4-3)。
 *
 * ここが決めるのは 2 つ。**GitHub 側で何をするか** (自分の Gist は fork できないので
 * 経路が分かれる) と、**そのまま複製してよい中身か**。中身の判断は取り込み (2-6) と
 * 同じ規則で、理由も同じ — 欠けたまま受け入れると、フォーク先の次の保存で
 * そのファイルが消える。
 */

import { MAX_USER_FILE_COUNT } from "@p5stage/shared";
import { describe, expect, it } from "vitest";

import {
  decideForkLicense,
  planSketchFork,
  type ForkSource,
} from "../src/lib/sketches/fork";
import { LICENSES, type License } from "../src/lib/sketches/license";

const VIEWER_ID = 4242;
const AUTHOR_ID = 424242;
const DIGEST = "a".repeat(64);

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

function source(overrides: Partial<ForkSource> = {}): ForkSource {
  return {
    ownerId: AUTHOR_ID,
    files: {
      "index.html": "<!doctype html>",
      "sketch.js": "// hi",
    },
    truncated: [],
    ...overrides,
  };
}

describe("planSketchFork", () => {
  it("他人の Gist は fork API の経路になる", () => {
    const decision = planSketchFork(source(), VIEWER_ID);

    expect(decision).toMatchObject({ kind: "accept", route: "fork" });
  });

  it("自分の Gist は fork できないので複製の経路になる", () => {
    const decision = planSketchFork(source({ ownerId: VIEWER_ID }), VIEWER_ID);

    expect(decision).toMatchObject({ kind: "accept", route: "copy" });
  });

  it("持ち主が読めない Gist は自分のものに倒さない", () => {
    // 匿名 Gist には owner が無い。「自分ではない」= fork 経路へ倒す
    // (逆に倒すと、fork できるものを新規作成に回すことになる)。
    const decision = planSketchFork(source({ ownerId: null }), VIEWER_ID);

    expect(decision).toMatchObject({ kind: "accept", route: "fork" });
  });

  it("中身を全部読めていない Gist は断る", () => {
    const decision = planSketchFork(
      source({ truncated: ["big.txt"] }),
      VIEWER_ID
    );

    expect(decision).toMatchObject({ kind: "reject", reason: "incomplete" });
    if (decision.kind === "reject") {
      // どのファイルが読めなかったかまで見せる (直す手がかりになる)。
      expect(decision.message).toContain("big.txt");
    }
  });

  it("スケッチとして成り立たない構成は断る", () => {
    const decision = planSketchFork(
      source({ files: { "sketch.js": "// hi" } }),
      VIEWER_ID
    );

    expect(decision).toMatchObject({ kind: "reject", reason: "invalid_files" });
  });

  it("読めない assets.json は断る", () => {
    const decision = planSketchFork(
      source({
        files: {
          "index.html": "<!doctype html>",
          "sketch.js": "// hi",
          "assets.json": "{ 壊れている",
        },
      }),
      VIEWER_ID
    );

    expect(decision).toMatchObject({
      kind: "reject",
      reason: "invalid_manifest",
    });
  });

  it("参照している実体を、所有を確かめる相手として出す", () => {
    const decision = planSketchFork(
      source({
        files: {
          "index.html": "<!doctype html>",
          "sketch.js": "// hi",
          "assets.json": manifest({ "cat.png": DIGEST }),
        },
      }),
      VIEWER_ID
    );

    // ここは D1 に触らないので、計上できるかの判断は呼び出し側に渡す。
    expect(decision).toMatchObject({ kind: "accept", digests: [DIGEST] });
  });

  it("アセットを使っていない作品の digests は空", () => {
    const decision = planSketchFork(source(), VIEWER_ID);

    expect(decision).toMatchObject({ kind: "accept", digests: [] });
  });
});

describe("ファイル数の上限 (#289)", () => {
  it("LICENSE の 1 ファイル分を空けた上限を超える作品からは派生させない", () => {
    const files = (count: number) => {
      const result: Record<string, string> = {
        "index.html": "<!doctype html>",
      };
      for (let i = 1; i < count; i += 1) result[`f${i}.txt`] = "x";
      return result;
    };
    expect(
      planSketchFork(
        source({ files: files(MAX_USER_FILE_COUNT + 1) }),
        VIEWER_ID
      )
    ).toMatchObject({ kind: "reject", reason: "invalid_files" });
    expect(
      planSketchFork(source({ files: files(MAX_USER_FILE_COUNT) }), VIEWER_ID)
    ).toMatchObject({ kind: "accept" });
  });
});

describe("decideForkLicense (#289 / ADR 0044 の決定 4)", () => {
  const other = (license: License | null) =>
    ({ kind: "other", license }) as const;
  const own = (license: License | null, options: readonly License[]) =>
    ({ kind: "own", license, options }) as const;

  it("他人の SA の作品からの派生は、選ばなければ SA になり、ほかは選べない", () => {
    expect(decideForkLicense(other("CC-BY-SA-4.0"), undefined)).toEqual({
      license: "CC-BY-SA-4.0",
    });
    expect(decideForkLicense(other("CC-BY-SA-4.0"), "MIT")).toBeNull();
    expect(
      decideForkLicense(other("CC-BY-NC-SA-4.0"), "CC-BY-SA-4.0")
    ).toBeNull();
  });

  it("他人の CC BY の作品からは、どれでも選べる", () => {
    for (const license of LICENSES) {
      expect(decideForkLicense(other("CC-BY-4.0"), license)).toEqual({
        license,
      });
    }
    // 未指定へは下げさせない。
    expect(decideForkLicense(other("CC-BY-4.0"), null)).toBeNull();
  });

  it("他人の未指定の作品からは未指定のまま (親の作者が選ぶまで)", () => {
    expect(decideForkLicense(other(null), undefined)).toEqual({
      license: null,
    });
    expect(decideForkLicense(other(null), null)).toEqual({ license: null });
    expect(decideForkLicense(other(null), "CC0-1.0")).toBeNull();
  });

  it("自由に選べる自分の作品からの派生は縛らない", () => {
    expect(decideForkLicense(own("CC-BY-SA-4.0", LICENSES), "MIT")).toEqual({
      license: "MIT",
    });
    // 選ばなければ親と同じ。親が未指定なら既定 (新しい作品に未指定を選ばせない)。
    expect(decideForkLicense(own("CC0-1.0", LICENSES), undefined)).toEqual({
      license: "CC0-1.0",
    });
    expect(decideForkLicense(own(null, LICENSES), undefined)).toEqual({
      license: "CC-BY-SA-4.0",
    });
    expect(decideForkLicense(own("MIT", LICENSES), null)).toBeNull();
  });

  it("他人の SA の作品から派生させた自分の作品からは、SA の縛りを引き継ぐ", () => {
    // 自分の作品を 1 つ挟んだだけで縛りが外れると、誰でも 2 手で SA を外せる。
    const parent = own("CC-BY-SA-4.0", ["CC-BY-SA-4.0"]);
    expect(decideForkLicense(parent, "MIT")).toBeNull();
    expect(decideForkLicense(parent, undefined)).toEqual({
      license: "CC-BY-SA-4.0",
    });
  });

  it("未指定に固定された自分の作品からは、子も未指定 (既定を付けない)", () => {
    const parent = own(null, []);
    expect(decideForkLicense(parent, undefined)).toEqual({ license: null });
    expect(decideForkLicense(parent, "CC-BY-SA-4.0")).toBeNull();
  });
});
