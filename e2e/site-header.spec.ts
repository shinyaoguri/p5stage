/**
 * サイト共通のヘッダー (UI 刷新 U-1 / #163)。
 *
 * ここで確かめるのは 4 つ。一覧の**どこからでも同じ道具に届く**こと
 * (戻る・見に行く・探す・作る)、狭い幅ではナビを帯の下の 2 段目に下ろしても Tab の順が変わらない
 * こと (ADR 0155)、エディタと作品ページには載らないこと、そしてログイン欄が**キャッシュに
 * 載る HTML の外で**閲覧者ごとに描かれること — 未ログインなら同意を挟む
 * ログインの入口、ログイン中なら自分のページとログアウト。
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

import { completeLogin } from "./helpers";

/** 種として置いてある作品と作者 (e2e/seed.sql)。 */
const PUBLIC_TITLE = "E2E 公開スケッチ";
const SKETCH_PATH = "/@e2e-author/E2EPublicSketch0";
/** ヘッダーを持つページのうち、「作品」の現在地にならないもの。 */
const USER_PATH = "/@e2e-author";

/** ログインする利用者 (e2e/fake-github/viewer.ts)。 */
const VIEWER = "e2e-user";

/** ヘッダーを持つページ。 */
const PAGES_WITH_HEADER = [
  "/",
  "/explore",
  "/stages",
  "/explore/studios",
  "/search?q=" + encodeURIComponent("公開スケッチ"),
  USER_PATH,
  "/tags/e2e-tag",
];

/** ナビの行き先 (ADR 0155)。 */
const NAV = [
  { name: "作品", path: "/explore" },
  { name: "ステージ", path: "/stages" },
  { name: "スタジオ", path: "/explore/studios" },
] as const;

/** 1 段の高さ (下線込み)。エディタ・作品ページの帯と同じ `--bar-height`。 */
const ROW_HEIGHT = 44;

function siteHeader(page: Page) {
  return page.locator("header.site-header");
}

/** ログイン欄が状態を引き終えるまで待つ。 */
async function accountReady(page: Page): Promise<void> {
  await expect(page.locator("#site-account[data-ready='true']")).toBeAttached();
}

