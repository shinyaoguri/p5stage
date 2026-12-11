/**
 * 帯の槽 5「見せる」の状態の 1 行 (ADR 0099 決定 3)。
 *
 * ライブは勝手に始まるので、ならない理由は作者が探しにくい。メニューの先頭で、ライブ中なら
 * 何人が見ているか、ならないならなぜかを言う。
 */

import { describe, expect, it } from "vitest";

import {
  showStatusLine,
  type ShowState,
} from "../src/scripts/sketch/show-menu";

const SAVED_PUBLIC: ShowState = {
  sketchId: "AbCdEfGhIjKlMnOp",
  presence: "off",
  viewers: null,
  visibility: "public",
  frozen: false,
  saved: true,
};

describe("showStatusLine", () => {
  it("ライブ中は何人が見ているかを言う。0 人なら誰も見ていないと言う", () => {
    expect(
      showStatusLine({ ...SAVED_PUBLIC, presence: "connected", viewers: 3 })
    ).toMatch(/^ライブ中 — いま 3 人が見ています/);
    expect(
      showStatusLine({ ...SAVED_PUBLIC, presence: "connected", viewers: 0 })
    ).toMatch(/^ライブ中 — .*まだ誰も見ていません$/);
  });

  it("接続中・断られたは、そのことを言う", () => {
    expect(showStatusLine({ ...SAVED_PUBLIC, presence: "connecting" })).toBe(
      "ライブに接続しています"
    );
    expect(showStatusLine({ ...SAVED_PUBLIC, presence: "refused" })).toContain(
      "ライブに加わっていません"
    );
  });

  it("ライブにならない理由を、凍結 → 限定公開 → Gist 未保存の順に言う", () => {
    expect(
      showStatusLine({ ...SAVED_PUBLIC, frozen: true, visibility: "unlisted" })
    ).toContain("凍結した作品");
    expect(
      showStatusLine({ ...SAVED_PUBLIC, visibility: "unlisted", saved: false })
    ).toContain("限定公開なので");
    expect(showStatusLine({ ...SAVED_PUBLIC, saved: false })).toContain(
      "まだ Gist に保存していない"
    );
  });

  it("繋がっている間は、凍結や限定公開の印より接続の状態を言う", () => {
    // 公開範囲を変えた直後など、状態が追いつく前の一瞬でも接続の側を正とする。
    expect(
      showStatusLine({
        ...SAVED_PUBLIC,
        presence: "connected",
        visibility: "unlisted",
      })
    ).toMatch(/^ライブ中/);
  });
});
