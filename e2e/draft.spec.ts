/**
 * ドラフト自動保存 (1-6) の回帰テスト。
 *
 * 間引きの時間や書き込みの直列化は draft-store.test.ts が持つ。ここで見るのは
 * 「リロードを跨いで続きから書ける」という、実際のブラウザと IndexedDB が
 * 揃って初めて確かめられる部分。
 */

import { expect, test, type Page } from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  addFile,
  answerConfirm,
  confirmDialog,
  currentDraftId,
  draftIndicator,
  expectGeneration,
  fileTab,
  fileTabNames,
  typeIntoEditor,
  login,
  toasts,
  openEditor,
  openFile,
  openInfoPanel,
  readStoredDraft,
  saveAgain,
  saveButton,
  saveNewSketch,
  startFreshSketch,
} from "./helpers";

test.describe("下書き", () => {
  test("編集はリロードを跨いで続きから始まる", async ({ page }) => {
    await openEditor(page);
    // 開いただけでは書かない (下書きが無い状態で復元の知らせは出ない)。
    await expect(toasts(page)).toHaveCount(0);

    await typeIntoEditor(page, 'console.log("e2e-draft");');
    // 下書きが今どうなっているかは**状態**なので、常時見える場所に残る (#41 の 5)。
    // 帯に別の印は置かず、保存のボタンの説明とホバーが言う (ADR 0099 決定 6)。
    await expect(draftIndicator(page)).toBeVisible();
    await expect(draftIndicator(page)).toHaveAttribute(
      "data-draft-saved-at",
      /^\d+$/
    );
    await expect(saveButton(page)).toHaveAttribute(
      "title",
      /下書きを端末に退避しました/
    );
    await expect(page.locator("#save-draft")).toHaveText(
      /^下書きを端末に退避しました \(/
    );

    await page.reload();

    // 黙って復元する。代わりに「いつの続きか」を出す。復元は終わった出来事なので
    // トーストで言う (#41 の 5)。
    await expect(toasts(page, "info")).toContainText("下書きを復元しました");
    await expect(page.locator("#editor")).toContainText("e2e-draft");
  });

  test("打った直後にホームへ戻っても、戻れば続きから始まる (#306)", async ({
    page,
  }) => {
    await openEditor(page);
    await typeIntoEditor(page, 'console.log("e2e-left-home");');
    // 間引きの間を待たずに離れる。離れる時点 (pagehide) で書き出されているはず。
    await page.getByRole("link", { name: "ホームへ戻る" }).click();
    await answerConfirm(page, "離れる");
    await expect(page).toHaveURL(/\/$/);

    await openEditor(page);
    await expect(toasts(page, "info")).toContainText("下書きを復元しました");
    await expect(page.locator("#editor")).toContainText("e2e-left-home");
  });

  test("保存済みの作品は「‹ 作品ページへ」で確認なしに移り、エディタで開くで戻ると続きから始まる (ADR 0099 決定 2 / ADR 0117)", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    // 保存前の新しい作品には作品ページが無い。出口は出さず、左端はロゴ (トップへ・確認付き) だけ。
    const exit = page.locator("#sketch-page-exit");
    const home = page.locator("#home-link");
    await expect(exit).toBeHidden();
    await expect(home).toBeVisible();

    const id = await saveNewSketch(page, "E2E 作品ページへ", "unlisted");
    await expect(exit).toBeVisible();
    await expect(exit).toHaveAccessibleName(/作品ページへ/);
    await expect(exit).toHaveAttribute("href", `/s/${id}`);
    // ロゴは保存済みでも左端に残り、出口はその右に並ぶ (ADR 0117)。
    await expect(home).toBeVisible();
    const homeBox = await home.boundingBox();
    const exitBox = await exit.boundingBox();
    expect(homeBox).not.toBeNull();
    expect(exitBox).not.toBeNull();
    expect(exitBox!.x).toBeGreaterThanOrEqual(homeBox!.x + homeBox!.width);

    // 打った直後に離れる。確認は挟まず、同じタブで移る。
    await typeIntoEditor(page, sketchCode("E2E_LEFT_TO_PAGE"));
    await exit.click();
    await expect(page).toHaveURL(new RegExp(`/@${FAKE_VIEWER.login}/${id}$`));
    await expect(confirmDialog(page)).toHaveCount(0);

    // エディタで開くも同じタブ。書きかけは下書きから戻る。
    await page.locator("#sketch-edit-link").click();
    await expect(page).toHaveURL(new RegExp(`/edit\\?sketch=${id}`));
    await expect(toasts(page, "info")).toContainText("下書きを復元しました");
    await expect(page.locator("#editor")).toContainText("E2E_LEFT_TO_PAGE");
  });

  test("ファイル構成と開いていたファイルごと戻る", async ({ page }) => {
    await openEditor(page);

    await addFile(page, "memo.txt");
    await typeIntoEditor(page, "e2e-memo");
    await openFile(page, "style.css");
    await expect(draftIndicator(page)).toBeVisible();

    await page.reload();

    await expect(fileTabNames(page)).toHaveText([
      "index.html",
      "style.css",
      "sketch.js",
      "memo.txt",
    ]);
    await expect(fileTab(page, "style.css")).toHaveAttribute(
      "aria-selected",
      "true"
    );
    await openFile(page, "memo.txt");
    await expect(page.locator("#editor")).toContainText("e2e-memo");
  });

  test("保存前の下書きは「情報」から捨てて、テンプレートから書き始められる", async ({
    page,
  }) => {
    await openEditor(page);
    await typeIntoEditor(page, 'console.log("e2e-draft");');
    await expect(draftIndicator(page)).toBeVisible();

    // 復元は黙ってやるが、破棄は取り消せないので確認を挟む (ADR 0115 決定 4)。
    let panel = await openInfoPanel(page);
    await panel.locator("#sketch-info-discard").click();
    await answerConfirm(page, "やめる");
    await expect(page.locator("#editor")).toContainText("e2e-draft");

    const discarded = await currentDraftId(page);
    panel = await openInfoPanel(page);
    await panel.locator("#sketch-info-discard").click();
    await answerConfirm(page, "破棄して始める");

    // 同じタブで移り、テンプレートから始まる。移り先の印は残さず、新しい置き場の
    // ID に替わる (読み直しで書きかけを戻さなくなる — ADR 0113 決定 1)。
    await expectMovedToNewDraft(page, discarded);
    await expectGeneration(page, 1);
    await expect(page.locator("#editor")).toContainText("function setup()");
    await expect(page.locator("#editor")).not.toContainText("e2e-draft");
    await expect(toasts(page)).toHaveCount(0);
    await expect(draftIndicator(page)).toBeHidden();

    // 消した先から書き戻されないこと (予約中の保存ごと捨てている)。
    await expect
      .poll(() => readStoredDraft(page, { newId: discarded }))
      .toBeNull();
    await page.reload();
    await expect(toasts(page)).toHaveCount(0);
    await expect(page.locator("#editor")).not.toContainText("e2e-draft");
  });

  test("復元の知らせから捨てて新しく始められる", async ({ page }) => {
    await openEditor(page);
    await typeIntoEditor(page, 'console.log("e2e-restored");');
    await expect(draftIndicator(page)).toBeVisible();
    await page.reload();

    await expect(page.locator("#editor")).toContainText("e2e-restored");
    const discarded = await currentDraftId(page);
    await page.locator("#draft-restored-discard").click();
    await answerConfirm(page, "破棄して始める");

    await expectMovedToNewDraft(page, discarded);
    await expectGeneration(page, 1);
    await expect(page.locator("#editor")).not.toContainText("e2e-restored");
    await expect
      .poll(() => readStoredDraft(page, { newId: discarded }))
      .toBeNull();
  });

  test("テンプレートのままなら確かめずに移る", async ({ page }) => {
    await openEditor(page);
    const discarded = await currentDraftId(page);

    const panel = await openInfoPanel(page);
    await panel.locator("#sketch-info-discard").click();

    await expect(confirmDialog(page)).toBeHidden();
    await expectMovedToNewDraft(page, discarded);
    await expectGeneration(page, 1);
  });

  test("保存した作品を開いた後の「情報」には捨てる操作が無い", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "E2E 捨てる操作なし", "unlisted");

    const panel = await openInfoPanel(page);
    await expect(panel.locator("#sketch-info-discard")).toBeHidden();
  });
});

