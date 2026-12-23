/**
 * トップページ (#204 / #453)。サイトの入口。
 *
 * ここで確かめるのは 6 つ。
 *
 * 1. **未ログインで、何をする場所かが分かり、「書き始める」と「作品を見る」の
 *    両方へ 1 クリックで進める**こと (#204 の完了条件)
 * 2. ヒーローの立体のロゴ (ADR 1221) が組み替わり続け、キーでも回せること。描けない環境では
 *    平らなロゴが残ること
 * 3. ロゴが迷惑にならないこと — ボタンで止められ、画面の外では止まり、動きを減らす設定では
 *    自動で動かない
 * 4. 公開データだけを共有し、HTML の再利用には再検証を求めること
 * 5. 派生の棚 (#454) が、元の作品とその派生を組にして並べ、どの幅でも欠けた行を作らないこと
 * 6. 書き始めるヒーローの下に種類ごとの棚が縦に並び、ステージとスタジオの棚は出せるものが無い間も見出しと
 *    一覧へのリンクと 1 行の案内を残すこと (#900 の案 A — ADR 0155)
 *
 * 作品のフィードは `/explore` へ移った。そちらは `explore.spec.ts` と
 * `paging.spec.ts` が見る。
 */

import { expect, test, type Page } from "@playwright/test";

import { completeLogin } from "./helpers";

/** 立体のロゴの器。状態は `data-state`、いまの形は `data-form` に出る (scripts/home/start-logo.ts)。 */
function logoStage(page: Page) {
  return page.locator("#logo-stage");
}

/** 立体のロゴが出るまで待つ。GPU の無い環境 (CI) では、止めた状態から始まる。 */
async function logoReady(page: Page): Promise<void> {
  await expect(logoStage(page)).toHaveAttribute(
    "data-state",
    /^(playing|stopped)$/
  );
}

/** 組み替えを始める (GPU で描けていれば、もう始まっている)。 */
async function playLogo(page: Page): Promise<void> {
  await logoReady(page);
  const start = page.getByRole("button", { name: "動かす", exact: true });
  if (await start.isVisible()) await start.click();
  await expect(logoStage(page)).toHaveAttribute("data-state", "playing");
}

const logoForm = (page: Page) => logoStage(page).getAttribute("data-form");

/** 組み替え 1 回と、その間の休みより長い時間 (scripts/home/logo-stage.ts の 1.3 秒 + 1.7 秒)。 */
const LONGER_THAN_A_CYCLE_MS = 4_000;

/** ヒーロー (見出しと 2 つのボタン)。同じ名前のリンクがヘッダーにもあるので絞る。 */
function hero(page: Page) {
  return page.locator("section.hero");
}

/** 新着の棚。 */
function shelf(page: Page) {
  return page.locator("section.latest");
}

test.describe("トップページ (紹介)", () => {
  test("未ログインで、何をする場所かと主な特徴が分かる", async ({ page }) => {
    await page.goto("/");

    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "p5.js を書いて"
    );
    await expect(hero(page)).toContainText("共有プラットフォーム");

    // 差別化の 3 本 (要件 1) が特徴として読める。
    const features = page.locator("section.features");
    await expect(
      features.getByRole("heading", { name: "p5stage でできること" })
    ).toBeVisible();
    await expect(features).toContainText("見ている人に届く");
    await expect(features).toContainText("GitHub Gist");
    await expect(features).toContainText("版をさかのぼれる");
  });

  test("「スケッチを書き始める」でエディタへ進める", async ({ page }) => {
    await page.goto("/");

    await hero(page)
      .getByRole("link", { name: "スケッチを書き始める" })
      .click();

    await expect(page).toHaveURL((url) => url.pathname === "/edit");
    await expect(page.locator("#editor")).toBeVisible();
  });

  test("「作品を見る」でフィードへ進める", async ({ page }) => {
    await page.goto("/");

    await hero(page)
      .getByRole("link", { name: "作品を見る", exact: true })
      .click();

    await expect(page).toHaveURL("/explore");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "新着の作品"
    );
  });

  test("新着の棚に公開作品が並び、見出しの横からフィードへ進める", async ({
    page,
  }) => {
    await page.goto("/");

    // 並ぶ顔ぶれは並行する spec の保存で入れ替わるので、名指しでは見ない。
    const cards = shelf(page).locator("[data-infinite-items] > li");
    await expect(cards.first()).toBeVisible();
    expect(await cards.count()).toBeLessThanOrEqual(24);
    await expect(cards.first().getByRole("link")).toHaveAttribute(
      "href",
      /^\/@[^/]+\/[A-Za-z0-9_-]{16}$/
    );
    // 選定はフィードと同じ。限定公開の種は時刻が今なので、漏れればここに出る。
    await expect(page.getByText("E2E 限定公開スケッチ")).toHaveCount(0);

    // 棚は数件を見せるだけ。続きはページ送りではなくフィードへ送る。
    await expect(shelf(page).locator("[data-infinite-next]")).toHaveCount(0);
    await expect(
      shelf(page).getByRole("link", { name: "すべての作品を見る" })
    ).toHaveAttribute("href", "/explore");
  });

  test("スマホ幅でも横にはみ出さない", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    // ヘッダーがいちばん幅を取るのは、ログインのボタンが描かれた後。
    await expect(
      page.locator("#site-account[data-ready='true']")
    ).toBeAttached();

    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
    );
    expect(overflow).toBeLessThanOrEqual(0);
    // 狭い画面でも 2 つのボタンは最初の画面に収まる (見本より先に置く)。
    await expect(
      hero(page).getByRole("link", { name: "スケッチを書き始める" })
    ).toBeInViewport();
    await expect(
      hero(page).getByRole("link", { name: "作品を見る", exact: true })
    ).toBeInViewport();
  });
});

