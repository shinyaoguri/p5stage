/**
 * トップページ (#204 / #453)。サイトの入口。
 *
 * ここで確かめるのは 6 つ。
 *
 * 1. **未ログインで、何をする場所かが分かり、「書き始める」と「作品を見る」の
 *    両方へ 1 クリックで進める**こと (#204 の完了条件)
 * 2. ヒーローの見本が**別オリジンの iframe**で動くこと (要件 5.1)。運営の見本でも
 *    本体のオリジンでは実行しない
 * 3. 見本が迷惑にならないこと — 画面の外では止まり、動きを減らす設定では
 *    最初の 1 枚で止まる
 * 4. 公開データだけを共有し、HTML の再利用には再検証を求めること
 * 5. 派生の棚 (#454) が、元の作品とその派生を組にして並べ、どの幅でも欠けた行を作らないこと
 * 6. 書き始めるヒーローの下に種類ごとの棚が縦に並び、ステージとスタジオの棚は出せるものが無い間も見出しと
 *    一覧へのリンクと 1 行の案内を残すこと (#900 の案 A — ADR 0155)
 *
 * 作品のフィードは `/explore` へ移った。そちらは `explore.spec.ts` と
 * `paging.spec.ts` が見る。
 */

import { expect, test, type Frame, type Page } from "@playwright/test";

import { completeLogin, hasSketchCanvas } from "./helpers";
import { PREVIEW_ORIGIN } from "./origins";

/** ヒーローの見本の器。状態は `data-state` に出る (scripts/sketch/hero-stage.ts)。 */
function heroStage(page: Page) {
  return page.locator("#hero-stage");
}

/** ヒーロー (見出しと 2 つのボタン)。同じ名前のリンクがヘッダーにもあるので絞る。 */
function hero(page: Page) {
  return page.locator("section.hero");
}

/** 新着の棚。 */
function shelf(page: Page) {
  return page.locator("section.latest");
}

/**
 * 見本が動いているスケッチ文書。
 *
 * ランナーはダブルバッファで 2 枚のフレームを持つので、canvas のある方を選ぶ
 * (helpers.ts の `hasSketchCanvas` と同じ見方)。
 */
async function sketchFrame(page: Page): Promise<Frame> {
  await expect.poll(() => hasSketchCanvas(page)).toBe(true);
  for (const frame of page.frames()) {
    if (frame.url() !== "about:srcdoc") continue;
    if ((await frame.locator("canvas").count()) > 0) return frame;
  }
  throw new Error("見本のスケッチ文書が見つかりません");
}

/** 見本が描き続けているか (p5.js の `isLooping()`)。 */
function isLooping(frame: Frame): Promise<boolean> {
  return frame.evaluate(() =>
    (window as unknown as { isLooping(): boolean }).isLooping()
  );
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

test.describe("ヒーローの見本スケッチ", () => {
  test("別オリジンの iframe で動く", async ({ page }) => {
    await page.goto("/");

    const frame = heroStage(page).locator("iframe.preview-frame");
    await expect(frame).toBeAttached();

    // 運営の見本でも本体のオリジンでは実行しない (要件 5.1)。
    const src = await frame.getAttribute("src");
    expect(src).not.toBeNull();
    const frameOrigin = new URL(src as string).origin;
    expect(frameOrigin).toBe(PREVIEW_ORIGIN);
    expect(frameOrigin).not.toBe(new URL(page.url()).origin);
    await expect(frame).toHaveAttribute(
      "sandbox",
      "allow-scripts allow-same-origin"
    );

    // ランナーとのハンドシェイクが通り、スケッチが canvas を描いて、描き続けている。
    await expect(heroStage(page)).toHaveAttribute("data-state", "running");
    expect(await isLooping(await sketchFrame(page))).toBe(true);
  });

  test("重ねて見せるコードは、実行しているコードそのもの", async ({ page }) => {
    await page.goto("/");

    const shown = await hero(page).locator("pre.hero-code").textContent();
    expect(shown).toContain("function draw()");

    // スケッチ文書が読んだ sketch.js を、スケッチ文書の中から取りに行って突き合わせる。
    // 参照は名前のまま `<base>` のフォルダ (Service Worker が答える — ADR 0096) で
    // 解決される。Service Worker が使えなければ blob URL に書き換わっている (ADR 0007)。
    const frame = await sketchFrame(page);
    const running = await frame.evaluate(async () => {
      const script = document.querySelector<HTMLScriptElement>(
        'script[src="sketch.js"], script[src^="blob:"]'
      );
      if (script === null) return null;
      return await (await fetch(script.src)).text();
    });
    expect(running).toBe(shown);
  });

  test("画面の外へ出ると止まり、戻ると動き直す", async ({ page }) => {
    await page.goto("/");
    await expect(heroStage(page)).toHaveAttribute("data-state", "running");
    await expect.poll(() => hasSketchCanvas(page)).toBe(true);

    await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
    });

    await expect(heroStage(page)).not.toBeInViewport();
    await expect(heroStage(page)).toHaveAttribute("data-state", "paused");
    // 止めるとスケッチ文書ごと空になる (タイマーも描画も残らない)。
    await expect.poll(() => hasSketchCanvas(page)).toBe(false);

    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });

    await expect(heroStage(page)).toHaveAttribute("data-state", "running");
    await expect.poll(() => hasSketchCanvas(page)).toBe(true);
  });

  test("見本は操作も読み上げも受けない (眺めるだけの枠)", async ({ page }) => {
    await page.goto("/");
    await expect(heroStage(page)).toHaveAttribute("data-state", "running");

    // `inert` の中の iframe にはフォーカスが入らない。スマホで枠の上をなぞっても
    // ページ送りを奪わない。
    await expect(heroStage(page)).toHaveAttribute("inert", "");
  });

  test.describe("動きを減らす設定のとき", () => {
    test.use({ reducedMotion: "reduce" });

    test("最初の 1 枚を描いて止まる", async ({ page }) => {
      await page.goto("/");
      await expect(heroStage(page)).toHaveAttribute("data-state", "running");

      // 描画は出るが、描き続けない。
      expect(await isLooping(await sketchFrame(page))).toBe(false);
    });
  });

  test.describe("JS が無いとき", () => {
    test.use({ javaScriptEnabled: false });

    test("見本は動かないが、見出しとボタンとコードは読める", async ({
      page,
    }) => {
      await page.goto("/");

      await expect(heroStage(page).locator("iframe")).toHaveCount(0);
      await expect(hero(page).locator("pre.hero-code")).toContainText(
        "createCanvas"
      );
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