/**
 * 下書きを捨てて、新しい置き場で開き直したのを待つ (ADR 0113 決定 1)。移動が着地する前は
 * 元の `?draft=` のままなので、ID が替わるまで待つ。
 */
async function expectMovedToNewDraft(
  page: Page,
  discarded: string
): Promise<void> {
  await expect(page).toHaveURL((url) => {
    const id = url.searchParams.get("draft");
    return (
      url.pathname === "/edit" &&
      !url.searchParams.has("new") &&
      id !== null &&
      id !== discarded
    );
  });
}

/** 1 行で書けるスケッチ (`typeIntoEditor` は改行を挟むブロックを崩す)。 */
function sketchCode(marker: string): string {
  return `function setup(){ createCanvas(120,120); background(20); noLoop(); } // ${marker}`;
}

/** 下書きに印が載るまで待つ (間引いて書かれるので、待たずに離れると切り分けられない)。 */
async function waitForDraft(
  page: Page,
  marker: string,
  slot?: string | { readonly newId: string }
): Promise<void> {
  await expect
    .poll(async () => JSON.stringify(await readStoredDraft(page, slot)))
    .toContain(marker);
}

test.describe("作品ごとの下書き (#168)", () => {
  test("別の作品を開いても、前の作品の未保存の変更は消えない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const first = await saveNewSketch(page, "E2E 下書き その 1", "unlisted");

    await startFreshSketch(page);
    const second = await saveNewSketch(page, "E2E 下書き その 2", "unlisted");

    // 2 つ目に保存していない変更を残して、1 つ目へ移る。
    // 書けたのは下書きの印で待つ (置き場のキーの形に寄りかからずに、振る舞いで見る)。
    // 保存が通った直後は下書きが消えて印も消えている。
    await expect(draftIndicator(page)).toBeHidden();
    await typeIntoEditor(page, sketchCode("SECOND_UNSENT"));
    await expect(draftIndicator(page)).toBeVisible();

    await page.goto(`/edit?sketch=${first}`);
    await expect(page.locator("#editor")).not.toContainText("SECOND_UNSENT");
    await expect(draftIndicator(page)).toBeHidden();
    await typeIntoEditor(page, sketchCode("FIRST_UNSENT"));
    await expect(draftIndicator(page)).toBeVisible();

    // 戻ると、それぞれの作品の続きから始まる。
    await page.goto(`/edit?sketch=${second}`);
    await expect(toasts(page, "info")).toContainText("下書きを復元しました");
    await expect(page.locator("#editor")).toContainText("SECOND_UNSENT");

    await page.goto(`/edit?sketch=${first}`);
    await expect(page.locator("#editor")).toContainText("FIRST_UNSENT");
  });

  test("保存が通ると、その作品の下書きは消える", async ({ page }) => {
    await openEditor(page);
    await login(page);
    const newId = await currentDraftId(page);
    const id = await saveNewSketch(page, "E2E 下書きを消す", "unlisted");
    // 初めての保存で、新規の置き場はこの作品へ移って消え、URL も作品を指す
    // (ADR 0113 決定 1)。
    await expect(page).toHaveURL(new RegExp(`/edit\\?sketch=${id}$`));
    await expect.poll(() => readStoredDraft(page, { newId })).toBeNull();

    await typeIntoEditor(page, sketchCode("SENT_LATER"));
    await waitForDraft(page, "SENT_LATER", id);
    await expect(draftIndicator(page)).toBeVisible();

    await saveAgain(page);

    // 下書きは保存できていない変更だけを表す。送れたら要らない。
    await expect.poll(() => readStoredDraft(page, id)).toBeNull();
    await expect(draftIndicator(page)).toBeHidden();

    // 開き直すと保存した中身から始まり、「復元しました」は出ない。
    await page.reload();
    await expect(page.locator("#editor")).toContainText("SENT_LATER");
    await expect(saveButton(page)).toHaveAttribute("data-save-status", "saved");
    await expect(toasts(page, "info")).toHaveCount(0);
  });

  test("作品が先に進んでいたら新しい版で開き、古い下書きは選ばせる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 古い下書き", "unlisted");

    await typeIntoEditor(page, sketchCode("STALE_DRAFT"));
    await waitForDraft(page, "STALE_DRAFT", id);

    // 別の端末で保存した (作品の版が進んだ) 状態を作る。保存の API を直に叩く。
    const draft = (await readStoredDraft(page, id)) as {
      files: Record<string, string>;
      baseRevision: string;
    };
    const status = await page.evaluate(
      async ({ id, files, baseRevision }) => {
        const response = await fetch(`/api/sketches/${id}/files`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ files, baseRevision }),
        });
        return response.status;
      },
      {
        id,
        files: { ...draft.files, "sketch.js": sketchCode("OTHER_DEVICE") },
        // 別の端末も同じ版の上で書いている (#664 — 版を添えない保存は断られる)。
        baseRevision: draft.baseRevision,
      }
    );
    expect(status).toBe(200);

    await page.goto(`/edit?sketch=${id}`);

    // 黙って上書きしない: 作品の新しい版で開く。黙って捨てもしない: 帯で選ばせる。
    await expect(page.locator("#editor")).toContainText("OTHER_DEVICE");
    const banner = page.locator("#stale-draft-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("古い版から書いた下書き");

    await page.locator("#stale-draft-restore").click();
    await expect(banner).toBeHidden();
    await expect(page.locator("#editor")).toContainText("STALE_DRAFT");
    // 復元した中身は今の版の上の変更になる。開き直すと、今度は下書きから始まる。
    await waitForDraft(page, "STALE_DRAFT", id);
  });

  test("古い下書きを捨てると、開き直しても出てこない", async ({ page }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 古い下書きを捨てる", "unlisted");

    await typeIntoEditor(page, sketchCode("DISCARDED_DRAFT"));
    await waitForDraft(page, "DISCARDED_DRAFT", id);
    const draft = (await readStoredDraft(page, id)) as {
      files: Record<string, string>;
      baseRevision: string;
    };
    await page.evaluate(
      async ({ id, files, baseRevision }) => {
        await fetch(`/api/sketches/${id}/files`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ files, baseRevision }),
        });
      },
      {
        id,
        files: { ...draft.files, "sketch.js": sketchCode("OTHER_DEVICE") },
        // 別の端末も同じ版の上で書いている (#664 — 版を添えない保存は断られる)。
        baseRevision: draft.baseRevision,
      }
    );

    await page.goto(`/edit?sketch=${id}`);
    await page.locator("#stale-draft-discard").click();
    await expect(page.locator("#stale-draft-banner")).toBeHidden();
    await expect.poll(() => readStoredDraft(page, id)).toBeNull();

    await page.reload();
    await expect(page.locator("#stale-draft-banner")).toBeHidden();
    await expect(page.locator("#editor")).toContainText("OTHER_DEVICE");
    await expect(page.locator("#editor")).not.toContainText("DISCARDED_DRAFT");
  });
});

