/**
 * 作品ページの版のシークバー (#399 / ADR 0062)。
 *
 * ここでしか確かめられないのは、**ページを遷移せずに**コードと実行が入れ替わり、
 * URL・「戻る」・作者の保存への追従がそれと食い違わないこと。そして取りに行く回数が
 * 止まった位置の分だけで済むこと (Workers のリクエストを増やしすぎない約束)。
 *
 * 作品はテストの中でエディタから保存して作る。種の作品は、ローカルの R2 が実行を
 * またいで残るため、埋め直しが後から取り込んだ版が最新より後ろに並ぶことがあり
 * (`revisions.spec.ts` の注意)、そうなるとシークバーは出ない (`scrubTimeline`)。
 */

import { expect, test, type Page } from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  addOlderGistRevisions,
  expectGeneration,
  login,
  openEditor,
  openInfoPanel,
  openSideDrawer,
  openSketchGistId,
  saveAgain,
  saveNewSketch,
  typeIntoEditor,
  waitForSeal,
  wakeSketchCards,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";

/** 1 行で書ける形 (Monaco の自動補完と喧嘩しない — helpers.ts)。実行面にも目印を残す。 */
function sketchCode(marker: string): string {
  return `function setup(){ createCanvas(120,120); background(20); noLoop(); createDiv('${marker}').id('marker'); }`;
}

/** 実行中のスケッチが残した目印 (`live.spec.ts` と同じ読み方)。 */
async function sketchMarkers(page: Page): Promise<string[]> {
  const found: string[] = [];
  for (const frame of page.frames()) {
    if (frame.url() !== "about:srcdoc") continue;
    try {
      const text = await frame.evaluate(
        () => document.getElementById("marker")?.textContent ?? null
      );
      if (text !== null) found.push(text);
    } catch {
      // 差し替えの途中でフレームが外れた。次の呼び出しで見直す。
    }
  }
  return found;
}

/**
 * 保存のたびに版が 1 つ増える作品を作る。`markers` の順に保存する。
 *
 * 編集の回の区切りが付くまで待って返す (#679)。作品ページの履歴に並ぶのは区切りの付いた
 * 版だけ。エディタは開いたまま。
 */
async function sketchWithHistory(
  page: Page,
  title: string,
  markers: readonly string[]
): Promise<string> {
  await openEditor(page);
  await login(page);
  const [first, ...rest] = markers;
  await typeIntoEditor(page, sketchCode(first ?? ""));
  const id = await saveNewSketch(page, title, "public");
  for (const marker of rest) {
    await typeIntoEditor(page, sketchCode(marker));
    await saveAgain(page);
  }
  await waitForSeal(page, id);
  return id;
}

function codeOf(page: Page) {
  return page.locator('.sketch-file[data-file="sketch.js"]');
}

function scrubber(page: Page) {
  return page.locator(".sketch-scrub-range");
}

/**
 * ページを読み直していないかを確かめる目印を置く。
 *
 * `framenavigated` は `pushState` でも起きるので数えられない。代わりに window に
 * 目印を置き、読み直されれば消えることを使う。
 */
async function markDocument(page: Page): Promise<() => Promise<boolean>> {
  await page.evaluate(() => {
    (window as unknown as { __scrubMark?: boolean }).__scrubMark = true;
  });
  return () =>
    page.evaluate(
      () =>
        (window as unknown as { __scrubMark?: boolean }).__scrubMark === true
    );
}

