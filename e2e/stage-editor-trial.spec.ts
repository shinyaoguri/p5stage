/**
 * 見本帳のステージエディタの案 (#906 / #944)。A と B が同じ値を扱い、場面の切り替え・出力の
 * 増減・保存の失敗で入力が壊れないことだけを見る。案を選んで試行を消すときに一緒に消す。
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

async function openOption(page: Page, label: "A" | "B"): Promise<Locator> {
  await page.goto("/design#trial-stage-editor");
  const option = page.locator(
    `#trial-stage-editor .design-trial-option[data-option="${label}"]`
  );
  await expect(option.locator('[data-part="title"]')).toHaveText(
    "ステージを作る"
  );
  return option;
}

const part = (option: Locator, name: string) =>
  option.locator(`[data-part="${name}"]`);
const control = (option: Locator, name: string) =>
  option.locator(`[data-control="${name}"]`);
const scene = (option: Locator, name: string) =>
  option.locator(`input[value="${name}"]`);
const sizes = (option: Locator) => option.locator('[data-part="tile-size"]');

/** 出力 1 つ分の欄。B は略図で選んでからインスペクタで触る。 */
async function fieldsOf(
  option: Locator,
  label: "A" | "B",
  at: number
): Promise<Locator> {
  if (label === "A") return option.locator("tr[data-output]").nth(at);
  await option.locator("button[data-tile]").nth(at).click();
  return part(option, "inspector");
}

const FULL_HD = "1920×1080";

for (const label of ["A", "B"] as const) {
  test.describe(`ステージエディタの案 ${label} (#906)`, () => {
    test("4 つの場面が、それぞれの名前・公開範囲・出力で始まる", async ({
      page,
    }) => {
      const option = await openOption(page, label);
      const name = control(option, "name");
      const visibility = control(option, "visibility");

      await expect(name).toHaveValue("");
      await expect(visibility).toHaveValue("unlisted");
      await expect(sizes(option)).toHaveText([FULL_HD]);
      // 最後の 1 つは消せない。
      await expect(control(option, "remove")).toBeDisabled();

      await scene(option, "edit").check();
      await expect(part(option, "title")).toHaveText("ステージを編集");
      await expect(name).toHaveValue("教室の壁 2 面");
      await expect(visibility).toHaveValue("public");
      await expect(sizes(option)).toHaveText([FULL_HD, FULL_HD]);

      await scene(option, "copy").check();
      await expect(part(option, "title")).toHaveText("ステージを作る");
      await expect(part(option, "source")).toContainText("mika");
      await expect(visibility).toHaveValue("unlisted");
      await expect(sizes(option)).toHaveText([FULL_HD, FULL_HD, "1024×768"]);

      // 直した値は場面をやり直すと戻る。
      await name.fill("自分の体育館");
      await control(option, "reset").click();
      await expect(name).toHaveValue("体育館の壁 3 面");
    });

    test("出力を足し引きしても、残りの出力の解像度は動かない", async ({
      page,
    }) => {
      const option = await openOption(page, label);
      await scene(option, "edit").check();
      const second = await fieldsOf(option, label, 1);
      await second.locator('[data-edge="width"]').fill("1280");
      await second.locator('[data-edge="height"]').fill("800");
      await expect(sizes(option)).toHaveText([FULL_HD, "1280×800"]);
      await expect(part(option, "status")).toHaveText("未保存の変更があります");

      await control(option, "add").click();
      await expect(sizes(option)).toHaveText([FULL_HD, "1280×800", FULL_HD]);
      const third = await fieldsOf(option, label, 2);
      await expect(third.locator('[data-edge="width"]')).toHaveValue("1920");

      const first = await fieldsOf(option, label, 0);
      await first.locator('[data-control="remove"]').click();
      await expect(sizes(option)).toHaveText(["1280×800", FULL_HD]);
      const moved = await fieldsOf(option, label, 0);
      await expect(moved.locator('[data-edge="width"]')).toHaveValue("1280");
    });

    test("保存に失敗したら入力を残して Cast へ進まず、直れば同じステージで進む", async ({
      page,
    }) => {
      const option = await openOption(page, label);
      await scene(option, "cast").check();
      await control(option, "name").fill("理科室の壁");
      await control(option, "fail").check();
      await control(option, "save-and-cast").click();

      await expect(part(option, "save-error")).toContainText(
        "保存できませんでした"
      );
      await expect(part(option, "cast")).toBeHidden();
      await expect(control(option, "name")).toHaveValue("理科室の壁");
      await expect(sizes(option)).toHaveText([FULL_HD, "1280×800"]);
      await expect(part(option, "status")).toHaveText("未保存の変更があります");

      await control(option, "fail").uncheck();
      await control(option, "save-and-cast").click();
      await expect(part(option, "cast")).toBeVisible();
      await expect(part(option, "cast-title")).toHaveText("理科室の壁");
      await expect(part(option, "cast-title")).toBeFocused();
      await expect(part(option, "cast-outputs").locator("li")).toHaveText([
        `出力 1 ${FULL_HD}`,
        "出力 2 1280×800",
      ]);
      await control(option, "back").click();
      await expect(part(option, "status")).toHaveText("保存しました");
    });

    test("名前や解像度が誤っていれば保存せず、直す欄へ移る", async ({
      page,
    }) => {
      const option = await openOption(page, label);
      const name = control(option, "name");
      await control(option, "save").click();
      await expect(name).toBeFocused();
      await expect(name).toHaveAccessibleDescription("名前を入れてください");

      await name.fill("廊下");
      await control(option, "add").click();
      const second = await fieldsOf(option, label, 1);
      await second.locator('[data-edge="height"]').fill("0");
      // B では別の出力を選んでいても、誤りのある出力へ戻す。
      await fieldsOf(option, label, 0);
      await control(option, "save").click();
      const height = second.locator('[data-edge="height"]');
      await expect(height).toBeFocused();
      await expect(height).toHaveValue("0");
      await expect(height).toHaveAttribute("aria-invalid", "true");
      await expect(height).toHaveAccessibleDescription(/出力 2 の幅と高さ/);

      await height.fill("720");
      await control(option, "save").click();
      await expect(part(option, "status")).toHaveText("保存しました");
      await expect(part(option, "title")).toHaveText("ステージを編集");
    });

    test("広い幅では横に、狭い幅では縦に並び、はみ出さない", async ({
      page,
    }) => {
      const option = await openOption(page, label);
      await scene(option, "copy").check();
      const columns = () =>
        part(option, "editor").evaluate(
          (element) =>
            getComputedStyle(element).gridTemplateColumns.split(" ").length
        );
      const overflow = () =>
        option.evaluate((element) => element.scrollWidth - element.clientWidth);
      await expect.poll(columns).toBe(2);
      await scene(option, "narrow").check();
      await expect.poll(columns).toBe(1);
      expect(await overflow()).toBeLessThanOrEqual(0);

      await page.setViewportSize({ width: 360, height: 800 });
      await scene(option, "wide").check();
      await expect.poll(columns).toBe(1);
      expect(await overflow()).toBeLessThanOrEqual(0);
    });
  });
}
