/**
 * 見本帳 `/design` (#571)。トークンは tokens.css を読んで並べるので、色のトークンを足した・
 * 消したときに見本帳だけが古くならないこと、部品が本物のクラスで描かれることを見る。
 */

import { readFileSync } from "node:fs";

import { expect, test, type Locator } from "@playwright/test";

const tokensCss = readFileSync(
  new URL("../apps/web/src/styles/tokens.css", import.meta.url),
  "utf8"
);

/** `:root {` の塊にある `#rrggbb` の色のトークンの名前。 */
function colorTokens(): string[] {
  const root = tokensCss.slice(
    tokensCss.indexOf(":root {"),
    tokensCss.indexOf("}", tokensCss.indexOf(":root {"))
  );
  return [...root.matchAll(/--([a-z-]+):\s*#[0-9a-f]{6}\s*;/gi)].map(
    ([, name]) => name!
  );
}

test.describe("見本帳", () => {
  test("tokens.css の色はすべて並び、見本は var() で塗られる", async ({
    page,
  }) => {
    const response = await page.goto("/design");
    expect(response?.status()).toBe(200);
    // 作る人のためのページなので検索に載せない。
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/
    );

    const names = colorTokens();
    expect(names.length).toBeGreaterThanOrEqual(13);
    const swatches = page.locator("#colors .design-swatch");
    await expect(swatches).toHaveCount(names.length);
    for (const name of names) {
      await expect(
        page.locator(`#colors [data-token="${name}"] .design-token-name`)
      ).toHaveText(`--${name}`);
    }

    // 明暗を切り替えると見本の色も変わる (値を写していない)。
    const accent = page.locator(
      '#colors [data-token="accent"] .design-swatch-chip'
    );
    await page.emulateMedia({ colorScheme: "dark" });
    const dark = await accent.evaluate(
      (element) => getComputedStyle(element).backgroundColor
    );
    await page.emulateMedia({ colorScheme: "light" });
    await expect
      .poll(() =>
        accent.evaluate((element) => getComputedStyle(element).backgroundColor)
      )
      .not.toBe(dark);
  });

  test("部品は本物のクラスで描かれ、枠と十字は SVG で引かれる", async ({
    page,
  }) => {
    await page.goto("/design");
    await expect(page.locator("#components .button-primary")).toBeVisible();
    await expect(page.locator("#components .field")).toHaveCount(3);
    await expect(page.locator("#components .chip")).toHaveCount(3);
    await expect(page.locator("#components .drawer-head")).toHaveCSS(
      "height",
      "44px"
    );
    await expect(page.locator("#design-frame svg.frame")).toBeAttached();
  });

  test("試行の節は目次から辿れ、案は面ごとに 2 つ以上と面の Issue へのリンクを持つ (#603)", async ({
    page,
  }) => {
    await page.goto("/design");
    await expect(page.locator('.design-toc a[href="#trials"]')).toHaveText(
      "試行"
    );
    await expect(page.locator("#trials h2")).toHaveText("試行");

    // 案は components/design-trials/ に 1 面 1 ファイルで置き、選んだら消す (ADR 0114)。
    // 並べていない時期もあるので、無ければ空の表示、あれば面ごとの形を見る。
    const trials = page.locator("#trials .design-trial");
    const count = await trials.count();
    if (count === 0) {
      await expect(page.locator("#trials .design-trials-empty")).toBeVisible();
      return;
    }
    await expect(page.locator("#trials .design-trials-empty")).toHaveCount(0);
    for (const trial of await trials.all()) {
      await expect(trial).toHaveAttribute("id", /^trial-[a-z0-9-]+$/);
      expect(
        await trial.locator(".design-trial-option").count()
      ).toBeGreaterThanOrEqual(2);
      await expect(trial.locator(".design-trial-issue")).toHaveAttribute(
        "href",
        /\/issues\/\d+$/
      );
    }
  });
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`p5stage の更新の札は知らせの青で、作品の新しい保存版の主色と分かれる (#854 / ${colorScheme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/design#update-notice-h");
    const specimen = page.locator("#update-notice-specimen");
    const tag = specimen.locator(".update-tag");
    await expect(tag).toBeVisible();
    await expect(tag).toHaveText("更新");
    await expect(tag).toHaveAccessibleName(/p5stage が更新されました/);
    // 見本は照合に結ばない (ID を持たない — 本物の札だけが `#update-tag`)。
    await expect(page.locator("#update-tag")).toHaveCount(0);
    // 試行のファイルは消した (ADR 0114)。
    await expect(page.locator("#trial-update-notice")).toHaveCount(0);
    expect(
      await specimen.evaluate((el) => el.scrollWidth - el.clientWidth)
    ).toBeLessThanOrEqual(0);

    const color = (selector: string, pseudo?: string) =>
      page
        .locator(selector)
        .first()
        .evaluate(
          (el, p) => getComputedStyle(el, p ?? null).backgroundColor,
          pseudo
        );
    const info = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.background = "var(--info)";
      document.body.append(probe);
      const value = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return value;
    });
    const accent = await color(
      '#colors [data-token="accent"] .design-swatch-chip'
    );
    expect(await color("#update-notice-specimen .update-tag-mark")).toBe(info);
    // 全画面の鑑賞中は「全画面を出る」に印だけ。色は札と同じ知らせの青。
    expect(
      await color("#update-notice-specimen .update-mark-specimen", "::after")
    ).toBe(info);
    expect(info).not.toBe(accent);
  });
}

