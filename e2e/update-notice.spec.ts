/**
 * p5stage の更新の札 (#834 の案 A / #854、ADR 0129)。
 *
 * 開いたままの画面で本番の版が変わったとき (ADR 0128 の照合) に、制作や鑑賞を止めずに操作列へ
 * 札を出し、押したときだけ読み直すことを、編集中・実行中・全画面での鑑賞中・確認に失敗する
 * 場面・読み直しを取りやめる場面で見る。
 *
 * 配信中の版は `/api/revision` の応答を差し替えて変え、5 分おきの問い合わせは時計を進めて
 * 待たずに起こす (照合の判断そのものは `apps/web/test/revision-check.test.ts`)。
 */

import { expect, test, type Page } from "@playwright/test";

import { openEditor, runButton, typeIntoEditor } from "./helpers";

/** テスト対象のビルドの版 (playwright.config.ts が手元でも固定の値を渡す)。 */
const BUILT = process.env.GITHUB_SHA ?? "";
/** 新しく配信された版。 */
const SERVED = "f".repeat(40);
const SKETCH_PAGE = "/@e2e-author/E2EPublicSketch0";

type Answer = { status: number; body: unknown };

/** `/api/revision` を差し替え、引かれた回数を数える。 */
async function serveRevision(
  page: Page,
  answer: () => Answer
): Promise<{ count: () => number }> {
  let requests = 0;
  await page.route("**/api/revision", (route) => {
    requests += 1;
    const { status, body } = answer();
    return route.fulfill({ status, json: body });
  });
  return { count: () => requests };
}

/**
 * ページがすでに積んだタイマーと次の描画を、早送りせずに (偽の時計を実時間で流したまま) 済ませる。
 *
 * Monaco は打鍵ごとに入力遅延を計測し、次の描画とその後の `setTimeout` で締める。偽の時計の
 * `performance.getEntriesByName` は常に空を返すので、締めるたびに計測は例外を投げる。その
 * タイマーが早送りの中で走ると `fastForward` そのものが失敗する (#868)。偽の時計はタイマーを
 * 期限・登録順に走らせるので、次の描画の中で登録した `setTimeout` が走った時点で、それより前に
 * 積まれた計測のタイマーは走り終えている。
 */
async function settleTimers(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => setTimeout(resolve));
      })
  );
}

/**
 * 時計を進めて問い合わせを 1 回起こし、それが届くまで待つ。
 *
 * ページが応答を当てる前に次の早送りへ進むことがあるが、次の時刻は引き始めた時刻から数える
 * (`revision-watch.ts`) ので、応答が早送りの後に届いても次の問い合わせは取りこぼさない。
 */
async function checkAfter(
  page: Page,
  revision: { count: () => number },
  time: string
): Promise<void> {
  const before = revision.count();
  await settleTimers(page);
  await page.clock.fastForward(time);
  await expect.poll(revision.count).toBe(before + 1);
}

/** 新しい版を確かめるまで進める (別の版を 5 分後と、その 2 分後に続けて見る)。 */
async function confirmNewRevision(
  page: Page,
  revision: { count: () => number }
): Promise<void> {
  await checkAfter(page, revision, "05:00");
  await checkAfter(page, revision, "02:00");
}

/** 読み直していないことの目印を置く (読み直せば消える)。 */
async function markPage(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __kept?: boolean }).__kept = true;
  });
}

function pageKept(page: Page): Promise<boolean> {
  return page.evaluate(
    () => (window as unknown as { __kept?: boolean }).__kept === true
  );
}

function updateTag(page: Page) {
  return page.locator("#update-tag");
}

/** 疑似要素の印の塗り。印が無ければ "none" の content で分かる。 */
function markOf(page: Page, selector: string) {
  return page
    .locator(selector)
    .evaluate((element) => getComputedStyle(element, "::after").content);
}

test.beforeEach(async ({ page }) => {
  expect(BUILT).toMatch(/^[0-9a-f]{40}$/);
  await page.clock.install();
});

