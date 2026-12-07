/**
 * 「いいねした作品」の一覧 (#201 / ADR 0033 の決定 6)。
 *
 * ここで確かめるのは 3 つ。**本人にしか見えない**こと (未ログインには出さず、
 * 他人の一覧を指す URL が無く、応答が共有キャッシュに載らない)、並ぶのが
 * **公開中の作品だけ**であること、そしていいねした順に並んでページを送れること。
 *
 * E2E は同じ利用者 (`e2e-user`) で並列に走る。ほかのテストが付けたいいねで一覧の
 * 件数と先頭は実行ごとに変わるので、**自分が触る作品をテストごとに分け**、決まった
 * 中身が要るところは種のいいね (e2e/seed.sql) をカーソルで切り出して見る。
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  acceptTermsWithoutScript,
  completeLogin,
  login,
  openEditor,
} from "./helpers";

const LIKES_PATH = "/likes";

/** 種として置いてある他人の作品 (e2e/seed.sql)。作者はログインする利用者とは別人。 */
const FOREIGN = {
  id: "E2EForeignSkt001",
  title: "E2E 他人のスケッチ",
  path: "/@e2e-author/E2EForeignSkt001",
};
const FOREIGN_PUBLIC = {
  id: "E2EForeignAst001",
  title: "E2E 他人のアセット作品",
};
const FOREIGN_UNLISTED = {
  id: "E2EForeignUnl001",
  title: "E2E 他人の限定公開スケッチ",
};

/** 種が付けてあるいいね (e2e/seed.sql の末尾)。 */
const FROZEN = { id: "E2EFrozenSketch0", title: "E2E 凍結スケッチ" };
/** 別の利用者 (群れの作者) がいいねした作品。 */
const LIKED_BY_OTHERS_TITLE = "E2E 埋め直しスケッチ";

/**
 * 種のいいね 30 件の、すぐ手前を指すカーソル。
 *
 * 種は群れの n 番に時刻 `1000000 + n` でいいねを付けてある。ここから先 (古い側) は
 * 種の 30 件だけで、並行するテストが今の時刻で付けるいいねは入らない。
 */
const SEED_CURSOR = "1000031.E2ECrowd00000000";
const SEED_PAGE_PATH = `${LIKES_PATH}?before=${SEED_CURSOR}`;
const SEED_LIKES = 30;
const PAGE_SIZE = 24;

function cards(page: Page): Locator {
  return page.locator("[data-infinite-items] > li");
}

function moreLink(page: Page): Locator {
  return page.getByRole("link", { name: "もっと見る" });
}

function card(page: Page, title: string): Locator {
  return page.locator("main").getByRole("link", { name: title });
}

/** いいねの状態を API で変える (ページの中から叩いて、出どころの検査を通す)。 */
function setLike(page: Page, sketchId: string, on: boolean): Promise<number> {
  return page.evaluate(
    async ({ target, method }) => {
      const response = await fetch(`/api/sketches/${target}/like`, { method });
      return response.status;
    },
    { target: sketchId, method: on ? "PUT" : "DELETE" }
  );
}

/** 作品ページのボタンを押し、API の応答まで待つ。 */
async function pressLike(page: Page, method: "PUT" | "DELETE"): Promise<void> {
  const button = page.locator("#sketch-like-button");
  await expect(button).toHaveAttribute(
    "aria-pressed",
    method === "PUT" ? "false" : "true"
  );
  const done = page.waitForResponse(
    (response) =>
      response.url().endsWith("/like") && response.request().method() === method
  );
  await button.click();
  expect((await done).ok()).toBe(true);
}

