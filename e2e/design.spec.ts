/**
 * 見本帳 `/design` (#571)。トークンは tokens.css を読んで並べるので、色のトークンを足した・
 * 消したときに見本帳だけが古くならないこと、部品が本物のクラスで描かれることを見る。
 */

import { readFileSync } from "node:fs";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { readDesignTokens } from "../apps/web/src/lib/ui/design-tokens";
import { setTheme } from "./theme";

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

    // テーマを変えると見本の色も変わる (値を写していない)。
    const accent = page.locator(
      '#colors [data-token="accent"] .design-swatch-chip'
    );
    await setTheme(page, "dark");
    const dark = await accent.evaluate(
      (element) => getComputedStyle(element).backgroundColor
    );
    await setTheme(page, "light");
    await expect
      .poll(() =>
        accent.evaluate((element) => getComputedStyle(element).backgroundColor)
      )
      .not.toBe(dark);
  });

  test("共通の余白は寸法の節に並び、文字を拡大すると見本も伸びる", async ({
    page,
  }) => {
    const spaces = readDesignTokens(tokensCss).filter(({ name }) =>
      name.startsWith("space-")
    );
    expect(spaces.length).toBeGreaterThan(0);
    await page.goto("/design#sizes");
    const rows = page.locator('#sizes [data-token^="space-"]');
    await expect(rows).toHaveCount(spaces.length);
    for (const size of [16, 20]) {
      await page.evaluate((px) => {
        document.documentElement.style.fontSize = `${px}px`;
      }, size);
      for (const { name, value } of spaces) {
        const row = page.locator(`#sizes [data-token="${name}"]`);
        await expect(row.locator(".design-token-value")).toHaveText(value);
        await expect(row.locator(".design-bar")).toHaveCSS(
          "width",
          `${parseFloat(value) * size}px`
        );
      }
    }
  });

  test("部品は本物のクラスで描かれ、枠と十字は SVG で引かれる", async ({
    page,
  }) => {
    await page.goto("/design");
    await expect(page.locator("#components .button-primary")).toBeVisible();
    await expect(
      page.locator("#components .design-specimen-fields .field")
    ).toHaveCount(3);
    // フォルダの一覧の見本 (#917) も札を持つので、札の見本の 3 つだけを数える。
    await expect(
      page.locator("#components .chip:not(#collection-folders-specimen *)")
    ).toHaveCount(3);
    await expect(
      page.locator("#collection-folders-specimen [data-collection-folder]")
    ).toHaveCount(3);
    await expect(page.locator("#components .drawer-head")).toHaveCSS(
      "height",
      "44px"
    );
    const frame = page.locator("#design-frame > svg.frame");
    await expect(frame.locator(".frame-line")).toHaveCount(4);
    await expect(frame.locator(".frame-cross")).toHaveCount(4);
  });

  test("試行の節は目次から辿れ、面ごとに案と面の Issue へのリンクを持つ (#603)", async ({
    page,
  }) => {
    await page.goto("/design");
    await expect(page.locator('.design-toc a[href="#trials"]')).toHaveText(
      "試行"
    );
    await expect(page.locator("#trials h2")).toHaveText("試行");

    // 案は components/design-trials/ に 1 面 1 ファイルで置き、選んだら消す (ADR 0114)。
    // 並べていない時期もあるので、無ければ空の表示、あれば面ごとの形を見る。比べるときは
    // 2 つ以上、決めた案を実装の前に触って確かめるとき (#943) は 1 つだけ並ぶ。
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
      ).toBeGreaterThanOrEqual(1);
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
    await setTheme(page, colorScheme);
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

test.describe("Cast の出力窓の合図 (#1079)", () => {
  const trial = "#trial-cast-cue";
  const outputSettings = "#trial-cast-console [data-view=outputs]";
  const storageKey = "p5stage:design:cast-cue";
  test("出力で選んだ演出を記憶し、全画面で別の演出を試しても変えない", async ({
    page,
  }) => {
    await page.goto("/design#trial-cast-console");
    const open = page.locator("#trial-cast-console [data-control=outputs]");
    const panel = page.locator(outputSettings);
    const select = panel.getByLabel("幕間の演出");
    await open.click();
    await expect(select.locator("option")).toHaveCount(5);
    await page.locator("#trial-cast-console [data-control=blackout]").click();
    await expect(
      panel.getByRole("button", { name: "全画面で試す" })
    ).toBeDisabled();
    await page.locator("#trial-cast-console [data-control=blackout]").click();
    await select.selectOption({ label: "星群" });
    await panel.getByRole("button", { name: "全画面で試す" }).click();
    const screen = page.locator(trial + " [data-screen]");
    await expect(screen.locator("[data-cue=D] canvas")).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await expect(screen.locator("[data-cue=E] canvas")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(screen).toBeHidden();
    await page.reload();
    await open.click();
    await expect(select).toHaveValue("stars");
    const gallery = page.locator(trial);
    await expect(gallery.getByRole("radio", { name: /星群/ })).toBeChecked();
    await gallery.getByRole("radio", { name: /等高線/ }).check();
    await expect(select).toHaveValue("contours");
    await page.reload();
    await expect(gallery.getByRole("radio", { name: /等高線/ })).toBeChecked();
  });

  test("無効な保存値なら幕間に戻り、保存できない場合もその場で選べる", async ({
    page,
  }) => {
    await page.addInitScript((key) => {
      localStorage.setItem(key, "obsolete");
      const save = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k === key) throw new DOMException("blocked", "QuotaExceededError");
        save.call(this, k, v);
      };
    }, storageKey);
    await page.goto("/design" + trial);
    const root = page.locator(trial);
    await expect(root.getByRole("radio", { name: /幕間/ })).toBeChecked();
    await root.getByRole("radio", { name: /星群/ }).check();
    await expect(root.getByText(/このページを開いている間/)).toBeVisible();
    await expect(page.locator(outputSettings + " select")).toHaveValue("stars");
    await page.reload();
    await expect(root.getByRole("radio", { name: /幕間/ })).toBeChecked();
  });

  test("星群と等高線は動き、動きを減らす設定では絵を保って静止する", async ({
    page,
  }) => {
    await page.goto("/design" + trial);
    for (const canvas of await page
      .locator(trial + " [data-option] canvas")
      .all()) {
      await canvas.scrollIntoViewIfNeeded();
      const frame = () =>
        canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL());
      await expect
        .poll(async () => (await frame()).length)
        .toBeGreaterThan(3000);
      const start = await frame();
      await expect.poll(async () => (await frame()) !== start).toBe(true);
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    const images = page.locator(trial + " [data-option] canvas");
    await expect(images).toHaveCount(2);
    const waitFrames = () =>
      page.evaluate(async () => {
        for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
      });
    await waitFrames();
    const frames = () =>
      images.evaluateAll((els) =>
        els.map((el) => (el as HTMLCanvasElement).toDataURL())
      );
    const stills = await frames();
    expect(stills.every((frame) => frame.length > 3000)).toBe(true);
    await waitFrames();
    expect(await frames()).toEqual(stills);
  });

  test("画面の出入りがまとめて届いても、星群と等高線を描く", async ({
    page,
  }) => {
    // 重い端末では「外」「内」の 2 件が 1 度に届く。どの知らせにも、前に古い「外」を足して再現する。
    await page.addInitScript(() => {
      const Original = window.IntersectionObserver;
      window.IntersectionObserver = class extends Original {
        constructor(
          callback: IntersectionObserverCallback,
          options?: IntersectionObserverInit
        ) {
          super((entries, observer) => {
            const batch = entries.flatMap((entry) => [
              { target: entry.target, isIntersecting: false },
              entry,
            ]);
            callback(batch as IntersectionObserverEntry[], observer);
          }, options);
        }
      };
    });
    await page.goto("/design" + trial);
    for (const canvas of await page
      .locator(trial + " [data-option] canvas")
      .all()) {
      await canvas.scrollIntoViewIfNeeded();
      await expect
        .poll(() =>
          canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL().length)
        )
        .toBeGreaterThan(3000);
    }
  });

  test("各案から全画面に入り、操作部を映さずに案と状態を切り替える", async ({
    page,
  }) => {
    await page.goto("/design" + trial);
    const root = page.locator(trial);
    const screen = root.locator("[data-screen]");
    const options = root.locator("[data-option]");
    await expect(options).toHaveCount(5);
    for (const [index, label] of ["A", "B", "C", "D", "E"].entries()) {
      const button = options.nth(index).getByRole("button");
      await button.click();
      await expect(screen).toHaveJSProperty(
        "clientWidth",
        page.viewportSize()!.width
      );
      await expect
        .poll(() =>
          page.evaluate(() =>
            document.fullscreenElement?.hasAttribute("data-screen")
          )
        )
        .toBe(true);
      await expect(screen.locator("[data-cue]")).toHaveAttribute(
        "data-cue",
        label
      );
      await expect(screen).toHaveText("");
      await page.keyboard.press("ArrowRight");
      await expect(screen.locator("[data-cue]")).toHaveAttribute(
        "data-cue",
        ["B", "C", "D", "E", "A"][index]!
      );
      await page.keyboard.press("ArrowLeft");
      await expect(screen.locator("[data-cue]")).toHaveAttribute(
        "data-cue",
        label
      );
      await page.keyboard.press("Space");
      await expect(screen.locator(".cue-signal")).toHaveCSS("opacity", "0");
      await page.keyboard.press("Space");
      await expect(screen.locator(".cue-signal")).toHaveCSS("opacity", "1");
      await page.keyboard.press("b");
      await expect(screen.locator(".cue-cover")).toBeVisible();
      await page.keyboard.press("b");
      await expect(screen.locator(".cue-cover")).toBeHidden();
      await page.evaluate(() => document.exitFullscreen());
      await expect(screen).toBeHidden();
      await expect(button).toBeFocused();
    }
  });

  test("全画面を使えない端末でも左右と中央のタップで比較を終えられる", async ({
    page,
  }) => {
    await page.addInitScript(() =>
      Object.defineProperty(document, "fullscreenEnabled", { value: false })
    );
    await page.setViewportSize({ width: 390, height: 700 });
    await page.goto("/design" + trial);
    const root = page.locator(trial);
    await root.locator('[data-option="A"] button').click();
    const screen = root.locator("[data-screen]");
    await expect(screen).toBeVisible();
    expect(await screen.boundingBox()).toEqual({
      x: 0,
      y: 0,
      width: 390,
      height: 700,
    });
    await screen.click({ position: { x: 20, y: 300 } });
    await expect(screen.locator('[data-cue="E"] canvas')).toBeVisible();
    await screen.click({ position: { x: 370, y: 300 } });
    await expect(screen.locator('[data-cue="A"] .cue-echo')).toBeVisible();
    await screen.click();
    await expect(screen).toBeHidden();
  });

  test("狭い画面で静止した印と対処を残し、非表示を解除すると消す", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/design" + trial);
    const root = page.locator(trial);
    const status = root.getByRole("status");
    await expect(status).toContainText("エディタのタブを開いてください");
    expect(
      await root.evaluate((el) => el.scrollWidth - el.clientWidth)
    ).toBeLessThanOrEqual(0);
    const samples = root.locator("[data-option] [data-cue]");
    await expect(samples).toHaveCount(5);
    for (const sample of await samples.all()) {
      await expect(sample.locator(".cue-mark")).toBeVisible();
      expect(
        await sample.evaluate(
          (el) => el.getAnimations({ subtree: true }).length
        )
      ).toBe(0);
    }
    await root.getByLabel("エディタが非表示").uncheck();
    await expect(status).not.toContainText("開いてください");
    for (const signal of await samples.locator(".cue-signal").all()) {
      await expect(signal).toHaveCSS("opacity", "0");
    }
  });
});

