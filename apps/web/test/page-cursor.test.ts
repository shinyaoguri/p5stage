/**
 * 一覧のページ送りのカーソル (UI 刷新 U-1 / #163)。
 *
 * ここで見るのは 3 つ。URL に載せた値を読み戻すと元の値になること、**形の違う値を
 * D1 まで持って行かないこと**、そして 1 件多く引いた結果を切るときにページの境目で
 * 作品を落とさないこと。
 */

import { describe, expect, it } from "vitest";

import {
  firstPageHref,
  formatPageCursor,
  nextPageHref,
  parsePageCursor,
  readPageCursor,
  toPage,
} from "../src/lib/sketches/page-cursor";

const ID = "AbCdEfGhIjKl-n_p";
const TIME = 1_800_000_000_000;

describe("formatPageCursor / parsePageCursor", () => {
  it("組み立てた値が読める", () => {
    const cursor = { updatedAt: TIME, id: ID };
    expect(parsePageCursor(formatPageCursor(cursor))).toEqual(cursor);
  });

  it("時刻 0 も読める (境界)", () => {
    expect(parsePageCursor(`0.${ID}`)).toEqual({ updatedAt: 0, id: ID });
  });

  it.each([
    ["空", ""],
    ["区切りが無い", `${String(TIME)}${ID}`],
    ["時刻が無い", `.${ID}`],
    ["ID が無い", `${String(TIME)}.`],
    ["時刻が数でない", `abc.${ID}`],
    ["負の時刻", `-1.${ID}`],
    ["先頭に 0", `0${String(TIME)}.${ID}`],
    ["小数", `1.5.${ID}`],
    ["指数表記", `1e12.${ID}`],
    ["安全な整数を超える", `9007199254740993.${ID}`],
    ["ID が短い", `${String(TIME)}.AbCd`],
    ["ID に使えない字", `${String(TIME)}.AbCdEfGhIjKl+n/p`],
  ])("%s は読まない", (_label, value) => {
    expect(parsePageCursor(value)).toBeNull();
  });
});

describe("readPageCursor", () => {
  it("クエリが無ければ 1 ページ目", () => {
    expect(readPageCursor(new URL("https://p5stage.test/"))).toEqual({
      kind: "first",
    });
  });

  it("形の合うカーソルを読む", () => {
    const url = new URL(`https://p5stage.test/?before=${String(TIME)}.${ID}`);
    expect(readPageCursor(url)).toEqual({
      kind: "after",
      cursor: { updatedAt: TIME, id: ID },
    });
  });

  it("空の値は 1 ページ目と見なさず形違いにする", () => {
    expect(readPageCursor(new URL("https://p5stage.test/?before="))).toEqual({
      kind: "invalid",
    });
  });
});

describe("toPage", () => {
  const rows = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      id: `Sketch${String(index).padStart(10, "0")}`,
      updatedAt: TIME - index,
    }));

  it("件数ちょうどなら続きは無い", () => {
    const page = toPage(rows(3), 3);
    expect(page.items).toHaveLength(3);
    expect(page.next).toBeNull();
  });

  it("1 件多く引けたら、載せた最後の作品をカーソルにする", () => {
    const all = rows(4);
    const page = toPage(all, 3);

    expect(page.items).toEqual(all.slice(0, 3));
    // 余分に引いた 4 件目を鍵にすると、次のページの先頭からそれが抜ける。
    expect(page.next).toEqual({ id: all[2]?.id, updatedAt: all[2]?.updatedAt });
  });

  it("空なら続きは無い", () => {
    expect(toPage([], 3)).toEqual({ items: [], next: null });
  });
});

describe("nextPageHref", () => {
  it("他のクエリを残してカーソルだけ差し替える", () => {
    const current = new URL(
      "https://p5stage.test/search?q=%E6%B3%A2%E7%B4%8B&before=1.AAAAAAAAAAAAAAAA"
    );
    expect(nextPageHref(current, { updatedAt: TIME, id: ID })).toBe(
      `/search?q=%E6%B3%A2%E7%B4%8B&before=${String(TIME)}.${ID}`
    );
  });
});

describe("firstPageHref", () => {
  it("他のクエリを残してカーソルだけ外す", () => {
    const current = new URL(
      "https://p5stage.test/search?q=%E6%B3%A2%E7%B4%8B&before=1.AAAAAAAAAAAAAAAA"
    );
    expect(firstPageHref(current)).toBe("/search?q=%E6%B3%A2%E7%B4%8B");
  });

  it("カーソルしか無ければ、クエリの無いパスになる", () => {
    const current = new URL(
      "https://p5stage.test/@someone?before=1.AAAAAAAAAAAAAAAA"
    );
    // `?` だけが残ると 1 ページ目に別の綴りの URL ができる。
    expect(firstPageHref(current)).toBe("/@someone");
  });
});
