/**
 * 見本帳の「プロフィールの見た目」の案 (#492 / #949)。どの案も、読みにくい色を保存させないこと、
 * 作者の値が本文の外に出ないこと、見出しの作品の出し入れだけを見る。値の形と計算は
 * `apps/web/test/profile-theme.test.ts`。案を選んで試行を消すときに一緒に消す。
 */

import { expect, test, type Locator, type Page } from "@playwright/test";
import { setTheme } from "./theme";

const LABELS = ["A", "B", "C"] as const;
type Label = (typeof LABELS)[number];

async function openOption(page: Page, label: Label): Promise<Locator> {
  await setTheme(page, "light");
  await page.goto("/design#trial-profile-look");
  const option = page.locator(
    `#trial-profile-look .design-trial-option[data-option="${label}"]`
  );
  // スクリプトが値を当て終わるまで待つ。
  await expect(option.locator('[data-color="light.bg"]')).toHaveValue(
    "#fbf4ea"
  );
  return option;
}

const part = (option: Locator, name: string) =>
  option.locator(`[data-part="${name}"]`);
const control = (option: Locator, name: string) =>
  option.locator(`[data-control="${name}"]`);
const view = (option: Locator, name: "author" | "visitor") =>
  option.locator(`input[value="${name}"]`);

/** その値を直す欄。案 A は印を押し、案 C は畳みを開いてから触る。 */
async function field(
  option: Locator,
  label: Label,
  name: string,
  selector: string
): Promise<Locator> {
  if (label === "A") await option.locator(`[data-edit="${name}"]`).click();
  if (label === "C" && name !== "headline") {
    const fields = part(option, "fields");
    if ((await fields.getAttribute("open")) === null) {
      await fields.locator("summary").click();
    }
  }
  const target = option.locator(selector);
  await expect(target).toBeVisible();
  return target;
}

const ground = (target: Locator) =>
  target.evaluate((element) => getComputedStyle(element).backgroundColor);
const ink = (target: Locator) =>
  target.evaluate((element) => getComputedStyle(element).color);

const SAVED_BG = "rgb(251, 244, 234)";

