/**
 * 見本帳のステージエディタの案 C (#906 / #967)。ビューポートで出力を選ぶ・ハンドルで大きさを
 * 変える・欄で直す・型から足す・消す、と、出力を減らした保存の確かめ、場面の切り替え・保存の
 * 失敗で入力が壊れないことを見る。案を実装して試行を消すときに一緒に消す。
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

async function openTrial(page: Page): Promise<Locator> {
  await page.goto("/design#trial-stage-editor");
  const option = page.locator(
    '#trial-stage-editor .design-trial-option[data-option="C"]'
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
const board = (option: Locator, at: number) =>
  option.locator("button[data-board]").nth(at);
const edge = (option: Locator, name: "width" | "height") =>
  part(option, "inspector").locator(`[data-edge="${name}"]`);

/** 出力を選んで、その欄を返す。 */
async function selectOutput(option: Locator, at: number): Promise<Locator> {
  await board(option, at).click();
  await expect(board(option, at)).toHaveAttribute("aria-pressed", "true");
  return part(option, "inspector");
}

const FULL_HD = "1920×1080";

test.describe("ステージエディタの案 C (#906)", () => {
  test("4 つの場面が、それぞれの名前・公開範囲・出力で始まる", async ({
    page,
  }) => {
    const option = await openTrial(page);
    const name = control(option, "name");
    const visibility = control(option, "visibility");

    await expect(name).toHaveValue("");
    await expect(visibility).toHaveValue("unlisted");
    await expect(sizes(option)).toHaveText([FULL_HD]);
    // 選ぶまで欄は出ない。最後の 1 つは消せない。
    await expect(part(option, "inspector")).toBeHidden();
    await selectOutput(option, 0);
    await expect(control(option, "remove")).toBeDisabled();

    await scene(option, "edit").check();
    await expect(part(option, "title")).toHaveText("ステージを編集");
    await expect(name).toHaveValue("教室の壁 2 面");
    await expect(visibility).toHaveValue("public");
    await expect(sizes(option)).toHaveText([FULL_HD, FULL_HD]);
    await expect(part(option, "inspector")).toBeHidden();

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

  test("型から足し、選んで欄で直し、消しても、残りの出力の解像度は動かない", async ({
    page,
  }) => {
    const option = await openTrial(page);
    await scene(option, "edit").check();
    await selectOutput(option, 1);
    await expect(part(option, "inspector-title")).toHaveText("出力 2");
    await edge(option, "width").fill("1280");
    await edge(option, "height").fill("800");
    await expect(sizes(option)).toHaveText([FULL_HD, "1280×800"]);
    await expect(part(option, "status")).toHaveText("未保存の変更があります");

    await option.locator('[data-preset="3840x2160"]').click();
    await expect(sizes(option)).toHaveText([FULL_HD, "1280×800", "3840×2160"]);
    // 足した出力が選ばれ、フォーカスもそこへ移る。
    await expect(board(option, 2)).toBeFocused();
    await expect(board(option, 2)).toHaveAttribute("aria-pressed", "true");
    await expect(edge(option, "width")).toHaveValue("3840");

    await selectOutput(option, 0);
    await control(option, "remove").click();
    await expect(sizes(option)).toHaveText(["1280×800", "3840×2160"]);
    await expect(board(option, 0)).toBeFocused();
    await expect(edge(option, "width")).toHaveValue("1280");

    // 選んだ出力は Delete でも消せる。
    await board(option, 1).press("Delete");
    await expect(sizes(option)).toHaveText(["1280×800"]);
    await expect(part(option, "count")).toHaveText("出力 1 / 16");
  });

  test("何も無い所を押すと選択が外れ、型は 16 個で止まる", async ({ page }) => {
    const option = await openTrial(page);
    await selectOutput(option, 0);
    await expect(part(option, "handles")).toBeVisible();
    // 左下の隅 (表示の道具は左上、欄は右上に重なる)。
    const plane = part(option, "plane");
    const frame = await plane.boundingBox();
    if (frame === null) throw new Error("ビューポートが見えない");
    await plane.click({ position: { x: 6, y: frame.height - 6 } });
    await expect(part(option, "inspector")).toBeHidden();
    await expect(part(option, "handles")).toBeHidden();
    await expect(board(option, 0)).toHaveAttribute("aria-pressed", "false");

    const preset = option.locator('[data-preset="1280x800"]');
    for (let count = 1; count < 16; count += 1) await preset.click();
    await expect(sizes(option)).toHaveCount(16);
    await expect(preset).toBeDisabled();
    await expect(part(option, "count")).toContainText("これ以上は足せません");
    // 16 個でも、ビューポートからはみ出さずに全体が見える。
    const outside = await option
      .locator("button[data-board]")
      .evaluateAll((boards) => {
        const view = boards[0]!.closest('[data-part="plane"]')!;
        const frame = view.getBoundingClientRect();
        return boards.filter((element) => {
          const box = element.getBoundingClientRect();
          return (
            box.left < frame.left ||
            box.right > frame.right ||
            box.top < frame.top ||
            box.bottom > frame.bottom
          );
        }).length;
      });
    expect(outside).toBe(0);
  });

  test("ハンドルを引くと、8 px 刻みで幅と高さが変わる", async ({ page }) => {
    const option = await openTrial(page);
    await selectOutput(option, 0);
    const handle = option.locator('[data-handle="se"]');
    const box = await handle.boundingBox();
    if (box === null) throw new Error("ハンドルが見えない");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 40, y - 20, { steps: 4 });
    await page.mouse.up();

    const width = Number(await edge(option, "width").inputValue());
    const height = Number(await edge(option, "height").inputValue());
    expect(width).toBeLessThan(1920);
    expect(height).toBeLessThan(1080);
    expect(width % 8).toBe(0);
    expect(height % 8).toBe(0);
    await expect(sizes(option)).toHaveText([`${width}×${height}`]);
  });

  test("出力を減らした保存は、影響するマッピングの件数を確かめてから行う", async ({
    page,
  }) => {
    const option = await openTrial(page);
    await scene(option, "edit").check();
    await selectOutput(option, 1);
    await control(option, "remove").click();
    await control(option, "save").click();

    const dialog = page.getByRole("dialog", {
      name: "出力を減らして保存しますか",
    });
    await expect(dialog).toContainText(
      "出力 2 を消すと、2 件のマッピングに影響します (ほかの人のもの 1 件)。"
    );
    await dialog.getByRole("button", { name: "戻る" }).click();
    await expect(dialog).toBeHidden();
    await expect(part(option, "status")).toContainText(
      "未保存の変更があります"
    );
    await expect(sizes(option)).toHaveText([FULL_HD]);

    await control(option, "save").click();
    await dialog.getByRole("button", { name: "保存する" }).click();
    await expect(part(option, "status")).toHaveText("保存しました");

    // 保存した後は、同じ問いを繰り返さない。出力を減らさない保存も問わない。
    await option.locator('[data-preset="1920x1080"]').click();
    await control(option, "save").click();
    await expect(part(option, "status")).toHaveText("保存しました");
    await expect(dialog).toHaveCount(0);
  });

  test("保存に失敗したら入力を残して Cast へ進まず、直れば同じステージで進む", async ({
    page,
  }) => {
    const option = await openTrial(page);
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

  test("名前や解像度が誤っていれば保存せず、直す欄へ移る", async ({ page }) => {
    const option = await openTrial(page);
    const name = control(option, "name");
    await control(option, "save").click();
    await expect(name).toBeFocused();
    await expect(name).toHaveAccessibleDescription("名前を入れてください");

    await name.fill("廊下");
    await option.locator('[data-preset="1920x1080"]').click();
    await selectOutput(option, 1);
    await edge(option, "height").fill("0");
    await expect(sizes(option).nth(1)).toHaveText("解像度を確認");
    // 別の出力を選んでいても、誤りのある出力へ戻す。
    await selectOutput(option, 0);
    await control(option, "save").click();
    const height = edge(option, "height");
    await expect(part(option, "inspector-title")).toHaveText("出力 2");
    await expect(height).toBeFocused();
    await expect(height).toHaveValue("0");
    await expect(height).toHaveAttribute("aria-invalid", "true");
    await expect(height).toHaveAccessibleDescription(/出力 2 の幅と高さ/);

    await height.fill("720");
    await control(option, "save").click();
    await expect(part(option, "status")).toHaveText("保存しました");
    await expect(part(option, "title")).toHaveText("ステージを編集");
  });

  test("広い幅では棚がビューポートの横に、狭い幅では下に並び、はみ出さない", async ({
    page,
  }) => {
    const option = await openTrial(page);
    await scene(option, "copy").check();
    const columns = () =>
      part(option, "work").evaluate(
        (element) =>
          getComputedStyle(element).gridTemplateColumns.split(" ").length
      );
    const overflow = () =>
      option.evaluate((element) => element.scrollWidth - element.clientWidth);
    const floating = () =>
      part(option, "inspector").evaluate(
        (element) => getComputedStyle(element).position
      );
    await expect.poll(columns).toBe(2);
    expect(await floating()).toBe("absolute");
    await scene(option, "narrow").check();
    await expect.poll(columns).toBe(1);
    expect(await floating()).toBe("static");
    expect(await overflow()).toBeLessThanOrEqual(0);

    await page.setViewportSize({ width: 360, height: 800 });
    await scene(option, "wide").check();
    await expect.poll(columns).toBe(1);
    expect(await overflow()).toBeLessThanOrEqual(0);
  });
});
