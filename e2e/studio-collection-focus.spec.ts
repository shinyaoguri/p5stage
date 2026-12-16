/**
 * コレクションのページで 1 本を大きく見る枠 (#918 / #762 の決定「案 B」・ADR 0140)。
 *
 * 確かめる約束:
 *
 * - タイルは静止画だけで、他人のコードを動かさない (ADR 0019)。乗せても実行 iframe を置かない
 * - タイルを押すと、ページを移らずに選んだ 1 本を重ね、その 1 本だけを作品ごとの別オリジンの
 *   実行 iframe (要件 5.1 / #628) で動かし、コードを出す
 * - 前 / 次・← / → で隣へ移る (端では反対の端へ回る)。移るたびに前の iframe を捨てる
 * - 閉じる・Escape で閉じ、iframe を捨て、最後に見ていた作品のタイルへフォーカスを戻す。
 *   キーボード (Enter) でも開ける
 * - 作業中の作品は、作者が保存するたびに書き換えに追従する (ADR 0017・0131)
 * - コードを伏せたピック (ADR 0055) は動きだけを見せ、コードの欄も作品ページへのリンクも出さない
 * - 順に替える (#920 / ADR 0140 決定 7): 押すまでは回さず、押したら間隔ごとに次へ進む。間隔を
 *   選び直せ、一時停止・再開 (K キーでも) でき、手動で替えたらその作品から数え直す。タブが裏の間は
 *   数えず、閉じたら止める。回すのは絞り込みのチップで見えているタイルだけ
 *
 * 最初に動かす版の選び方・前 / 次の回り方・ページが描いた値の読み方は単体テスト
 * (`apps/web/test/studio-collection-focus.test.ts`)、順に替える時間の扱いは
 * (`apps/web/test/studio-collection-rotation.test.ts`) が固定している。順に替えるテストは時計を
 * 止めて進める (`page.clock`) ので、作品が動き出すのは待たない (題と位置だけを見る)。
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  openEditor,
  replaceEditorContent,
  saveAgain,
  saveNewSketch,
  typeIntoEditor,
  waitForSeal,
} from "./helpers";
import { sketchRunOrigin } from "./sketch-origins";
import {
  addCollection,
  addOwn,
  callApi,
  collection,
  createStudioAsHost,
  entry,
  formsReady,
  gotoCollection,
  gotoStudio,
  inviteUrl,
  joinAsMember,
  memberContext,
} from "./studio-helpers";

/** カードのホバー再生が動き出すまでの待ち (card-player.ts の HOVER_DELAY_MS) より十分長い間。 */
const LONGER_THAN_HOVER_DELAY_MS = 1500;

/** 順に替える既定の間隔 (#920 の決定。`DEFAULT_ROTATION_INTERVAL_SECONDS`)。 */
const DEFAULT_ROTATION_MS = 20_000;

/**
 * 「進まない」ことを確かめる間 (間隔 10 秒の 4 回分)。3 本を回すので、3 の倍数の回数だけ
 * 進むと元の作品に戻って見分けが付かない。
 */
const WITHOUT_ROTATION_MS = 40_000;

/** 大きく見る枠。 */
function focusView(page: Page): Locator {
  return page.locator("dialog[data-focus-view]");
}

/** 枠の中の部品 (`data-focus-<name>`)。 */
function part(page: Page, name: string): Locator {
  return focusView(page).locator(`[data-focus-${name}]`);
}

/** 作品が画面に出るまで待つ (ランナーが `rendered` を返した)。 */
async function expectRunning(page: Page): Promise<void> {
  await expect(part(page, "stage")).toHaveAttribute("data-state", "running");
}

/** 1 行で書ける、見分けの付くスケッチ。`shade` がコードと描画の両方の目印。 */
function drawing(shade: number): string {
  return `function setup(){ createCanvas(80,80); background(${shade}); noLoop(); }`;
}

/** 主催が描いた作品を保存する。作品 ID を返す。 */
async function saveDrawn(
  page: Page,
  title: string,
  shade: number,
  visibility: "public" | "unlisted" = "public"
): Promise<string> {
  await openEditor(page);
  await typeIntoEditor(page, drawing(shade));
  return saveNewSketch(page, title, visibility);
}

/** 主催のピックとして置く。 */
async function pick(
  page: Page,
  studioId: string,
  collectionId: string,
  sketch: string,
  hideCode = false
): Promise<void> {
  expect(
    await callApi(
      page,
      "POST",
      `/api/studios/${studioId}/collections/${collectionId}/entries`,
      { sketch, hideCode }
    )
  ).toBe(200);
}