for (const label of LABELS) {
  test.describe(`プロフィールの見た目の案 ${label} (#492)`, () => {
    test("読みにくい色は保存できず、直し方のとおりにすると保存できる", async ({
      page,
    }) => {
      const option = await openOption(page, label);
      const save = control(option, "save");
      const issue = option.locator('[data-issue="light.fg"]');
      await expect(save).toBeDisabled();

      const fg = await field(option, label, "fg", '[data-color="light.fg"]');
      await fg.fill("#c0b8a8");
      await expect(issue).toContainText("明の文字");
      await expect(issue).toContainText("1.8:1");
      await expect(fg).toHaveAttribute("aria-invalid", "true");
      await expect(save).toBeDisabled();
      await expect(part(option, "status")).toContainText("保存できません");

      // 見ている人には、保存してある値のまま出る。
      await view(option, "visitor").check();
      expect(await ink(part(option, "body"))).toBe("rgb(51, 33, 26)");
      await view(option, "author").check();

      await issue.getByRole("button").click();
      await expect(issue).toBeHidden();
      await expect(fg).toBeFocused();
      await expect(fg).not.toHaveAttribute("aria-invalid");
      await save.click();
      await expect(part(option, "status")).toContainText("保存しました");
      const fixed = await ink(part(option, "body"));
      await view(option, "visitor").check();
      expect(await ink(part(option, "body"))).toBe(fixed);
    });

    test("見えていない側の明暗が読みにくくても保存できず、直す欄へ移れる", async ({
      page,
    }) => {
      const option = await openOption(page, label);
      await option.locator('input[value="dark"]').check();
      const accent = await field(
        option,
        label,
        "accent",
        '[data-color="dark.accent"]'
      );
      await accent.fill("#5a3020");
      await option.locator('input[value="light"]').check();
      // 明と暗を並べるのは案 B だけ。
      await expect(accent).toBeVisible({ visible: label === "B" });
      const issue = option.locator('[data-issue="dark.accent"]');
      await expect(issue).toContainText("暗の主色");
      await expect(control(option, "save")).toBeDisabled();
      await issue.getByRole("button").click();
      await expect(accent).toBeFocused();
      await expect(control(option, "save")).toBeEnabled();
    });

    test("値は本文だけに効き、「作者のテーマを使わない」で本文もサイトの色に戻る", async ({
      page,
    }) => {
      const option = await openOption(page, label);
      await view(option, "visitor").check();
      const outside = ["header", "guard", "footer"].map((name) =>
        part(option, name)
      );
      const inks = () => Promise.all(outside.map(ink));
      const before = await inks();
      const site = await ground(part(option, "screen"));
      expect(await ground(part(option, "body"))).toBe(SAVED_BG);
      expect(site).not.toBe(SAVED_BG);

      await view(option, "author").check();
      const bg = await field(option, label, "bg", '[data-color="light.bg"]');
      await bg.fill("#ffe0e0");
      await control(option, "save").click();
      await view(option, "visitor").check();
      expect(await ground(part(option, "body"))).toBe("rgb(255, 224, 224)");
      expect(await ground(part(option, "screen"))).toBe(site);
      expect(await inks()).toEqual(before);

      await control(option, "ignore").check();
      expect(await ground(part(option, "body"))).toBe(site);
      await expect(part(option, "body").locator(".pl-avatar")).toHaveCSS(
        "border-radius",
        "0px"
      );
      // 見出しの作品はテーマではないので残る。
      await expect(part(option, "headline")).toBeVisible();
    });

    test("見出しの作品は、置かない・出せないときはふつうの見出しになり、動きを減らす設定では止まる", async ({
      page,
    }) => {
      const option = await openOption(page, label);
      const headline = part(option, "headline");
      await expect(headline).toContainText("円と波");
      await expect(headline).toHaveAttribute("data-motion", "playing");
      await control(option, "reduced").check();
      await expect(headline).toHaveAttribute("data-motion", "still");
      await control(option, "reduced").uncheck();
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(headline).toHaveAttribute("data-motion", "still");

      await control(option, "unavailable").check();
      await expect(headline).toBeHidden();
      await expect(part(option, "headline-notice")).toBeVisible();
      await control(option, "unavailable").uncheck();
      await expect(headline).toBeVisible();

      const choice = await field(
        option,
        label,
        "headline",
        '[data-control="headline"]'
      );
      await choice.selectOption({ label: "夜の点描" });
      await expect(headline).toContainText("夜の点描");
      await choice.selectOption({ label: "置かない" });
      await expect(headline).toBeHidden();
      await expect(part(option, "headline-notice")).toBeHidden();
    });

    test("広い幅でも狭い幅でも、枠からはみ出さない", async ({ page }) => {
      const option = await openOption(page, label);
      const overflow = () =>
        option.evaluate((root) =>
          [root, ...root.querySelectorAll(".pl-work, .pl-screen, .pl-settings")]
            .map((element) => element.scrollWidth - element.clientWidth)
            .filter((extra) => extra > 0)
        );
      if (label === "C")
        await part(option, "fields").locator("summary").click();
      for (const width of [1280, 360]) {
        await page.setViewportSize({ width, height: 800 });
        for (const size of ["wide", "narrow"]) {
          await option.locator(`input[value="${size}"]`).check();
          expect(await overflow(), `${width} / ${size}`).toEqual([]);
        }
      }
    });
  });
}

test("案 C の組み合わせは、どれも読める色で保存できる (#492)", async ({
  page,
}) => {
  const option = await openOption(page, "C");
  const presets = option.locator("[data-preset]");
  await expect(presets).toHaveCount(5);
  for (const preset of await presets.all()) {
    await preset.check();
    await expect(preset).toBeChecked();
    await expect(option.locator("[data-issue]:visible")).toHaveCount(0);
  }
  await expect(control(option, "save")).toBeEnabled();
});

test("見本の絵と色の上書きは、本体の CSP を破らない (#492)", async ({
  page,
}) => {
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      document.documentElement.dataset.cspViolation = event.effectiveDirective;
    });
  });
  const option = await openOption(page, "C");
  await option.locator("[data-preset]").first().check();
  await expect
    .poll(() =>
      part(option, "headline-image").evaluate(
        (image) => (image as HTMLImageElement).naturalWidth
      )
    )
    .toBeGreaterThan(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-csp-violation");
});