/** 版の中身を取りに行った回数。 */
function countRevisionFetches(page: Page): () => number {
  let count = 0;
  page.on("request", (request) => {
    if (/\/api\/sketches\/[^/]+\/revisions\//.test(request.url())) count += 1;
  });
  return () => count;
}

test.describe("版のシークバー", () => {
  test("動かすと、ページを遷移せずにコードと実行が入れ替わり、戻るで戻る", async ({
    page,
  }) => {
    const id = await sketchWithHistory(page, "シークバーの作品", [
      "SCRUB_V1",
      "SCRUB_V2",
    ]);
    const path = `/@${FAKE_VIEWER.login}/${id}`;
    await page.goto(path);

    await expect(page.locator("#sketch-scrub")).toBeVisible();
    await expect(scrubber(page)).toHaveAttribute("aria-valuetext", /最新/);
    await expect
      .poll(() => sketchMarkers(page), { timeout: 15_000 })
      .toContain("SCRUB_V2");

    const sameDocument = await markDocument(page);
    await scrubber(page).focus();
    await page.keyboard.press("ArrowLeft");

    await expect(codeOf(page)).toContainText("SCRUB_V1");
    await expect
      .poll(() => sketchMarkers(page), { timeout: 15_000 })
      .toContain("SCRUB_V1");
    await expect(page).toHaveURL(/\?rev=[0-9a-f]+$/);
    await expect(page.locator("#sketch-past")).toBeVisible();
    // 過去の版では、最新にしか意味の無いもの (ライブの印など) を CSS が隠す。
    await expect(page.locator(".sketch-page")).toHaveAttribute(
      "data-past",
      "1"
    );

    // 戻るで最新へ。URL は正規 URL (クエリ無し) に戻る。
    await page.evaluate(() => window.history.back());
    await expect(codeOf(page)).toContainText("SCRUB_V2");
    await expect(page).toHaveURL(`${WEB_ORIGIN}${path}`);
    await expect(page.locator("#sketch-past")).toBeHidden();

    expect(await sameDocument()).toBe(true);
  });

  test("過去の版で開いても、左上の札の「最新へ」でその場で戻れる", async ({
    page,
  }) => {
    const id = await sketchWithHistory(page, "最新へ戻る作品", [
      "LATEST_V1",
      "LATEST_V2",
    ]);
    const path = `/@${FAKE_VIEWER.login}/${id}`;
    await page.goto(path);
    // 1 つ前の版の URL を、シークバーから読む (SHA を知らなくてよいように)。
    await scrubber(page).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(page).toHaveURL(/\?rev=/);
    const pastUrl = page.url();

    // 過去の版の URL を直接開く (SSR が過去の版を出す)。
    await page.goto(pastUrl);
    await expect(codeOf(page)).toContainText("LATEST_V1");
    await expect(page.locator("#sketch-scrub")).toBeVisible();

    const sameDocument = await markDocument(page);
    await page.locator("#sketch-past-latest").click();

    await expect(codeOf(page)).toContainText("LATEST_V2");
    await expect(page).toHaveURL(`${WEB_ORIGIN}${path}`);
    await expect(page.locator("#sketch-past")).toBeHidden();
    expect(await sameDocument()).toBe(true);
  });

  test("取りに行くのは止まった位置だけで、一度見た版は取り直さない", async ({
    page,
  }) => {
    const id = await sketchWithHistory(page, "間引く作品", [
      "FETCH_V1",
      "FETCH_V2",
      "FETCH_V3",
    ]);
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-scrub")).toBeVisible();

    const fetches = countRevisionFetches(page);
    // 札は手を動かした時だけ出て、消えている間は掴めない (#505)。
    await wakeSketchCards(page);
    const box = await scrubber(page).boundingBox();
    if (box === null) throw new Error("シークバーが見えていません");
    const y = box.y + box.height / 2;

    // 右端 (最新) から左端まで一息に引く。真ん中の版は通り過ぎるだけ。
    await page.mouse.move(box.x + box.width - 4, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 2, y, { steps: 8 });
    await page.mouse.up();
    await expect(codeOf(page)).toContainText("FETCH_V1");
    expect(fetches()).toBe(1);

    // 右端 (開いた時点の版) へ戻り、もう一度左端へ。どちらも手元にある。
    await scrubber(page).focus();
    await page.keyboard.press("End");
    await expect(codeOf(page)).toContainText("FETCH_V3");
    await page.keyboard.press("Home");
    await expect(codeOf(page)).toContainText("FETCH_V1");
    expect(fetches()).toBe(1);
  });

  test("版が取れなければ、普通の遷移に落とす", async ({ page }) => {
    const id = await sketchWithHistory(page, "取れない作品", [
      "FAIL_V1",
      "FAIL_V2",
    ]);
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-scrub")).toBeVisible();

    await page.route(/\/api\/sketches\/[^/]+\/revisions\//, (route) =>
      route.fulfill({ status: 500 })
    );
    await scrubber(page).focus();
    await page.keyboard.press("ArrowLeft");

    // サーバが過去の版のページを出す (SSR — 中身は台帳と R2 から)。
    await page.waitForURL(/\?rev=/);
    await expect(codeOf(page)).toContainText("FAIL_V1");
    await expect(page.locator("#sketch-past")).toBeVisible();
  });

  test("今は開けない版 (503) では遷移せず、前の版のまま留まって知らせる (#702)", async ({
    page,
  }) => {
    const id = await sketchWithHistory(page, "今は開けない作品", [
      "BUSY_V1",
      "BUSY_V2",
    ]);
    const path = `/@${FAKE_VIEWER.login}/${id}`;
    await page.goto(path);
    await expect(page.locator("#sketch-scrub")).toBeVisible();
    const sameDocument = await markDocument(page);

    // GitHub から取れない (ADR 0109)。遷移してもサーバは同じ理由で開けない。
    await page.route(/\/api\/sketches\/[^/]+\/revisions\//, (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "revision_unavailable" }),
      })
    );
    await scrubber(page).focus();
    await page.keyboard.press("ArrowLeft");

    await expect(page.locator(".sketch-scrub-caption")).toHaveText(
      "今はこの版を開けません"
    );
    // つまみは見せている版 (最新) へ戻り、ページも URL も動かない。
    await expect(scrubber(page)).toHaveAttribute("aria-valuetext", /最新/);
    await expect(codeOf(page)).toContainText("BUSY_V2");
    await expect(page).toHaveURL(`${WEB_ORIGIN}${path}`);
    expect(await sameDocument()).toBe(true);
  });

  test("左端まで動かすと、台帳に無い古い版を Gist から並べ足し、その版に入れ替わる (#702)", async ({
    page,
    request,
  }) => {
    // p5stage で 2 版保存した作品の Gist に、台帳に無いもっと古い版を 2 つ積む
    // (台帳ができる前の版・片付いた版にあたる)。最初の版から台帳に載っている新しい作品では
    // Gist を見に行かないので、古くからある種の作品に保存する (#914)。
    const id = "E2EOldHistory001";
    await openEditor(page);
    await login(page);
    await page.goto(`/edit?sketch=${id}`);
    await expectGeneration(page, 1);
    for (const marker of ["LEDGER_V1", "LEDGER_V2"]) {
      await typeIntoEditor(page, sketchCode(marker));
      await saveAgain(page);
    }
    await waitForSeal(page, id);
    await addOlderGistRevisions(request, await openSketchGistId(page), [
      sketchCode("GIST_V1"),
      sketchCode("GIST_V2"),
    ]);

    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-scrub")).toBeVisible();
    const before = Number(await scrubber(page).getAttribute("max"));
    const sameDocument = await markDocument(page);

    // 左端 (台帳の最古) へ。そこで左の先の一覧を取りに行く。
    await scrubber(page).focus();
    await page.keyboard.press("Home");
    await expect(codeOf(page)).toContainText("LEDGER_V1");
    await expect(scrubber(page)).toHaveAttribute("max", String(before + 2));
    // つまみは同じ版 (LEDGER_V1) の上に残る。左に 2 版伸びたので位置は右へずれる。
    await expect(scrubber(page)).toHaveValue("2");
    await expect(page.locator(".sketch-past-source")).toHaveText("のコピー");

    // 伸ばした先の最古 (Gist だけにある版) へ。中身は Gist から取る。
    await page.keyboard.press("Home");
    await expect(codeOf(page)).toContainText("GIST_V1");
    await expect
      .poll(() => sketchMarkers(page), { timeout: 15_000 })
      .toContain("GIST_V1");
    await expect(page).toHaveURL(/\?rev=[0-9a-f]+$/);
    // 時刻はコミット時刻なので、札は「の版」と言う (#701 の SSR と同じ)。
    await expect(page.locator(".sketch-past-source")).toHaveText("の版");
    // Gist の一覧が尽きた。もう取りに行かない。
    await expect(page.locator(".sketch-scrub-caption")).toHaveText(
      "これより古い版はありません"
    );

    // 履歴の一覧にも伸ばした版が並ぶ。
    const drawer = await openSideDrawer(page, "history");
    await expect(drawer.locator(".sketch-history-item a")).toHaveCount(
      before + 3
    );
    await expect(
      drawer.locator(".sketch-history-item a").last()
    ).toHaveAttribute("aria-current", "true");
    expect(await sameDocument()).toBe(true);
  });

  test("過去の版を見ている間に作者が保存しても動かず、最新へ動かすと新しい版が出る", async ({
    page,
    browser,
  }) => {
    const id = await sketchWithHistory(page, "追従する作品", [
      "FOLLOW_V1",
      "FOLLOW_V2",
    ]);

    const viewer = await browser.newContext({ baseURL: WEB_ORIGIN });
    const viewerPage = await viewer.newPage();
    try {
      await viewerPage.goto(`/@${FAKE_VIEWER.login}/${id}`);
      // 繋がるまで待つ (繋がる前の保存は「追いつき」の道を試すことになる)。
      await expect(viewerPage.locator(".sketch-page")).toHaveAttribute(
        "data-live-state",
        "live"
      );
      await scrubber(viewerPage).focus();
      await viewerPage.keyboard.press("ArrowLeft");
      await expect(codeOf(viewerPage)).toContainText("FOLLOW_V1");

      await typeIntoEditor(page, sketchCode("FOLLOW_V3"));
      await saveAgain(page);

      // ライブでなければ、知らせは編集の回の区切りが付いたときに届く (#679)。
      // 届く (右端に足される) が、見ている版は動かない (ADR 0017)。
      await waitForSeal(page, id);
      await expect(scrubber(viewerPage)).toHaveAttribute("max", "2");
      await expect(codeOf(viewerPage)).toContainText("FOLLOW_V1");

      await scrubber(viewerPage).focus();
      await viewerPage.keyboard.press("End");
      await expect(codeOf(viewerPage)).toContainText("FOLLOW_V3");
      await expect
        .poll(() => sketchMarkers(viewerPage), { timeout: 15_000 })
        .toContain("FOLLOW_V3");
      await expect(viewerPage).toHaveURL(
        `${WEB_ORIGIN}/@${FAKE_VIEWER.login}/${id}`
      );
    } finally {
      await viewer.close();
    }
  });

  test("履歴の一覧から選ぶと、その場で版が入れ替わり、印と「最新」が追従する (#712)", async ({
    page,
  }) => {
    const id = await sketchWithHistory(page, "履歴から選ぶ作品", [
      "LIST_V1",
      "LIST_V2",
    ]);
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-scrub")).toBeVisible();
    const sameDocument = await markDocument(page);

    const drawer = await openSideDrawer(page, "history");
    const links = drawer.locator(".sketch-history-item a");
    const count = await links.count();
    expect(count).toBeGreaterThanOrEqual(2);
    await expect(links.first()).toHaveAttribute("aria-current", "true");
    await expect(links.first()).toContainText("最新");

    await links.nth(1).click();
    await expect(codeOf(page)).toContainText("LIST_V1");
    await expect(page).toHaveURL(/\?rev=/);
    expect(await sameDocument()).toBe(true);
    // ドロワーは開いたままで、見ている版の印だけが動く。
    await expect(drawer).toBeVisible();
    await expect(links.nth(1)).toHaveAttribute("aria-current", "true");
    await expect(links.first()).not.toHaveAttribute("aria-current", "true");
    await expect(links.first()).toContainText("最新");
    await expect(links).toHaveCount(count);

    // 過去の版を見ている間は削除を出さない (消えるのは版ではなく作品ごと)。
    await drawer.locator(".drawer-close").click();
    await expect(drawer).toBeHidden();
    const panel = await openInfoPanel(page);
    await expect(panel.locator("#sketch-gist")).toBeVisible();
    await expect(panel.locator("#sketch-delete-button")).toBeHidden();
  });

  test("作者は、確かめてから古い版に戻せる。今の版も履歴に残り、ほかの人にも出る (#1555)", async ({
    page,
    browser,
  }) => {
    const id = await sketchWithHistory(page, "古い版に戻す作品", [
      "RESTORE_V1",
      "RESTORE_V2",
    ]);
    const path = `/@${FAKE_VIEWER.login}/${id}`;
    const restore = (of: Page) => of.locator("#sketch-past-restore");
    const dialog = page.locator("dialog.confirm-dialog");
    await page.goto(path);
    await expect(page.locator("#sketch-actions[data-ready]")).toBeAttached();
    await expect(restore(page)).toBeHidden();

    const sameDocument = await markDocument(page);
    await scrubber(page).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(codeOf(page)).toContainText("RESTORE_V1");

    // やめれば何も保存しない。
    const saves: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "PUT") saves.push(request.url());
    });
    await restore(page).click();
    await dialog.getByRole("button", { name: "やめる" }).click();
    await expect(dialog).toHaveCount(0);
    expect(saves).toEqual([]);
    await expect(codeOf(page)).toContainText("RESTORE_V1");

    // 戻すと、その場で最新 (右端) が古い中身になる。
    await restore(page).click();
    await dialog.getByRole("button", { name: "戻す", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(`${WEB_ORIGIN}${path}`);
    await expect(page.locator("#sketch-past")).toBeHidden();
    await expect(codeOf(page)).toContainText("RESTORE_V1");
    await expect(scrubber(page)).toHaveAttribute("aria-valuetext", /最新/);
    expect(await sameDocument()).toBe(true);

    // 戻す前の版は 1 つ左に残っている。
    await scrubber(page).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(codeOf(page)).toContainText("RESTORE_V2");

    // ほかの人にも戻した中身が出て、戻すボタンは出ない。
    const context = await browser.newContext({ baseURL: WEB_ORIGIN });
    const other = await context.newPage();
    try {
      await other.goto(path);
      await expect(codeOf(other)).toContainText("RESTORE_V1");
      await expect(other.locator("#sketch-actions[data-ready]")).toBeAttached();
      await scrubber(other).focus();
      await other.keyboard.press("ArrowLeft");
      await expect(codeOf(other)).toContainText("RESTORE_V2");
      await expect(restore(other)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("JS が動かなければ、今までどおり履歴のリンクで辿る", async ({
    page,
    browser,
  }) => {
    const id = await sketchWithHistory(page, "JS 無しの作品", [
      "NOJS_V1",
      "NOJS_V2",
    ]);

    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      javaScriptEnabled: false,
    });
    const noJs = await context.newPage();
    try {
      await noJs.goto(`/@${FAKE_VIEWER.login}/${id}`);
      await expect(noJs.locator("#sketch-scrub")).toBeHidden();
      // 履歴のドロワーはネイティブの popover なので、JS が無くても帯の「情報」から開く
      // (#712)。下のパネルは隠れ、ドロワーに重ならない。
      await noJs.locator("#sketch-info-toggle").click();
      await noJs.locator("#sketch-history-open").click();
      await expect(noJs.locator("#sketch-history")).toBeVisible();
      await expect(noJs.locator("#sketch-info")).toBeHidden();

      await noJs.locator(".sketch-history-item a:not([aria-current])").click();
      await expect(noJs).toHaveURL(/\?rev=/);
      await expect(codeOf(noJs)).toContainText("NOJS_V1");
    } finally {
      await context.close();
    }
  });
});