test.describe("cast の上演の操作画面の案 (#873)", () => {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`3 案とも幅・ブラックアウト・通信の状態を描き分け、狭い画面に収まる (${colorScheme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto("/design#trial-cast-console");
      const trial = page.locator("#trial-cast-console");
      await expect(trial.locator(".design-trial-issue")).toHaveAttribute(
        "href",
        /\/issues\/873$/
      );
      const options = trial.locator(".design-trial-option");
      await expect(options).toHaveCount(3);

      for (const option of await options.all()) {
        const part = (name: string) => option.locator(`[data-part="${name}"]`);
        // どの案も同じ部品を持ち、置き方だけが違う。作品名と作者を出す (ADR 0119 決定 6)。
        for (const name of ["monitor", "now", "black", "outputs", "status"]) {
          await expect(part(name)).toBeVisible();
        }
        await expect(part("now")).toContainText("tidal-glow");
        await expect(part("now")).toContainText("mika");

        // ブラックアウト: モニタを黒く覆い、ボタンが「黒を解く」に変わる。もう一度押すと戻る。
        const blackout = option.locator('[data-control="blackout"]');
        await expect(part("black-cover")).toBeHidden();
        await blackout.click();
        await expect(part("black-cover")).toBeVisible();
        await expect(blackout).toContainText("黒を解く");
        await blackout.click();
        await expect(part("black-cover")).toBeHidden();
        await expect(blackout).toContainText("ブラックアウト");

        // 通信が切れても映し続けることを、操作側の状態の欄に出す (#835)。
        await expect(part("offline")).toBeHidden();
        await option.locator('input[value="offline"]').check();
        await expect(part("offline")).toBeVisible();
        await expect(part("offline")).toContainText("映し続けます");

        // 半分の幅にしても枠からはみ出さない。
        await option.locator('input[value="half"]').check();
        expect(
          await option.evaluate((el) => el.scrollWidth - el.clientWidth)
        ).toBeLessThanOrEqual(0);
      }
    });
  }

  test("広い画面では全画面と半分で骨格が切り替わる", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/design#trial-cast-console");
    for (const option of await page
      .locator("#trial-cast-console .design-trial-option")
      .all()) {
      const frame = option.locator(".cc-frame");
      const columns = () =>
        frame.evaluate(
          (el) =>
            getComputedStyle(el).gridTemplateColumns.split(" ").filter(Boolean)
              .length
        );
      // 全画面では卓とモニタを横に並べ (2 列以上)、半分では縦に積む骨格になる。
      expect(await columns()).toBeGreaterThanOrEqual(2);
      await option.locator('input[value="half"]').check();
      await expect.poll(columns).toBeLessThan(3);
      expect(
        await option.evaluate((el) => el.scrollWidth - el.clientWidth)
      ).toBeLessThanOrEqual(0);
    }
  });
});

test.describe("コレクションのページの案 (#762)", () => {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`3 案とも作業中と出された作品を静止画で並べ、1 本を大きく見て隣へ移れ、狭い画面に収まる (${colorScheme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto("/design#trial-collection-page");
      const trial = page.locator("#trial-collection-page");
      await expect(trial.locator(".design-trial-issue")).toHaveAttribute(
        "href",
        /\/issues\/762$/
      );
      const options = trial.locator(".design-trial-option");
      await expect(options).toHaveCount(3);
      // タイルの段階では他人のコードを動かさない (ADR 0019)。見本は iframe を持たない。
      await expect(trial.locator("iframe")).toHaveCount(0);

      for (const option of await options.all()) {
        const part = (name: string) => option.locator(`[data-part="${name}"]`);
        await expect(part("head")).toContainText("第 5 回 円と反復");
        // 作業中は琥珀の札で、出された作品と分けて読める。
        const working = option.locator('[data-tile="working"]');
        await expect(working).toHaveCount(3);
        for (const tile of await working.all()) {
          await expect(tile).toBeVisible();
          await expect(tile).toContainText("作業中");
        }
        await expect(option.locator('[data-tile="submitted"]')).toHaveCount(9);
        await expect(part("big")).toHaveCount(12);
        await expect(part("big").filter({ visible: true })).toHaveCount(0);
        const noOverflow = async () =>
          expect(
            await option.evaluate((el) => el.scrollWidth - el.clientWidth)
          ).toBeLessThanOrEqual(0);
        await noOverflow();

        // 押したタイルの 1 本だけを、コード付きで大きく見る。作業中なら追従を言う。
        await working.first().click();
        const big = part("big").filter({ visible: true });
        await expect(big).toHaveCount(1);
        await expect(big.locator('[data-part="big-title"]')).toHaveText(
          "rings-0412"
        );
        await expect(big).toContainText("createCanvas");
        await expect(big.locator('[data-part="follow"]')).toBeVisible();
        await noOverflow();

        // 隣へ移る (ページを移らない)。
        await big.locator('[data-control="next"]').click();
        await expect(
          part("big")
            .filter({ visible: true })
            .locator('[data-part="big-title"]')
        ).not.toHaveText("rings-0412");
        await part("big")
          .filter({ visible: true })
          .locator('[data-control="prev"]')
          .click();
        await expect(
          part("big")
            .filter({ visible: true })
            .locator('[data-part="big-title"]')
        ).toHaveText("rings-0412");

        await part("big")
          .filter({ visible: true })
          .locator('[data-control="close"]')
          .click();
        await expect(part("big").filter({ visible: true })).toHaveCount(0);
      }
      await expect(page).toHaveURL(/#trial-collection-page$/);
    });
  }

  test("広い画面では案ごとに大きく見る枠の置き方が違う", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/design#trial-collection-page");
    const option = (label: string) =>
      page.locator(
        `#trial-collection-page .design-trial-option[data-option="${label}"]`
      );
    const open = async (label: string) => {
      await option(label).locator('[data-tile="working"]').first().click();
      const big = option(label).locator('[data-part="big"]:visible');
      await expect(big).toHaveCount(1);
      return big;
    };
    const box = async (locator: Locator) => {
      const value = await locator.boundingBox();
      if (value === null) throw new Error("枠が描かれていません");
      return value;
    };

    // A: 枠はタイルの上に開き、タイルは下に残る。
    const bigA = await open("A");
    const tilesA = option("A").locator('[data-part="tiles"]');
    await expect(tilesA).toBeVisible();
    expect((await box(bigA)).y).toBeLessThan((await box(tilesA)).y);

    // B: 枠がページの枠いっぱいに重なる。絞り込みで作業中だけにできる。
    const frameB = option("B").locator(".cp-frame");
    await option("B").getByText("作業中 3", { exact: true }).click();
    await expect(
      option("B").locator('[data-tile="submitted"]:visible')
    ).toHaveCount(0);
    await expect(
      option("B").locator('[data-tile="working"]:visible')
    ).toHaveCount(3);
    const bigB = await open("B");
    const [b, f] = [await box(bigB), await box(frameB)];
    expect(Math.abs(b.x - f.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(b.width - f.width)).toBeLessThanOrEqual(2);

    // C: タイルが左の列に退き、枠は右に並ぶ。
    const bigC = await open("C");
    const tilesC = option("C").locator('[data-part="tiles"]');
    const [c, t] = [await box(bigC), await box(tilesC)];
    expect(t.x + t.width).toBeLessThanOrEqual(c.x);

    for (const label of ["A", "B", "C"]) {
      expect(
        await option(label).evaluate((el) => el.scrollWidth - el.clientWidth)
      ).toBeLessThanOrEqual(0);
    }
  });
});

