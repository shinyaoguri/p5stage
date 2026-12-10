/**
 * 公開範囲を後から変えるときの言葉 (#165)。
 *
 * 公開の Gist に付いた作品を限定公開にしても、GitHub 上では誰でも見られる。
 * **それを言わずに変えさせない**ことがここの約束 (ADR 0010 が避けた「限定公開の
 * つもりが Gist は公開のまま」を、黙って起こさない)。
 */

import { describe, expect, it } from "vitest";

import {
  otherVisibility,
  readListingHold,
  readPublicity,
  visibilityChangeConfirm,
  visibilityMenuLabel,
} from "../src/scripts/sketch/visibility-change";
import { listingHoldNote } from "../src/lib/sketches/sketch-about";
import type { ConfirmOptions } from "../src/scripts/ui/confirm-dialog";

/** 確認の箇条を 1 つの文字列にする (何を言っているかだけを見る)。 */
function pointsOf(options: ConfirmOptions): string {
  return (options.points ?? []).join("\n");
}

describe("公開範囲の切り替え", () => {
  it("メニューは今と反対側への切り替えを言う", () => {
    expect(otherVisibility("public")).toBe("unlisted");
    expect(visibilityMenuLabel("public")).toBe("限定公開にする");
    expect(otherVisibility("unlisted")).toBe("public");
    expect(visibilityMenuLabel("unlisted")).toBe("公開にする");
  });

  it("公開の Gist の作品を限定公開にするときは、GitHub 上は公開のままだと言う", () => {
    expect(pointsOf(visibilityChangeConfirm("unlisted", true))).toContain(
      "GitHub 上の Gist は公開のまま"
    );
  });

  it("secret の Gist の作品では、その断りを出さない", () => {
    expect(pointsOf(visibilityChangeConfirm("unlisted", false))).not.toContain(
      "GitHub"
    );
    expect(pointsOf(visibilityChangeConfirm("unlisted", null))).not.toContain(
      "GitHub"
    );
  });

  it("応答から公開範囲を読む。形が違えば null", () => {
    expect(readPublicity({ visibility: "unlisted", gistPublic: true })).toEqual(
      { visibility: "unlisted", gistPublic: true }
    );
    expect(readPublicity({ visibility: "public" })).toEqual({
      visibility: "public",
      gistPublic: null,
    });
    expect(readPublicity({ visibility: "private" })).toBeNull();
    expect(readPublicity(null)).toBeNull();
  });

  it("限定公開は非公開ではないことを言う", () => {
    expect(pointsOf(visibilityChangeConfirm("unlisted", false))).toContain(
      "非公開ではありません"
    );
  });
});

describe("一覧に載らない理由を持ち主に知らせる (#551)", () => {
  it("判定が無ければ、公開にすると載ると言う", () => {
    const points = pointsOf(visibilityChangeConfirm("public", false, null));
    expect(points).toContain("ギャラリーと検索に載ります");
    expect(points).not.toContain("載りません");
  });

  it("雛形・派生元のままなら、公開にしても載らないことと、載せ方を言う", () => {
    const template = pointsOf(
      visibilityChangeConfirm("public", false, "template")
    );
    expect(template).toContain("ギャラリーと検索に載りません");
    expect(template).toContain("雛形から変えていません");
    expect(template).toContain("書き換えて保存すると載ります");
    expect(template).not.toContain("ギャラリーと検索に載ります");

    expect(
      pointsOf(visibilityChangeConfirm("public", false, "unchanged_fork"))
    ).toContain("派生元から変えていません");
  });

  it("限定公開にするときは判定に触れない (どのみち載らない)", () => {
    expect(
      pointsOf(visibilityChangeConfirm("unlisted", false, "template"))
    ).not.toContain("雛形");
  });

  it("作品についての注意は理由と載せ方を言う", () => {
    expect(listingHoldNote("template")).toBe(
      "このままでは一覧に載りません (雛形から変えていません)。書き換えて保存すると載ります"
    );
    expect(listingHoldNote("unchanged_fork")).toContain(
      "派生元から変えていません"
    );
  });

  it("応答から判定を読む。無い・知らない値は null (載せてよい)", () => {
    expect(readListingHold({ listingHold: "template" })).toBe("template");
    expect(readListingHold({ listingHold: "unchanged_fork" })).toBe(
      "unchanged_fork"
    );
    expect(readListingHold({ listingHold: null })).toBeNull();
    expect(readListingHold({ listingHold: "spam" })).toBeNull();
    expect(readListingHold({})).toBeNull();
    expect(readListingHold(null)).toBeNull();
  });
});
