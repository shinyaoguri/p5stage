/**
 * E2E の状態を消す置き場の検査 (#864)。
 *
 * 見るのは、**`.wrangler/` の下の置き場だけを消す**こと。緩むと、設定の書き間違い
 * 1 つでアプリのディレクトリや開発サーバの状態 (`.wrangler/state`) まで消える。
 *
 * ファイルには触れない。
 */

import { describe, expect, it } from "vitest";

import { resolvePersistDir } from "../reset-persist";

const APP = "/Users/dev/p5stage/apps/web";

describe("resolvePersistDir", () => {
  it.each([
    [".wrangler/e2e", `${APP}/.wrangler/e2e`],
    [".wrangler/classroom", `${APP}/.wrangler/classroom`],
    ["./.wrangler/e2e/", `${APP}/.wrangler/e2e`],
  ])("%s は .wrangler の下なので絶対パスで返す", (dir, expected) => {
    expect(resolvePersistDir(APP, dir)).toBe(expected);
  });

  it.each([
    ["空文字 (アプリのディレクトリそのもの)", ""],
    ["アプリのディレクトリそのもの", "."],
    [".wrangler そのもの (開発サーバの状態が同居する)", ".wrangler"],
    [".wrangler そのもの (末尾の /)", ".wrangler/"],
    ["外を指す ..", "../.wrangler/e2e"],
    [".wrangler から出て戻らない", ".wrangler/../src"],
    ["名前が似ているだけの別のディレクトリ", ".wrangler-old/e2e"],
    ["別の場所の絶対パス", "/tmp/e2e"],
  ])("%s は消さずに止める", (_, dir) => {
    expect(() => resolvePersistDir(APP, dir)).toThrow(/消しません/);
  });

  it("名前が .. で始まるだけの置き場は .wrangler の下として通す", () => {
    expect(resolvePersistDir(APP, ".wrangler/..e2e")).toBe(
      `${APP}/.wrangler/..e2e`
    );
  });
});
