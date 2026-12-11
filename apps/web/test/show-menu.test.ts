/**
 * 帯の槽 5「見せる」の状態の 1 行 (ADR 0099 決定 3) と、ライブを始める・終える項目
 * (#691 / ADR 0108)。
 *
 * メニューの先頭で、ライブ中なら何人が見ているか、ライブでなければ始めると何が起きるか、
 * 始められないならなぜかを言う。
 */

import { describe, expect, it } from "vitest";

import {
  liveItemView,
  showStatusLine,
  type ShowState,
} from "../src/scripts/sketch/show-menu";

const SAVED_PUBLIC: ShowState = {
  sketchId: "AbCdEfGhIjKlMnOp",
  presence: "off",
  live: false,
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

  it("始められる作品でライブしていなければ、保存がいつ見えるかと、始めると何が起きるかを言う", () => {
    // ライブでない間の保存は編集の回の区切りまで作者以外に見えない (#679)。
    const line = showStatusLine(SAVED_PUBLIC);
    expect(line).toMatch(/^ライブしていません — /);
    expect(line).toContain(
      "エディタを閉じるか 30 分保存しないと作品ページに出ます"
    );
    expect(line).toContain("始めると保存のたびに見ている人へ届き");
  });

  it("ライブにできない理由を、凍結 → 限定公開 → Gist 未保存の順に言う", () => {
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

describe("liveItemView (#691)", () => {
  it("選んでいなければ「始める」。始められる作品でだけ押せる", () => {
    expect(liveItemView(SAVED_PUBLIC)).toEqual({
      label: "ライブを始める",
      disabled: false,
    });
    expect(
      liveItemView({ ...SAVED_PUBLIC, visibility: "unlisted" }).disabled
    ).toBe(true);
    expect(liveItemView({ ...SAVED_PUBLIC, frozen: true }).disabled).toBe(true);
    expect(liveItemView({ ...SAVED_PUBLIC, saved: false }).disabled).toBe(true);
  });

  it("選んでいる間は「終える」を必ず押せる (限定公開へ変えた直後でも取り消せる)", () => {
    expect(
      liveItemView({ ...SAVED_PUBLIC, live: true, visibility: "unlisted" })
    ).toEqual({ label: "ライブを終える", disabled: false });
  });
});
