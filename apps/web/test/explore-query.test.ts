/**
 * フィード (`/explore`) の URL のクエリ — 並びとカーソル (#201)。
 *
 * 形の違う URL を D1 まで持って行かない (ページ側は 404) ことと、人気順のカーソルに
 * スコアが載らない (作品 ID だけ) ことを固定する。
 */

import { describe, expect, it } from "vitest";

import {
  exploreHref,
  readExploreQuery,
  trendingNextHref,
} from "../src/lib/sketches/explore-query";

const ID = "E2ECrowd00000024";

function read(search: string) {
  return readExploreQuery(new URL(`https://p5stage.example/explore${search}`));
}

describe("readExploreQuery", () => {
  it("sort が無ければ新着の 1 ページ目", () => {
    expect(read("")).toEqual({ sort: "latest", cursor: null });
  });

  it("新着の続きは `<updatedAt>.<id>` のカーソル", () => {
    expect(read(`?before=1700000000000.${ID}`)).toEqual({
      sort: "latest",
      cursor: { updatedAt: 1700000000000, id: ID },
    });
  });

  it("新着に形の違うカーソル (ID だけ) を付けたら invalid", () => {
    expect(read(`?before=${ID}`)).toEqual({ sort: "invalid" });
  });

  it("sort=trending は人気順の 1 ページ目", () => {
    expect(read("?sort=trending")).toEqual({ sort: "trending", after: null });
  });

  it("人気順の続きは作品 ID だけのカーソル", () => {
    expect(read(`?sort=trending&before=${ID}`)).toEqual({
      sort: "trending",
      after: ID,
    });
  });

  it("人気順に新着の形のカーソルを付けたら invalid", () => {
    expect(read(`?sort=trending&before=1700000000000.${ID}`)).toEqual({
      sort: "invalid",
    });
  });

  it("人気順の空のカーソル・形の違う ID は invalid", () => {
    expect(read("?sort=trending&before=")).toEqual({ sort: "invalid" });
    expect(read("?sort=trending&before=short")).toEqual({ sort: "invalid" });
  });

  it("sort=live はライブ中の一覧 (U-4)", () => {
    expect(read("?sort=live")).toEqual({ sort: "live" });
  });

  it("ライブ中にはページ送りが無い — カーソルを付けたら invalid", () => {
    expect(read(`?sort=live&before=${ID}`)).toEqual({ sort: "invalid" });
    expect(read(`?sort=live&before=1700000000000.${ID}`)).toEqual({
      sort: "invalid",
    });
    expect(read("?sort=live&before=")).toEqual({ sort: "invalid" });
  });

  it("知らない sort・空の sort・新着の名指しは invalid", () => {
    expect(read("?sort=popular")).toEqual({ sort: "invalid" });
    expect(read("?sort=")).toEqual({ sort: "invalid" });
    expect(read("?sort=latest")).toEqual({ sort: "invalid" });
    expect(read("?sort=TRENDING")).toEqual({ sort: "invalid" });
    expect(read("?sort=LIVE")).toEqual({ sort: "invalid" });
  });
});

describe("exploreHref", () => {
  it("新着は sort を付けず、ライブ中は sort=live、人気は sort=trending", () => {
    expect(exploreHref("latest")).toBe("/explore");
    expect(exploreHref("live")).toBe("/explore?sort=live");
    expect(exploreHref("trending")).toBe("/explore?sort=trending");
    // 作った URL を読み直すと同じ並びになる。
    expect(read(exploreHref("live").slice("/explore".length))).toEqual({
      sort: "live",
    });
  });
});

describe("trendingNextHref", () => {
  it("作品 ID だけを載せる", () => {
    const href = trendingNextHref(ID);
    expect(href).toBe(`/explore?sort=trending&before=${ID}`);
    // 作った URL を読み直すと同じカーソルになる。
    expect(read(href.slice("/explore".length))).toEqual({
      sort: "trending",
      after: ID,
    });
  });
});
