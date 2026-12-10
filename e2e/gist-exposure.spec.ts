/**
 * 閲覧者に Gist の場所を渡さない (#445)。
 *
 * Gist は作者が持つ記録の置き場で、閲覧者への入口ではない。p5stage が見せる範囲を
 * 作者が選べても、Gist に辿れれば全部の版が見えてしまう。ここでは**作者以外が受け取る
 * 応答のどこにも、Gist の ID と `gist.github.com` が出ない**ことを、閲覧の経路を
 * 横断して見る。今後の機能が新しい経路で漏らしたときに、ここが赤くなる。
 *
 * 見るのは HTML と JSON の本文そのもの (画面に見えない属性・`<meta>`・埋め込みの値も
 * 含む)。種の Gist の ID は `e2e1` + 0 の並び + 末尾 1 桁 (`e2e/seed.sql` の対応表) で、
 * どれも `e2e10000000000000000000000000` で始まる。
 */

import { expect, test, type APIRequestContext } from "@playwright/test";

import { login, openEditor, openSketchDrawer, saveNewSketch } from "./helpers";
import { WEB_ORIGIN } from "./origins";

/** 種の Gist の ID に共通する頭 (`e2e/seed.sql`)。どの種の ID もこれで始まる。 */
const SEED_GIST_PREFIX = "e2e10000000000000000000000000";

const AUTHOR = "e2e-author";
const PUBLIC_ID = "E2EPublicSketch0";
const UNLISTED_ID = "E2EUnlistedSkt01";
const SEED_REVISION = "e2e1111111111111111111111111111111111111";
const SEED_REVISION_PREV = "e2e0000000000000000000000000000000000000";

/** 作者以外が開く経路。種の作品は 424242 (e2e-author) の持ち物。 */
const PATHS = [
  "/",
  "/explore",
  `/@${AUTHOR}`,
  `/@${AUTHOR}/${PUBLIC_ID}`,
  `/@${AUTHOR}/${PUBLIC_ID}?rev=${SEED_REVISION_PREV}`,
  `/@${AUTHOR}/${UNLISTED_ID}`,
  `/search?q=${encodeURIComponent("スケッチ")}`,
  `/api/sketches/${PUBLIC_ID}`,
  `/api/sketches/${UNLISTED_ID}`,
  `/api/sketches/${PUBLIC_ID}/revisions/${SEED_REVISION}`,
  `/api/sketches/${PUBLIC_ID}/revisions/${SEED_REVISION_PREV}`,
];

/** その経路の本文を読む。開けない経路は、それ自体が壊れているので落とす。 */
async function body(request: APIRequestContext, path: string): Promise<string> {
  const response = await request.get(`${WEB_ORIGIN}${path}`);
  expect(response.ok(), `${path} を開けません (${response.status()})`).toBe(
    true
  );
  return response.text();
}

function expectNoGistLocation(path: string, text: string): void {
  expect(text, `${path} に Gist の ID が出ています`).not.toContain(
    SEED_GIST_PREFIX
  );
  expect(text, `${path} に Gist の URL が出ています`).not.toContain(
    "gist.github.com"
  );
}

test.describe("閲覧者に Gist の場所を渡さない", () => {
  test("未ログインの閲覧者が受け取る応答に、Gist の ID も URL も出ない", async ({
    request,
  }) => {
    for (const path of PATHS) {
      expectNoGistLocation(path, await body(request, path));
    }
  });

  test("作者ではない利用者が受け取る応答にも出ない", async ({ page }) => {
    // ログインした人 (e2e-user) は種の作品の作者ではない。cookie を持ったまま引く。
    await openEditor(page);
    await login(page);

    for (const path of PATHS) {
      expectNoGistLocation(path, await body(page.request, path));
    }

    // 画面の上でも、作品ページの Gist へのリンクは隠れたまま (行き先も持たない)。
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await expect(
      page.locator(".sketch-actions[data-ready='true']")
    ).toBeAttached();
    await expect(page.locator("#sketch-gist")).toBeHidden();
    await expect(page.locator("#sketch-gist")).not.toHaveAttribute("href", /./);
  });

  test("作者本人には、作品ページに自分の Gist へのリンクが出る", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "自分の Gist", "public");

    await page.goto(`/s/${id}`);
    // ドロワーの「作者にだけ見えます」の節にある (#466)。
    const drawer = await openSketchDrawer(page);
    const link = drawer.locator("#sketch-gist");
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute(
      "href",
      /^https:\/\/gist\.github\.com\/e2e-user\/[0-9a-z]+$/
    );

    // 共有キャッシュに載る HTML 自体には、作者が開いても Gist の場所が無い
    // (リンクは JS が no-store の API から引いて埋めたもの)。
    const html = await (await page.request.get(`${WEB_ORIGIN}/s/${id}`)).text();
    expect(html).not.toContain("gist.github.com");
  });
});