test.describe("サイト共通のヘッダー", () => {
  test("検索の入口・入力欄・ダイアログで同じ線画を使い、狭い幅でも検索と作成の名前を保つ", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto("/search");
    const search = siteHeader(page).getByRole("link", { name: "作品を検索" });
    const create = siteHeader(page).getByRole("link", {
      name: "スケッチを作る",
    });
    await expect(create.locator('svg[aria-hidden="true"]')).toHaveCSS(
      "width",
      "12px"
    );
    const icons = page.locator(".site-search svg, .search-field-icon svg");
    await expect(icons).toHaveCount(3);
    const drawing = await search.locator("svg").innerHTML();
    for (const icon of await icons.all()) {
      expect(await icon.innerHTML()).toBe(drawing);
      await expect(icon).toHaveAttribute("aria-hidden", "true");
      await expect(icon).toHaveCSS("width", "16px");
      await expect(icon).toHaveCSS("fill", "none");
      await expect(icon).toHaveAttribute("stroke", "currentColor");
    }
    await search.click();
    await expect(
      page.locator(".site-search-dialog .search-field-icon svg")
    ).toBeVisible();
  });

  for (const path of PAGES_WITH_HEADER) {
    test(`${path} にロゴ・作品・ステージ・スタジオ・検索・作るが並ぶ`, async ({
      page,
    }) => {
      await page.goto(path);

      const header = siteHeader(page);
      await expect(
        header.getByRole("link", { name: "p5stage" })
      ).toHaveAttribute("href", "/");
      // 作品のフィード (#204) と公開のスタジオの一覧 (ADR 0116) への道。トップが紹介ページに
      // なったので、一覧へはここから行く。どのページでも同じ名前で並ぶ (ADR 0155)。
      const nav = header.getByRole("navigation", { name: "サイト" });
      await expect(nav.getByRole("link")).toHaveText(
        NAV.map(({ name }) => name)
      );
      for (const { name, path: href } of NAV) {
        await expect(
          nav.getByRole("link", { name, exact: true })
        ).toHaveAttribute("href", href);
      }
      // 「見つける」でまとめない (#900 の決定 1)。
      await expect(header.getByText("見つける")).toHaveCount(0);
      // 検索の入口はリンク (JS 無しでも検索ページへ行ける)。入力欄はヘッダーの並びに
      // 置かず、押したときにオーバーレイで開く (#389 / #396)。
      await expect(
        header.getByRole("link", { name: "作品を検索" })
      ).toHaveAttribute("href", "/search");
      await expect(header.getByRole("searchbox")).toHaveCount(0);
      await expect(
        header.getByRole("link", { name: "スケッチを作る" })
      ).toHaveAttribute("href", "/edit");
    });
  }

  test("作るはスケッチに直行し、ステージは一覧から新しく作る", async ({
    page,
  }) => {
    await page.goto("/");
    const header = siteHeader(page);
    await expect(
      header.getByRole("link", { name: "ステージを作る" })
    ).toHaveCount(0);
    await header.getByRole("link", { name: "スケッチを作る" }).press("Enter");
    await expect(page).toHaveURL("/edit");
    await page.goto("/");
    await header
      .getByRole("link", { name: "ステージ", exact: true })
      .press("Enter");
    await page.getByRole("link", { name: "ステージを作る" }).press("Enter");
    await expect(page).toHaveURL("/stages/new");
    await expect(
      header.getByRole("link", { name: "ステージ", exact: true })
    ).not.toHaveAttribute("aria-current");
  });

  for (const [index, { name, path }] of NAV.entries()) {
    test(`「${name}」で ${path} へ行け、そこでは現在地の印が付く`, async ({
      page,
    }) => {
      await page.goto(USER_PATH);

      const link = (name: string) =>
        siteHeader(page).getByRole("link", { name, exact: true });
      await expect(link(name)).not.toHaveAttribute("aria-current", "page");

      await link(name).click();

      await expect(page).toHaveURL(path);
      await expect(link(name)).toHaveAttribute("aria-current", "page");
      // 印は今いる一覧の 1 つだけ。
      for (const other of NAV.filter((_, at) => at !== index)) {
        await expect(link(other.name)).not.toHaveAttribute("aria-current");
      }
      // 印は文字色だけでなく、下端の主色の線でも示す (色だけに頼らない — #473)。
      const underline = await link(name).evaluate((element) => {
        const after = getComputedStyle(element, "::after");
        return { content: after.content, height: after.height };
      });
      expect(underline).toEqual({ content: '""', height: "2px" });
    });
  }

  /** 帯の要素の名前と箱。並びは HTML の順 (= Tab の順)。 */
  function headerTargets(page: Page) {
    const header = siteHeader(page);
    return {
      logo: header.getByRole("link", { name: "p5stage" }),
      nav: NAV.map(({ name }) =>
        header.getByRole("link", { name, exact: true })
      ),
      search: header.getByRole("link", { name: "作品を検索" }),
      create: header.getByRole("link", { name: "スケッチを作る" }),
      login: header.getByRole("button", { name: "ログイン" }),
    };
  }

  async function boxOf(target: Locator) {
    const box = await target.boundingBox();
    if (box === null) throw new Error(`${target} が画面に出ていません`);
    return box;
  }

  /** 縦の中心が揃い (同じ段)、左から順に重ならずに並ぶ。 */
  async function expectOneRow(targets: readonly Locator[]): Promise<number> {
    const boxes = [];
    for (const target of targets) boxes.push(await boxOf(target));
    const center = boxes[0]!.y + boxes[0]!.height / 2;
    for (const [index, box] of boxes.entries()) {
      expect(Math.abs(box.y + box.height / 2 - center)).toBeLessThan(4);
      if (index > 0) {
        const previous = boxes[index - 1]!;
        expect(box.x).toBeGreaterThanOrEqual(previous.x + previous.width);
      }
    }
    return center;
  }

  async function expectNoOverflow(page: Page): Promise<void> {
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
    );
    expect(overflow).toBeLessThanOrEqual(0);
  }

  // 広い幅 (48rem 以上) では 1 段 (#473)。高さはエディタの帯 (`--editor-top`) と同じ。
  for (const width of [768, 820, 1024]) {
    test(`${width}px では 1 段で、横にはみ出さない`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/explore");
      // いちばん幅を取るのは、ログインのボタンが描かれた後。
      await accountReady(page);
      await expectNoOverflow(page);

      const { logo, nav, search, create, login } = headerTargets(page);
      await expectOneRow([logo, ...nav, search, create, login]);
      expect((await siteHeader(page).boundingBox())?.height).toBe(ROW_HEIGHT);
    });
  }

  // 狭い幅 (48rem 未満) では、ナビを帯の下の 2 段目に下ろし、窓の幅を等分する (#900 の案 A —
  // ADR 0155)。帯を 1 段に収めた #473 の例外。1 段目は今までどおり 1 段に収め、検索を虫眼鏡に、
  // 作るを「＋作る」に縮める (36rem 未満)。
  for (const width of [360, 390, 600, 767]) {
    test(`${width}px ではナビが 2 段目に等分して並び、横にはみ出さない`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/explore");
      await accountReady(page);
      await expectNoOverflow(page);

      const { logo, nav, search, create, login } = headerTargets(page);
      const firstRow = await expectOneRow([logo, search, create, login]);
      const secondRow = await expectOneRow(nav);
      // 2 段目は 1 段目のちょうど 1 段下。
      expect(secondRow - firstRow).toBeCloseTo(ROW_HEIGHT, 0);
      // 2 段目は窓の端から端まで、項目を等分する。
      const boxes = await Promise.all(nav.map(boxOf));
      expect(boxes[0]!.x).toBe(0);
      expect(boxes.at(-1)!.x + boxes.at(-1)!.width).toBeCloseTo(width, 0);
      for (const box of boxes) {
        expect(box.width).toBeCloseTo(width / nav.length, 0);
      }
      expect((await siteHeader(page).boundingBox())?.height).toBe(
        ROW_HEIGHT * 2
      );
      // 現在地の下線は 2 段目でも帯の下端に引く。
      const current = await boxOf(nav[0]!);
      const header = await boxOf(siteHeader(page));
      expect(current.y + current.height).toBe(header.y + header.height - 1);
    });
  }

  // 狭い幅では見た目の段だけを入れ替え、Tab の順は広い幅と同じ (HTML の並び)。
  for (const width of [390, 1024]) {
    test(`${width}px でも Tab の順は ロゴ → ナビ → 検索 → 作る → ログイン`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/explore");
      await accountReady(page);

      const { logo, nav, search, create, login } = headerTargets(page);
      await logo.focus();
      for (const target of [...nav, search, create, login]) {
        await page.keyboard.press("Tab");
        await expect(target).toBeFocused();
        // 押した先は sticky の帯の中に見えている。
        await expect(target).toBeInViewport();
      }
    });
  }

  test("エディタには載らない (自分の操作系を持つ)", async ({ page }) => {
    await page.goto("/edit");
    await expect(page.locator("#editor")).toBeVisible();
    await expect(siteHeader(page)).toHaveCount(0);
  });

  test("作品ページにも載らない (エディタと同じ帯を持つ — #466)", async ({
    page,
  }) => {
    await page.goto(SKETCH_PATH);
    await expect(page.locator(".sketch-bar")).toBeVisible();
    await expect(siteHeader(page)).toHaveCount(0);
    // トップへ戻る道は帯の左端のロゴ。
    await expect(
      page.getByRole("link", { name: "p5stage (トップへ)" })
    ).toHaveAttribute("href", "/");
  });

  test("ヘッダーの虫眼鏡で、その場で検索を開いて引ける", async ({ page }) => {
    await page.goto(USER_PATH);

    const trigger = siteHeader(page).getByRole("link", { name: "作品を検索" });
    await trigger.click();

    // ページは移らず、オーバーレイの入力欄へフォーカスが移る (#396)。
    await expect(page).toHaveURL(USER_PATH);
    const dialog = page.getByRole("dialog", { name: "作品を検索" });
    await expect(dialog).toBeVisible();
    const box = dialog.getByRole("combobox", { name: "作品を検索" });
    await expect(box).toBeFocused();

    await box.fill("公開スケッチ");
    // 先頭の候補は「今打った語で検索」。候補を選ばずに Enter で結果ページへ行く。
    await expect(dialog.getByRole("option").first()).toContainText(
      "「公開スケッチ」で作品を検索"
    );
    await box.press("Enter");

    await expect(page).toHaveURL(
      `/search?q=${encodeURIComponent("公開スケッチ")}`
    );
    // 打った語は検索ページの入力欄に残る。
    await expect(page.getByRole("searchbox")).toHaveValue("公開スケッチ");
    await expect(page.getByRole("link", { name: PUBLIC_TITLE })).toBeVisible();
  });

  test("/ で開き、Esc で閉じると開くボタンへフォーカスが戻る", async ({
    page,
  }) => {
    await page.goto("/");

    await page.keyboard.press("/");
    const dialog = page.getByRole("dialog", { name: "作品を検索" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("combobox")).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(
      siteHeader(page).getByRole("link", { name: "作品を検索" })
    ).toBeFocused();
  });

  test("Ctrl+K / ⌘+K でも開き、背景を押すと閉じる", async ({ page }) => {
    await page.goto("/explore");
    const dialog = page.getByRole("dialog", { name: "作品を検索" });

    for (const shortcut of ["Control+k", "Meta+k"]) {
      await page.locator("h1").click();
      await page.keyboard.press(shortcut);
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("combobox")).toBeFocused();

      // 外側 (背景) を押すと閉じる。dialog の外の座標を押す。
      await page.mouse.click(5, 5);
      await expect(dialog).toBeHidden();
    }
  });

  test("入力欄で / を打っても開かない", async ({ page }) => {
    await page.goto("/search");

    // 検索ページの本文の入力欄 (打ち直し・言い換え用に残してある)。
    const box = page.getByRole("searchbox");
    await box.click();
    await page.keyboard.type("a/b");

    await expect(box).toHaveValue("a/b");
    await expect(page.getByRole("dialog", { name: "作品を検索" })).toBeHidden();
  });

  test("短い語では理由を出し、候補の ↑↓ と Enter で開ける", async ({
    page,
  }) => {
    await page.goto("/explore");
    await siteHeader(page).getByRole("link", { name: "作品を検索" }).click();

    const dialog = page.getByRole("dialog", { name: "作品を検索" });
    const box = dialog.getByRole("combobox");
    await box.fill("e2e-tag");
    await box.press("ArrowDown");
    await box.press("ArrowDown");
    // 2 つ目は同じ名前のタグへのリンク。
    await expect(dialog.getByRole("option", { selected: true })).toContainText(
      "タグ「e2e-tag」の作品を見る"
    );
    await box.press("Enter");
    await expect(page).toHaveURL("/tags/e2e-tag");

    await siteHeader(page).getByRole("link", { name: "作品を検索" }).click();
    await page.getByRole("dialog").getByRole("combobox").fill("波");
    await expect(page.getByRole("dialog")).toContainText(
      "3 文字以上の語で探してください"
    );
  });

  test("前に引いた語が最近の検索として出る", async ({ page }) => {
    await page.goto("/search?q=" + encodeURIComponent("公開スケッチ"));
    // 検索ページは本文の入力欄にフォーカスがあるので、/ ではなくボタンで開く。
    await siteHeader(page).getByRole("link", { name: "作品を検索" }).click();

    await expect(
      page.getByRole("dialog").getByRole("option", { name: /公開スケッチ/ })
    ).toBeVisible();
  });

  test.describe("JS が動かないとき", () => {
    test.use({ javaScriptEnabled: false });

    test("虫眼鏡は検索ページへのリンクとして働く", async ({ page }) => {
      await page.goto(USER_PATH);

      await siteHeader(page).getByRole("link", { name: "作品を検索" }).click();

      await expect(page).toHaveURL("/search");
      await expect(
        siteHeader(page).getByRole("link", { name: "作品を検索" })
      ).toHaveAttribute("aria-current", "page");
      await expect(page.getByRole("searchbox")).toBeVisible();
    });
  });

  test("未ログインなら、ログインは同意を挟んでから認可へ進む", async ({
    page,
  }) => {
    await page.goto("/");
    await accountReady(page);

    await siteHeader(page).getByRole("button", { name: "ログイン" }).click();

    // 要件 3.6: エディタから入るときと同じ説明を出す。
    const consent = page.locator("#login-consent");
    await expect(consent).toBeVisible();
    await expect(consent).toContainText("全 Gist");
    await expect(consent).toContainText("本番の作品");
    await expect(consent).toContainText("ローカル");
    await expect(consent).toContainText("退避するには");
    await expect(consent).toContainText("この環境の作品に登録された Gist だけ");
    // 戻り先として今のページ (/) を next に載せる。
    await expect(consent.locator("a.account-consent-proceed")).toHaveAttribute(
      "href",
      "/api/auth/login?next=%2F"
    );
  });

  test("ログイン中は自分のページとログアウトが出て、ログアウトできる", async ({
    page,
  }) => {
    await page.goto("/");
    await accountReady(page);
    await siteHeader(page).getByRole("button", { name: "ログイン" }).click();
    // 利用規約に未同意なら同意の画面を挟む (#290)。
    await completeLogin(page, () =>
      page.locator("#login-consent .account-consent-proceed").click()
    );

    // 認可から戻る先はログインを始めたページ (next)。そのままヘッダーを見る。
    await expect(page).toHaveURL(/\/$/);
    await accountReady(page);

    const toggle = siteHeader(page).getByRole("button", {
      name: `アカウントのメニュー (${VIEWER})`,
    });
    await toggle.click();

    const mine = siteHeader(page).getByRole("link", { name: "自分のページ" });
    await expect(mine).toHaveAttribute("href", `/@${VIEWER}`);
    // 同じタブで開く (外へ出る道ではない)。
    await expect(mine).not.toHaveAttribute("target", "_blank");

    await siteHeader(page).getByRole("button", { name: "ログアウト" }).click();
    await expect(
      siteHeader(page).getByRole("button", { name: "ログイン" })
    ).toBeVisible();
  });
});