test.describe("cast の上演の操作画面の案 D (#943)", () => {
  /** 見本の部品を、`data-part` / `data-control` の名前で引く。 */
  const castConsole = (page: Page) => {
    const trial = page.locator("#trial-cast-console");
    return {
      trial,
      part: (name: string) => trial.locator(`[data-part="${name}"]`),
      control: (name: string) => trial.locator(`[data-control="${name}"]`),
      state: (name: string) => trial.locator(`[data-state="${name}"]`),
      corner: (name: string) => trial.locator(`[data-corner="${name}"]`),
    };
  };
  const overflow = (target: Locator) =>
    target.evaluate((el) => el.scrollWidth - el.clientWidth);

  for (const colorScheme of ["light", "dark"] as const) {
    test(`テーマにかかわらず墨で出て、状態を帯に出し、狭い画面に収まる (${colorScheme})`, async ({
      page,
    }) => {
      await setTheme(page, colorScheme);
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto("/design#trial-cast-console");
      const { trial, part, control, state } = castConsole(page);
      await expect(part("frame")).toHaveCSS(
        "background-color",
        "rgb(11, 11, 12)"
      );
      await expect(part("frame")).toHaveCSS("color", "rgb(242, 242, 238)");
      await expect(part("credit")).toContainText("tidal-glow");
      await expect(part("credit")).toContainText("mika");

      await expect(part("band")).toContainText("準備済み");
      await expect(part("offline")).toBeHidden();
      for (const name of ["unready", "offline", "updated"]) {
        await state(name).check();
        await expect(part(name)).toBeVisible();
      }
      await expect(part("ready")).toBeHidden();
      await expect(part("online")).toBeHidden();

      for (const view of ["outputs", "mapping"]) {
        await control(view).click();
        await expect(part("surface")).toBeVisible();
        await expect(control("blackout")).toBeVisible();
        expect(
          await overflow(trial.locator(".design-trial-option"))
        ).toBeLessThanOrEqual(0);
        expect(await overflow(part("bar"))).toBeLessThanOrEqual(0);
      }
    });
  }

  test("半分の幅ではバーの文字を畳み、ブラックアウトと状態は残す", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/design#trial-cast-console");
    const { trial, part, control } = castConsole(page);
    const text = control("mapping").getByText("マッピング");
    await expect(text).toBeVisible();

    await trial.locator('input[value="half"]').check();
    await expect(text).toBeHidden();
    await expect(control("mapping")).toHaveAccessibleName("マッピング");
    await expect(control("outputs")).toContainText("1/2");
    await expect(control("blackout")).toContainText("ブラックアウト");
    await expect(part("band")).toBeVisible();
    expect(await overflow(part("bar"))).toBeLessThanOrEqual(0);
    // バーは 1 段のまま (ブラックアウトが次の段へ落ちない)。
    await expect(part("bar")).toHaveCSS("height", "44px");
  });

  test("ブラックアウトは編集面を開いていても帯で分かり、解くと戻る", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/design#trial-cast-console");
    const { part, control } = castConsole(page);
    await control("outputs").click();
    await control("blackout").click();
    await expect(part("cover")).toBeVisible();
    await expect(part("surface")).toBeVisible();
    await expect(part("band")).toContainText("ブラックアウト中");
    await expect(control("blackout")).toContainText("黒を解く");
    await control("blackout").click();
    await expect(part("cover")).toBeHidden();
    await expect(part("black")).toBeHidden();
    await expect(control("blackout")).toContainText("ブラックアウト");
  });

  test("キーは画面の中にフォーカスがあるときだけ効き、マッピング中の矢印は四隅を動かす", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/design#trial-cast-console");
    const { trial, part, control, state, corner } = castConsole(page);

    // 画面の外 (見本の状態) では効かない。
    await state("offline").focus();
    await page.keyboard.press("b");
    await page.keyboard.press("ArrowRight");
    await expect(part("cover")).toBeHidden();
    await expect(part("count")).toHaveText("1 / 3");

    // ボタンをポインタで押した後の Space は、押したボタンではなく再生 / 一時停止に効く。
    await control("next").click();
    await expect(part("count")).toHaveText("2 / 3");
    const scrollY = await page.evaluate(() => window.scrollY);
    await page.keyboard.press("Space");
    await expect(control("play")).toHaveAccessibleName("再生");
    await expect(part("paused")).toBeVisible();
    await expect(part("count")).toHaveText("2 / 3");
    await page.keyboard.press("ArrowLeft");
    await expect(part("count")).toHaveText("1 / 3");
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);

    // 修飾キー付きと押しっぱなしでは切り替わらない。
    await page.keyboard.press("Shift+B");
    await expect(part("cover")).toBeHidden();
    await page.keyboard.down("b");
    await page.keyboard.down("b");
    await page.keyboard.up("b");
    await expect(part("cover")).toBeVisible();
    await page.keyboard.press("b");
    await expect(part("cover")).toBeHidden();

    // マッピングを開いている間、矢印は選んだ隅を 1px 動かし、演目は替わらない。
    await control("mapping").click();
    await corner("topRight").click();
    const x = trial.locator('[data-axis="x"]');
    const before = Number(await x.inputValue());
    await page.keyboard.press("ArrowLeft");
    await expect(x).toHaveValue(String(before - 1));
    await expect(part("count")).toHaveText("1 / 3");

    // 入力欄の中では、どのキーも欄に渡す。
    await x.focus();
    await page.keyboard.press("b");
    await page.keyboard.press("Space");
    await expect(part("cover")).toBeHidden();
    await expect(control("play")).toHaveAccessibleName("再生");
  });

  test("編集面はキーボードで開くと中へ、Esc で閉じると開いたボタンへフォーカスが移る", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/design#trial-cast-console");
    const { trial, part, control } = castConsole(page);
    await control("mapping").focus();
    await page.keyboard.press("Enter");
    await expect(control("mapping")).toHaveAttribute("aria-expanded", "true");
    await expect(trial.locator('[data-activity="mapping"]')).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(part("surface")).toBeHidden();
    await expect(control("mapping")).toHaveAttribute("aria-expanded", "false");
    await expect(control("mapping")).toBeFocused();
  });
});

