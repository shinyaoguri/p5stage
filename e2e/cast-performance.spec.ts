/**
 * Cast の上演 (#1213 / ADR 0081 決定 4)。作品 1 つを出力窓に映し、暗転・差し替え・終了できること。
 *
 * 映っているかどうかは、出力窓に**実際に出ている画素**で見る。受け側の状態の文字だけを見ると、
 * 黒い絵を「映しています」と言っていても気付けない。
 */

import { expect, test, type Frame, type Page } from "@playwright/test";

import {
  createWork,
  openConsole,
  paint,
  relayCastApi,
  selectWork,
  shownColor,
  startInNewOutput,
} from "./cast-stage";
import {
  acceptOnTermsPage,
  login,
  loginAsFreshViewer,
  loginAsSecondViewer,
} from "./helpers";
import { CAST_ORIGIN, WEB_ORIGIN } from "./origins";

const RED = "255,0,0";
const BLUE = "0,0,255";
const BLACK = "0,0,0";

const expectColor = (output: Page, color: string) =>
  expect.poll(() => shownColor(output), { timeout: 15_000 }).toBe(color);
const blackout = (page: Page) => page.locator('[data-control="blackout"]');
const end = (page: Page) => page.locator('[data-control="end"]');
const start = (page: Page) => page.locator('[data-control="start"]');
const refusal = (page: Page) => page.locator('[data-part="refusal"]');
const title = (page: Page) => page.locator('[data-part="title"]');

/**
 * 開いているすべての窓で動いている作品の文書。ランナーは次の実行のために空の `srcdoc` も持つので、
 * 作品が作った canvas のあるものだけを数える。
 */
async function runningWorks(page: Page): Promise<Frame[]> {
  const works: Frame[] = [];
  for (const opened of page.context().pages()) {
    for (const frame of opened.frames()) {
      if (frame.url() !== "about:srcdoc") continue;
      if ((await frame.locator("canvas").count()) > 0) works.push(frame);
    }
  }
  return works;
}

async function loginAsAuthor(page: Page): Promise<void> {
  await page.goto("/edit");
  await login(page);
}

test.describe("作品 1 つの上演", () => {
  test("映す → 暗転 → 復帰 → 差し替え → 終了", async ({ page }) => {
    await loginAsAuthor(page);
    const red = await createWork(page, "赤", "public", paint("rgb(255,0,0)"));
    const blue = await createWork(
      page,
      "青",
      "unlisted",
      paint("rgb(0,0,255)")
    );
    await relayCastApi(page);
    await openConsole(page);

    await selectWork(page, red);
    const output = await startInNewOutput(page);
    await expectColor(output, RED);
    expect(await runningWorks(page)).toHaveLength(1);
    expect(await output.evaluate(() => window.name)).toBe("");
    // 会場に映る窓に文字を重ねない。
    expect(await output.evaluate(() => document.body.innerText.trim())).toBe(
      ""
    );

    // 操作画面と出力窓のどちらのキーでも効く。
    await blackout(page).focus();
    await page.keyboard.press("b");
    await expectColor(output, BLACK);
    await expect(page.locator('[data-part="cover"]')).toBeVisible();
    await output.keyboard.press("b");
    await expectColor(output, RED);
    await expect(page.locator('[data-part="cover"]')).toBeHidden();

    // 入力欄で打つ b では暗転しない。
    await page.locator("#cast-work").press("b");
    await expect(blackout(page)).toContainText("ブラックアウト");

    // 自作は限定公開でも映せる。暗転したまま差し替えると、黒のまま次の作品に替わる。
    await selectWork(page, blue);
    await expect(page.locator('[data-part="selected-title"]')).toHaveText("青");
    await blackout(page).click();
    await start(page).click();
    await expect(title(page)).toHaveText("青");
    await expect(page.locator('[data-part="state"]')).toHaveText(
      "映しています"
    );
    await expectColor(output, BLACK);
    await blackout(page).click();
    await expectColor(output, BLUE);
    expect(await runningWorks(page)).toHaveLength(1);

    const closed = output.waitForEvent("close");
    await end(page).click();
    await closed;
    expect(await runningWorks(page)).toHaveLength(0);
    await expect(page.locator('[data-part="state"]')).toHaveText(
      "映していません"
    );
    await expect(end(page)).toBeDisabled();
  });

  test("止まらなくなった作品も、暗転・差し替え・終了できる", async ({
    page,
  }) => {
    // 応えないと判断するまで (stall-watch.ts) を 2 回待つ。
    test.setTimeout(60_000);
    await loginAsAuthor(page);
    const hang = await createWork(
      page,
      "止まらない",
      "public",
      `${paint("rgb(255,0,0)")}
setTimeout(() => { for (;;) {} }, 1500);`
    );
    const blue = await createWork(page, "青", "public", paint("rgb(0,0,255)"));
    await relayCastApi(page);
    await openConsole(page);

    await selectWork(page, hang);
    const output = await startInNewOutput(page);
    await expectColor(output, RED);
    await expect(page.locator('[data-part="warning"]')).toContainText(
      "作品が応えなくなりました",
      { timeout: 20_000 }
    );

    await blackout(page).click();
    await expectColor(output, BLACK);
    await blackout(page).click();

    await selectWork(page, blue);
    await expect(page.locator('[data-part="selected-title"]')).toHaveText("青");
    await start(page).click();
    await expectColor(output, BLUE);
    await expect(page.locator('[data-part="warning"]')).toBeHidden();

    await selectWork(page, hang);
    await expect(page.locator('[data-part="selected-title"]')).toHaveText(
      "止まらない"
    );
    await start(page).click();
    await expect(page.locator('[data-part="warning"]')).toContainText(
      "作品が応えなくなりました",
      { timeout: 20_000 }
    );
    const closed = output.waitForEvent("close");
    await end(page).click();
    await closed;
  });

  test("操作画面を狭めても、作品の大きさは変わらない", async ({ page }) => {
    await loginAsAuthor(page);
    const id = await createWork(page, "赤", "public", paint("rgb(255,0,0)"));
    await relayCastApi(page);
    await openConsole(page);
    await selectWork(page, id);
    await expectColor(await startInNewOutput(page), RED);

    await page.setViewportSize({ width: 480, height: 800 });
    const [work] = await runningWorks(page);
    expect(await work?.evaluate(() => [innerWidth, innerHeight])).toEqual([
      1920, 1080,
    ]);
    // 狭くても、上演に要る操作は残る。
    for (const control of [blackout(page), end(page), title(page)]) {
      await expect(control).toBeInViewport({ ratio: 1 });
    }
  });
});

