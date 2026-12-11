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

import { planSketchFork, type ForkSource } from "../src/lib/sketches/fork";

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
    ...overrides,
  };
}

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
