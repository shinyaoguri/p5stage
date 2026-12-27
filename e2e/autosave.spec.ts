/**
 * 実行のたびの自動保存が送る中身 (#665)。
 *
 * 自動保存は実行の少し後に送る。送るのは**実行した中身**で、送り始めるまでに打った
 * 分は送らない — 履歴は「動かした形」の並びで (ADR 0010)、ライブの観覧者も作者の画面で
 * 動いている中身を受け取る。打った分は下書きに残り、次の実行か明示の保存で送る。
 * 正本は偽 GitHub を直接読んで確かめる (`readGistFiles`)。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  login,
  openEditor,
  openInspector,
  readDraftFile,
  readGistFiles,
  replaceEditorContent,
  saveAgain,
  saveState,
  saveStatus,
  saveNewSketch,
  toasts,
} from "./helpers";

async function gistIdOf(page: Page, sketchId: string): Promise<string> {
  const response = await page.request.get(`/api/sketches/${sketchId}/files`);
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { gist: { id: string } };
  return body.gist.id;
}

test("実行の後に打った分は自動保存に載らず、下書きに残る (#665)", async ({
  page,
}) => {
  await openEditor(page);
  await login(page);
  const id = await saveNewSketch(
    page,
    "E2E 実行した中身の自動保存",
    "unlisted"
  );
  const gistId = await gistIdOf(page, id);

  const autosaved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().endsWith(`/api/sketches/${id}/files`)
  );
  await replaceEditorContent(page, "// RAN_BEFORE_AUTOSAVE\n");
  // ボタンは動いている間「止める」になるので、ショートカットで実行する。
  await page.keyboard.press("ControlOrMeta+Enter");
  // 送り始める前 (1.5 秒) に打つ。まだ実行していない。
  await replaceEditorContent(page, "// TYPED_AFTER_RUN\n");
  expect((await autosaved).status()).toBe(200);

  const saved = await readGistFiles(page.request, gistId);
  expect(saved["sketch.js"]).toContain("RAN_BEFORE_AUTOSAVE");
  expect(saved["sketch.js"]).not.toContain("TYPED_AFTER_RUN");
  // 打った分は捨てない。下書きに残り、次の実行か保存で送る。
  await expect.poll(() => readDraftFile(page)).toContain("TYPED_AFTER_RUN");
});

test("構文エラーのある実行は自動保存せず、直して実行したら保存する (#959)", async ({
  page,
}) => {
  await openEditor(page);
  await login(page);
  const id = await saveNewSketch(page, "E2E 構文エラーの実行", "unlisted");
  const gistId = await gistIdOf(page, id);

  const puts: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "PUT" &&
      request.url().endsWith(`/api/sketches/${id}/files`)
    ) {
      puts.push(request.url());
    }
  });

  await replaceEditorContent(page, "// BROKEN_RUN\nfunction draw( {\n");
  await page.keyboard.press("ControlOrMeta+Enter");
  // 外したことは保存の状態が言う。答えは言語サービスから非同期に来る。
  await expect(saveState(page)).toHaveAttribute(
    "data-skipped-run",
    "syntax-error"
  );
  // 送り始める時刻 (1.5 秒) を過ぎても送らない。
  await page.waitForTimeout(2500);
  expect(puts).toEqual([]);
  expect(
    (await readGistFiles(page.request, gistId))["sketch.js"]
  ).not.toContain("BROKEN_RUN");
  // 送っていない中身は下書きに残る。
  await expect.poll(() => readDraftFile(page)).toContain("BROKEN_RUN");

  const autosaved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().endsWith(`/api/sketches/${id}/files`)
  );
  await replaceEditorContent(page, "// FIXED_RUN\nfunction draw() {}\n");
  await page.keyboard.press("ControlOrMeta+Enter");
  expect((await autosaved).status()).toBe(200);
  await expect(saveState(page)).not.toHaveAttribute("data-skipped-run");
  expect((await readGistFiles(page.request, gistId))["sketch.js"]).toContain(
    "FIXED_RUN"
  );
});

/** 解説は実行と関係が無いので、実行を待たせると「保存」ボタンの無い画面では残らない (ADR 1461)。 */
test("解説は書いて待つだけで残り、実行していないコードは一緒に送らない (#1461)", async ({
  page,
}) => {
  await openEditor(page);
  await login(page);
  const id = await saveNewSketch(page, "E2E 解説の自動保存", "unlisted");
  const gistId = await gistIdOf(page, id);

  await replaceEditorContent(page, "// NOT_RUN_YET\n");
  await openInspector(page, "readme");
  await page.locator("#readme-start").click();
  await replaceEditorContent(page, "# 波\n\nWRITTEN_WITHOUT_RUN\n");

  await expect
    .poll(async () => (await readGistFiles(page.request, gistId))["README.md"])
    .toContain("WRITTEN_WITHOUT_RUN");
  expect(
    (await readGistFiles(page.request, gistId))["sketch.js"]
  ).not.toContain("NOT_RUN_YET");
  // コードはまだ残っていないので、そう言う。
  await expect(saveStatus(page)).toHaveText("未保存");
});