test.describe("上演してよい作品 (ADR 1109)", () => {
  test("他人の作品は公開中だけ。選んだ後に限定公開へ変わったら、始めず今の映像を続ける", async ({
    page,
    browser,
  }) => {
    const authorPage = await browser.newPage({ baseURL: WEB_ORIGIN });
    await loginAsAuthor(authorPage);
    const red = await createWork(
      authorPage,
      "赤",
      "public",
      paint("rgb(255,0,0)")
    );
    const blue = await createWork(
      authorPage,
      "青",
      "public",
      paint("rgb(0,0,255)")
    );
    const secret = await createWork(
      authorPage,
      "隠した題",
      "unlisted",
      paint("rgb(0,255,0)")
    );

    await page.goto("/edit");
    await loginAsSecondViewer(page);
    await relayCastApi(page);
    await openConsole(page);

    await selectWork(page, secret);
    const error = page.locator('[data-part="select-error"]');
    await expect(error).toContainText("公開されていない");
    await expect(page.locator("#cast-console")).not.toContainText("隠した題");
    await expect(start(page)).toBeHidden();

    await selectWork(page, red);
    await expect(error).toBeHidden();
    const output = await startInNewOutput(page);
    await expectColor(output, RED);

    await selectWork(page, blue);
    await expect(page.locator('[data-part="selected-title"]')).toHaveText("青");
    const hidden = await authorPage.request.patch(
      `${WEB_ORIGIN}/api/sketches/${blue}`,
      { headers: { Origin: WEB_ORIGIN }, data: { visibility: "unlisted" } }
    );
    expect(hidden.ok()).toBe(true);

    await start(page).click();
    await expect(refusal(page)).toContainText("今の映像を続けています");
    await expect(title(page)).toHaveText("赤");
    await expectColor(output, RED);
    await authorPage.close();
  });

  test("自分の作品は一覧から選べる。中身がまだ無いものは出さない", async ({
    page,
  }) => {
    // 一覧には上限があり、並列に走る試験の作品で埋まるので、ほかの試験と共有しない人で見る。
    await page.goto("/edit");
    await loginAsFreshViewer(page);
    await acceptOnTermsPage(page);
    await page.waitForURL((url) => url.pathname === "/edit");
    await createWork(page, "一覧の赤", "unlisted", paint("rgb(255,0,0)"));
    const empty = await page.request.post(`${WEB_ORIGIN}/api/sketches`, {
      headers: { Origin: WEB_ORIGIN },
      data: { title: "器だけ", visibility: "public" },
    });
    expect(empty.status()).toBe(201);
    await relayCastApi(page);
    await openConsole(page);

    const works = page.locator('[data-part="works"] button');
    await expect(works).toHaveCount(1);
    await works.click();
    await expect(page.locator('[data-part="selected-title"]')).toHaveText(
      "一覧の赤"
    );
    await expectColor(await startInNewOutput(page), RED);
  });
});

