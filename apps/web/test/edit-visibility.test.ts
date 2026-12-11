/**
 * 編集の回の途中の版を誰に見せるか (#679 / ADR 0108)。見せてよいのは作者本人と、
 * ライブ中の作品を見ている人だけ。
 */

import { describe, expect, it } from "vitest";

import { seesLatest } from "../src/lib/sketches/edit-visibility";

const OWNER = 7;
const BASE = {
  ownerId: OWNER,
  visibility: "public",
  currentRevision: "c".repeat(40),
  gistDeletedAt: null,
  liveSince: null,
} as const;

describe("seesLatest", () => {
  it("作者本人には見せる", () => {
    expect(seesLatest(BASE, OWNER)).toBe(true);
  });

  it("作者以外・未ログインには、ライブでなければ見せない", () => {
    expect(seesLatest(BASE, OWNER + 1)).toBe(false);
    expect(seesLatest(BASE, null)).toBe(false);
  });

  it("ライブ中なら誰にでも見せる (作業中を見せると作者が選んだ)", () => {
    expect(seesLatest({ ...BASE, liveSince: 1 }, null)).toBe(true);
  });

  it("フラグが残っていても、限定公開ならライブとして扱わない", () => {
    expect(
      seesLatest({ ...BASE, liveSince: 1, visibility: "unlisted" }, null)
    ).toBe(false);
  });
});