/**
 * 同じブラウザの別のタブで開いた、書きかけの下書き (#1057 / ADR 0113 の追記)。保存済みの
 * 作品の下書きはタブの間で 1 つなので、2 つ目のタブは 1 つ目の書きかけから始まる。
 * **開いただけでは Gist へ送らない。**
 */
test.describe("別のタブで復元した下書きの自動保存 (#1057)", () => {
  /** 1 つ目のタブに実行していない書きかけを残し、2 つ目のタブで同じ作品を開く。 */
  async function openDraftInSecondTab(
    page: Page,
    title: string
  ): Promise<{ second: Page; id: string; gistId: string; puts: string[] }> {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, title, "unlisted");
    const gistId = await gistIdOf(page, id);
    await replaceEditorContent(page, "// UNSENT_IN_FIRST_TAB\n");
    await expect
      .poll(() => readDraftFile(page))
      .toContain("UNSENT_IN_FIRST_TAB");

    const second = await page.context().newPage();
    const puts: string[] = [];
    second.on("request", (request) => {
      if (
        request.method() === "PUT" &&
        request.url().endsWith(`/api/sketches/${id}/files`)
      ) {
        puts.push(request.postData() ?? "");
      }
    });
    await second.goto(`/edit?sketch=${id}`);
    await expect(toasts(second, "info")).toContainText("下書きを復元しました");
    await expect(second.locator("#editor")).toContainText(
      "UNSENT_IN_FIRST_TAB"
    );
    await expect(saveState(second)).toHaveAttribute(
      "data-save-status",
      "dirty"
    );
    return { second, id, gistId, puts };
  }

  test("開いただけでは送らず、編集して実行したら送る", async ({ page }) => {
    const { second, id, gistId, puts } = await openDraftInSecondTab(
      page,
      "E2E 別のタブの下書き"
    );

    // 構文の答えを待つ期限 (5 秒) と送り始める時刻 (1.5 秒) を過ぎても送らない。
    await second.waitForTimeout(7_000);
    expect(puts).toEqual([]);
    await expect(saveState(second)).toHaveAttribute(
      "data-save-status",
      "dirty"
    );
    expect(
      (await readGistFiles(page.request, gistId))["sketch.js"]
    ).not.toContain("UNSENT_IN_FIRST_TAB");

    const autosaved = second.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().endsWith(`/api/sketches/${id}/files`)
    );
    await replaceEditorContent(second, "// EDITED_IN_SECOND_TAB\n");
    await second.keyboard.press("ControlOrMeta+Enter");
    expect((await autosaved).status()).toBe(200);
    expect((await readGistFiles(page.request, gistId))["sketch.js"]).toContain(
      "EDITED_IN_SECOND_TAB"
    );
  });

  test("編集する前でも、保存を押せば送る", async ({ page }) => {
    const { second, gistId } = await openDraftInSecondTab(
      page,
      "E2E 別のタブの下書きを保存"
    );

    await saveAgain(second);

    expect((await readGistFiles(page.request, gistId))["sketch.js"]).toContain(
      "UNSENT_IN_FIRST_TAB"
    );
  });
});