test.describe("いいねした作品の一覧", () => {
  test("続きのページが空なら、1 ページ目へ戻る道を出す (#226)", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);

    // 時刻 0・いちばん小さい ID より後ろに並ぶものは無いので、必ず空の続きになる。
    await page.goto(`${LIKES_PATH}?before=0.----------------`);

    const end = page.locator("#list-end");
    await expect(end).toContainText("この先に並ぶ作品はありません");
    await expect(page.locator("#likes-empty")).toHaveCount(0);
    await expect(
      end.getByRole("link", { name: "最初のページへ戻る" })
    ).toHaveAttribute("href", LIKES_PATH);
  });

  test("作品ページでいいねすると並び、外すと消える", async ({ page }) => {
    await openEditor(page);
    await login(page);
    // 再試行で前の状態が残っていても始められるよう、外した状態に揃える。
    expect(await setLike(page, FOREIGN.id, false)).toBe(200);

    await page.goto(LIKES_PATH);
    await expect(page.locator("h1")).toHaveText("いいねした作品");
    await expect(card(page, FOREIGN.title)).toHaveCount(0);

    await page.goto(FOREIGN.path);
    await pressLike(page, "PUT");

    const response = await page.goto(LIKES_PATH);
    expect(response?.status()).toBe(200);
    // 人ごとに中身が違うので、共有キャッシュにもブラウザにも残さない。
    expect(response?.headers()["cache-control"]).toBe("private, no-store");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/
    );

    // カードから作品ページへ戻れる (ほかの一覧と同じカード)。
    await card(page, FOREIGN.title).click();
    await expect(page).toHaveURL(FOREIGN.path);

    await pressLike(page, "DELETE");
    await page.goto(LIKES_PATH);
    await expect(page.locator("h1")).toHaveText("いいねした作品");
    await expect(card(page, FOREIGN.title)).toHaveCount(0);
  });

  test("並ぶのは自分がいいねした公開中の作品だけ (凍結した作品は印付きで並ぶ)", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    // 限定公開の作品にも、URL を知っていればいいねは付けられる。
    expect(await setLike(page, FOREIGN_PUBLIC.id, true)).toBe(200);
    expect(await setLike(page, FOREIGN_UNLISTED.id, true)).toBe(200);
    // 種のいいねが実際に付いていることを先に見る (付いていなければ、下の
    // 「出ない」は何も示さない)。
    const frozen = await page.request.get(`/api/sketches/${FROZEN.id}/like`);
    expect(await frozen.json()).toMatchObject({ liked: true });

    await page.goto(LIKES_PATH);

    // 一覧が空だから無い、と区別する。公開の作品が出た上で他が無いことを見る。
    await expect(card(page, FOREIGN_PUBLIC.title)).toBeVisible();
    const main = page.locator("main");
    // 限定公開: URL の推測困難性が唯一の防御なので、本人の一覧にも出さない。
    await expect(main.getByText(FOREIGN_UNLISTED.title)).toHaveCount(0);
    // いいねした後に凍結した作品は、印を付けて並べる (#224)。ほかの一覧と違い、本人が
    // 一覧から辿っていいねを外せるようにする (#213)。
    const frozenCard = card(page, FROZEN.title);
    await expect(frozenCard).toBeVisible();
    await expect(frozenCard).toHaveAttribute(
      "href",
      new RegExp(`/${FROZEN.id}$`)
    );
    await expect(frozenCard.locator(".card-frozen")).toHaveText(
      "Gist 削除済み"
    );
    // 印は凍結した作品にだけ付く。
    await expect(
      card(page, FOREIGN_PUBLIC.title).locator(".card-frozen")
    ).toHaveCount(0);
    // 別の利用者のいいね。
    await expect(main.getByText(LIKED_BY_OTHERS_TITLE)).toHaveCount(0);

    expect(await setLike(page, FOREIGN_PUBLIC.id, false)).toBe(200);
    expect(await setLike(page, FOREIGN_UNLISTED.id, false)).toBe(200);
  });

  test("未ログインには並べず、ログインすると戻ってくる", async ({ page }) => {
    const response = await page.goto(LIKES_PATH);

    expect(response?.status()).toBe(401);
    // 未ログインの姿も共有キャッシュに載せない (載ると本人にも配られる)。
    expect(response?.headers()["cache-control"]).toBe("private, no-store");
    await expect(page.locator("#likes-login-required")).toBeVisible();
    await expect(cards(page)).toHaveCount(0);

    // 入口はヘッダーのログイン。済ませるとこのページへ戻る (next — #210)。
    await expect(
      page.locator("#site-account[data-ready='true']")
    ).toBeAttached();
    await page
      .locator("header.site-header")
      .getByRole("button", { name: "ログイン" })
      .click();
    const proceed = page.locator("#login-consent .account-consent-proceed");
    await expect(proceed).toHaveAttribute(
      "href",
      "/api/auth/login?next=%2Flikes"
    );
    // 利用規約に未同意なら同意の画面を挟んでから戻る (#290)。
    await completeLogin(page, () => proceed.click());

    await expect(page).toHaveURL(LIKES_PATH);
    await expect(page.locator("#likes-login-required")).toHaveCount(0);
    // 種のいいねがあるので、ログインした利用者の一覧は空にならない。
    await expect(cards(page).first()).toBeVisible();
  });

  test("未ログインではカーソルを付けても引けない", async ({ request }) => {
    const response = await request.get(SEED_PAGE_PATH);

    expect(response.status()).toBe(401);
    expect(response.headers()["cache-control"]).toBe("private, no-store");
    expect(await response.text()).not.toContain("E2E 群れ");
  });

  test("他人の一覧を指す URL は無い", async ({ page }) => {
    await openEditor(page);
    await login(page);

    // 引く鍵はセッションの本人だけ。人の名前を持つ URL を作っていない。
    for (const path of ["/@e2e-user/likes", "/@e2e-crowd/likes"]) {
      const response = await page.request.get(path);
      expect(response.status()).toBe(404);
    }
    // クエリで人を指しても、出るのは自分の一覧のまま (別の利用者のいいねは出ない)。
    await page.goto(`${LIKES_PATH}?user=434343&login=e2e-crowd`);
    await expect(cards(page).first()).toBeVisible();
    await expect(
      page.locator("main").getByText(LIKED_BY_OTHERS_TITLE)
    ).toHaveCount(0);
  });

  test("ヘッダーのアカウントメニューから辿り着ける", async ({ page }) => {
    await openEditor(page);
    await login(page);
    // ヘッダーを持つページならどこからでも同じ。種の作者のページから辿る。
    await page.goto("/@e2e-author");
    await expect(
      page.locator("#site-account[data-ready='true']")
    ).toBeAttached();

    const header = page.locator("header.site-header");
    await header.getByRole("button", { name: /アカウントのメニュー/ }).click();
    const link = header.getByRole("link", { name: "いいねした作品" });
    await expect(link).toHaveAttribute("href", LIKES_PATH);
    // 同じタブで開く (外へ出る道ではない)。
    await expect(link).not.toHaveAttribute("target", "_blank");
    await link.click();

    await expect(page).toHaveURL(LIKES_PATH);
    await expect(page.locator("h1")).toHaveText("いいねした作品");
  });

  test("形の違うカーソルは 404 で、共有キャッシュに載せない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);

    const response = await page.request.get(`${LIKES_PATH}?before=abc`);
    expect(response.status()).toBe(404);
    expect(response.headers()["cache-control"]).toBe("no-store");
  });
});

