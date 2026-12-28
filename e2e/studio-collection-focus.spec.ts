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
 * - 解説 (README.md) のある作品では解説を左に足し、解説の終わりのボタンで次へ進める。作品とコードは
 *   作品ページと同じ「分ける」「コード」で見え方を替えられる (#1419)。コードを伏せたピックでは解説も
 *   出さない。狭い画面では作品を残したまま、その下で読み進められる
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

import { createStage } from "./cast-stage";
import {
  openEditor,
  openInspector,
  replaceEditorContent,
  saveAgain,
  saveNewSketch,
  typeIntoEditor,
  waitForSeal,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";
import { sketchRunOrigin } from "./sketch-origins";
import { exhibition } from "./stage-example";
import {
  closeSaved,
  addCollection,
  addOwn,
  callApi,
  collection,
  collectionMenu,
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

/** 解説を書いた作品を保存する。作品 ID を返す。 */
async function saveExplained(
  page: Page,
  title: string,
  readme: string,
  visibility: "public" | "unlisted" = "public"
): Promise<string> {
  await openEditor(page);
  await typeIntoEditor(page, drawing(44));
  await openInspector(page, "readme");
  await page.locator("#readme-start").click();
  await replaceEditorContent(page, readme);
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
    // ステージの指定が無いので、模擬投影の入口は無い (#1563)。
    await expect(part(page, "simulate")).toBeHidden();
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

  test("解説のある作品は解説を横に並べ、終わりのボタンで次へ進み、伏せたピックでは出さない (#1419)", async ({
    page,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 順に読む ${Date.now()}`,
    });
    const long = Array.from({ length: 40 }, (_, i) => `${i + 1} 行目。`);
    // 限定公開は既定の公開範囲を変える前に作る (`saveNewSketch` は既定をそのまま使う)。
    const puzzle = await saveExplained(
      page,
      "出題",
      "# 答えのコード",
      "unlisted"
    );
    const grid = await saveExplained(
      page,
      "格子",
      ["# 格子に並べる", ...long].join("\n\n")
    );
    const ids = [grid, await saveDrawn(page, "解説なし", 55), puzzle];
    await gotoStudio(page, id);
    for (const sketchId of ids) await waitForSeal(page, sketchId);
    await addCollection(page, { title: "教材" });
    const cid =
      (await collection(page, "教材").getAttribute("data-collection-id")) ?? "";
    for (const sketchId of ids) {
      await pick(page, id, cid, sketchId, sketchId === puzzle);
    }
    await gotoCollection(page, "教材");
    await formsReady(page);

    const readme = part(page, "readme");
    const stage = part(page, "stage");
    await entry(page, "教材", "格子").locator(".card").click();
    await expect(readme.locator("h3")).toHaveText("格子に並べる");
    await expectRunning(page);
    // 左から解説・コード・作品。どれも枠の中に収まり、解説は自分の欄だけを送る。
    const box = async (name: string) => (await part(page, name).boundingBox())!;
    const text = await box("readme");
    const code = await box("code");
    const work = await box("stage");
    expect(code.x).toBeGreaterThanOrEqual(text.x + text.width - 1);
    expect(work.x).toBeGreaterThanOrEqual(code.x + code.width - 1);
    for (const { y, height } of [text, code, work]) {
      expect(y + height).toBeLessThanOrEqual(page.viewportSize()!.height);
    }

    // 作品ページと同じ「分ける」「コード」で、重ねる・隠すに替わる。解説は動かない。
    const works = part(page, "work");
    await expect(works).toHaveAttribute("data-view", "split");
    await focusView(page).locator("#view-split").click();
    await expect(works).toHaveAttribute("data-view", "overlay");
    const over = await box("stage");
    expect(over.x).toBeGreaterThanOrEqual(text.x + text.width - 1);
    expect(over.width).toBeGreaterThan(work.width * 1.5);
    expect((await box("code")).x).toBeCloseTo(over.x, 0);
    await focusView(page).locator("#view-code").click();
    await expect(works).toHaveAttribute("data-view", "work");
    await expect(part(page, "code")).toBeHidden();
    await expect(part(page, "readme")).toBeVisible();
    // キーでも戻せる。選んだ見え方 (重ねる) は隣へ移っても続く。
    await page.keyboard.press("ControlOrMeta+Backslash");
    await expect(works).toHaveAttribute("data-view", "overlay");

    // 読み終えた所のボタンで次へ。解説の無い作品は、今までの並べ方のまま。
    const onward = part(page, "onward");
    await onward.scrollIntoViewIfNeeded();
    await expect(onward).toHaveText("次: 解説なし");
    await onward.click();
    await expect(part(page, "title")).toHaveText("解説なし");
    await expect(part(page, "file")).toContainText("background(55)");
    await expect(readme).toBeHidden();
    await expect(works).toHaveAttribute("data-view", "overlay");
    await focusView(page).locator("#view-split").click();

    // コードを伏せたピックは、解説にもコードが書いてありうるので出さず、DOM にも置かない。
    await part(page, "next").click();
    await expect(part(page, "title")).toHaveText("出題");
    await expectRunning(page);
    await expect(readme).toBeHidden();
    await expect(focusView(page)).not.toContainText("答えのコード");
    // 作品だけを見せ、コードを出す口も置かない (キーでも出ない)。
    await expect(focusView(page).locator("#view-code")).toBeHidden();
    await page.keyboard.press("ControlOrMeta+Backslash");
    await expect(works).toHaveAttribute("data-view", "work");

    // 狭い画面では作品だけから始め、その下で解説を読む。横にはあふれない。
    await page.keyboard.press("Escape");
    await expect(focusView(page)).toBeHidden();
    await page.setViewportSize({ width: 390, height: 760 });
    await entry(page, "教材", "格子").locator(".card").click();
    await expect(readme.locator("h3")).toHaveText("格子に並べる");
    await expectRunning(page);
    await expect(works).toHaveAttribute("data-view", "work");
    const above = await box("stage");
    expect((await box("readme")).y).toBeGreaterThanOrEqual(
      above.y + above.height - 1
    );
    await onward.scrollIntoViewIfNeeded();
    await expect(stage).toBeInViewport({ ratio: 1 });
    expect(
      await focusView(page).evaluate((el) => el.scrollWidth - el.clientWidth)
    ).toBe(0);
    // 隣から戻ると、読み始めの位置に戻る。
    await part(page, "next").click();
    await part(page, "prev").click();
    await expect(readme.locator("h3")).toBeInViewport();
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
    const stage = await createStage(page, "教室の壁", exhibition);
    await addCollection(page, {
      title: "出題",
      stage: `${WEB_ORIGIN}/stages/${stage}`,
    });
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
      // 見る人が映せない作品には、模擬投影の入口を出さない (#1563)。
      await expect(part(member, "simulate")).toBeHidden();
      await expect(focusView(member)).not.toContainText("background(66)");
      await expect(member.locator(`a[href*="${puzzle}"]`)).toHaveCount(0);

      // 隣の公開の見本はコードを出す (伏せるのはピックごと)。
      await part(member, "next").click();
      await expect(part(member, "title")).toHaveText("公開の見本");
      await expect(part(member, "code")).toBeVisible();
      await expect(part(member, "file")).toContainText("background(77)");
      await expect(part(member, "code-hidden-mark")).toBeHidden();
      await expect(part(member, "link")).toBeVisible();
      await expect(part(member, "simulate")).toBeVisible();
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

  test("主催が決めた間隔と、作品ごとの長さで替わる (#1435)", async ({
    page,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 長さ ${Date.now()}`,
    });
    const ids: string[] = [];
    for (const [index, title] of ["速い見本", "遅い見本"].entries()) {
      ids.push(await saveDrawn(page, title, 10 + index));
    }
    await gotoStudio(page, id);
    for (const sketchId of ids) await waitForSeal(page, sketchId);
    await addCollection(page, { title: "展示の回", playSeconds: 15 });
    const target = collection(page, "展示の回");
    const cid = (await target.getAttribute("data-collection-id")) ?? "";
    for (const sketchId of ids) await pick(page, id, cid, sketchId);
    await gotoCollection(page, "展示の回");

    // 遅い見本だけ 40 秒にする。範囲の外は送らず、欄の下に理由を出す。
    await collectionMenu(target, "作品の並びと長さ");
    const dialog = page.locator("dialog[data-entry-order]");
    const field = dialog.getByLabel("「遅い見本」を見せる秒数");
    await field.fill("2");
    await field.blur();
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(dialog.locator("[data-save-state]")).toContainText("未保存");
    // 直さずに閉じようとすると確かめる。やめたら開いたまま。
    await dialog.getByRole("button", { name: "閉じる" }).click();
    await page
      .getByRole("dialog", { name: "保存せずに閉じますか" })
      .getByRole("button", { name: "やめる" })
      .click();
    await expect(dialog).toBeVisible();
    await field.fill("40");
    await expect(field).not.toHaveAttribute("aria-invalid");
    await closeSaved(dialog);
    // 長さだけを変えても、並べ替えたことにはならない。
    await collectionMenu(target, "作品の並びと長さ");
    await expect(field).toHaveValue("40");
    await expect(
      dialog.getByRole("button", { name: "元の並びに戻す" })
    ).toHaveCount(0);

    await page.clock.install();
    await gotoCollection(page, "展示の回");
    await formsReady(page);
    await entry(page, "展示の回", "速い見本").locator(".card").click();
    await expect(part(page, "title")).toHaveText("速い見本");
    await expect(part(page, "interval")).toHaveValue("15");
    await pauseClock(page);
    await part(page, "rotate").click();
    await page.clock.runFor(15_000);
    await expect(part(page, "title")).toHaveText("遅い見本");
    await page.clock.runFor(39_500);
    await expect(part(page, "title")).toHaveText("遅い見本");
    await page.clock.runFor(500);
    await expect(part(page, "title")).toHaveText("速い見本");

    // 見る人が間隔を選んだら、作品ごとの長さより優先する。
    await part(page, "interval").selectOption("10");
    await page.clock.runFor(10_000);
    await expect(part(page, "title")).toHaveText("遅い見本");
    await page.clock.runFor(10_000);
    await expect(part(page, "title")).toHaveText("速い見本");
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