test.describe("コレクションのフォルダの一覧 (#917 / ADR 0140)", () => {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`部品の見本が題・受付の状態・件数・縮小画・作業中の人数を出し、狭い画面に収まる (${colorScheme})`, async ({
      page,
    }) => {
      await setTheme(page, colorScheme);
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto("/design#collection-folders-h");
      // 試行は消した (確定した部品だけが残る — ADR 0114)。コレクションのページの試行も、
      // 大きく見る枠 (#918) を実装して消した。
      await expect(page.locator("#trial-collection-folders")).toHaveCount(0);
      await expect(page.locator("#trial-collection-page")).toHaveCount(0);
      const specimen = page.locator("#collection-folders-specimen");
      const folders = specimen.locator("[data-collection-folder]");
      await expect(folders).toHaveCount(3);
      const first = folders.first();
      await expect(first.locator("[data-folder-title]")).toHaveText(
        "第 5 回 円と反復"
      );
      await expect(first.locator("[data-deadline-chip]")).toHaveText("受付中");
      await expect(first.locator("[data-folder-count]")).toHaveText("9 作品");
      await expect(first.locator("[data-folder-working]")).toHaveText(
        "3 人が作業中"
      );
      await expect(first.locator(".folder-thumb")).toHaveCount(4);
      await expect(first.locator("[data-folder-more]")).toHaveText("+5");
      // 作業中が居ない・作品が無いフォルダには、人数も縮小画も出さない。
      const empty = folders.nth(1);
      await expect(empty.locator("[data-folder-working]")).toHaveCount(0);
      await expect(empty.locator(".folder-thumb")).toHaveCount(0);
      await expect(empty).toContainText("まだ作品はありません");
      await expect(empty.locator("[data-folder-when]")).toContainText(
        "受付開始"
      );
      expect(
        await specimen.evaluate((el) => el.scrollWidth - el.clientWidth)
      ).toBeLessThanOrEqual(0);
    });
  }
});

