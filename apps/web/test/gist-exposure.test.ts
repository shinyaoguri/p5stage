/**
 * Gist の場所を誰に渡すか (#445)。
 *
 * 守るのは「**作者本人にだけ** Gist の ID と URL を返す」こと。作者以外 (未ログインを
 * 含む) に返す形からは、`gistId` の鍵ごと落ちていなければならない。
 */

import { describe, expect, it } from "vitest";

import {
  gistPageUrl,
  sketchForViewer,
} from "../src/lib/sketches/gist-exposure";
import type { Sketch } from "../src/lib/sketches/sketch";
import { gistHrefFor, readGistUrl } from "../src/scripts/sketch/gist-link";

const OWNER = { id: 4242, login: "author" };
const OTHER = { id: 424242, login: "someone" };
const GIST_ID = "0123456789abcdef0123456789abcdef";
const REVISION = "c".repeat(40);

function sketch(overrides: Partial<Sketch> = {}): Sketch {
  const base = {
    id: "AbCdEfGhIjKlMnOp",
    ownerId: OWNER.id,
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

describe("sketchForViewer", () => {
  it("作者本人には行をそのまま返し、Gist のページの URL を添える", () => {
    const view = sketchForViewer(sketch(), OWNER);

    expect(view.sketch).toEqual(sketch());
    expect(view.gistUrl).toBe(`https://gist.github.com/author/${GIST_ID}`);
  });

  it("作者以外には Gist の ID を鍵ごと落とす", () => {
    const view = sketchForViewer(sketch(), OTHER);

    expect(view.gistUrl).toBeNull();
    expect("gistId" in view.sketch).toBe(false);
    expect(JSON.stringify(view)).not.toContain(GIST_ID);
    // ほかの値は残る (閲覧に要るものまで落とさない)。
    expect(view.sketch).toMatchObject({
      id: "AbCdEfGhIjKlMnOp",
      title: "作品",
    });
  });

  it("一覧に載せない理由は作者にだけ返す (#551)", () => {
    const held = sketch({ listingHold: "unchanged_fork" });

    expect(sketchForViewer(held, OWNER).sketch).toMatchObject({
      listingHold: "unchanged_fork",
    });
    for (const viewer of [OTHER, null]) {
      const view = sketchForViewer(held, viewer);
      // 鍵ごと落とす (null にすると「載せてよい作品」と読める)。
      expect("listingHold" in view.sketch).toBe(false);
      expect(JSON.stringify(view)).not.toContain("unchanged_fork");
    }
  });

  it("運営の処分は作者にだけ返す (#451)", () => {
    const held = sketch({ moderationHold: "pending" });

    expect(sketchForViewer(held, OWNER).sketch).toMatchObject({
      moderationHold: "pending",
    });
    for (const viewer of [OTHER, null]) {
      const view = sketchForViewer(held, viewer);
      // 通報を受けていることが外から分からないように、鍵ごと落とす。
      expect("moderationHold" in view.sketch).toBe(false);
      expect(JSON.stringify(view)).not.toContain("pending");
    }
  });

  it("作者以外には作者の最新ではなく作品の顔を返す (#679)", () => {
    const FACE = "f".repeat(40);
    const edited = sketch({
      currentRevision: REVISION,
      thumbnailRevision: REVISION,
      publishedRevision: FACE,
      publishedThumbnailRevision: FACE,
    });
    expect(sketchForViewer(edited, OTHER).sketch).toMatchObject({
      currentRevision: FACE,
      thumbnailRevision: FACE,
    });
    expect(JSON.stringify(sketchForViewer(edited, null))).not.toContain(
      REVISION
    );
    // 作者本人には最新のまま。
    expect(sketchForViewer(edited, OWNER).sketch.currentRevision).toBe(
      REVISION
    );
  });

  it("未ログインにも Gist の ID を出さない", () => {
    const view = sketchForViewer(sketch(), null);

    expect(view.gistUrl).toBeNull();
    expect(JSON.stringify(view)).not.toContain(GIST_ID);
  });

  it("凍結した作品は作者にも URL を添えない (辿っても 404 になるだけ)", () => {
    const view = sketchForViewer(sketch({ gistDeletedAt: 1 }), OWNER);

    expect(view.gistUrl).toBeNull();
  });

  it("まだ保存していない作品は作者にも URL を添えない", () => {
    const view = sketchForViewer(sketch({ gistId: null }), OWNER);

    expect(view.gistUrl).toBeNull();
  });
});

describe("gistPageUrl", () => {
  it("login と ID から Gist のページを組む", () => {
    expect(gistPageUrl("author", GIST_ID)).toBe(
      `https://gist.github.com/author/${GIST_ID}`
    );
  });
});

describe("readGistUrl", () => {
  it("Gist のページの URL だけを受け取る", () => {
    const url = `https://gist.github.com/author/${GIST_ID}`;
    expect(readGistUrl({ gistUrl: url })).toBe(url);
    expect(readGistUrl({ gistUrl: null })).toBeNull();
    expect(readGistUrl({ gistUrl: "javascript:alert(1)" })).toBeNull();
    expect(readGistUrl(null)).toBeNull();
  });
});

describe("gistHrefFor", () => {
  const base = `https://gist.github.com/author/${GIST_ID}`;

  it("最新を見ているなら Gist そのもの", () => {
    expect(
      gistHrefFor(base, "https://p5stage.example/@author/AbCdEfGhIjKlMnOp")
    ).toBe(base);
  });

  it("過去の版を見ているなら、その版を指す", () => {
    expect(
      gistHrefFor(
        base,
        `https://p5stage.example/@author/AbCdEfGhIjKlMnOp?rev=${REVISION}&view=split`
      )
    ).toBe(`${base}/${REVISION}`);
  });
});
