/**
 * プロフィールの見出しの作品 (#493 / ADR 0073 決定 4)。
 *
 * ここでしか確かめられないのは、**本人が選ぶとプロフィールに帯が出て、ほかの人にも動くサムネイルが
 * 再生されること** (選ぶ入口は本人にだけ出し、再生は一覧のカードと同じ作法で、動きを減らす
 * 設定では止まる)。選べる作品・出さない作品の条件と削除で外れることは単体テスト
 * (`profile-headline.test.ts`) が見る。
 *
 * 選ぶのはログインする利用者 (`e2e-user`) の自分の作品。最後に外して、ほかのテストが見る
 * プロフィールに帯を残さない。
 */

import { expect, test, type Page } from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  login,
  openEditor,
  saveNewSketch,
  toasts,
  typeIntoEditor,
} from "./helpers";
import { PREVIEW_ORIGIN, WEB_ORIGIN } from "./origins";

const OWN_PATH = `/@${FAKE_VIEWER.login}`;
const ENDPOINT = "/api/users/me/headline";

/** 種の作者 (`e2e-author`) の公開作品 (e2e/seed.sql)。ログインする利用者のものではない。 */
const OTHERS_PUBLIC_ID = "E2EPublicSketch0";

/** 毎フレーム色が変わる (= 動いている) スケッチ (1 行 — helpers.ts の作法)。 */
const MOVING_SKETCH =
  "function setup(){ createCanvas(240,150); } function draw(){ background(frameCount % 255, 80, 160); }";

/** 「見出しの作品を選ぶ」。本人かどうかの判定が済むまで待ってから返す。 */
async function editButton(page: Page) {
  await expect(page.locator("main[data-own-tabs-ready='true']")).toBeAttached();
  return page.getByRole("button", { name: "見出しの作品を選ぶ" });
}