test.describe("メニュー (ADR 0154)", () => {
  /** HTML に描くメニュー (static) と JS が組むメニュー (dynamic) の開閉ボタンとパネル。 */
  const menu = (page: Page, kind: "static" | "dynamic") => ({
    toggle: page.locator(`#design-menu-${kind} > button`),
    panel: page.locator(`#design-menu-${kind}-panel`),
  });
  const isOpen = (panel: Locator) =>
    panel.evaluate((el) => el.matches(":popover-open"));
  const displayed = (panel: Locator) =>
    panel.evaluate((el) => getComputedStyle(el).display !== "none");

  for (const kind of ["static", "dynamic"] as const) {
    test(`${kind}: 開閉はブラウザの popover に任せ、閉じる側は短く薄くして消える`, async ({
      page,
    }) => {
      await page.goto("/design#menu-h");
      const { toggle, panel } = menu(page, kind);

      // 開閉ボタンの状態は、開閉と同じ瞬間に変わる (`beforetoggle`。`toggle` は後から届く)。
      const atOnce = await panel.evaluate((el: HTMLElement) => {
        const button = document.querySelector(
          `[popovertarget="${el.id}"], [aria-controls="${el.id}"]`
        );
        el.showPopover();
        const opened = button?.getAttribute("aria-expanded");
        el.hidePopover();
        return [opened, button?.getAttribute("aria-expanded")];
      });
      expect(atOnce).toEqual(["true", "false"]);
      await expect
        .poll(() => displayed(panel), { timeout: 1000, intervals: [20] })
        .toBe(false);

      await toggle.click();
      expect(await isOpen(panel)).toBe(true);
      await expect(toggle).toHaveClass(/is-active/);
      // 枠は SVG (drawFrame) で、パネルは開閉ボタンの下に出る。見本の開閉ボタンは左に
      // 寄っているので、右端をそろえると左がはみ出す。そのときは画面の内側へ寄せる。
      const frame = panel.locator(":scope > svg.frame");
      await expect(frame.locator(".frame-line")).toHaveCount(4);
      await expect(frame.locator(".frame-cross")).toHaveCount(0);
      await expect(panel).toBeVisible();
      const [panelBox, toggleBox] = await Promise.all([
        panel.boundingBox(),
        toggle.boundingBox(),
      ]);
      expect(panelBox!.y).toBeGreaterThan(toggleBox!.y + toggleBox!.height);
      expect(panelBox!.x).toBeGreaterThan(0);

      // Esc で閉じ、開閉ボタンへ戻る。閉じる側は待たせない (200ms で薄くし終えて消える。
      // 遅い CI の揺れを見込んで 600ms を上限にする)。
      const closedAt = Date.now();
      await page.keyboard.press("Escape");
      expect(await isOpen(panel)).toBe(false);
      await expect(toggle).toBeFocused();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect
        .poll(() => displayed(panel), { timeout: 1000, intervals: [20] })
        .toBe(false);
      expect(Date.now() - closedAt).toBeLessThan(600);

      // キーボードで開くと、次の Tab で最初の項目へ入る。
      await toggle.press("Enter");
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press("Tab");
      await expect(panel.locator(".menu-item").first()).toBeFocused();

      // 押せない所 (注記・見出し) を押しても閉じない。
      await panel.locator(".menu-heading").click();
      expect(await isOpen(panel)).toBe(true);

      // 外側を押すと閉じる (light dismiss)。
      await page.mouse.click(4, 4);
      expect(await isOpen(panel)).toBe(false);

      // 項目を押すと閉じる。
      await toggle.click();
      await panel.locator(".menu-item:not(:disabled)").nth(1).click();
      expect(await isOpen(panel)).toBe(false);

      // Tab で器の外へ出ると閉じる (最後の項目の次へ)。
      await toggle.click();
      await panel.locator(".menu-item").last().focus();
      await page.keyboard.press("Tab");
      await expect(toggle).toHaveAttribute("aria-expanded", "false");

      // 実行 iframe の上を押したときのように、窓からフォーカスが外れても閉じる。
      await toggle.click();
      await page.evaluate(() => window.dispatchEvent(new Event("blur")));
      expect(await isOpen(panel)).toBe(false);
    });
  }

  test("十字の長さを変えてもメニューの位置と最大高さを保つ", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto("/design#menu-h");
    const { toggle, panel } = menu(page, "dynamic");
    await toggle.click();
    await expect(panel).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    const layout = () =>
      panel.evaluate((element) => {
        const { x, y } = element.getBoundingClientRect();
        return {
          x,
          y,
          maxHeight: parseFloat(getComputedStyle(element).maxHeight),
        };
      });
    // toggle で表示後の幅を測り直すまで、右端をそろえたパネルは左にはみ出す。
    // この幅では画面の左端から半単位内側に補正される (ADR 0154)。
    await expect.poll(async () => (await layout()).x).toBeCloseTo(4, 1);
    const before = await layout();
    const bottom = await toggle.evaluate(
      (el) => el.getBoundingClientRect().bottom
    );
    expect(before.y - bottom).toBeCloseTo(10.5, 1);
    expect(390 - before.y - before.maxHeight).toBeCloseTo(4, 1);

    await panel.evaluate((el) => el.style.setProperty("--cross", "41px"));
    await expect(panel).toHaveCSS("--cross", "41px");
    expect(await layout()).toEqual(before);
  });

  test("HTML に描く項目と JS が組む項目は、同じ入力から同じ形になる", async ({
    page,
  }) => {
    await page.goto("/design#menu-h");
    /** 項目の中身の形 (子の要素・クラス・読み上げから外すか・アイコンの SVG・文字)。 */
    const shape = (panel: Locator, label: string) =>
      panel.evaluate((root, name) => {
        const item = Array.from(root.querySelectorAll(".menu-item")).find(
          (candidate) =>
            candidate.querySelector(".menu-item-label")?.textContent?.trim() ===
            name
        );
        if (item === undefined) throw new Error(`${name} がありません`);
        return Array.from(item.children).map((child) => ({
          tag: child.tagName,
          className: child.className,
          ariaHidden: child.getAttribute("aria-hidden"),
          svg: child.querySelector("svg")?.outerHTML ?? null,
          text: child.querySelector("svg") ? "" : child.textContent?.trim(),
        }));
      }, label);
    for (const label of ["自分の作品", "設定", "ログアウト"]) {
      expect(await shape(menu(page, "dynamic").panel, label)).toEqual(
        await shape(menu(page, "static").panel, label)
      );
    }
  });

  test("動きを減らす設定では、開くときも閉じるときも動かない", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/design#menu-h");
    const { toggle, panel } = menu(page, "dynamic");
    await toggle.click();
    await expect(panel).toBeVisible();
    expect(
      await panel.evaluate((el) => el.getAnimations({ subtree: true }).length)
    ).toBe(0);
    await page.keyboard.press("Escape");
    expect(await displayed(panel)).toBe(false);
  });
});

test("マッピングの編集画面の 3 案は、どの絵で選んでも同じ割り当てを指す (#1396)", async ({
  page,
}) => {
  await page.goto("/design#trial-cast-mapping");
  await expect(page.locator("[data-cast-mapping]")).toHaveCount(3);
  const sample = page.locator('[data-cast-mapping="B"]');
  const floor = sample.getByRole("button", { name: "床", exact: true });
  await expect(sample.locator('[data-front="floor"]')).toBeHidden();
  await sample
    .locator('[data-pane="stage"] [data-assign="floor"] .cm-mark')
    .click();
  await expect(floor).toHaveAttribute("aria-pressed", "true");
  await expect(sample.locator('[data-front="floor"]')).toBeVisible();
  await expect(sample.locator(".cm-fields input").nth(2)).toHaveValue("1080");

  const tabs = page.locator('[data-cast-mapping="C"]');
  await expect(tabs.locator('[data-pane="output"]')).toBeHidden();
  await tabs.getByRole("button", { name: "出力", exact: true }).click();
  await expect(tabs.locator('[data-pane="output"]')).toBeVisible();
  await expect(tabs.locator('[data-pane="surface"]')).toBeHidden();
});
