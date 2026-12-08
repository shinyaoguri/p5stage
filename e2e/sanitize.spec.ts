/**
 * エディタの説明文 (ホバー) の描画とサニタイズ (Issue #111 / ADR 0024)。
 *
 * ここは **Monaco の DOMPurify を npm 版へ差し替えた**ことの受け皿。差し替えで
 * 壊れるとしたらサニタイザを通る描画経路なので、実ブラウザで 2 つを見る。
 *
 * - p5 の説明文がホバーに出ること (marked → DOMPurify の経路が生きている)
 * - 他人のスケッチ由来の JSDoc に HTML を仕込んでも、描画されず走りもしないこと
 *
 * 2 つ目は**この差し替えが守ろうとしている脅威モデルそのもの**。p5stage は
 * 他者の書いたコードをエディタで開くので、説明文の材料は攻撃者の入力になりうる。
 * 実際には marked 側の `renderer.html` が先に落とすが、その後段に DOMPurify が
 * 控える形は変えていないことを、外から見える振る舞いで固定しておく。
 *
 * 逆に、作者が書いた http(s) のリンクは**押せるままにする** (Issue #239・ADR 0024)。
 * 押しても別のタブで `noopener` で開き、エディタのタブは残る — その前提が崩れたら
 * 判断を見直す合図なので、これも振る舞いで固定する。
 *
 * 差し替えの前提 (同梱版を読む経路が 1 つだけ・版が逆転していない) は
 * apps/web/test/monaco-dompurify.test.ts が見る。
 */

import { expect, test } from "@playwright/test";

import {
  editorHover as hover,
  hoverIdentifier,
  openEditor,
  typeIntoEditor,
} from "./helpers";

test.describe("エディタの説明文", () => {
  test("p5 の説明文がホバーに出る", async ({ page }) => {
    await openEditor(page);
    await typeIntoEditor(page, "createCanvas");
    await hoverIdentifier(page, "createCanvas");

    // 署名と、p5 同梱の型定義の JSDoc から来る説明文。marked が組み立てて
    // DOMPurify を通った HTML がここに出ている。
    await expect(hover(page)).toContainText("createCanvas");
    await expect(hover(page)).toContainText("canvas");
  });

  test("JSDoc に仕込んだ HTML は描画されず走りもしない", async ({ page }) => {
    await openEditor(page);
    // 1 行で書ける形に留める (改行を挟むと自動インデントでずれる)。
    await typeIntoEditor(
      page,
      '/** danger <img src=x onerror="window.__xss = true"> ' +
        "[link](javascript:window.__xss = true) */ function probe() {} probe"
    );
    await hoverIdentifier(page, "probe");

    // 説明文自体は出る (JSDoc が読まれている証拠)。
    await expect(hover(page)).toContainText("danger");
    // 仕込んだタグは要素として残らない。
    await expect(hover(page).locator("img")).toHaveCount(0);
    // `javascript:` のリンクも辿れる形では残らない。
    for (const href of await hover(page)
      .locator("a")
      .evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("href") ?? "")
      )) {
      expect(href.toLowerCase()).not.toContain("javascript:");
    }
    // ハンドラが走っていない。
    expect(
      await page.evaluate(
        () => (window as unknown as { __xss?: boolean }).__xss ?? false
      )
    ).toBe(false);
  });

  test("作者が書いた http(s) のリンクは押せるまま、別のタブで noopener で開く", async ({
    page,
    context,
  }) => {
    const target = "https://example.test/author-docs";
    // 外へは繋がない。押した先は、開いたタブの URL で確かめる。
    await context.route(`${target}**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "stub" })
    );

    await openEditor(page);
    await typeIntoEditor(
      page,
      `/** author [docs](${target}) */ function probe() {} probe`
    );
    await hoverIdentifier(page, "probe");

    // 文字に落とさず、書かれた行き先のままのリンクとして出る。
    const link = hover(page).getByRole("link", { name: "docs" });
    await expect(link).toHaveAttribute("href", target);

    const editorUrl = page.url();
    const opened = context.waitForEvent("page");
    await link.click();
    const tab = await opened;
    await tab.waitForURL(target);
    // 開いた先からエディタへは手が届かない (`noopener`)。
    expect(await tab.evaluate(() => window.opener)).toBeNull();
    // エディタのタブはその場に残る。
    expect(page.url()).toBe(editorUrl);
    await expect(page.locator("#editor .view-lines")).toContainText("probe");
  });
});