/** 選ぶダイアログで `label` の選択肢を選んで保存する。 */
async function choose(page: Page, label: string): Promise<void> {
  await (await editButton(page)).click();
  const dialog = page.getByRole("dialog", { name: "見出しの作品を選ぶ" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("見出しに置く作品").selectOption({ label });
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(dialog).toBeHidden();
}

test.describe("プロフィールの見出しの作品", () => {
  test("本人が選ぶと帯が出て、ほかの人にも動くサムネイルが再生され、外すと消える", async ({
    page,
    browser,
  }) => {
    // 保存 → 静止画 → 2 秒の撮影 → 送信 → 区切りまでを通すので、既定より長く取る。
    test.setTimeout(120_000);
    await openEditor(page);
    await login(page);
    await openEditor(page);
    await typeIntoEditor(page, MOVING_SKETCH);
    await page.keyboard.press("ControlOrMeta+Enter");

    const motion = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        /\/api\/sketches\/[^/]+\/motion\?/.test(response.url()),
      { timeout: 30_000 }
    );
    const title = `見出しの作品 ${Date.now()}`;
    const id = await saveNewSketch(page, title, "public");
    expect((await motion).status()).toBe(201);

    // 誰でも開ける公開作品になって (区切りが付いて) から選べる。候補に出るまで開き直す。
    await expect
      .poll(
        async () => {
          await page.goto(OWN_PATH);
          await (await editButton(page)).click();
          const dialog = page.getByRole("dialog", {
            name: "見出しの作品を選ぶ",
          });
          await expect(dialog).toBeVisible();
          const found = await dialog
            .getByRole("option", { name: title })
            .count();
          await dialog.getByRole("button", { name: "やめる" }).click();
          return found;
        },
        { message: "候補に作品が出ません", timeout: 45_000 }
      )
      .toBe(1);

    // 選んでいないうちは帯が無い (枠は隠れている)。
    await expect(page.locator("[data-profile-headline]")).toBeHidden();

    await choose(page, title);
    await expect(
      toasts(page, "success").filter({ hasText: "見出しの作品を保存しました" })
    ).toBeVisible();

    // 本人のページでは、読み直さずにその場で帯が出る。
    const headline = page.locator("a.headline");
    await expect(headline).toContainText(title);
    await expect(headline).toHaveAttribute("href", `${OWN_PATH}/${id}`);
    await expect(headline.locator("video[data-headline-motion]")).toHaveCount(
      1
    );

    try {
      // ほかの人 (未ログイン) にも出て、選ぶ入口は出ない。押すと作品ページへ移る。
      const viewer = await (await browser.newContext()).newPage();
      const shown = viewer.locator("a.headline");
      await expect
        .poll(
          async () => {
            await viewer.goto(`${WEB_ORIGIN}${OWN_PATH}`);
            return shown.count();
          },
          { message: "ほかの人に帯が出ません", timeout: 90_000 }
        )
        .toBe(1);
      await expect(await editButton(viewer)).toBeHidden();

      // 画面に出ているので、音無しで再生が進む。動きを減らす設定に変えたら止める。
      const video = shown.locator("video[data-headline-motion]");
      await expect
        .poll(
          () =>
            video.evaluate((element: HTMLVideoElement) =>
              !element.paused && element.currentTime > 0 ? "playing" : "still"
            ),
          { message: "動画が再生されません", timeout: 15_000 }
        )
        .toBe("playing");
      expect(
        await video.evaluate((element: HTMLVideoElement) => element.muted)
      ).toBe(true);
      await viewer.emulateMedia({ reducedMotion: "reduce" });
      await expect
        .poll(() =>
          video.evaluate((element: HTMLVideoElement) => element.paused)
        )
        .toBe(true);

      await shown.click();
      await expect(viewer).toHaveURL(`${WEB_ORIGIN}${OWN_PATH}/${id}`);
      await viewer.context().close();

      // 最初から動きを減らす設定なら、再生を始めない (poster のまま)。
      const calm = await (
        await browser.newContext({ reducedMotion: "reduce" })
      ).newPage();
      await calm.goto(`${WEB_ORIGIN}${OWN_PATH}`);
      const calmVideo = calm.locator("a.headline video[data-headline-motion]");
      await expect(calmVideo).toHaveCount(1);
      await calm.waitForTimeout(1000);
      expect(
        await calmVideo.evaluate(
          (element: HTMLVideoElement) =>
            element.paused && element.currentTime === 0
        )
      ).toBe(true);
      await calm.context().close();
    } finally {
      // 外すと、その場で帯が消える。
      await choose(page, "置かない");
      await expect(page.locator("[data-profile-headline]")).toBeHidden();
      await expect(
        toasts(page, "success").filter({ hasText: "見出しの作品を外しました" })
      ).toBeVisible();
    }
  });

  test("他人の作品は選べず、ログインしていなければ読めも書けもしない", async ({
    page,
  }) => {
    expect((await page.request.get(ENDPOINT)).status()).toBe(401);
    expect(
      (
        await page.request.put(ENDPOINT, {
          headers: { Origin: WEB_ORIGIN },
          data: { sketchId: null },
        })
      ).status()
    ).toBe(401);

    await openEditor(page);
    await login(page);

    const others = await page.request.put(ENDPOINT, {
      headers: { Origin: WEB_ORIGIN },
      data: { sketchId: OTHERS_PUBLIC_ID },
    });
    expect(others.status()).toBe(404);

    // 他者のコードが動くオリジンからは書かせない (ADR 0008)。
    const foreign = await page.request.put(ENDPOINT, {
      headers: { Origin: PREVIEW_ORIGIN },
      data: { sketchId: null },
    });
    expect(foreign.status()).toBe(403);

    // 他人の作品は候補にも出ない。
    const choice = (await (await page.request.get(ENDPOINT)).json()) as {
      candidates: { id: string }[];
    };
    expect(choice.candidates.map((c) => c.id)).not.toContain(OTHERS_PUBLIC_ID);
  });
});