/**
 * 種類の入口になる棚 (#900 の案 A — ADR 0155)。新着の作品・ステージ・スタジオの棚は、中身が足りなくても
 * 見出しと一覧へのリンクを残す。
 */
test.describe("種類ごとの棚", () => {
  /** スタジオの棚。 */
  function studioShelf(page: Page) {
    return page.locator("section.studio-shelf");
  }

  test("ヒーローの下に、新着の作品・派生・ステージ・スタジオの順で棚が縦に並ぶ", async ({
    page,
  }) => {
    await page.goto("/");

    const headings = page.locator("main h2");
    const names = await headings.allTextContents();
    const latest = names.indexOf("新着の作品");
    const studios = names.indexOf("スタジオ");
    expect(latest).toBeGreaterThanOrEqual(0);
    const stages = names.indexOf("ステージ");
    const derivatives = names.indexOf("派生が続いている作品");
    expect(derivatives).toBeGreaterThan(latest);
    expect(stages).toBeGreaterThan(derivatives);
    expect(studios).toBeGreaterThan(stages);
    // 縦に積む (横に並べない)。
    const top = async (name: string) =>
      (await page
        .getByRole("heading", { level: 2, name, exact: true })
        .boundingBox())!.y;
    expect(await top("スタジオ")).toBeGreaterThan(await top("ステージ"));
    expect(await top("ステージ")).toBeGreaterThan(
      await top("派生が続いている作品")
    );
    expect(await top("新着の作品")).toBeGreaterThan(
      (await hero(page).boundingBox())!.y
    );
  });

  test("スタジオの棚は、出せるスタジオが無い間も見出しと一覧へのリンクと案内を残す", async ({
    page,
  }) => {
    await page.goto("/");

    await expect(
      studioShelf(page).getByRole("heading", { level: 2, name: "スタジオ" })
    ).toBeVisible();
    await expect(
      studioShelf(page).getByRole("link", { name: "すべてのスタジオを見る" })
    ).toHaveAttribute("href", "/explore/studios");
    // 種には、作品が 4 件以上見える公開のスタジオが無い (e2e/seed.sql。studio-list.spec.ts が
    // 公開にするスタジオにも作品は無い)。棚の下限 (ADR 0116 決定 3) は変えず、カードの代わりに
    // 何の場所かを 1 行で出す。
    await expect(studioShelf(page).locator(".studio-cards")).toHaveCount(0);
    await expect(studioShelf(page).locator(".shelf-about")).toHaveText(
      "作品を持ち寄る場です。受付中が先に並びます。"
    );

    await studioShelf(page)
      .getByRole("link", { name: "すべてのスタジオを見る" })
      .click();
    await expect(page).toHaveURL("/explore/studios");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "スタジオ"
    );
  });

  test("ステージの棚から公開一覧に移動できる", async ({ page }) => {
    await page.goto("/");
    const shelf = page.getByRole("region", { name: "ステージ", exact: true });
    await expect(
      shelf.getByRole("heading", { level: 2, name: "ステージ" })
    ).toBeVisible();
    // 他のテストと共有する公開データの件数は固定しない。境界は D1 の試験で確認する。
    const models = shelf.locator("[data-stage-diagram]");
    if ((await models.count()) === 0)
      await expect(shelf.locator(".shelf-about")).toContainText("投影");
    else await expect(models).toHaveCount(4);
    await shelf.getByRole("link", { name: "すべてのステージを見る" }).click();
    await expect(page).toHaveURL("/stages");
  });
});

/**
 * 派生が続いている作品の棚 (#454 / ADR 0146)。種 (e2e/seed.sql の `E2ERelay…`) は、3 人が
 * 互いの作品を派生し合った 3 行で、棚が出るちょうど下限。数え方と並び、下限に足りなければ
 * 出さないことは単体テスト (`derivative-shelf.test.ts`) が固定する。
 */