test.describe("スタジオのページのコレクションの一覧の案 (#762)", () => {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`3 案とも題・受付の状態・件数・縮小画・作業中の人数を出し、狭い画面に収まる (${colorScheme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto("/design#trial-collection-folders");
      const trial = page.locator("#trial-collection-folders");
      await expect(trial.locator(".design-trial-issue")).toHaveAttribute(
        "href",
        /\/issues\/762$/
      );
      const options = trial.locator(".design-trial-option");
      await expect(options).toHaveCount(3);
      await expect(trial.locator("iframe, video")).toHaveCount(0);

      for (const option of await options.all()) {
        const folders = option.locator("[data-folder]");
        await expect(folders).toHaveCount(4);
        const first = folders.first();
        await expect(first.locator('[data-part="title"]')).toHaveText(
          "第 5 回 円と反復"
        );
        await expect(first.locator('[data-part="state"]')).toContainText(
          "受付中"
        );
        await expect(first.locator('[data-part="count"]')).toHaveText("9 作品");
        await expect(first.locator('[data-part="working"]')).toHaveText(
          "3 人が作業中"
        );
        expect(await first.locator(".cf-art").count()).toBeGreaterThanOrEqual(
          1
        );
        // 作業中の人が居ないコレクションには「作業中」を出さない。
        await expect(
          option
            .locator("[data-folder]", { hasText: "音に反応する" })
            .locator('[data-part="working"]')
        ).toHaveCount(0);
        // 中身はコレクションのページで見る (見本では案の方へ移る)。
        await expect(first.locator("a")).toHaveAttribute(
          "href",
          "#trial-collection-page"
        );
        expect(
          await option.evaluate((el) => el.scrollWidth - el.clientWidth)
        ).toBeLessThanOrEqual(0);
      }
    });
  }
});

test.describe("サムネイルを登録する操作の置き場の案 (#886)", () => {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`A〜C は登録できる・未保存の変更・撮れない作品を描き分け、狭い画面に収まる (${colorScheme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto("/design#trial-thumbnail-register");
      const trial = page.locator("#trial-thumbnail-register");
      await expect(trial.locator(".design-trial-issue")).toHaveAttribute(
        "href",
        /\/issues\/886$/
      );
      const options = trial.locator(".design-trial-option");
      await expect(options).toHaveCount(4);
      // 作品の画面は CSS の模様で、他人のコードを動かさない。
      await expect(trial.locator("iframe")).toHaveCount(0);

      // 撮影モードの案 D は下の別のテストで見る。
      for (const label of ["A", "B", "C"]) {
        const option = trial.locator(
          `.design-trial-option[data-option="${label}"]`
        );
        const state = (key: string) => option.locator(`[data-state="${key}"]`);
        const register = (key: string) =>
          state(key).locator('[data-control="register"]');
        const part = (key: string, name: string) =>
          state(key).locator(`[data-part="${name}"]`);
        await expect(option.locator("[data-state]")).toHaveCount(3);

        // 案ごとの置き場: A は作品情報のパネルの行、B は実行プレビューの上、C は帯。
        const place = {
          A: '[data-part="row"]',
          B: '[data-part="stage"]',
          C: ".tr-bar",
        }[label as "A" | "B" | "C"];
        for (const key of ["ready", "dirty", "blocked"]) {
          await expect(
            state(key).locator(`${place} [data-control="register"]`)
          ).toBeVisible();
        }

        // 登録できる: 押すと押した後の見え方になり、公開作品は動きも撮ると言う。
        await expect(register("ready")).toBeEnabled();
        await expect(part("ready", "motion")).toContainText("秒の動きも");
        await expect(part("ready", "done")).toBeHidden();
        await register("ready").click();
        await expect(part("ready", "done")).toBeVisible();
        await expect(part("ready", "done")).toContainText(
          "サムネイルにしました"
        );

        // 保存していない変更: A と B は押せず、理由を見せる。C は保存してから撮るので押せる。
        await expect(part("dirty", "reason")).toBeVisible();
        if (label === "C") {
          await expect(register("dirty")).toBeEnabled();
          await expect(part("dirty", "reason")).toContainText("保存してから");
          await register("dirty").click();
          await expect(part("dirty", "done")).toBeVisible();
        } else {
          await expect(register("dirty")).toBeDisabled();
          await expect(part("dirty", "reason")).toContainText(
            "保存していない変更があります"
          );
        }

        // 撮れない作品: どの案も押せず、撮れないことを言う。
        await expect(register("blocked")).toBeDisabled();
        await expect(part("blocked", "reason")).toContainText("撮れません");

        expect(
          await option.evaluate((el) => el.scrollWidth - el.clientWidth)
        ).toBeLessThanOrEqual(0);
      }

      // B は撮った 1 枚を実行プレビューの中に小さく出し、元に戻せる。
      const readyB = trial.locator(
        '.design-trial-option[data-option="B"] [data-state="ready"]'
      );
      const confirm = readyB.locator('[data-part="done"]');
      const stage = readyB.locator('[data-part="stage"]');
      const [c, s] = [await confirm.boundingBox(), await stage.boundingBox()];
      if (c === null || s === null) throw new Error("確認が描かれていません");
      expect(c.x).toBeGreaterThanOrEqual(s.x);
      expect(c.x + c.width).toBeLessThanOrEqual(s.x + s.width);
      await confirm.getByText("元に戻す").click();
      await expect(confirm).toBeHidden();
    });

    test(`D は帯の「サムネイル」で撮影モードに出入りし、押してコマ・長押しで動きを撮り、狭い画面に収まる (${colorScheme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto("/design#trial-thumbnail-register");
      const option = page.locator(
        '#trial-thumbnail-register .design-trial-option[data-option="D"]'
      );
      const state = (key: string) => option.locator(`[data-state="${key}"]`);
      const part = (key: string, name: string) =>
        state(key).locator(`[data-part="${name}"]`);
      const control = (key: string, name: string) =>
        state(key).locator(`[data-control="${name}"]:visible`);
      const noOverflow = async () =>
        expect(
          await option.evaluate((el) => el.scrollWidth - el.clientWidth)
        ).toBeLessThanOrEqual(0);
      await expect(option.locator("[data-state]")).toHaveCount(3);

      // ふだんはプレビューの上に何も重ならない (いつも重なる B との違い)。入口は帯。
      const mode = control("ready", "mode");
      await expect(
        state("ready").locator(".tr-bar [data-control='mode']:visible")
      ).toHaveCount(1);
      await expect(mode).toBeEnabled();
      await expect(mode).toHaveAttribute("aria-label", "撮影モードに入る");
      await expect(
        part("ready", "stage").locator("label:visible, button:visible")
      ).toHaveCount(0);
      await expect(part("ready", "motion")).toContainText("動くサムネイル");

      // 入る: 枠と案内が出て、押す操作は撮影の面が受ける。同じボタンで抜ける。
      await mode.click();
      await expect(part("ready", "capture")).toBeVisible();
      await expect(part("ready", "guide")).toContainText("長押しで動き");
      await expect(control("ready", "mode")).toHaveAttribute(
        "aria-label",
        "撮影モードを抜ける"
      );
      const [capture, stage] = [
        await part("ready", "capture").boundingBox(),
        await part("ready", "stage").boundingBox(),
      ];
      if (capture === null || stage === null)
        throw new Error("撮影の面が描かれていません");
      expect(capture.width).toBeCloseTo(stage.width, 0);
      expect(capture.height).toBeCloseTo(stage.height, 0);
      await noOverflow();
      await control("ready", "mode").click();
      await expect(part("ready", "capture")).toBeHidden();

      // 押すとそのコマを撮り、モードを抜けて小さく確かめる。取り消せる。
      await control("ready", "mode").click();
      await control("ready", "shoot").click();
      const done = part("ready", "done");
      await expect(done).toBeVisible();
      await expect(done).toContainText("このコマをサムネイルにしました");
      await expect(part("ready", "done-motion")).toBeHidden();
      await expect(part("ready", "capture")).toBeHidden();
      const box = await done.boundingBox();
      if (box === null) throw new Error("確認が描かれていません");
      expect(box.x).toBeGreaterThanOrEqual(stage.x);
      expect(box.x + box.width).toBeLessThanOrEqual(stage.x + stage.width);
      await noOverflow();
      await control("ready", "undo").click();
      await expect(done).toBeHidden();

      // 長押し: 撮っている間は経過を出し、離すと動きを撮る。公開作品は動くサムネイルにも使う。
      await expect(part("ready", "sim")).toBeHidden();
      await control("ready", "mode").click();
      await control("ready", "hold").click();
      await expect(part("ready", "recording")).toBeVisible();
      await expect(part("ready", "recording")).toContainText("秒");
      await expect(part("ready", "guide")).toBeHidden();
      await noOverflow();
      await control("ready", "release").click();
      await expect(part("ready", "recording")).toBeHidden();
      await expect(done).toContainText("動き");
      await expect(part("ready", "done-motion")).toBeVisible();

      // 保存していない変更・撮れない作品では撮影モードに入れず、理由を見せる。
      for (const [key, reason] of [
        ["dirty", "保存すると撮影モードに入れます"],
        ["blocked", "撮れません"],
      ] as const) {
        await expect(
          state(key).locator(".tr-bar [data-control='mode']")
        ).toBeDisabled();
        await expect(part(key, "capture")).toHaveCount(0);
        await expect(part(key, "reason")).toContainText(reason);
      }
      await noOverflow();
    });
  }

  test("広い画面では B と D を横に並べ、撮影モードの面がプレビューを覆う", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/design#trial-thumbnail-register");
    const option = (label: string) =>
      page.locator(
        `#trial-thumbnail-register .design-trial-option[data-option="${label}"]`
      );
    const [b, d] = [
      await option("B").boundingBox(),
      await option("D").boundingBox(),
    ];
    if (b === null || d === null) throw new Error("案が描かれていません");
    expect(Math.abs(b.y - d.y)).toBeLessThanOrEqual(2);
    expect(b.x + b.width).toBeLessThanOrEqual(d.x);

    const ready = option("D").locator('[data-state="ready"]');
    await ready.locator('[data-control="mode"]:visible').click();
    await expect(ready.locator('[data-part="capture"]')).toBeVisible();
    // 広い幅では帯のボタンに文字が添わる (ADR 0110 決定 5)。
    await expect(
      ready.locator('[data-control="mode"]:visible').getByText("サムネイル")
    ).toBeVisible();
    await ready.locator('[data-control="hold"]').click();
    await expect(ready.locator('[data-part="recording"]')).toBeVisible();
    expect(
      await option("D").evaluate((el) => el.scrollWidth - el.clientWidth)
    ).toBeLessThanOrEqual(0);
  });

  test("広い画面では C の文字付きのボタンも帯からはみ出さない", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/design#trial-thumbnail-register");
    const trial = page.locator("#trial-thumbnail-register");
    // 広い幅では帯のボタンに文字が添わる (ADR 0110 決定 5)。
    await expect(
      trial
        .locator(
          '.design-trial-option[data-option="C"] [data-state="ready"] [data-control="register"]'
        )
        .getByText("保存してサムネイルにする")
    ).toBeVisible();
    for (const bar of await trial.locator(".tr-bar").all()) {
      expect(
        await bar.evaluate((el) => el.scrollWidth - el.clientWidth)
      ).toBeLessThanOrEqual(0);
    }
    for (const option of await trial.locator(".design-trial-option").all()) {
      expect(
        await option.evaluate((el) => el.scrollWidth - el.clientWidth)
      ).toBeLessThanOrEqual(0);
    }
  });
});
