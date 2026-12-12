/**
 * ページ遷移 (ADR 0095 / #599) の回帰テスト。
 *
 * ブラウザ標準の文書間 View Transition が付いているかは、遷移先で発火する `pagereveal` の
 * `event.viewTransition` で見る (付いていれば null でない)。発火は描画の前なので、
 * `addInitScript` で読み込みの最初に聞き耳を立て、結果を `window` に残す。
 *
 * 何が動くかは、遷移の動きが組まれた時点 (`viewTransition.ready`) で
 * `document.getAnimations()` の擬似要素を並べて見る。本文 (root) はクロスフェードし、
 * 帯 (ヘッダー・フッター) の組 (`::view-transition-group(...)`) は位置も大きさも動かさない。
 */

import { expect, test, type Page } from "@playwright/test";

interface PageReveal {
  /** 遷移の動きが付いたか。 */
  readonly transition: boolean;
  /** 遷移の間に動いていた擬似要素 (`::view-transition-old(root)` など)。 */
  readonly animated: readonly string[];
}

declare global {
  interface Window {
    __pageReveal?: PageReveal;
  }
}

async function recordPageReveal(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.addEventListener("pagereveal", (event) => {
      const transition = (
        event as Event & { viewTransition?: ViewTransition | null }
      ).viewTransition;
      if (transition == null) {
        window.__pageReveal = { transition: false, animated: [] };
        return;
      }
      void transition.ready.then(() => {
        window.__pageReveal = {
          transition: true,
          animated: document
            .getAnimations()
            .map(
              (animation) =>
                (animation.effect as KeyframeEffect | null)?.pseudoElement ?? ""
            )
            .filter((name) => name.startsWith("::view-transition")),
        };
      });
    });
  });
}

/** トップからヘッダーの「作品」で一覧へ移り、遷移先の `pagereveal` の記録を返す。 */
async function navigateFromHeader(page: Page): Promise<PageReveal> {
  await recordPageReveal(page);
  await page.goto("/");
  await page
    .locator(".site-header .site-nav-link", { hasText: "作品" })
    .click();
  await page.waitForURL("**/explore");
  await expect
    .poll(() => page.evaluate(() => window.__pageReveal))
    .not.toBeUndefined();
  const reveal = await page.evaluate(() => window.__pageReveal);
  if (reveal === undefined) throw new Error("pagereveal が記録されていません");
  return reveal;
}

test.describe("ページ遷移", () => {
  test("同じオリジンのリンクで移ると、本文はクロスフェードし、帯の位置と大きさは動かない", async ({
    page,
  }) => {
    const reveal = await navigateFromHeader(page);
    expect(reveal.transition).toBe(true);
    expect(reveal.animated).toContain("::view-transition-old(root)");
    expect(reveal.animated).toContain("::view-transition-new(root)");
    expect(reveal.animated).not.toContain("::view-transition-group(bar)");
    expect(reveal.animated).not.toContain(
      "::view-transition-group(site-footer)"
    );
  });

  test("ヘッダー・ロゴ・フッターは名前を持ち、本文と一緒には入れ替わらない", async ({
    page,
  }) => {
    await page.goto("/explore");
    const names = await page.evaluate(() =>
      [".site-header", ".site-header .bar-logo", ".site-footer"].map(
        (selector) => {
          const element = document.querySelector(selector);
          return element === null
            ? null
            : getComputedStyle(element).viewTransitionName;
        }
      )
    );
    // 帯とロゴは作品ページ・エディタの帯と同じ組の名前 (ADR 0117 決定 4)。
    expect(names).toEqual(["bar", "bar-logo", "site-footer"]);
  });

  test.describe("動きを減らす設定", () => {
    test.use({ reducedMotion: "reduce" });

    test("遷移の動きを付けない", async ({ page }) => {
      expect(await navigateFromHeader(page)).toEqual({
        transition: false,
        animated: [],
      });
    });
  });
});