/**
 * 同じ作品を 2 つのタブで書く (#947)。保存済みの作品の下書きの置き場は作品ごとに 1 つで、
 * タブの間で共有している (ADR 0113)。片方のタブの都合で、もう片方のまだ保存していない
 * 下書きを消さない。同じコンテキストの別のページで再現する。
 */
test.describe("同じ作品を 2 つのタブで書く下書き (#947)", () => {
  /** 同じログインのまま、同じ作品をもう 1 つのタブで開く。 */
  async function openInAnotherTab(page: Page, sketchId: string): Promise<Page> {
    const other = await page.context().newPage();
    await other.goto(`/edit?sketch=${sketchId}`);
    // 下書きから始めたタブは、開いた時点で送っていない変更を持つ (dirty)。
    await expect(saveButton(other)).toHaveAttribute(
      "data-save-status",
      /^(saved|dirty)$/
    );
    await expectGeneration(other, 1);
    return other;
  }

  test("片方のタブの保存が通っても、もう片方のまだ保存していない下書きは消えない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 2 つのタブの下書き", "unlisted");
    const other = await openInAnotherTab(page, id);

    // 先にこのタブで書き、後から別のタブで書く。置き場には後に書いた別のタブの分が残る。
    await typeIntoEditor(page, sketchCode("SENT_HERE"));
    await waitForDraft(page, "SENT_HERE", id);
    await typeIntoEditor(other, sketchCode("UNSENT_THERE"));
    await waitForDraft(other, "UNSENT_THERE", id);

    // このタブの保存が通る。このタブには送っていない変更が無いので、下書きの印は消える。
    await saveAgain(page);
    await expect(draftIndicator(page)).toBeHidden();
    // 置き場にあるのは別のタブのまだ保存していない変更。消さずに残す。
    expect(JSON.stringify(await readStoredDraft(page, id))).toContain(
      "UNSENT_THERE"
    );

    // 別のタブを開き直すと、作品は先に進んでいるので古い版の下書きとして選べる (#168)。
    await other.reload();
    await expect(other.locator("#stale-draft-banner")).toBeVisible();
    await other.locator("#stale-draft-restore").click();
    await expect(other.locator("#editor")).toContainText("UNSENT_THERE");
    await other.close();
  });

  test("別のタブで同じ作品を開いても、まだ保存していない下書きは消えない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 開くだけのタブ", "unlisted");
    await typeIntoEditor(page, sketchCode("NOT_SAVED_YET"));
    await waitForDraft(page, "NOT_SAVED_YET", id);

    // 開いたタブは下書きから始まる。開いただけでは何も保存していない。
    const other = await openInAnotherTab(page, id);
    await expect(toasts(other, "info")).toContainText("下書きを復元しました");
    await expect(other.locator("#editor")).toContainText("NOT_SAVED_YET");
    expect(JSON.stringify(await readStoredDraft(page, id))).toContain(
      "NOT_SAVED_YET"
    );

    // 開いたタブを閉じ、書いたタブを読み直しても続きから始まる。
    await other.close();
    await page.reload();
    await expect(page.locator("#editor")).toContainText("NOT_SAVED_YET");
  });
});