test.describe("派生が続いている作品の棚", () => {
  function row(page: Page, n: number) {
    return page.locator(
      `section.derivative-shelf [data-derivative-row="E2ERelayOrigin0${n}"]`
    );
  }

  test("元の作品の隣に、ほかの人の新しい派生が並ぶ", async ({ page }) => {
    await page.goto("/");
    await expect(
      page.getByRole("heading", { level: 2, name: "派生が続いている作品" })
    ).toBeVisible();

    for (const [n, others] of [
      [1, [2, 3, 4]],
      [2, [1, 3]],
      [3, [1, 2]],
    ] as const) {
      await expect(
        row(page, n).locator(".derivative-original").getByRole("link")
      ).toHaveAttribute("href", `/@e2e-relay-${n}/E2ERelayOrigin0${n}`);
      // 1 番の作品には限定公開の派生 (E2ERelayDerive11) もあるが、並ばない。
      const derivatives = row(page, n)
        .locator(".derivative-newest")
        .getByRole("link");
      expect(
        await derivatives.evaluateAll((links) =>
          links.map((link) => link.getAttribute("href"))
        )
      ).toEqual(
        others.map((other) => `/@e2e-relay-${other}/E2ERelayDerive${n}${other}`)
      );
    }
    // 派生の数を見せない (ADR 0033 決定 6)。見出しの横に値を置いていない。
    await expect(
      page.locator("section.derivative-shelf .shelf-meta")
    ).toHaveCount(0);
  });

  for (const [width, tiles] of [
    [1440, 4],
    [768, 4],
    // 狭い画面では派生を 2 件までにして、次の段へ折り返さない。
    [390, 3],
  ] as const) {
    test(`元の作品と派生のタイルは同じ大きさで 1 行に並ぶ (${width})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      await expect(row(page, 1)).toBeVisible();

      const boxes = await row(page, 1)
        .locator(".thumb-box")
        .evaluateAll((elements) =>
          elements
            .map((element) => {
              const { top, width, height } = element.getBoundingClientRect();
              return { top, width, height };
            })
            .filter((box) => box.width > 0)
        );
      expect(boxes).toHaveLength(tiles);
      for (const box of boxes) {
        expect(Math.abs(box.top - boxes[0]!.top)).toBeLessThan(0.5);
        expect(Math.abs(box.width - boxes[0]!.width)).toBeLessThan(0.5);
        expect(Math.abs(box.height - box.width)).toBeLessThan(0.5);
      }
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
});

test.describe("ヒーローの立体のロゴ", () => {
  test("平らなロゴに代わって立体が出て、組み替わり続ける", async ({ page }) => {
    await page.goto("/");
    await playLogo(page);
    await expect(page.locator("#logo-canvas")).toBeVisible();
    await expect(logoStage(page).locator(".logo-mark")).toBeHidden();

    // 1 回だけでなく、続けて別の形になる。
    const seen = new Set([await logoForm(page)]);
    for (const count of [2, 3]) {
      await expect
        .poll(async () => seen.add(await logoForm(page)).size)
        .toBeGreaterThanOrEqual(count);
    }
  });

  test("開くたびに違う形になる", async ({ page }) => {
    await page.goto("/");
    await logoReady(page);
    const first = await logoForm(page);
    await page.reload();
    await logoReady(page);
    expect(await logoForm(page)).not.toBe(first);
  });

  // テストのブラウザは CPU で描くので、描画器の名前だけを差し替えて見分けを確かめる。
  for (const { renderer, state } of [
    { renderer: "ANGLE (Example GPU)", state: "playing" },
    { renderer: "ANGLE (Google, SwiftShader driver)", state: "stopped" },
  ]) {
    test(`描画器が ${renderer} のとき、開いた直後は ${state}`, async ({
      page,
    }) => {
      await page.addInitScript((name) => {
        const UNMASKED_RENDERER_WEBGL = 0x9246;
        const prototype = WebGL2RenderingContext.prototype;
        const original = prototype.getParameter;
        prototype.getParameter = function (key: number): unknown {
          return key === UNMASKED_RENDERER_WEBGL
            ? name
            : Reflect.apply(original, this, [key]);
        };
      }, renderer);
      await page.goto("/");
      await logoReady(page);
      await expect(logoStage(page)).toHaveAttribute("data-state", state);
      const first = await logoForm(page);
      if (state === "playing") {
        await expect.poll(() => logoForm(page)).not.toBe(first);
      } else {
        await page.waitForTimeout(LONGER_THAN_A_CYCLE_MS);
        expect(await logoForm(page)).toBe(first);
      }
    });
  }

  test("ボタンで止められ、また動かせる", async ({ page }) => {
    await page.goto("/");
    await playLogo(page);

    await page.getByRole("button", { name: "動きを止める" }).click();
    await expect(logoStage(page)).toHaveAttribute("data-state", "stopped");
    const stopped = await logoForm(page);
    await page.waitForTimeout(LONGER_THAN_A_CYCLE_MS);
    expect(await logoForm(page)).toBe(stopped);

    await page.getByRole("button", { name: "動かす", exact: true }).click();
    await expect.poll(() => logoForm(page)).not.toBe(stopped);
  });

  test("画面の外へ出ると止まり、戻ると動き直す", async ({ page }) => {
    await page.goto("/");
    await playLogo(page);

    await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
    });
    await expect(logoStage(page)).not.toBeInViewport();
    await expect(logoStage(page)).toHaveAttribute("data-state", "paused");
    const paused = await logoForm(page);
    await page.waitForTimeout(LONGER_THAN_A_CYCLE_MS);
    expect(await logoForm(page)).toBe(paused);

    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    await expect(logoStage(page)).toHaveAttribute("data-state", "playing");
    await expect.poll(() => logoForm(page)).not.toBe(paused);
  });

  test("矢印キーで回せて、ページは送られない", async ({ page }) => {
    // 組み替えの動きと見分けるため、止めた状態で比べる。
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await logoReady(page);
    const canvas = page.locator("#logo-canvas");
    const before = await canvas.screenshot();

    // 撮影とフォーカスは、枠を画面に収めるためにページを送ることがある。キーの分だけを見る。
    await canvas.focus();
    const scrolled = await page.evaluate(() => window.scrollY);
    for (let i = 0; i < 4; i++) await canvas.press("ArrowDown");
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
    await expect
      .poll(async () => (await canvas.screenshot()).equals(before))
      .toBe(false);
  });

  test.describe("動きを減らす設定のとき", () => {
    test.use({ reducedMotion: "reduce" });

    test("自動では動かさず、見る人が動かせる", async ({ page }) => {
      await page.goto("/");
      await expect(logoStage(page)).toHaveAttribute("data-state", "stopped");
      const first = await logoForm(page);
      await page.waitForTimeout(LONGER_THAN_A_CYCLE_MS);
      expect(await logoForm(page)).toBe(first);

      await page.getByRole("button", { name: "動かす", exact: true }).click();
      await expect.poll(() => logoForm(page)).not.toBe(first);
    });
  });

  test("立体を描けない環境では、平らなロゴが残る", async ({ page }) => {
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        kind: string,
        ...rest: unknown[]
      ) {
        if (kind.startsWith("webgl")) return null;
        return Reflect.apply(original, this, [kind, ...rest]);
      } as typeof original;
    });
    await page.goto("/");
    await expect(logoStage(page)).toHaveAttribute("data-state", "failed");
    await expect(logoStage(page).locator(".logo-mark")).toBeVisible();
    await expect(page.locator("#logo-canvas")).toBeHidden();
    await expect(page.locator("#logo-controls")).toBeHidden();
  });

  test.describe("JS が無いとき", () => {
    test.use({ javaScriptEnabled: false });

    test("平らなロゴと、見出しとボタンが読める", async ({ page }) => {
      await page.goto("/");

      await expect(logoStage(page).locator(".logo-mark")).toBeVisible();
      await expect(page.locator("#logo-controls")).toBeHidden();
      await expect(
        hero(page).getByRole("link", { name: "スケッチを書き始める" })
      ).toHaveAttribute("href", "/edit");
      await expect(
        hero(page).getByRole("link", { name: "作品を見る", exact: true })
      ).toHaveAttribute("href", "/explore");
    });
  });
});

test.describe("トップページの配り方", () => {
  test("HTML は再検証し、正規 URL を申告する", async ({ page }) => {
    const response = await page.goto("/");

    expect(response?.headers()["cache-control"]).toBe(
      "public, max-age=0, must-revalidate"
    );
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      /^https?:\/\/[^/]+\/$/
    );
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
  });

  test("ログイン済みでも同じ紹介ページが出る (フィードへ送らない)", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(
      page.locator("#site-account[data-ready='true']")
    ).toBeAttached();
    const header = page.locator("header.site-header");
    await header.getByRole("button", { name: "ログイン" }).click();
    // 利用規約に未同意なら同意の画面を挟む (#290)。
    await completeLogin(page, () =>
      page.locator("#login-consent .account-consent-proceed").click()
    );

    // 認可から戻る先はログインを始めたページ。ログイン後も紹介のまま。
    await expect(page).toHaveURL(/\/$/);
    await expect(
      header.getByRole("button", { name: /アカウントのメニュー/ })
    ).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "p5.js を書いて"
    );
    await expect(
      hero(page).getByRole("link", { name: "作品を見る", exact: true })
    ).toBeVisible();
  });
});
