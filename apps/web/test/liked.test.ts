/**
 * 「いいねした作品」のページ送り (#201 / ADR 0033 の決定 6)。
 *
 * 見るのは 1 つ — 続きを引く鍵が**いいねした時刻**であること。一覧はいいねした順に
 * 並ぶので、作品の更新時刻を鍵にするとページの境目で作品が抜ける。
 */

import { describe, expect, it } from "vitest";

import { type LikedSketch, toLikedPage } from "../src/lib/sketches/liked";
import {
  formatPageCursor,
  parsePageCursor,
} from "../src/lib/sketches/page-cursor";

const LIKED_AT = 1_800_000_000_000;

/**
 * いいねした順に並んだ行。**更新時刻はわざと逆順にする** — 古くいいねした作品ほど
 * 最近更新されている。鍵を取り違えると、どのテストでも値が食い違う。
 */
const rows = (count: number): LikedSketch[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `Sketch${String(index).padStart(10, "0")}`,
    ownerId: 1,
    gistId: null,
    title: `作品 ${String(index)}`,
    description: "",
    visibility: "public",
    createdAt: 0,
    updatedAt: LIKED_AT + 1_000 + index,
    currentRevision: "abc",
    revisionEtag: null,
    revisionCheckedAt: null,
    gistDeletedAt: null,
    deliveryBlockedAt: null,
    deliveryBlockedRevision: null,
    forkedFromSketchId: null,
    forkedFromRevision: null,
    thumbnailRevision: null,
    thumbnailLayout: null,
    motionThumbnail: null,
    publishedRevision: "abc",
    sealedThrough: null,
    publishedThumbnailRevision: null,
    publishedThumbnailLayout: null,
    publishedMotionThumbnail: null,
    gistPublic: null,
    likeCount: 1,
    liveSince: null,
    studioLiveSince: null,
    studioLiveAuto: false,
    liveReactions: false,
    license: null,
    forkedFromLicense: null,
    aiInvolvement: null,
    remixNote: "",
    listingHold: null,
    moderationHold: null,
    requiredFeature: null,
    ownerLogin: "author",
    ownerAvatarUrl: null,
    likedAt: LIKED_AT - index,
  }));

describe("toLikedPage", () => {
  it("件数ちょうどなら続きは無い (境界)", () => {
    const all = rows(3);
    expect(toLikedPage(all, 3)).toEqual({ items: all, next: null });
  });

  it("1 件多く引けたら、載せた最後の作品のいいねした時刻をカーソルにする", () => {
    const all = rows(4);
    const page = toLikedPage(all, 3);

    expect(page.items).toEqual(all.slice(0, 3));
    // 余分に引いた 4 件目でも、作品の更新時刻でもない。
    expect(page.next).toEqual({ updatedAt: LIKED_AT - 2, id: all[2]?.id });
  });

  it("カーソルは他の一覧と同じ形で URL に載り、読み戻せる", () => {
    const next = toLikedPage(rows(2), 1).next;
    expect(next).not.toBeNull();
    if (next === null) return;

    const value = formatPageCursor(next);
    expect(value).toBe(`${String(LIKED_AT)}.Sketch0000000000`);
    expect(parsePageCursor(value)).toEqual(next);
  });

  it("空なら続きは無い", () => {
    expect(toLikedPage([], 3)).toEqual({ items: [], next: null });
  });
});