test("編集中に本番の版が変わっても、打っている場所と中身はそのままで札だけが出る", async ({
  page,
}) => {
  const revision = await serveRevision(page, () => ({
    status: 200,
    body: { sha: SERVED },
  }));
  await openEditor(page);
  await typeIntoEditor(page, "// 書きかけ");
  await markPage(page);
  const generation = await runButton(page).getAttribute("data-generation");
  const focusedInEditor = () =>
    page.evaluate(() => document.activeElement?.closest("#editor") !== null);
  expect(await focusedInEditor()).toBe(true);

  // 別の版を 1 回見ただけでは出さない (揺れかもしれない)。
  await checkAfter(page, revision, "05:00");
  await expect(updateTag(page)).toBeHidden();
  await checkAfter(page, revision, "02:00");

  const tag = updateTag(page);
  await expect(tag).toBeVisible();
  await expect(tag).toHaveText("更新");
  await expect(tag).toHaveAccessibleName(/p5stage が更新されました/);
  // 札はメニューの手前、操作列の中に出る。
  await expect(page.locator(".editor-bar .chrome #update-tag")).toBeVisible();
  // フォーカスを奪わず、読み直しも作品の再実行もしない。
  expect(await focusedInEditor()).toBe(true);
  await page.keyboard.type(" 続き");
  await expect(page.locator("#editor .view-lines")).toContainText(
    "書きかけ 続き"
  );
  expect(await pageKept(page)).toBe(true);
  await expect(runButton(page)).toHaveAttribute(
    "data-generation",
    generation ?? ""
  );

  // 同じ版では二度と知らせない。札を残したまま使い続けられる (後回しにできる)。
  await checkAfter(page, revision, "05:00");
  await expect(tag).toBeVisible();
  expect(await pageKept(page)).toBe(true);
});