test.describe("途中で事情が変わっても", () => {
  test("段階が閉じたら開始だけを断り、暗転と終了は効く", async ({ page }) => {
    await loginAsAuthor(page);
    const id = await createWork(page, "赤", "public", paint("rgb(255,0,0)"));
    let closed = false;
    await relayCastApi(page, () =>
      Promise.resolve<Record<string, string>>(
        closed
          ? {
              "X-Test-Environment": "production",
              "X-Test-Cast": "beta",
              "X-Test-Others": "production",
            }
          : {}
      )
    );
    await openConsole(page);
    await selectWork(page, id);
    const output = await startInNewOutput(page);
    await expectColor(output, RED);

    closed = true;
    await start(page).click();
    await expect(refusal(page)).toContainText(
      "この環境では Cast を使えません。今の映像を続けています"
    );
    await expectColor(output, RED);
    await blackout(page).click();
    await expectColor(output, BLACK);
    const gone = output.waitForEvent("close");
    await end(page).click();
    await gone;
  });

  test("選び直した答えを待つ間は差し替えられず、届いてから選んだ作品に替わる (#1557)", async ({
    page,
  }) => {
    await loginAsAuthor(page);
    const red = await createWork(page, "赤", "public", paint("rgb(255,0,0)"));
    const blue = await createWork(page, "青", "public", paint("rgb(0,0,255)"));
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    await relayCastApi(page, async (request) => {
      if (request.url().endsWith(`/works/${blue}`)) await held;
    });
    await openConsole(page);
    await selectWork(page, red);
    const output = await startInNewOutput(page);
    await expectColor(output, RED);

    await selectWork(page, blue);
    await expect(start(page)).toBeDisabled();
    release();
    await start(page).click();
    await expectColor(output, BLUE);
  });

  test("答えを待つ間に終了したら、後から届いても始めない", async ({ page }) => {
    await loginAsAuthor(page);
    const id = await createWork(page, "赤", "public", paint("rgb(255,0,0)"));
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await relayCastApi(page, async (request) => {
      if (request.url().endsWith("/perform")) await held;
    });
    await openConsole(page);
    await selectWork(page, id);
    const output = await startInNewOutput(page);
    await expectColor(output, BLACK);

    const gone = output.waitForEvent("close");
    await end(page).click();
    await gone;
    release();
    await page.waitForTimeout(500);
    expect(await runningWorks(page)).toHaveLength(0);
    await expect(title(page)).toHaveText("作品を選んでください");
  });

  test("出力窓を手で閉じる・読み込み直す", async ({ page }) => {
    await loginAsAuthor(page);
    const id = await createWork(page, "赤", "public", paint("rgb(255,0,0)"));
    await relayCastApi(page);
    await openConsole(page);
    await selectWork(page, id);
    const output = await startInNewOutput(page);
    await expectColor(output, RED);

    await output.reload();
    await expectColor(output, RED);
    // 黒にしている間に読み込み直しても、黒のまま戻る。
    await blackout(page).click();
    await output.reload();
    await expect(output.locator("iframe")).toHaveCount(1);
    await expectColor(output, BLACK);
    await blackout(page).click();
    await expectColor(output, RED);

    await output.close();
    await expect(page.locator('[data-part="output-count"]')).toHaveText("0/1");
    expect(await runningWorks(page)).toHaveLength(1);

    // 作品を動かし直さずに、窓だけを開き直せる。
    await page.locator('[data-panel-toggle="output"]').click();
    const popup = page.waitForEvent("popup");
    await page.locator('[data-control="output"]').click();
    await expectColor(await popup, RED);
  });

  test("ポップアップが塞がれたら知らせ、作品は出力なしで動く", async ({
    page,
  }) => {
    await loginAsAuthor(page);
    const id = await createWork(page, "赤", "public", paint("rgb(255,0,0)"));
    await relayCastApi(page);
    await openConsole(page);
    await page.evaluate(() => {
      window.open = () => null;
    });
    await selectWork(page, id);
    await start(page).click();
    await expect(page.locator('[data-part="warning"]')).toContainText(
      "出力窓を開けませんでした"
    );
    await expect(title(page)).toHaveText("赤");
    await expect(page.locator('[data-part="output-count"]')).toHaveText("0/1");
  });

  test("段階を戻した後に開いた出力窓は、案内を映したままにせず閉じる", async ({
    page,
  }) => {
    await loginAsAuthor(page);
    await relayCastApi(page);
    await openConsole(page);
    await page.context().route(`${CAST_ORIGIN}/output`, (route) =>
      route.continue({
        headers: {
          ...route.request().headers(),
          "X-Test-Environment": "production",
          "X-Test-Cast": "beta",
          "X-Test-Others": "production",
        },
      })
    );
    await page.locator('[data-panel-toggle="output"]').click();
    const popup = page.waitForEvent("popup");
    await page.locator('[data-control="output"]').click();
    await (await popup).waitForEvent("close");
    await expect(page.locator('[data-part="warning"]')).toContainText(
      "この環境では Cast を使えない"
    );
  });
});
