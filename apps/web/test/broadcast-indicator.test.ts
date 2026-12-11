/**
 * エディタの「ライブ」の印 (#205)。
 *
 * ライブは自動で始まるので、**作者がライブに気付ける唯一の場所**がこの印になる。
 * 見るのは、ライブの間だけ目立ち、ライブにならない作品では出ず、繋がっていない間は
 * 消えずに薄く残ること。
 */

import { describe, expect, it } from "vitest";

import { broadcastIndicatorView } from "../src/scripts/sketch/broadcast-indicator";

describe("broadcastIndicatorView", () => {
  it("ライブ中は目立たせ、一覧に載っていることと終える場所を言う (#691)", () => {
    const view = broadcastIndicatorView("connected");

    expect(view.hidden).toBe(false);
    expect(view.active).toBe(true);
    expect(view.label).toMatch(/^ライブ/);
    expect(view.label).toContain("一覧");
    expect(view.label).toContain("「見せる」のメニュー");
  });

  it("ライブを選んでいない・ライブにできない作品では出さない", () => {
    expect(broadcastIndicatorView("off")).toEqual({
      hidden: true,
      active: false,
      label: "",
      viewers: null,
    });
  });

  it("ライブ中は今見ている数を添え、文面でも読ませる (#205 第 4 段)", () => {
    const view = broadcastIndicatorView("connected", 2);

    expect(view.viewers).toBe("2");
    expect(view.label).toMatch(/^ライブ/);
    expect(view.label).toContain("いま 2 人が見ています");
  });

  it("誰も見ていない (0 人) なら数を添えない", () => {
    // 「0」を出し続けて、誰も来ていないことを毎回突きつけない。
    expect(broadcastIndicatorView("connected", 0)).toEqual(
      broadcastIndicatorView("connected")
    );
    expect(broadcastIndicatorView("connected", 0).viewers).toBeNull();
  });

  it("繋がっていない間は数を添えない (古い数を出さない)", () => {
    for (const state of ["connecting", "refused", "off"] as const) {
      const view = broadcastIndicatorView(state, 5);
      expect(view.viewers).toBeNull();
      expect(view.label).not.toContain("見ています");
    }
  });

  it("繋いでいる最中・断られたときは、消さずに薄く出す", () => {
    // 作者からは「ライブのつもり」の作品。消すと切れたことに気付けない。
    for (const state of ["connecting", "refused"] as const) {
      const view = broadcastIndicatorView(state);
      expect(view.hidden).toBe(false);
      expect(view.active).toBe(false);
      // ライブ中ではないので「ライブ」と名乗らない。
      expect(view.label).not.toMatch(/^ライブ/);
      expect(view.label).not.toBe("");
    }
  });
});