test("札を押すと保存していない変更を確かめ、取りやめれば何も変えず、進めれば下書きを残して読み直す", async ({
  page,
}) => {
  const revision = await serveRevision(page, () => ({
    status: 200,
    body: { sha: SERVED },
  }));
  await openEditor(page);
  await typeIntoEditor(page, "// 読み直しても残る");
  await markPage(page);
  await confirmNewRevision(page, revision);

  const tag = updateTag(page);
  await tag.click();
  const dialog = page.locator("dialog.confirm-dialog[open]");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("保存していない変更があります");
  await expect(dialog).toContainText("下書き");
  await dialog.getByRole("button", { name: "やめる", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  // 取りやめた: 読み直さず、札は残り、もう一度押せる。
  expect(await pageKept(page)).toBe(true);
  await expect(tag).toBeVisible();
  await expect(tag).not.toHaveAttribute("aria-busy", "true");
  await expect(page.locator("#editor .view-lines")).toContainText(
    "読み直しても残る"
  );

  await tag.click();
  await expect(dialog).toBeVisible();
  // 札で確かめた後は、ブラウザの離脱の確認 (ADR 0113 決定 4) を重ねない。重ねれば
  // Playwright が既定で断り、読み直しが止まる。
  const reloaded = page.waitForEvent("load");
  await dialog
    .getByRole("button", { name: "再読み込みする", exact: true })
    .click();
  await reloaded;
  expect(await pageKept(page)).toBe(false);
  // 保存前の変更は下書きから戻る。
  await expect(page.locator("#editor .view-lines")).toContainText(
    "読み直しても残る"
  );
});

test("作品の実行中に本番の版が変わっても作品を読み直さず、札を押したときだけ読み直す", async ({
  page,
}) => {
  const revision = await serveRevision(page, () => ({
    status: 200,
    body: { sha: SERVED },
  }));
  await page.goto(SKETCH_PAGE);
  const frame = page.locator("#stage iframe.preview-frame");
  await expect(frame).toBeAttached();
  await page.evaluate(() => {
    const target = window as unknown as { __loads: number };
    target.__loads = 0;
    document
      .querySelector("#stage iframe.preview-frame")
      ?.addEventListener("load", () => {
        target.__loads += 1;
      });
  });
  await markPage(page);

  await confirmNewRevision(page, revision);
  const tag = updateTag(page);
  await expect(page.locator(".sketch-bar-end #update-tag")).toBeVisible();
  expect(
    await page.evaluate(() => document.activeElement?.tagName ?? "BODY")
  ).toBe("BODY");
  // 実行 iframe は読み直さない (作品は最初からやり直しにならない)。
  expect(
    await page.evaluate(
      () => (window as unknown as { __loads: number }).__loads
    )
  ).toBe(0);
  expect(await pageKept(page)).toBe(true);

  // 作品ページには守る変更が無いので、押せばすぐに読み直す。
  const reloaded = page.waitForEvent("load");
  await tag.click();
  await reloaded;
  expect(await pageKept(page)).toBe(false);
});

test("全画面表示の鑑賞中は札を出さず、「全画面を出る」ボタンに印だけを付ける", async ({
  page,
}) => {
  const revision = await serveRevision(page, () => ({
    status: 200,
    body: { sha: SERVED },
  }));
  await page.goto(SKETCH_PAGE);
  const fullscreen = page.locator("#fullscreen");
  await fullscreen.click();
  await expect(fullscreen).toHaveAttribute("data-fullscreen", "true");
  expect(await markOf(page, "#fullscreen")).toBe("none");

  await confirmNewRevision(page, revision);
  await expect(page.locator("html")).toHaveAttribute("data-service-update", "");
  await expect(updateTag(page)).toBeHidden();
  expect(await markOf(page, "#fullscreen")).not.toBe("none");

  // 全画面を出れば札が出て、印は消える。
  await fullscreen.click();
  await expect(fullscreen).toHaveAttribute("data-fullscreen", "false");
  await expect(updateTag(page)).toBeVisible();
  expect(await markOf(page, "#fullscreen")).toBe("none");
});

test("エディタの投影表示の鑑賞中は札を出さず、出るボタンに印だけを付ける", async ({
  page,
}) => {
  const revision = await serveRevision(page, () => ({
    status: 200,
    body: { sha: SERVED },
  }));
  await openEditor(page);
  if (!(await page.locator("#project-screen").isVisible())) {
    await page.locator("#inspect-open").click();
  }
  await page.locator("#project-screen").click();
  await expect(page.locator(".editor-bar")).toBeHidden();
  await markPage(page);

  await confirmNewRevision(page, revision);
  // 印は知らせを当てた後に付くので、当てたのを待ってから一度きりの判定をする。
  await expect(page.locator("html")).toHaveAttribute("data-service-update", "");
  await expect(page.locator("#exit-screen")).toBeVisible();
  expect(await markOf(page, "#exit-screen")).not.toBe("none");
  await expect(updateTag(page)).toBeHidden();
  // 投影は続いたまま (読み直さない)。
  await expect(page.locator("#editor-root")).toHaveAttribute(
    "data-projecting",
    ""
  );
  expect(await pageKept(page)).toBe(true);

  await page.keyboard.press("Escape");
  await expect(page.locator(".editor-bar")).toBeVisible();
  await expect(updateTag(page)).toBeVisible();
});

test("版の確認に失敗している間と、同じ版が返る間は知らせない", async ({
  page,
}) => {
  const answers: Answer[] = [
    // 同じ版。
    { status: 200, body: { sha: BUILT } },
    // 失敗 (応答が 200 でない・形が違う)。間隔は倍々に延びる (10 分・20 分)。
    { status: 503, body: { error: "unavailable" } },
    { status: 200, body: { sha: "not-a-sha" } },
  ];
  const revision = await serveRevision(
    page,
    () => answers.shift() ?? { status: 503, body: {} }
  );
  await page.goto(SKETCH_PAGE);
  await markPage(page);

  await checkAfter(page, revision, "05:00");
  await checkAfter(page, revision, "05:00");
  await checkAfter(page, revision, "10:00");
  await checkAfter(page, revision, "20:00");

  await expect(updateTag(page)).toBeHidden();
  await expect(page.locator("html")).not.toHaveAttribute("data-service-update");
  expect(await pageKept(page)).toBe(true);
});