test.describe("いいねした作品のページ送り (JS が無いとき)", () => {
  test.use({ javaScriptEnabled: false });

  test("いいねした順に並び、「もっと見る」で続きのページへ進む", async ({
    page,
  }) => {
    // 画面からのログイン (同意のダイアログ) には JS が要るので、認可の口を直に踏む。
    // 偽 GitHub がそのまま認可を返し、戻り先 (next) のこのページに着く。
    // 利用規約に未同意なら同意の画面を挟む (#290)。そこのボタンも JS で動くので、
    // 同意の API を直に叩いて越える。
    await page.goto(
      `/api/auth/login?next=${encodeURIComponent(SEED_PAGE_PATH)}`
    );
    await acceptTermsWithoutScript(page);
    await expect(page).toHaveURL(SEED_PAGE_PATH);

    await expect(cards(page)).toHaveCount(PAGE_SIZE);
    // 群れは番号の小さい方が**更新は新しい**が、種は番号の大きい方を最近いいねした。
    // 並びがいいねした順であること (作品の更新順ではないこと) がここに出る。
    await expect(cards(page).first()).toContainText("E2E 群れ 30");
    await expect(cards(page).last()).toContainText("E2E 群れ 07");

    await moreLink(page).click();

    // 続きの鍵はいいねした時刻 (種では 1000000 + 番号)。
    await expect(page).toHaveURL(/\/likes\?before=1000007\.E2ECrowd00000007$/);
    await expect(cards(page)).toHaveCount(SEED_LIKES - PAGE_SIZE);
    // ページの境目で抜けも重なりも無い。
    await expect(cards(page).first()).toContainText("E2E 群れ 06");
    await expect(cards(page).last()).toContainText("E2E 群れ 01");
    await expect(moreLink(page)).toHaveCount(0);
  });
});

test.describe("いいねした作品のページ送り (JS があるとき)", () => {
  test("スクロールするだけで続きが足される", async ({ page }) => {
    await openEditor(page);
    await login(page);
    await page.goto(SEED_PAGE_PATH);

    // 続きはセッションの付いた fetch で引く (cookie が付かなければ 401 で止まる)。
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

    await expect(cards(page)).toHaveCount(SEED_LIKES);
    await expect(cards(page).first()).toContainText("E2E 群れ 30");
    await expect(cards(page).last()).toContainText("E2E 群れ 01");
    // 最後まで読んだらリンクの欄ごと外す。URL は動かない。
    await expect(moreLink(page)).toHaveCount(0);
    await expect(page).toHaveURL(SEED_PAGE_PATH);
  });
});
