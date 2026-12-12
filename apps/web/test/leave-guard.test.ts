import { describe, expect, it } from "vitest";

import {
  leavesForSitePage,
  type LinkClick,
} from "../src/scripts/draft/leave-guard";

const CURRENT = new URL("https://p5stage.org/edit?draft=N1");

const click = (overrides: Partial<LinkClick>): LinkClick => ({
  plain: true,
  defaultPrevented: false,
  href: "https://p5stage.org/@someone",
  target: "",
  download: false,
  ...overrides,
});

/**
 * ページの中のリンクで離れるときは、ブラウザの確認を出さない (ADR 0113 決定 4)。
 * 下書きは残り、何も付けない `/edit` で戻れる。
 */
describe("サイトの中の別のページへ移るクリックか", () => {
  it("同じオリジンの別のページへの普通のクリックは移る", () => {
    expect(leavesForSitePage(click({}), CURRENT)).toBe(true);
    expect(
      leavesForSitePage(
        click({ href: "/api/auth/login?next=%2Fedit" }),
        CURRENT
      )
    ).toBe(true);
    expect(leavesForSitePage(click({ target: "_self" }), CURRENT)).toBe(true);
  });

  it("ページが残る押し方・リンクは含めない", () => {
    // 新しいタブで開く (修飾キー・target)。
    expect(leavesForSitePage(click({ plain: false }), CURRENT)).toBe(false);
    expect(leavesForSitePage(click({ target: "_blank" }), CURRENT)).toBe(false);
    // 自前の出口はクリックを止めて、確かめてから自分で移る。
    expect(leavesForSitePage(click({ defaultPrevented: true }), CURRENT)).toBe(
      false
    );
    expect(leavesForSitePage(click({ download: true }), CURRENT)).toBe(false);
    // 同じページの中の印へ飛ぶだけ。
    expect(
      leavesForSitePage(click({ href: "/edit?draft=N1#info" }), CURRENT)
    ).toBe(false);
  });

  it("別のオリジンへ移るものは含めない (確認を出す)", () => {
    expect(
      leavesForSitePage(click({ href: "https://github.com/" }), CURRENT)
    ).toBe(false);
  });
});
