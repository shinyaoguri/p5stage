/**
 * コレクションのページで 1 本を大きく見る枠 (#918) の純ロジック。
 *
 * - 最初に動かす版はタイルの画像と同じ版 (作業中のスタジオのライブなら作者の最新、それ以外は
 *   作品の顔)。編集の回の途中の版を、作業中でない作品で出さない
 * - 前 / 次は端で反対の端へ回る
 * - ページが描いた値は形を確かめてから使う (1 つでも違えば枠を立てない)
 */

import { describe, expect, it } from "vitest";

import {
  focusRevision,
  parseFocusItems,
  positionLabel,
  stepPosition,
  type FocusItem,
} from "../src/lib/studios/collection-focus";
import type { SketchWithOwner } from "../src/lib/sketches/sketch";

const NOW = 1_800_000_000_000;
const FACE = "f".repeat(40);
const LATEST = "a".repeat(40);

/** 顔 (区切り済みの版) と作者の最新が違う、編集の回の途中の作品。 */
function sketch(overrides: Partial<SketchWithOwner> = {}): SketchWithOwner {
  return {
    id: "AbCdEfGhIjKlMnOp",
    ownerId: 1,
    gistId: "abc123abc123abc123abc123abc123ab",
    title: "波紋",
    description: "",
    visibility: "unlisted",
    createdAt: NOW,
    updatedAt: NOW,
    currentRevision: LATEST,
    revisionEtag: '"etag"',
    revisionCheckedAt: NOW,
    gistDeletedAt: null,
    deliveryBlockedAt: null,
    deliveryBlockedRevision: null,
    forkedFromSketchId: null,
    forkedFromRevision: null,
    thumbnailRevision: LATEST,
    thumbnailLayout: null,
    motionThumbnail: null,
    gistPublic: false,
    likeCount: 0,
    liveSince: null,
    studioLiveSince: null,
    studioLiveAuto: false,
    liveReactions: false,
    aiInvolvement: null,
    remixNote: "",
    listingHold: null,
    moderationHold: null,
    requiredFeature: null,
    ownerLogin: "shinyaoguri",
    ownerAvatarUrl: null,
    publishedRevision: FACE,
    sealedThrough: null,
    publishedThumbnailRevision: FACE,
    publishedThumbnailLayout: null,
    publishedMotionThumbnail: null,
    ...overrides,
  };
}

describe("focusRevision", () => {
  it("作業中でスタジオのライブ中なら、作者の最新を動かす", () => {
    expect(
      focusRevision(
        sketch({ studioLiveSince: NOW, studioLiveAuto: true }),
        true
      )
    ).toBe(LATEST);
    // 作者が選んだスタジオのライブ (限定公開) も同じ。
    expect(focusRevision(sketch({ studioLiveSince: NOW }), true)).toBe(LATEST);
  });

  it("作業中でない作品は、スタジオのライブの旗が立っていても作品の顔を動かす", () => {
    expect(
      focusRevision(
        sketch({ studioLiveSince: NOW, studioLiveAuto: true }),
        false
      )
    ).toBe(FACE);
    expect(focusRevision(sketch(), false)).toBe(FACE);
  });

  it("公開のライブ中は作者以外にも最新を見せる (viewerFaceOf と同じ)", () => {
    expect(
      focusRevision(sketch({ visibility: "public", liveSince: NOW }), true)
    ).toBe(LATEST);
  });

  it("顔がまだ無い作品は null (作業中なら追従の追い付きを待つ)", () => {
    expect(focusRevision(sketch({ publishedRevision: null }), false)).toBe(
      null
    );
  });
});

describe("stepPosition", () => {
  it("隣へ進み、端では反対の端へ回る", () => {
    expect(stepPosition(3, 0, 1)).toBe(1);
    expect(stepPosition(3, 2, 1)).toBe(0);
    expect(stepPosition(3, 0, -1)).toBe(2);
    expect(stepPosition(3, 1, -1)).toBe(0);
  });

  it("1 本だけなら同じ位置、並びが空なら null", () => {
    expect(stepPosition(1, 0, 1)).toBe(0);
    expect(stepPosition(1, 0, -1)).toBe(0);
    expect(stepPosition(0, 0, 1)).toBeNull();
  });
});

describe("positionLabel", () => {
  it("1 から数える", () => {
    expect(positionLabel(0, 5)).toBe("1 / 5");
    expect(positionLabel(4, 5)).toBe("5 / 5");
  });
});

describe("parseFocusItems", () => {
  const item: FocusItem = {
    sketchId: "AbCdEfGhIjKlMnOp",
    title: "波紋",
    author: "名前 @shinyaoguri",
    href: "/@shinyaoguri/AbCdEfGhIjKlMnOp",
    revision: FACE,
    edit: null,
    simulate: null,
    runOrigin: "https://s-abc.preview.example",
    working: true,
    codeHidden: false,
    playSeconds: null,
  };

  it("ページが描いた値を読む (リンク・版が無いものも読む)", () => {
    const hidden = { ...item, href: null, revision: null, codeHidden: true };
    expect(parseFocusItems(JSON.stringify([item, hidden]))).toEqual([
      item,
      hidden,
    ]);
    expect(parseFocusItems("[]")).toEqual([]);
  });

  it("形が 1 つでも違えば null", () => {
    expect(parseFocusItems(undefined)).toBeNull();
    expect(parseFocusItems("{")).toBeNull();
    expect(parseFocusItems(JSON.stringify(item))).toBeNull();
    expect(
      parseFocusItems(JSON.stringify([item, { ...item, runOrigin: "" }]))
    ).toBeNull();
    expect(
      parseFocusItems(JSON.stringify([{ ...item, codeHidden: "no" }]))
    ).toBeNull();
    expect(
      parseFocusItems(JSON.stringify([{ ...item, href: undefined }]))
    ).toBeNull();
  });
});