/**
 * 保存前の新規をタブごとに分ける (ADR 0113)。同じブラウザの複数のタブは IndexedDB と
 * Web Locks を共有するので、同じコンテキストの別のページで再現する。
 */
test.describe("保存前の新規の下書きはタブごと (ADR 0113)", () => {
  test("2 つのタブで書いても、それぞれ読み直すと自分の中身が戻る", async ({
    context,
  }) => {
    const first = await context.newPage();
    await openEditor(first);
    await typeIntoEditor(first, sketchCode("TAB_ONE"));
    await waitForDraft(first, "TAB_ONE");

    // 1 つ目のタブが開いている書きかけは、2 つ目の何も付けない `/edit` には戻らない。
    const second = await context.newPage();
    await openEditor(second);
    await expect(second.locator("#editor")).not.toContainText("TAB_ONE");
    expect(await currentDraftId(second)).not.toBe(await currentDraftId(first));
    await typeIntoEditor(second, sketchCode("TAB_TWO"));
    await waitForDraft(second, "TAB_TWO");

    await first.reload();
    await expect(first.locator("#editor")).toContainText("TAB_ONE");
    await expect(first.locator("#editor")).not.toContainText("TAB_TWO");
    await second.reload();
    await expect(second.locator("#editor")).toContainText("TAB_TWO");
    await expect(second.locator("#editor")).not.toContainText("TAB_ONE");
  });

  test("何も付けない `/edit` は、閉じたタブの書きかけを戻す", async ({
    context,
  }) => {
    const closed = await context.newPage();
    await openEditor(closed);
    await typeIntoEditor(closed, sketchCode("CLOSED_TAB"));
    await waitForDraft(closed, "CLOSED_TAB");
    const closedId = await currentDraftId(closed);
    await closed.close();

    const page = await context.newPage();
    await openEditor(page);
    await expect(toasts(page, "info")).toContainText("下書きを復元しました");
    await expect(page.locator("#editor")).toContainText("CLOSED_TAB");
    // 同じ置き場を引き継ぐ (取り残しを増やさない)。
    expect(await currentDraftId(page)).toBe(closedId);
  });

  test("開いているタブの置き場の URL を別のタブで開くと、中身を写した別の置き場で開く", async ({
    context,
  }) => {
    const original = await context.newPage();
    await openEditor(original);
    await typeIntoEditor(original, sketchCode("DUPLICATED"));
    await waitForDraft(original, "DUPLICATED");
    const originalId = await currentDraftId(original);

    // タブの複製と同じ (同じ `?draft=` を開く)。
    const copy = await context.newPage();
    await copy.goto(original.url());
    await expectGeneration(copy, 1);
    await expect(copy.locator("#editor")).toContainText("DUPLICATED");
    const copyId = await currentDraftId(copy);
    expect(copyId).not.toBe(originalId);

    // 写した先で書いても、元のタブの置き場は上書きしない。
    await typeIntoEditor(copy, sketchCode("ONLY_IN_COPY"));
    await waitForDraft(copy, "ONLY_IN_COPY");
    expect(
      JSON.stringify(await readStoredDraft(copy, { newId: originalId }))
    ).not.toContain("ONLY_IN_COPY");
  });

  test("テンプレートから変えている間だけ、閉じるときにブラウザの確認が出る", async ({
    context,
  }) => {
    const untouched = await context.newPage();
    await openEditor(untouched);
    let asked = false;
    untouched.on("dialog", (dialog) => {
      asked = true;
      void dialog.accept();
    });
    await untouched.close({ runBeforeUnload: true });
    await expect.poll(() => untouched.isClosed()).toBe(true);
    expect(asked).toBe(false);

    const edited = await context.newPage();
    await openEditor(edited);
    await typeIntoEditor(edited, sketchCode("ASK_BEFORE_CLOSE"));
    await waitForDraft(edited, "ASK_BEFORE_CLOSE");
    const dialog = new Promise<string>((resolve) => {
      edited.once("dialog", (opened) => {
        resolve(opened.type());
        // 留まる。下書きは消えずに残る。
        void opened.dismiss();
      });
    });
    await edited.close({ runBeforeUnload: true });
    expect(await dialog).toBe("beforeunload");
    await expect(edited.locator("#editor")).toContainText("ASK_BEFORE_CLOSE");
  });
});
