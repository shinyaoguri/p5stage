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
/** 撮影の印 (受け取りのエンドポイントが `thumbnailMark` で作る — ADR 0134)。 */
const MARK = "m1x2y3z4ab";
const THUMBNAIL_ID = `${REVISION}~${MARK}`;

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
    remixNote: "",
    listingHold: null,
    moderationHold: null,
    requiredFeature: null,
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
    const plan = planThumbnailUpload(
      sketch(),
      OWNER_ID,
      REVISION,
      "image/png",
      MARK
    );
    expect(plan).toEqual({
      sketchId: SKETCH_ID,
      revision: REVISION,
      thumbnailId: THUMBNAIL_ID,
    });
  });

  it("識別子はサーバーが作った印で、同じ版でも撮るたびに別のキーになる (ADR 0134)", () => {
    const first = planThumbnailUpload(
      sketch({ thumbnailRevision: THUMBNAIL_ID }),
      OWNER_ID,
      REVISION,
      "image/png",
      "m1x2y3z4ac"
    );
    expect(first).toMatchObject({ thumbnailId: `${REVISION}~m1x2y3z4ac` });
  });

  it("印として読めない値では識別子を作らない", () => {
    expect(() =>
      planThumbnailUpload(sketch(), OWNER_ID, REVISION, "image/png", "../x")
    ).toThrow();
  });

  it("`charset` などが付いた Content-Type も受ける", () => {
    expect(
      planThumbnailUpload(
        sketch(),
        OWNER_ID,
        REVISION,
        "image/PNG; charset=x",
        MARK
      )
    ).toEqual({
      sketchId: SKETCH_ID,
      revision: REVISION,
      thumbnailId: THUMBNAIL_ID,
    });
  });

  it("他人の作品には置けない (存在も漏らさない)", () => {
    const plan = planThumbnailUpload(
      sketch(),
      OTHER_ID,
      REVISION,
      "image/png",
      MARK
    );
    expect(isThumbnailRejection(plan) && plan.status).toBe(404);
  });

  it("まだ保存されていない作品には置けない", () => {
    const plan = planThumbnailUpload(
      sketch({ gistId: null, currentRevision: null }),
      OWNER_ID,
      REVISION,
      "image/png",
      MARK
    );
    expect(isThumbnailRejection(plan) && plan.code).toBe("unsaved");
  });

  it("Gist が消えて凍結した作品には置けない (配信中の版でも)", () => {
    const plan = planThumbnailUpload(
      sketch({ gistDeletedAt: 1 }),
      OWNER_ID,
      REVISION,
      "image/png",
      MARK
    );
    expect(isThumbnailRejection(plan) && plan.code).toBe("gist_deleted");
  });

  it("配信中でない版は断る (撮った画像と作品がずれる)", () => {
    const plan = planThumbnailUpload(
      sketch(),
      OWNER_ID,
      "d".repeat(40),
      "image/png",
      MARK
    );
    expect(isThumbnailRejection(plan) && plan.code).toBe("stale_revision");
  });

  it("版の指定が無ければ断る", () => {
    const plan = planThumbnailUpload(
      sketch(),
      OWNER_ID,
      null,
      "image/png",
      MARK
    );
    expect(isThumbnailRejection(plan) && plan.code).toBe("stale_revision");
  });

  it("PNG 以外は受けない", () => {
    for (const type of ["image/svg+xml", "text/html", null]) {
      const plan = planThumbnailUpload(
        sketch(),
        OWNER_ID,
        REVISION,
        type,
        MARK
      );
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

  it("撮影の印の付いた識別子のキーも、旧形式のキーも読み戻せる (ADR 0134)", () => {
    expect(parseThumbnailKey(thumbnailKey(SKETCH_ID, THUMBNAIL_ID))).toEqual({
      sketchId: SKETCH_ID,
      revision: THUMBNAIL_ID,
    });
    expect(parseThumbnailKey(thumbnailKey(SKETCH_ID, REVISION))).toEqual({
      sketchId: SKETCH_ID,
      revision: REVISION,
    });
  });

  it("識別子として読めないファイル名のキーは読まない", () => {
    expect(
      parseThumbnailKey(`thumbs/${SKETCH_ID}/${REVISION}~.png`)
    ).toBeNull();
    expect(parseThumbnailKey(`thumbs/${SKETCH_ID}/not-a-sha.png`)).toBeNull();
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
      planMotionUpload(
        sketch(),
        OWNER_ID,
        REVISION,
        "video/webm;codecs=vp8",
        MARK
      )
    ).toEqual({
      sketchId: SKETCH_ID,
      revision: REVISION,
      ref: { revision: THUMBNAIL_ID, mime: "video/webm" },
    });
    expect(
      planMotionUpload(sketch(), OWNER_ID, REVISION, "video/mp4", MARK)
    ).toEqual({
      sketchId: SKETCH_ID,
      revision: REVISION,
      ref: { revision: THUMBNAIL_ID, mime: "video/mp4" },
    });
  });

  it("作者が撮った動きは限定公開の作品にも置ける (ADR 0134)", () => {
    expect(
      planMotionUpload(
        sketch({ visibility: "unlisted" }),
        OWNER_ID,
        REVISION,
        "video/webm",
        MARK
      )
    ).toMatchObject({ ref: { revision: THUMBNAIL_ID } });
  });

  it("自動で撮った最初の 1 本は、限定公開の作品には置かない", () => {
    expect(
      planMotionUpload(
        sketch({ visibility: "unlisted" }),
        OWNER_ID,
        REVISION,
        "video/webm",
        MARK,
        true
      )
    ).toMatchObject({ status: 409, code: "not_public" });
    expect(
      planMotionUpload(sketch(), OWNER_ID, REVISION, "video/webm", MARK, true)
    ).toMatchObject({ ref: { revision: THUMBNAIL_ID } });
  });

  it("静止画と同じ条件で断る (持ち主・版)", () => {
    expect(
      planMotionUpload(sketch(), OTHER_ID, REVISION, "video/webm", MARK)
    ).toMatchObject({ status: 404 });
    expect(
      planMotionUpload(sketch(), OWNER_ID, "d".repeat(40), "video/webm", MARK)
    ).toMatchObject({ status: 409, code: "stale_revision" });
  });

  it("動画以外の形式は断る", () => {
    for (const type of ["image/png", "video/quicktime", null]) {
      expect(
        planMotionUpload(sketch(), OWNER_ID, REVISION, type, MARK)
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

  it("撮影の印の付いた識別子の動画もラウンドトリップする (ADR 0134)", () => {
    const marked = { revision: THUMBNAIL_ID, mime: "video/webm" } as const;
    expect(parseMotionKey(motionKey(SKETCH_ID, marked))).toEqual({
      sketchId: SKETCH_ID,
      ref: marked,
    });
  });

  it("静止画と動画は互いのキーを読まない", () => {
    expect(parseMotionKey(thumbnailKey(SKETCH_ID, REVISION))).toBeNull();
    expect(parseThumbnailKey(motionKey(SKETCH_ID, ref))).toBeNull();
  });
});
