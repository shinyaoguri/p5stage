/**
 * 閲覧配信の経路選択 (Phase 2-4)。
 *
 * ここが**「GitHub を叩くかどうか」を決める場所**なので、判断が緩むと
 * レート制限 (OAuth App あたり 5,000 回/時) が閲覧数に引きずられ始める。
 * 逆に固すぎると GitHub 側の削除・直接編集に永久に気付かない (ADR 0011)。
 */

import { describe, expect, it } from "vitest";

import {
  planDelivery,
  REVALIDATE_AFTER_MS,
} from "../src/lib/sketches/delivery-plan";
import type { Sketch } from "../src/lib/sketches/sketch";

const NOW = 1_800_000_000_000;

function sketch(overrides: Partial<Sketch> = {}): Sketch {
  return {
    id: "AbCdEfGhIjKlMnOp",
    ownerId: 1,
    gistId: "abc123",
    title: "波紋",
    description: "",
    visibility: "unlisted",
    createdAt: NOW,
    updatedAt: NOW,
    currentRevision: "cafe1234",
    revisionEtag: '"etag"',
    revisionCheckedAt: NOW,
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
    liveReactions: false,
    license: null,
    forkedFromLicense: null,
    aiInvolvement: null,
    listingHold: null,
    moderationHold: null,
    ...overrides,
  };
}

describe("planDelivery", () => {
  it("Gist が無い作品は未保存 (エラーではない)", () => {
    expect(planDelivery(sketch({ gistId: null }), NOW)).toEqual({
      kind: "unsaved",
    });
  });

  it("tombstone が立っていれば GitHub を叩かず、最後の版を配り続ける", () => {
    // 消えたと分かっている Gist を閲覧のたびに叩き直すと、消費だけが増える。
    // 凍結した作品の履歴は残す約束なので、コピーがあればそれを出す (ADR 0026)。
    expect(planDelivery(sketch({ gistDeletedAt: NOW - 1 }), NOW)).toEqual({
      kind: "deleted",
      revision: "cafe1234",
    });
  });

  it("tombstone は確かめ直しより優先する (古くても GitHub に行かない)", () => {
    expect(
      planDelivery(
        sketch({ gistDeletedAt: NOW - 1, revisionCheckedAt: null }),
        NOW
      )
    ).toEqual({ kind: "deleted", revision: "cafe1234" });
  });

  it("コピーを一度も持てなかった凍結作品は、配る版が無い", () => {
    expect(
      planDelivery(
        sketch({ gistDeletedAt: NOW - 1, currentRevision: null }),
        NOW
      )
    ).toEqual({ kind: "deleted", revision: null });
  });

  it("ポインタが無ければ GitHub から埋める", () => {
    expect(planDelivery(sketch({ currentRevision: null }), NOW)).toEqual({
      kind: "fill",
    });
  });

  it("確かめたばかりなら R2 から配るだけ (GitHub を叩かない)", () => {
    expect(planDelivery(sketch({ revisionCheckedAt: NOW }), NOW)).toEqual({
      kind: "serve",
      revision: "cafe1234",
      revalidate: false,
    });
  });

  it("間隔を過ぎたら配りつつ確かめ直す", () => {
    expect(
      planDelivery(
        sketch({ revisionCheckedAt: NOW - REVALIDATE_AFTER_MS }),
        NOW
      )
    ).toEqual({ kind: "serve", revision: "cafe1234", revalidate: true });
  });

  it("一度も確かめていなければ確かめ直す", () => {
    // 保存経路はポインタを進めるが ETag を持たない。一度も見ていない作品を
    // そのまま配り続けると、GitHub 側の削除にも編集にも気付けない。
    expect(planDelivery(sketch({ revisionCheckedAt: null }), NOW)).toEqual({
      kind: "serve",
      revision: "cafe1234",
      revalidate: true,
    });
  });
});
