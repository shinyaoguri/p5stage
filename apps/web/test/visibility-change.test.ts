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
  readPublicity,
  visibilityChangeConfirm,
  visibilityMenuLabel,
} from "../src/scripts/sketch/visibility-change";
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
