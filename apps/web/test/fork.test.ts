/** 派生に使う作品名・公開範囲と、親のファイルを複製してよいかの判定。 */

import { MAX_USER_FILE_COUNT } from "@p5stage/shared";
import { describe, expect, it } from "vitest";

import {
  parseForkInput,
  planSketchFork,
  type ForkSource,
} from "../src/lib/sketches/fork";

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
    files: {
      "index.html": "<!doctype html>",
      "sketch.js": "// hi",
    },
    truncated: [],
    fileListIncomplete: false,
    ...overrides,
  };
}

describe("parseForkInput", () => {
  const parent = { title: "派生元", visibility: "public" } as const;
  const defaults = { ...parent, sourceVisibility: "public" };

  it("省略した項目だけを親から引き継ぎ、ライセンスは受け取らない", () => {
    expect(parseForkInput({ license: "MIT" }, parent)).toEqual(defaults);
    expect(parseForkInput({ visibility: "unlisted" }, parent)).toEqual({
      ...defaults,
      visibility: "unlisted",
    });
    expect(parseForkInput({ title: "  星  の軌道  " }, parent)).toEqual({
      ...defaults,
      title: "星 の軌道",
    });
  });

  it("作品名は100文字まで。空欄や不正な公開範囲を黙って補わない", () => {
    const title = "星".repeat(100);
    expect(parseForkInput({ title }, parent).title).toBe(title);
    for (const body of [
      null,
      [],
      { title: title + "星" },
      { title: "  " },
      { title: null },
      { title: 1 },
      { visibility: "private" },
      { visibility: null },
      { sourceVisibility: 123 },
    ]) {
      expect(() => parseForkInput(body, parent)).toThrow();
    }
  });
});

describe("planSketchFork", () => {
  it("読めた Gist は受け入れる (経路は相手を問わず新しい Gist の作成 — #445)", () => {
    const decision = planSketchFork(source());

    expect(decision).toEqual({ kind: "accept", digests: [] });
  });

  it("中身を全部読めていない Gist は断る", () => {
    const decision = planSketchFork(source({ truncated: ["big.txt"] }));

    expect(decision).toMatchObject({ kind: "reject", reason: "incomplete" });
    if (decision.kind === "reject") {
      // どのファイルが読めなかったかまで見せる (直す手がかりになる)。
      expect(decision.message).toContain("big.txt");
    }
  });

  it("一覧に載りきらない Gist は、載った分だけなら成り立つ構成でも断る (#1192)", () => {
    expect(planSketchFork(source({ fileListIncomplete: true }))).toMatchObject({
      kind: "reject",
      reason: "incomplete",
    });
  });

  it("スケッチとして成り立たない構成は断る", () => {
    const decision = planSketchFork(
      source({ files: { "sketch.js": "// hi" } })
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
      })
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
      })
    );

    // ここは D1 に触らないので、計上できるかの判断は呼び出し側に渡す。
    expect(decision).toMatchObject({ kind: "accept", digests: [DIGEST] });
  });

  it("アセットを使っていない作品の digests は空", () => {
    const decision = planSketchFork(source());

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
      planSketchFork(source({ files: files(MAX_USER_FILE_COUNT + 1) }))
    ).toMatchObject({ kind: "reject", reason: "invalid_files" });
    expect(
      planSketchFork(source({ files: files(MAX_USER_FILE_COUNT) }))
    ).toMatchObject({ kind: "accept" });
  });
});