test.describe("コレクションのページで 1 本を大きく見る", () => {
  test("タイルは動かさず、押した 1 本だけを動かしてコード付きで重ね、隣へ移り、閉じるとタイルへ戻る", async ({
    page,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 大きく見る ${Date.now()}`,
    });
    const sketches = [
      { title: "一つ目の見本", shade: 11 },
      { title: "二つ目の見本", shade: 22 },
      { title: "三つ目の見本", shade: 33 },
    ];
    const ids: string[] = [];
    for (const sketch of sketches) {
      ids.push(await saveDrawn(page, sketch.title, sketch.shade));
    }
    await gotoStudio(page, id);
    // 区切りが付いた版 (作品の顔) を動かすので、付くのを待つ。
    for (const sketchId of ids) await waitForSeal(page, sketchId);
    await addCollection(page, { title: "見本の回" });
    const cid =
      (await collection(page, "見本の回").getAttribute("data-collection-id")) ??
      "";
    for (const sketchId of ids) await pick(page, id, cid, sketchId);

    await gotoCollection(page, "見本の回");
    await formsReady(page);
    const collectionUrl = page.url();
    const tile = (index: number) =>
      entry(page, "見本の回", sketches[index]?.title ?? "").locator(".card");

    // タイルは静止画だけ。乗せても実行 iframe を置かない (ADR 0019)。
    await expect(tile(0)).not.toHaveAttribute("data-play-sketch");
    await tile(0).hover();
    await page.waitForTimeout(LONGER_THAN_HOVER_DELAY_MS);
    await expect(page.locator("iframe")).toHaveCount(0);
    await expect(focusView(page)).toBeHidden();

    // 押すと、ページを移らずに 1 本を重ねる。
    await tile(1).click();
    await expect(focusView(page)).toBeVisible();
    await expect(page).toHaveURL(collectionUrl);
    await expect(part(page, "title")).toHaveText("二つ目の見本");
    await expect(part(page, "author")).toHaveText("@e2e-user");
    await expect(part(page, "position")).toHaveText("2 / 3");
    await expect(part(page, "file")).toContainText("background(22)");
    await expect(part(page, "link")).toHaveAttribute(
      "href",
      new RegExp(`/${ids[1]}$`)
    );
    // 作業中でない作品には、追従の札も作業中の札も出さない。
    await expect(part(page, "working")).toBeHidden();
    await expect(part(page, "follow")).toBeHidden();
    await expectRunning(page);
    // 動くのはこの 1 本だけ。作品ごとの別オリジンの実行環境で動かす (要件 5.1 / #628)。
    await expect(page.locator("iframe")).toHaveCount(1);
    await expect(part(page, "stage").locator("iframe")).toHaveAttribute(
      "src",
      `${await sketchRunOrigin(ids[1] ?? "")}/runner/`
    );

    // 次へ。前の iframe は捨て、隣の作品だけを動かす。
    await part(page, "next").click();
    await expect(part(page, "title")).toHaveText("三つ目の見本");
    await expect(part(page, "position")).toHaveText("3 / 3");
    await expect(part(page, "file")).toContainText("background(33)");
    await expectRunning(page);
    await expect(page.locator("iframe")).toHaveCount(1);
    await expect(part(page, "stage").locator("iframe")).toHaveAttribute(
      "src",
      `${await sketchRunOrigin(ids[2] ?? "")}/runner/`
    );

    // → で最後から最初へ回り、← で戻る。
    await page.keyboard.press("ArrowRight");
    await expect(part(page, "title")).toHaveText("一つ目の見本");
    await expect(part(page, "file")).toContainText("background(11)");
    await page.keyboard.press("ArrowLeft");
    await expect(part(page, "title")).toHaveText("三つ目の見本");
    await part(page, "prev").click();
    await expect(part(page, "title")).toHaveText("二つ目の見本");
    await page.keyboard.press("ArrowRight");
    await expect(part(page, "title")).toHaveText("三つ目の見本");

    // Escape で閉じると、実行 iframe を捨て、最後に見ていた作品のタイルへフォーカスが戻る。
    await page.keyboard.press("Escape");
    await expect(focusView(page)).toBeHidden();
    await expect(page.locator("iframe")).toHaveCount(0);
    await expect(tile(2)).toBeFocused();
    await expect(page).toHaveURL(collectionUrl);

    // キーボードでも開ける。閉じるボタンでも閉じ、開いたタイルへ戻る。
    await tile(0).focus();
    await page.keyboard.press("Enter");
    await expect(focusView(page)).toBeVisible();
    await expect(part(page, "title")).toHaveText("一つ目の見本");
    await expect(part(page, "close")).toBeFocused();
    await part(page, "close").click();
    await expect(focusView(page)).toBeHidden();
    await expect(page.locator("iframe")).toHaveCount(0);
    await expect(tile(0)).toBeFocused();
  });

  test("作業中の作品は、作者が保存するたびに書き換えに追従する", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 大きく見る作業中 ${Date.now()}`,
    });
    await addCollection(page, { title: "見せ合う回", shareWork: true });
    const invite = await inviteUrl(page);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      const title = "書いている作品";
      const sketchId = await saveDrawn(member, title, 44);
      await gotoStudio(member, id);
      await addOwn(member, "見せ合う回", { id: sketchId, title });

      // 見せ合うコレクションに出した作品は、エディタで開いているだけで作業中になる (ADR 0131)。
      const editor = await context.newPage();
      await editor.goto(`/edit?sketch=${sketchId}`);
      await expect(editor.locator("#editor-root")).toHaveAttribute(
        "data-broadcast",
        "connected"
      );

      const working = collection(page, "見せ合う回").locator(
        "[data-entries] li[data-working]"
      );
      await expect
        .poll(async () => {
          await gotoCollection(page, "見せ合う回");
          return working.count();
        })
        .toBe(1);
      await formsReady(page);
      await working.locator(".card").click();
      await expect(part(page, "title")).toHaveText(title);
      await expect(part(page, "working")).toBeVisible();
      await expect(part(page, "file")).toContainText("background(44)");
      await expectRunning(page);
      // 繋がったら「書き換えに追従しています」と言う。
      await expect(focusView(page)).toHaveAttribute("data-live-state", "live");
      await expect(part(page, "follow")).toHaveText(
        "作業中 — 書き換えに追従しています"
      );
      const before = await focusView(page).getAttribute("data-revision");

      // 作者が書き換えて保存すると、ページを読み直さずにコードと実行が差し替わる。
      await replaceEditorContent(editor, drawing(55));
      await saveAgain(editor);
      await expect(part(page, "file")).toContainText("background(55)");
      await expect(focusView(page)).not.toHaveAttribute(
        "data-revision",
        before ?? ""
      );
      await expectRunning(page);
      await expect(page.locator("iframe")).toHaveCount(1);
    } finally {
      await context.close();
    }
  });

  test("コードを伏せたピックは動きだけを見せ、コードも作品ページへのリンクも出さない", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 大きく見る伏せたコード ${Date.now()}`,
    });
    const puzzle = await saveDrawn(page, "動きの出題", 66, "unlisted");
    const sample = await saveDrawn(page, "公開の見本", 77);
    await gotoStudio(page, id);
    await waitForSeal(page, puzzle);
    await waitForSeal(page, sample);
    await addCollection(page, { title: "出題" });
    const cid =
      (await collection(page, "出題").getAttribute("data-collection-id")) ?? "";
    await pick(page, id, cid, puzzle, true);
    await pick(page, id, cid, sample);
    const invite = await inviteUrl(page);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      await gotoCollection(member, "出題");
      await formsReady(member);

      // 伏せたピックのタイルはリンクではないが、押せる (キーボードでも)。
      const hidden = entry(member, "出題", "動きの出題").locator(".card");
      await expect(hidden).toHaveAttribute("role", "button");
      await hidden.focus();
      await member.keyboard.press("Enter");
      await expect(part(member, "title")).toHaveText("動きの出題");
      // 動きは見せる (この 1 本だけを動かす)。
      await expectRunning(member);
      await expect(member.locator("iframe")).toHaveCount(1);
      // コードの欄ごと出さず、中身も DOM に置かない。作品ページへのリンクも無い。
      await expect(part(member, "code-hidden-mark")).toHaveText(
        "コードは伏せてあります"
      );
      await expect(part(member, "code")).toBeHidden();
      await expect(part(member, "file")).toHaveText("");
      await expect(part(member, "link")).toBeHidden();
      await expect(focusView(member)).not.toContainText("background(66)");
      await expect(member.locator(`a[href*="${puzzle}"]`)).toHaveCount(0);

      // 隣の公開の見本はコードを出す (伏せるのはピックごと)。
      await part(member, "next").click();
      await expect(part(member, "title")).toHaveText("公開の見本");
      await expect(part(member, "code")).toBeVisible();
      await expect(part(member, "file")).toContainText("background(77)");
      await expect(part(member, "code-hidden-mark")).toBeHidden();
      await expect(part(member, "link")).toBeVisible();
      // 戻ると、また伏せる (前の作品のコードを残さない)。
      await part(member, "prev").click();
      await expect(part(member, "title")).toHaveText("動きの出題");
      await expect(part(member, "code")).toBeHidden();
      await expect(part(member, "file")).toHaveText("");
      await expectRunning(member);
    } finally {
      await context.close();
    }
  });
});

/**
 * 時計を止める。以後のタイマーは `page.clock.runFor` で進めた分だけ動く
 * (`page.clock.install` を済ませてから呼ぶ)。
 */
async function pauseClock(page: Page): Promise<void> {
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
}

/** タブを裏に回した / 戻したことにする (`document.hidden` と `visibilitychange`)。 */
async function setHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => value,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

test.describe("大きく見る枠で順に替える (#920)", () => {
  test("押すと間隔ごとに次へ進み、間隔を選び直せ、一時停止・再開でき、手動で替えたらその作品から数え直す", async ({
    page,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 順に替える ${Date.now()}`,
    });
    const titles = ["一つ目の見本", "二つ目の見本", "三つ目の見本"];
    const ids: string[] = [];
    for (const [index, title] of titles.entries()) {
      ids.push(await saveDrawn(page, title, 10 + index));
    }
    await gotoStudio(page, id);
    for (const sketchId of ids) await waitForSeal(page, sketchId);
    await addCollection(page, { title: "回す回" });
    const cid =
      (await collection(page, "回す回").getAttribute("data-collection-id")) ??
      "";
    for (const sketchId of ids) await pick(page, id, cid, sketchId);

    await page.clock.install();
    await gotoCollection(page, "回す回");
    await formsReady(page);
    await entry(page, "回す回", "一つ目の見本").locator(".card").click();
    await expect(part(page, "title")).toHaveText("一つ目の見本");
    const rotate = part(page, "rotate");
    const interval = part(page, "interval");
    await expect(rotate).toHaveText("順に替える");
    await expect(rotate).toBeEnabled();
    await expect(interval).toHaveValue("20");
    await expect(interval.locator("option")).toHaveText([
      "10 秒ごと",
      "20 秒ごと",
      "30 秒ごと",
      "60 秒ごと",
    ]);
    await pauseClock(page);

    // 開いただけでは回さない。
    await page.clock.runFor(DEFAULT_ROTATION_MS * 2);
    await expect(part(page, "title")).toHaveText("一つ目の見本");

    // 押すと、既定の 20 秒ごとに次へ進む。最後からは最初へ回る。
    await rotate.click();
    await expect(rotate).toHaveText("一時停止");
    await expect(focusView(page)).toHaveAttribute("data-rotation", "running");
    await page.clock.runFor(DEFAULT_ROTATION_MS - 500);
    await expect(part(page, "title")).toHaveText("一つ目の見本");
    await page.clock.runFor(500);
    await expect(part(page, "title")).toHaveText("二つ目の見本");
    await expect(part(page, "position")).toHaveText("2 / 3");
    await page.clock.runFor(DEFAULT_ROTATION_MS);
    await expect(part(page, "title")).toHaveText("三つ目の見本");
    await page.clock.runFor(DEFAULT_ROTATION_MS);
    await expect(part(page, "title")).toHaveText("一つ目の見本");

    // 手動で替えたら、その作品から数え直す (ADR 0137 決定 2)。
    await page.clock.runFor(15_000);
    await part(page, "next").click();
    await expect(part(page, "title")).toHaveText("二つ目の見本");
    await page.clock.runFor(15_000);
    await expect(part(page, "title")).toHaveText("二つ目の見本");
    await page.clock.runFor(5_000);
    await expect(part(page, "title")).toHaveText("三つ目の見本");

    // 間隔を選び直すと、新しい間隔で今の作品から数え直す。
    await page.clock.runFor(5_000);
    await interval.selectOption("10");
    await page.clock.runFor(9_500);
    await expect(part(page, "title")).toHaveText("三つ目の見本");
    await page.clock.runFor(500);
    await expect(part(page, "title")).toHaveText("一つ目の見本");

    // 一時停止の間は進まない。K キーでも再開でき、その作品から数え直す。
    await rotate.click();
    await expect(rotate).toHaveText("再開");
    await expect(focusView(page)).toHaveAttribute("data-rotation", "paused");
    await page.clock.runFor(WITHOUT_ROTATION_MS);
    await expect(part(page, "title")).toHaveText("一つ目の見本");
    await page.keyboard.press("k");
    await expect(rotate).toHaveText("一時停止");
    await page.clock.runFor(9_500);
    await expect(part(page, "title")).toHaveText("一つ目の見本");
    await page.clock.runFor(500);
    await expect(part(page, "title")).toHaveText("二つ目の見本");

    // タブを裏に回している間は数えない。戻ったら、今の作品から数え直す。
    await setHidden(page, true);
    await page.clock.runFor(WITHOUT_ROTATION_MS);
    await expect(part(page, "title")).toHaveText("二つ目の見本");
    await setHidden(page, false);
    await expect(rotate).toHaveText("一時停止");
    await page.clock.runFor(10_000);
    await expect(part(page, "title")).toHaveText("三つ目の見本");

    // 閉じたら止める。次に開いても、押すまでは回さない。
    await page.keyboard.press("Escape");
    await expect(focusView(page)).toBeHidden();
    await expect(focusView(page)).toHaveAttribute("data-rotation", "off");
    await entry(page, "回す回", "一つ目の見本").locator(".card").click();
    await expect(rotate).toHaveText("順に替える");
    await page.clock.runFor(WITHOUT_ROTATION_MS);
    await expect(part(page, "title")).toHaveText("一つ目の見本");
  });

  test("回すのは、絞り込みのチップで見えているタイルだけ", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 順に替える絞り込み ${Date.now()}`,
    });
    await addCollection(page, { title: "見せ合って回す回", shareWork: true });
    const cid =
      (await collection(page, "見せ合って回す回").getAttribute(
        "data-collection-id"
      )) ?? "";
    // 主催の見本は出された作品だが、作業中ではない。
    const sample = await saveDrawn(page, "主催の見本", 90);
    await gotoStudio(page, id);
    await waitForSeal(page, sample);
    await pick(page, id, cid, sample);
    const invite = await inviteUrl(page);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      const working = ["書いている作品 A", "書いている作品 B"];
      for (const [index, title] of working.entries()) {
        const sketchId = await saveDrawn(member, title, 100 + index);
        await gotoStudio(member, id);
        await addOwn(member, "見せ合って回す回", { id: sketchId, title });
        // 見せ合うコレクションに出した作品は、エディタで開いているだけで作業中になる (ADR 0131)。
        const editor = await context.newPage();
        await editor.goto(`/edit?sketch=${sketchId}`);
        await expect(editor.locator("#editor-root")).toHaveAttribute(
          "data-broadcast",
          "connected"
        );
      }

      await page.clock.install();
      const workingTiles = collection(page, "見せ合って回す回").locator(
        "[data-entries] li[data-working]"
      );
      await expect
        .poll(async () => {
          await gotoCollection(page, "見せ合って回す回");
          return workingTiles.count();
        })
        .toBe(2);
      await formsReady(page);

      // 作業中だけに絞ると、主催の見本は回らない。
      await page.locator('[data-tile-filter-option="working"]').click();
      await expect(entry(page, "見せ合って回す回", "主催の見本")).toBeHidden();
      await workingTiles.first().locator(".card").click();
      await expect(part(page, "position")).toHaveText("1 / 2");
      const first = (await part(page, "title").textContent()) ?? "";
      const second = working.find((title) => title !== first) ?? "";
      expect(working).toContain(first);
      await pauseClock(page);
      await part(page, "rotate").click();
      for (const title of [second, first, second]) {
        await page.clock.runFor(DEFAULT_ROTATION_MS);
        await expect(part(page, "title")).toHaveText(title);
      }
      await expect(part(page, "position")).toHaveText("2 / 2");

      // すべてに戻すと、主催の見本も含めて 3 本を回る。
      await page.keyboard.press("Escape");
      await page.locator('[data-tile-filter-option="all"]').click();
      await entry(page, "見せ合って回す回", "主催の見本")
        .locator(".card")
        .click();
      await expect(part(page, "title")).toHaveText("主催の見本");
      await part(page, "rotate").click();
      const seen: string[] = [];
      for (let step = 0; step < 3; step++) {
        const before = (await part(page, "title").textContent()) ?? "";
        await page.clock.runFor(DEFAULT_ROTATION_MS);
        await expect(part(page, "title")).not.toHaveText(before);
        seen.push((await part(page, "title").textContent()) ?? "");
      }
      expect(seen.toSorted()).toEqual(["主催の見本", ...working].toSorted());
      expect(seen.at(-1)).toBe("主催の見本");
    } finally {
      await context.close();
    }
  });
});
