/**
 * ヘッダーの検索オーバーレイの候補 (#396)。手元だけで出せる候補の組み立てと、
 * 最近の検索の覚え方を見る。
 */

import { describe, expect, it } from "vitest";

import {
  RECENT_SEARCHES_MAX,
  readRecentSearches,
  rememberSearch,
  suggestSearch,
} from "../src/lib/sketches/search-suggestions";

describe("suggestSearch", () => {
  it("何も打っていなければ最近の検索だけを並べる", () => {
    const r = suggestSearch("  ", ["noise", "flow field"]);
    expect(r.hint).toBeNull();
    expect(r.options).toEqual([
      { kind: "recent", query: "noise", href: "/search?q=noise" },
      { kind: "recent", query: "flow field", href: "/search?q=flow%20field" },
    ]);
  });

  it("引ける語なら「で作品を検索」を先頭に、続けてタグへのリンクを出す", () => {
    const r = suggestSearch("Neon", []);
    expect(r.hint).toBeNull();
    expect(r.options).toEqual([
      { kind: "search", query: "Neon", href: "/search?q=Neon" },
      { kind: "tag", tag: "neon", href: "/tags/neon" },
    ]);
  });

  it("3 文字未満なら検索の行を出さず、理由を添える (タグへのリンクは残す)", () => {
    const r = suggestSearch("波", []);
    expect(r.hint).toEqual({ kind: "too-short" });
    expect(r.options).toEqual([
      { kind: "tag", tag: "波", href: `/tags/${encodeURIComponent("波")}` },
    ]);
  });

  it("短くて除く語があればそう添える", () => {
    const r = suggestSearch("flow 3d", []);
    expect(r.options[0]).toMatchObject({ kind: "search", query: "flow 3d" });
    expect(r.hint).toEqual({ kind: "ignored", words: ["3d"] });
  });

  it("空白を含む語はタグへのリンクを出さない", () => {
    const r = suggestSearch("flow field", []);
    expect(r.options.map((o) => o.kind)).toEqual(["search"]);
  });

  it("頭の # を外してタグとして読む", () => {
    const r = suggestSearch("#Neon", []);
    expect(r.options).toContainEqual({
      kind: "tag",
      tag: "neon",
      href: "/tags/neon",
    });
  });

  it("打った語を含む最近の検索を添え、同じ語は重ねない", () => {
    const r = suggestSearch("noi", ["Noise", "noise flow", "grid", "noi"]);
    expect(
      r.options.filter((o) => o.kind === "recent").map((o) => o.query)
    ).toEqual(["Noise", "noise flow"]);
  });
});

describe("rememberSearch", () => {
  it("新しい語を先頭に置き、大小違いの重複を落とす", () => {
    expect(rememberSearch(["Noise", "grid"], " noise ")).toEqual([
      "noise",
      "grid",
    ]);
  });

  it("引けない語は覚えない", () => {
    expect(rememberSearch(["grid"], "波")).toEqual(["grid"]);
  });

  it(`${RECENT_SEARCHES_MAX} 件を超えたら古いものから落とす`, () => {
    const many = Array.from(
      { length: RECENT_SEARCHES_MAX },
      (_, i) => `w${i}xx`
    );
    const next = rememberSearch(many, "newest");
    expect(next).toHaveLength(RECENT_SEARCHES_MAX);
    expect(next[0]).toBe("newest");
    expect(next).not.toContain(`w${RECENT_SEARCHES_MAX - 1}xx`);
  });
});

describe("readRecentSearches", () => {
  it("形の違う値は空にする", () => {
    expect(readRecentSearches({})).toEqual([]);
    expect(readRecentSearches("noise")).toEqual([]);
  });

  it("文字列でない要素と空の語を落とす", () => {
    expect(readRecentSearches(["noise", 1, "", null, "grid"])).toEqual([
      "noise",
      "grid",
    ]);
  });
});
