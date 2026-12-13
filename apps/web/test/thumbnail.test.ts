/**
 * サムネイルを受け付けてよいかの判断 (Phase 4-4 / ADR 0019)。
 *
 * 見るのは 3 つ — **持ち主か**、**配信中の版か**、**PNG と名乗っているか**。
 * 版を確かめるのは、保存と撮影の間に別のタブがもう一度保存していることがあるため。
 */

import { describe, expect, it } from "vitest";

import type { Sketch } from "../src/lib/sketches/sketch";
import {
  isThumbnailRejection,
  motionKey,
  parseMotionKey,
  parseThumbnailKey,
  planMotionUpload,
  planThumbnailUpload,
  readUploadLayout,
  thumbnailKey,
} from "../src/lib/sketches/thumbnail";

const OWNER_ID = 4242;
const OTHER_ID = 424242;
const GIST_ID = "b".repeat(32);
const REVISION = "c".repeat(40);
const SKETCH_ID = "Sk3tch_Id-012345";

function sketch(overrides: Partial<Sketch> = {}): Sketch {
  const base = {
    id: SKETCH_ID,
    ownerId: OWNER_ID,
    gistId: GIST_ID,
    title: "作品",
    description: "",
    visibility: "public" as const,
    createdAt: 0,
    updatedAt: 0,
    currentRevision: REVISION,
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
    gistPublic: false,
    likeCount: 0,
    liveSince: null,
    studioLiveSince: null,
    studioLiveAuto: false,
    liveReactions: false,
    aiInvolvement: null,
    listingHold: null,
    moderationHold: null,
    ...overrides,
  };
  // 作品の顔 (#679) は既定で作者の最新と同じ (区切り済み)。テストが顔の列を渡せばそれが勝つ。
  return {
    publishedRevision: base.currentRevision,
    sealedThrough: null,
    publishedThumbnailRevision: base.thumbnailRevision,
    publishedThumbnailLayout: base.thumbnailLayout,
    publishedMotionThumbnail: base.motionThumbnail,
    ...base,
  };
}

describe("planThumbnailUpload", () => {
  it("持ち主が配信中の版に PNG を置ける", () => {
    const plan = planThumbnailUpload(sketch(), OWNER_ID, REVISION, "image/png");
    expect(plan).toEqual({ sketchId: SKETCH_ID, revision: REVISION });
  });

  it("`charset` などが付いた Content-Type も受ける", () => {
    expect(
      planThumbnailUpload(sketch(), OWNER_ID, REVISION, "image/PNG; charset=x")
    ).toEqual({ sketchId: SKETCH_ID, revision: REVISION });
  });

  it("他人の作品には置けない (存在も漏らさない)", () => {
    const plan = planThumbnailUpload(sketch(), OTHER_ID, REVISION, "image/png");
    expect(isThumbnailRejection(plan) && plan.status).toBe(404);
  });

  it("まだ保存されていない作品には置けない", () => {
    const plan = planThumbnailUpload(
      sketch({ gistId: null, currentRevision: null }),
      OWNER_ID,
      REVISION,
      "image/png"
    );
    expect(isThumbnailRejection(plan) && plan.code).toBe("unsaved");
  });

  it("Gist が消えて凍結した作品には置けない (配信中の版でも)", () => {
    const plan = planThumbnailUpload(
      sketch({ gistDeletedAt: 1 }),
      OWNER_ID,
      REVISION,
      "image/png"
    );
    expect(isThumbnailRejection(plan) && plan.code).toBe("gist_deleted");
  });

  it("配信中でない版は断る (撮った画像と作品がずれる)", () => {
    const plan = planThumbnailUpload(
      sketch(),
      OWNER_ID,
      "d".repeat(40),
      "image/png"
    );
    expect(isThumbnailRejection(plan) && plan.code).toBe("stale_revision");
  });

  it("版の指定が無ければ断る", () => {
    const plan = planThumbnailUpload(sketch(), OWNER_ID, null, "image/png");
    expect(isThumbnailRejection(plan) && plan.code).toBe("stale_revision");
  });

  it("PNG 以外は受けない", () => {
    for (const type of ["image/svg+xml", "text/html", null]) {
      const plan = planThumbnailUpload(sketch(), OWNER_ID, REVISION, type);
      expect(isThumbnailRejection(plan) && plan.status).toBe(415);
    }
  });
});