/**
 * 受け取られるまでの版を端末に残す (#1228 / ADR 1228)。欠落・重複・順序は偽の時計の通し
 * (`save-run-order.test.ts`) が見る。ここは実際の IndexedDB と Web Locks で、読み直しと応答の
 * 喪失をまたげることを見る。
 */
test.describe("届く前の版 (#1228)", () => {
  /** 受け取られた保存の中身を、送った順に集める。 */
  function collectAccepted(page: Page, id: string): string[] {
    const accepted: string[] = [];
    page.on("response", (response) => {
      const request = response.request();
      if (
        request.method() !== "PUT" ||
        !request.url().endsWith(`/api/sketches/${id}/files`) ||
        !response.ok()
      ) {
        return;
      }
      const body = request.postDataJSON() as { files: Record<string, string> };
      accepted.push((body.files["sketch.js"] ?? "").trim());
    });
    return accepted;
  }

  /** 端末に残っている、受け取られていない版の数。 */
  const storedRuns = (page: Page) =>
    page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const opening = indexedDB.open("p5stage-runs", 1);
          opening.onerror = () => reject(new Error("端末の置き場を開けない"));
          // 画面より先に開いた。空の DB を作り残すと、画面が置き場を作れなくなる。
          opening.onupgradeneeded = () => opening.transaction?.abort();
          opening.onsuccess = () => {
            const db = opening.result;
            const count = db.transaction("runs").objectStore("runs").count();
            count.onsuccess = () => {
              db.close();
              resolve(count.result);
            };
          };
        })
    );

  async function runCode(page: Page, code: string): Promise<void> {
    await replaceEditorContent(page, `${code}\n`);
    await page.keyboard.press("ControlOrMeta+Enter");
  }

  test("通信が切れている間の版は、読み直した後に実行した順で送る", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 届く前の版", "unlisted");
    const gistId = await gistIdOf(page, id);
    const accepted = collectAccepted(page, id);

    const files = `**/api/sketches/${id}/files`;
    await page.route(files, (route) =>
      route.request().method() === "PUT" ? route.abort() : route.fallback()
    );
    for (const [index, code] of ["// ONE", "// TWO", "// THREE"].entries()) {
      await runCode(page, code);
      await expect.poll(() => storedRuns(page)).toBe(index + 1);
    }
    await expect(saveState(page)).toHaveAttribute("data-save-status", "error");
    expect(accepted).toEqual([]);

    await page.unroute(files);
    await page.reload();
    await expect(saveState(page)).toHaveAttribute("data-save-status", "saved");
    await expect.poll(() => accepted).toEqual(["// ONE", "// TWO", "// THREE"]);
    await expect(page.locator("#editor")).toContainText("// THREE");
    await expect(page.locator("#save-conflict-banner")).toBeHidden();
    expect((await readGistFiles(page.request, gistId))["sketch.js"]).toBe(
      "// THREE\n"
    );
    await expect.poll(() => storedRuns(page)).toBe(0);
  });

  test("応答だけが失われても、競合と言わずに続きを送る", async ({ page }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 失われた応答", "unlisted");
    const gistId = await gistIdOf(page, id);

    let lost = 0;
    await page.route(`**/api/sketches/${id}/files`, async (route) => {
      if (route.request().method() !== "PUT" || lost > 0) {
        return route.fallback();
      }
      lost += 1;
      // サーバーは受け取る。画面には届かない。
      expect((await route.fetch()).ok()).toBe(true);
      return route.abort();
    });
    await runCode(page, "// RECEIVED");
    await expect(saveState(page)).toHaveAttribute("data-save-status", "error");
    await runCode(page, "// NEXT");
    await expect(saveState(page)).toHaveAttribute("data-save-status", "saved");
    await expect
      .poll(
        async () => (await readGistFiles(page.request, gistId))["sketch.js"]
      )
      .toBe("// NEXT\n");
    await expect(page.locator("#save-conflict-banner")).toBeHidden();
    expect(lost).toBe(1);
  });
});
