/**
 * スタジオとコレクションの説明の Markdown (#274 / ADR 0056)。
 *
 * 確かめる約束:
 *
 * - 説明の記法 (リスト・リンク・コード・画像) が要素として描かれる。JS が無くても読める
 *   (サーバで描く) ので、ここでは描かれた DOM を見る
 * - 生の HTML は文字のまま出て、要素にならない
 * - YouTube の URL だけの行は、`youtube-nocookie.com` の再生器に組み直して埋め込む
 * - `js` と書いたコード例に色が付き、ボタンでコピーできる (#1406)
 * - リンクに rel が付き、`javascript:` はリンクにならない
 */

import { expect, test } from "@playwright/test";

import {
  addCollection,
  collection,
  createStudioAsHost,
} from "./studio-helpers";

const STUDIO_DESCRIPTION = [
  "## 進め方",
  "",
  "- 毎週 1 つ作る",
  "- [p5.js のリファレンス](https://p5js.org/reference/) を見てよい",
  "",
  "<script>window.__injected = true</script>",
  "[押さないで](javascript:alert(1))",
].join("\n");

const COLLECTION_DESCRIPTION = [
  "`circle()` を使う。",
  "",
  "```js",
  "circle(200, 200, 100);",
  "```",
  "",
  "![見本](https://i.gyazo.com/e2e-sample.png)",
  "",
  "https://youtu.be/dQw4w9WgXcQ",
].join("\n");

test("説明を Markdown で書くと、記法が要素として描かれる", async ({ page }) => {
  // 貼った画像と埋め込みの再生器は外のホストから読む。E2E では外へ出さない
  // (確かめるのは描いた属性で、読み込めるかではない)。
  await page.route(
    /^https:\/\/(i\.gyazo\.com|www\.youtube-nocookie\.com)\//,
    (route) => route.abort()
  );
  await createStudioAsHost(page, {
    title: `E2E Markdown ${Date.now()}`,
    description: STUDIO_DESCRIPTION,
  });

  const description = page.locator("#studio-description");
  // 見出しはページの見出しの下に入る (`#` が h3 なので、`##` は h4)。
  await expect(description.locator("h4")).toHaveText("進め方");
  await expect(description.locator("li")).toHaveCount(2);
  const link = description.getByRole("link", { name: "p5.js のリファレンス" });
  await expect(link).toHaveAttribute("href", "https://p5js.org/reference/");
  await expect(link).toHaveAttribute("rel", "nofollow ugc noopener noreferrer");

  // 生の HTML は文字のまま。実行されない。
  await expect(description).toContainText(
    "<script>window.__injected = true</script>"
  );
  await expect(description.locator("script")).toHaveCount(0);
  expect(
    await page.evaluate(
      () => (window as unknown as { __injected?: boolean }).__injected
    )
  ).toBeUndefined();
  // javascript: はリンクにならない。
  await expect(
    description.getByRole("link", { name: "押さないで" })
  ).toHaveCount(0);

  await addCollection(page, {
    title: "第 1 回",
    description: COLLECTION_DESCRIPTION,
  });
  const body = collection(page, "第 1 回").locator(".collection-description");
  await expect(body.locator("code").first()).toHaveText("circle()");
  await expect(body.locator("pre code")).toHaveText("circle(200, 200, 100);");
  await expect(body.locator('pre [data-token="number"]')).toHaveText([
    "200",
    "200",
    "100",
  ]);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const copy = body.getByRole("button", { name: "コードをコピー" });
  await copy.click();
  await expect(
    body.getByRole("button", { name: "コピーしました" })
  ).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "circle(200, 200, 100);\n"
  );
  const image = body.getByRole("img", { name: "見本" });
  await expect(image).toHaveAttribute(
    "src",
    "https://i.gyazo.com/e2e-sample.png"
  );
  await expect(image).toHaveAttribute("referrerpolicy", "no-referrer");
  const player = body.locator(".md-embed iframe");
  await expect(player).toHaveAttribute(
    "src",
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"
  );
  await expect(player).toHaveAttribute("sandbox", /allow-scripts/);

  // 入力欄には Markdown で書けることを示す。
  await expect(page.locator("[data-markdown-hint]").first()).toContainText(
    "Markdown で書けます"
  );
});