describe("thumbnailKey", () => {
  it("リビジョンのコピーと同じ単位で、混ざらない前置きを持つ", () => {
    expect(thumbnailKey(SKETCH_ID, REVISION)).toBe(
      `thumbs/${SKETCH_ID}/${REVISION}.png`
    );
  });
});

describe("readUploadLayout (ADR 0040)", () => {
  it("無ければ「測れていない」で受ける", () => {
    expect(readUploadLayout(null)).toEqual({ layout: null });
  });

  it("形の合う値を読む", () => {
    expect(readUploadLayout("800,600,8,8,400,400")).toEqual({
      layout: {
        viewport: { width: 800, height: 600 },
        canvas: { x: 8, y: 8, width: 400, height: 400 },
      },
    });
  });

  it("有るのに読めない値は 400 で断る", () => {
    for (const value of ["", "800,600", "a,b,c,d,e,f", "0,600,8,8,400,400"]) {
      const result = readUploadLayout(value);
      expect(isThumbnailRejection(result), value).toBe(true);
      expect(result).toMatchObject({ status: 400, code: "invalid_layout" });
    }
  });
});

describe("planMotionUpload (ADR 0042)", () => {
  it("持ち主が公開作品の配信中の版に動画を置ける", () => {
    expect(
      planMotionUpload(sketch(), OWNER_ID, REVISION, "video/webm;codecs=vp8")
    ).toEqual({
      sketchId: SKETCH_ID,
      ref: { revision: REVISION, mime: "video/webm" },
    });
    expect(planMotionUpload(sketch(), OWNER_ID, REVISION, "video/mp4")).toEqual(
      { sketchId: SKETCH_ID, ref: { revision: REVISION, mime: "video/mp4" } }
    );
  });

  it("限定公開の作品には置けない (一覧に出ないので誰にも見えない)", () => {
    expect(
      planMotionUpload(
        sketch({ visibility: "unlisted" }),
        OWNER_ID,
        REVISION,
        "video/webm"
      )
    ).toMatchObject({ status: 409, code: "not_public" });
  });

  it("静止画と同じ条件で断る (持ち主・版)", () => {
    expect(
      planMotionUpload(sketch(), OTHER_ID, REVISION, "video/webm")
    ).toMatchObject({ status: 404 });
    expect(
      planMotionUpload(sketch(), OWNER_ID, "d".repeat(40), "video/webm")
    ).toMatchObject({ status: 409, code: "stale_revision" });
  });

  it("動画以外の形式は断る", () => {
    for (const type of ["image/png", "video/quicktime", null]) {
      expect(
        planMotionUpload(sketch(), OWNER_ID, REVISION, type)
      ).toMatchObject({ status: 415 });
    }
  });
});

describe("motionKey / parseMotionKey (ADR 0042)", () => {
  const ref = { revision: REVISION, mime: "video/mp4" } as const;

  it("静止画の兄弟キーで、ラウンドトリップする", () => {
    expect(motionKey(SKETCH_ID, ref)).toBe(
      `thumbs/${SKETCH_ID}/${REVISION}.mp4`
    );
    expect(parseMotionKey(motionKey(SKETCH_ID, ref))).toEqual({
      sketchId: SKETCH_ID,
      ref,
    });
  });

  it("静止画と動画は互いのキーを読まない", () => {
    expect(parseMotionKey(thumbnailKey(SKETCH_ID, REVISION))).toBeNull();
    expect(parseThumbnailKey(motionKey(SKETCH_ID, ref))).toBeNull();
  });
});
