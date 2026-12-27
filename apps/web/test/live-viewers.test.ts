/**
 * ライブ中の作品の閲覧者数の見せ方 (#205 第 4 段 / ADR 0037 の追記)。
 *
 * 数えているのは接続で、人ではない。画面の数字は「人」と読ませるので、説明で
 * タブごとに数えることを断る。0 は出さず、上限に届いたら「それ以上」と読ませる。
 */

import { describe, expect, it } from "vitest";

import { MAX_SUBSCRIBERS } from "../src/lib/live/presence";
import { viewerCountView } from "../src/lib/live/viewers";

describe("viewerCountView", () => {
  it("数と、タブごとに数えることを断った説明を返す", () => {
    expect(viewerCountView(3, "author", "ja")).toEqual({
      text: "3",
      label: "いま 3 人が見ています (同じ人の複数のタブも 1 人ずつ数えます)",
    });
  });

  it("作品ページでは、見ている本人も数に入ることを言う", () => {
    const view = viewerCountView(2, "viewer", "ja");
    expect(view?.text).toBe("2");
    expect(view?.label).toContain("あなたを含みます");
  });

  it("1 (作品ページなら本人だけ) は出す — 作者の画面と同じ数を見せる", () => {
    expect(viewerCountView(1, "viewer", "ja")?.text).toBe("1");
    expect(viewerCountView(1, "author", "ja")?.text).toBe("1");
  });

  it("0 と、数が無いときは出さない", () => {
    expect(viewerCountView(0, "author", "ja")).toBeNull();
    expect(viewerCountView(0, "viewer", "ja")).toBeNull();
    expect(viewerCountView(null, "author", "ja")).toBeNull();
    expect(viewerCountView(-1, "author", "ja")).toBeNull();
    expect(viewerCountView(Number.NaN, "author", "ja")).toBeNull();
  });

  it("上限に届いたら「それ以上」と読ませる (超えた閲覧者は数えられない)", () => {
    const view = viewerCountView(MAX_SUBSCRIBERS, "viewer", "ja");
    expect(view?.text).toBe(`${MAX_SUBSCRIBERS}+`);
    expect(view?.label).toContain(`${MAX_SUBSCRIBERS} 人以上`);
    // 上限のひとつ手前は、そのままの数。
    expect(viewerCountView(MAX_SUBSCRIBERS - 1, "viewer", "ja")?.text).toBe(
      String(MAX_SUBSCRIBERS - 1)
    );
  });
});
