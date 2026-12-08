/**
 * リアクションの見せ方 (#206 / ADR 0039)。
 *
 * - 届いたリアクションには送り主の名前 (`@login`) とアイコンを添える。出せない
 *   アイコンは出さない (名前だけ)
 * - エディタのスイッチはライブになる作品でだけ出て、押すと何が起きるかを言う
 */

import { describe, expect, it } from "vitest";

import { reactionBubbleView } from "../src/scripts/sketch/reaction-feed";
import { reactionsToggleView } from "../src/scripts/sketch/reactions-toggle";

describe("reactionBubbleView", () => {
  it("絵文字と送り主の名前・アイコンを出す", () => {
    const view = reactionBubbleView({
      kind: "clap",
      from: {
        login: "e2e-second",
        avatarUrl: "https://avatars.githubusercontent.com/u/1",
      },
    });
    expect(view).toEqual({
      emoji: "👏",
      name: "@e2e-second",
      avatarUrl: "https://avatars.githubusercontent.com/u/1",
      label: "@e2e-second から 👏 拍手",
    });
  });

  it("出せないアイコンは出さず、名前だけにする", () => {
    expect(
      reactionBubbleView({
        kind: "fire",
        from: { login: "a", avatarUrl: "javascript:alert(1)" },
      }).avatarUrl
    ).toBeNull();
    expect(
      reactionBubbleView({
        kind: "fire",
        from: { login: "a", avatarUrl: null },
      }).avatarUrl
    ).toBeNull();
  });
});

describe("reactionsToggleView", () => {
  it("ライブにならない作品では出さない", () => {
    expect(reactionsToggleView(true, "off", false).hidden).toBe(true);
    for (const state of ["connecting", "connected", "refused"] as const) {
      expect(reactionsToggleView(false, state, false).hidden).toBe(false);
    }
  });

  it("受け付けているかを押された状態で示し、押すと何が起きるかを言う", () => {
    const on = reactionsToggleView(true, "connected", false);
    expect(on.pressed).toBe(true);
    expect(on.label).toMatch(/^リアクションの受け付けを止める/);

    const off = reactionsToggleView(false, "connected", false);
    expect(off.pressed).toBe(false);
    expect(off.label).toMatch(/^リアクションを受け付ける/);
    // 誰の名前が出るのかを、オンにする前に言う。
    expect(off.label).toContain("名前付き");
  });

  it("切り替えのリクエスト中は押せない", () => {
    expect(reactionsToggleView(false, "connected", true).disabled).toBe(true);
    expect(reactionsToggleView(false, "connected", false).disabled).toBe(false);
  });
});
