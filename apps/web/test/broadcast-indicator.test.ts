/**
 * エディタの「配信中」の印 (#205)。
 *
 * 配信は自動で始まるので、**作者が配信に気付ける唯一の場所**がこの印になる。
 * 見るのは、配信している間だけ目立ち、配信しない作品では出ず、繋がっていない間は
 * 消えずに薄く残ること。
 */

import { describe, expect, it } from "vitest";

import { broadcastIndicatorView } from "../src/scripts/sketch/broadcast-indicator";

describe("broadcastIndicatorView", () => {
  it("繋がっている間は配信中として目立たせ、限定公開にすれば載らないことを言う", () => {
    const view = broadcastIndicatorView("connected");

    expect(view.hidden).toBe(false);
    expect(view.active).toBe(true);
    expect(view.label).toMatch(/^配信中/);
    expect(view.label).toContain("限定公開");
  });

  it("配信しない作品では出さない", () => {
    expect(broadcastIndicatorView("off")).toEqual({
      hidden: true,
      active: false,
      label: "",
    });
  });

  it("繋いでいる最中・断られたときは、消さずに薄く出す", () => {
    // 作者からは「配信しているつもり」の作品。消すと切れたことに気付けない。
    for (const state of ["connecting", "refused"] as const) {
      const view = broadcastIndicatorView(state);
      expect(view.hidden).toBe(false);
      expect(view.active).toBe(false);
      // 配信中ではないので「配信中」と名乗らない。
      expect(view.label).not.toMatch(/^配信中/);
      expect(view.label).not.toBe("");
    }
  });
});
