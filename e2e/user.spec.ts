/**
 * ユーザーページ (Phase 5)。作者の公開作品を並べる。
 *
 * ここで確かめるのは**作品から作者へ辿れること** (これまで作品ページの作者リンクは
 * ページの無い URL を指していた) と、一覧の選定・正規 URL への 302。
 *
 * 見るのは種の作者 (`e2e-author`) の方。ログインする利用者 (`e2e-user` —
 * e2e/fake-github/viewer.ts) は別人で、並行する spec が保存やフォークで作品を
 * 増やすので、そちらのページは件数が実行ごとに変わる。
 */

import { expect, test } from "@playwright/test";

/** 種として置いてある作者と作品 (e2e/seed.sql)。 */
const AUTHOR = "e2e-author";
const PUBLIC_TITLE = "E2E 公開スケッチ";
const PUBLIC_ID = "E2EPublicSketch0";

/** 形は正しいが p5stage を使っていない login。 */
const ABSENT_LOGIN = "e2e-nobody";

test.describe("ユーザーページ", () => {
  test("未ログインで作者の公開作品が並び、カードから作品ページへ行ける", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}`);

    await expect(page.locator("h1")).toHaveText(AUTHOR);

    // 作品年表にも同じ名前のリンクがあるので、一覧のカードに絞る。
    const card = page
      .locator(".grid")
      .getByRole("link", { name: PUBLIC_TITLE });
    await expect(card).toBeVisible();

    await card.click();

    await expect(page).toHaveURL(`/@${AUTHOR}/${PUBLIC_ID}`);
    await expect(page.locator("h1")).toHaveText(PUBLIC_TITLE);
  });

  test("カードに作者名を繰り返さない", async ({ page }) => {
    await page.goto(`/@${AUTHOR}`);

    // 誰の作品かは見出しが言っている。全行に同じ名前を並べない。
    await expect(page.locator("h1")).toHaveText(AUTHOR);
    await expect(page.locator(".card-author")).toHaveCount(0);
  });

  test("作品ページの作者リンクから辿り着ける", async ({ page }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);

    await page.locator(".sketch-author").click();

    await expect(page).toHaveURL(`/@${AUTHOR}`);
    await expect(page.locator("h1")).toHaveText(AUTHOR);
  });

  test("限定公開・未保存・削除済みの作品は並ばない", async ({ page }) => {
    await page.goto(`/@${AUTHOR}`);

    // 一覧が空だから無い、と区別する。公開の種が出た上で他が無いことを見る。
    await expect(page.getByText(PUBLIC_TITLE)).toBeVisible();

    await expect(page.getByText("E2E 限定公開スケッチ")).toHaveCount(0);
    await expect(page.getByText("E2E 未保存スケッチ")).toHaveCount(0);
    await expect(page.getByText("E2E 凍結スケッチ")).toHaveCount(0);
  });

  test("サイドバーに公開作品の数・参加日・よく使うタグが出る", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}`);

    const profile = page.getByRole("complementary", { name: "プロフィール" });
    await expect(profile.locator(".fact-count strong")).toHaveText(/^\d+$/);
    await expect(profile.locator(".fact-joined")).toContainText("から参加");

    const tag = profile.getByRole("link", { name: /#e2e-tag/ });
    await expect(tag).toHaveAttribute("href", "/tags/e2e-tag");
  });

  test("限定公開の作品はタグの数にも作品の数にも入らない", async ({ page }) => {
    // 種では `e2e-tag` が公開 1 件・限定公開 1 件に付いている。2 と数えては、
    // 一覧から外した作品の存在を数で漏らすことになる。
    await page.goto(`/@${AUTHOR}`);

    const tag = page.getByRole("link", { name: /#e2e-tag/ });
    await expect(tag.locator(".tag-count")).toHaveText("1");

    // 公開作品の数は一覧のカードの数と一致する (種の作者は 1 ページに収まる)。
    const cards = page.locator(".grid > li");
    const count = await page.locator(".fact-count strong").textContent();
    await expect(cards).toHaveCount(Number(count));
  });

  test("作品年表が 12 か月で描かれ、見出しの数と列の作品の数が一致する", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}`);

    const months = page.locator(".activity .month");
    await expect(months).toHaveCount(12);

    // サムネイルで出した作品と「+n」を足すと、各列の件数 (新作と手を入れた作品) の合計になる。
    const shown = await page.locator(".activity a.work").count();
    const overflow = await page
      .locator(".activity .overflow")
      .evaluateAll((cells) =>
        cells.reduce(
          (sum, cell) => sum + Number(cell.textContent?.slice(1) || 0),
          0
        )
      );
    const counts = await months.evaluateAll((cells) =>
      cells.map((cell) => ({
        created: Number(cell.getAttribute("data-created")),
        revised: Number(cell.getAttribute("data-revised")),
      }))
    );
    const created = counts.reduce((sum, c) => sum + c.created, 0);
    const revised = counts.reduce((sum, c) => sum + c.revised, 0);
    expect(shown + overflow).toBe(created + revised);
    // 新作は 1 作品 1 回なので、列の合計が見出しの新作の数になる。
    // 種の公開作品は直近に保存してあるので、少なくとも 1 作品は今月に出る。
    expect(created).toBeGreaterThan(0);
    await expect(page.locator(".activity-total .created-total")).toHaveText(
      String(created)
    );
    await expect(months.last().locator("a.work").first()).toBeVisible();

    // 年表の作品はどれも一覧に出る公開作品 (限定公開を年表から漏らさない)。
    const listed = await page
      .locator(".grid > li a[href]")
      .evaluateAll((links) => links.map((a) => a.getAttribute("href")));
    const linked = await page
      .locator(".activity a.work")
      .evaluateAll((links) => links.map((a) => a.getAttribute("href")));
    for (const href of linked) expect(listed).toContain(href);
  });

  test("大文字小文字の違う URL は正規 URL へ 302", async ({ page }) => {
    // GitHub の login は大小を区別しない。同じ人に複数の URL を持たせない。
    const response = await page.goto("/@E2E-Author");

    await expect(page).toHaveURL(`/@${AUTHOR}`);
    // 302 を挟んだ上で、行き着いた先が本人のページであること。
    expect(response?.request().redirectedFrom()).not.toBeNull();
    await expect(page.locator("h1")).toHaveText(AUTHOR);
  });

  test("前のユーザー名の URL は今の名前へ 302 (#1497)", async ({ page }) => {
    const response = await page.goto("/@e2e-former-author");

    await expect(page).toHaveURL(`/@${AUTHOR}`);
    expect(response?.request().redirectedFrom()).not.toBeNull();
    await expect(page.locator("h1")).toHaveText(AUTHOR);
  });

  test("p5stage を使っていない login は 404", async ({ page }) => {
    const response = await page.goto(`/@${ABSENT_LOGIN}`);

    expect(response?.status()).toBe(404);
    // 後でその人がログインすれば居るようになるので、共有キャッシュには載せない。
    expect(response?.headers()["cache-control"]).toBe("no-store");
  });

  test("login の形をしていない値も 404 (D1 まで持って行かない)", async ({
    page,
  }) => {
    const response = await page.goto("/@" + "a".repeat(40));

    expect(response?.status()).toBe(404);
  });
});
