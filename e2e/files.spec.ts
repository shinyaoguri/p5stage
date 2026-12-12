/**
 * ファイルタブ (1-3) の回帰テスト。
 *
 * 判定そのものは file-actions.ts の単体テストが持つ。ここで見るのは
 * 「タブの上でそのまま名前を入力させる」という UI の組み立てと、
 * ファイルごとに undo 履歴が分かれていること (Monaco のモデル分割) の 2 つ。
 */

import { type CDPSession, type Page, expect, test } from "@playwright/test";

import {
  addFile,
  answerConfirm,
  assetsDrawer,
  editorModifier,
  fileTab,
  fileTabNames,
  typeIntoEditor,
  toasts,
  openEditor,
  openFile,
} from "./helpers";

test.describe("ファイルタブ", () => {
  test("既定の 3 ファイルが並び、sketch.js が開いている", async ({ page }) => {
    await openEditor(page);

    await expect(fileTabNames(page)).toHaveText([
      "index.html",
      "style.css",
      "sketch.js",
    ]);
    await expect(fileTab(page, "sketch.js")).toHaveAttribute(
      "aria-selected",
      "true"
    );
  });

  test("ファイルを追加すると、そのファイルが開く", async ({ page }) => {
    await openEditor(page);

    await addFile(page, "memo.txt");

    await expect(fileTabNames(page)).toHaveText([
      "index.html",
      "style.css",
      "sketch.js",
      "memo.txt",
    ]);
    await expect(fileTab(page, "sketch.js")).toHaveAttribute(
      "aria-selected",
      "false"
    );
  });

  test("ファイルを足していっても、タブは帯にもエディタにも潜らず、あふれた分は横に流れる (#310 → ADR 0099)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);

    for (let i = 1; i <= 8; i += 1) {
      await addFile(page, `extra-${i}.js`);
    }

    // タブの列はコードの欄の上端 (帯の下・エディタの上) の 1 段に収まり、あふれた分は
    // 横に流れる (ADR 0099 決定 4)。
    const tabsBox = await page.locator("#file-tabs").boundingBox();
    const barBox = await page.locator(".editor-bar").boundingBox();
    const editorBox = await page.locator("#editor").boundingBox();
    if (tabsBox === null || barBox === null || editorBox === null) {
      throw new Error("タブか帯かエディタが画面に出ていません");
    }
    expect(tabsBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height);
    expect(tabsBox.y + tabsBox.height).toBeLessThanOrEqual(editorBox.y);
    expect(tabsBox.x + tabsBox.width).toBeLessThanOrEqual(
      editorBox.x + editorBox.width
    );

    // 「+」と各タブは、見えるところまで送ればタブの側が押せる (帯にも欄にも覆われない)。
    const targets = [
      page.locator("#file-tabs .file-tab-add"),
      ...(await page.locator("#file-tabs .file-tab").all()),
    ];
    for (const target of targets) {
      await target.scrollIntoViewIfNeeded();
      const hit = await target.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const top = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2
        );
        return top !== null && element.contains(top);
      });
      expect(hit).toBe(true);
    }
  });

  test("狭い画面でも上端の帯は 1 段で、タブはその下に全幅で並んで何とも重ならない (#332 → ADR 0110 決定 5)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await openEditor(page);

    const box = async (selector: string) => {
      const found = await page.locator(selector).boundingBox();
      if (found === null) throw new Error(`${selector} が描かれていません`);
      return found;
    };
    const overlaps = (
      a: { x: number; y: number; width: number; height: number },
      b: { x: number; y: number; width: number; height: number }
    ) =>
      a.x < b.x + b.width &&
      b.x < a.x + a.width &&
      a.y < b.y + b.height &&
      b.y < a.y + a.height;

    const bar = await box(".editor-bar");
    const tabs = await box("#file-tabs");
    const editor = await box("#editor");
    const name = await box("#project-name");

    // 帯は 1 段。タブは帯の下 (コードの欄の上端)、エディタはその下。名前は左下の札。
    expect(tabs.y).toBeGreaterThanOrEqual(bar.y + bar.height);
    expect(editor.y).toBeGreaterThanOrEqual(tabs.y + tabs.height);
    expect(name.y).toBeGreaterThan(editor.y);
    // タブはエディタと同じ縦線から始まり、ほぼ全幅を使える。
    expect(Math.round(tabs.x)).toBe(Math.round(editor.x));
    const buttons = page.locator(".editor-bar .toolbar-btn:visible");
    for (const button of await buttons.all()) {
      const b = await button.boundingBox();
      if (b === null) continue;
      expect(overlaps(b, tabs)).toBe(false);
      expect(overlaps(b, name)).toBe(false);
    }

    // 狭い幅でもタブで切り替えられ、増やせる。
    await addFile(page, "extra.js");
    await fileTab(page, "index.html").click();
    await expect(fileTab(page, "index.html")).toHaveAttribute(
      "aria-selected",
      "true"
    );
    const grown = await box("#file-tabs");
    expect(grown.width).toBeGreaterThan(200);
  });

  test("アセットはタブの横から 1 手で開け、タブが増えても狭くても隠れない (#713)", async ({
    page,
  }) => {
    await openEditor(page);
    const toggle = page.locator("#assets-toggle");
    const box = async (selector: string) => {
      const found = await page.locator(selector).boundingBox();
      if (found === null) throw new Error(`${selector} が描かれていません`);
      return found;
    };
    // タブが少ないうちは、タブのすぐ横に並ぶ (右端へ離れない)。
    const tabs = await box("#file-tabs");
    expect((await box("#assets-toggle")).x).toBeLessThan(
      tabs.x + tabs.width + 16
    );

    for (let i = 1; i <= 8; i += 1) await addFile(page, `extra-${i}.js`);
    for (const width of [1280, 600, 320]) {
      await page.setViewportSize({ width, height: 640 });
      await expect(toggle).toBeInViewport({ ratio: 1 });
      // 縮んで流れるのはタブの側で、ボタンには重ならない。
      const row = await box("#file-tabs");
      expect(row.x + row.width).toBeLessThanOrEqual(
        (await box("#assets-toggle")).x
      );
    }

    await toggle.click();
    await expect(assetsDrawer(page)).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    // 閉じたら、開いたボタンへ戻る。
    await page.keyboard.press("Escape");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toBeFocused();
  });

  test("タブがあふれても、開いているファイルのタブは列の中に見え、見えていれば列は動かない (#725)", async ({
    page,
  }) => {
    // 重ねの表示でもタブがあふれる狭い幅にする。
    await page.setViewportSize({ width: 480, height: 720 });
    await openEditor(page);
    const row = page.locator("#file-tabs");

    // 開いているタブが列の見えている範囲に丸ごと入っているか。
    const activeIsInRow = () =>
      row.evaluate((element) => {
        const active = element.querySelector(".file-tab.is-active");
        if (active === null) return false;
        const view = element.getBoundingClientRect();
        const tab = active.getBoundingClientRect();
        return tab.left >= view.left - 0.5 && tab.right <= view.right + 0.5;
      });

    // 足したファイルのタブが見える。
    for (let i = 1; i <= 4; i += 1) {
      await addFile(page, `shader-${i}.frag`);
      expect(await activeIsInRow()).toBe(true);
    }
    expect(
      await row.evaluate((element) => element.scrollWidth > element.clientWidth)
    ).toBe(true);

    // 切り替えたファイルのタブが見える。Playwright の click は押す前に要素を
    // 見える所まで送ってしまうので、送らずにクリックを届ける。
    await row.evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
    });
    await fileTab(page, "index.html").dispatchEvent("click");
    await expect(fileTab(page, "index.html")).toHaveAttribute(
      "aria-selected",
      "true"
    );
    expect(await activeIsInRow()).toBe(true);

    // 既に見えているタブへ切り替えても、列の位置は動かない。
    await row.evaluate((element) => {
      element.scrollLeft = 1;
    });
    await fileTab(page, "style.css").dispatchEvent("click");
    await expect(fileTab(page, "style.css")).toHaveAttribute(
      "aria-selected",
      "true"
    );
    expect(await row.evaluate((element) => element.scrollLeft)).toBe(1);
  });

  test("使えない名前は理由が出て、入力はそのまま直せる", async ({ page }) => {
    await openEditor(page);

    await page.locator("#file-tabs .file-tab-add").click();
    const input = page.locator("#file-tabs .file-tab-input");
    await input.fill("dir/file.js");
    await input.press("Enter");

    // 断る理由はトーストで出す (#41 の 5)。実行の状態に出していた頃は、次の実行が
    // 来た瞬間に消えていた。
    await expect(toasts(page, "error")).toContainText("フォルダは作れません");
    // 打ち直せるよう入力は残す (閉じてしまうと名前を一から入れ直しになる)。
    await expect(input).toBeVisible();

    await input.fill("ok.js");
    await input.press("Enter");
    await expect(fileTab(page, "ok.js")).toBeVisible();
  });

  test("F2 で名前を変えられる", async ({ page }) => {
    await openEditor(page);

    await fileTab(page, "sketch.js").press("F2");
    const input = page.locator("#file-tabs .file-tab-input");
    await input.fill("main.js");
    await input.press("Enter");

    await expect(fileTabNames(page)).toHaveText([
      "index.html",
      "style.css",
      "main.js",
    ]);
    await expect(fileTab(page, "main.js")).toHaveAttribute(
      "aria-selected",
      "true"
    );
  });

  // 日本語の変換を確定する Enter / 取り消す Escape は IME のもので、ファイル名の確定や
  // 取り消しに使わない (#668)。実際の IME の代わりに CDP で未確定の文字を置き、その間に
  // キーを送る (Chromium は未確定の文字がある間の keydown に isComposing を立てる)。
  for (const { label, open } of [
    {
      label: "追加",
      open: (page: Page) => page.locator("#file-tabs .file-tab-add").click(),
    },
    {
      label: "改名",
      open: (page: Page) => fileTab(page, "sketch.js").press("F2"),
    },
  ]) {
    test(`${label}: 変換を確定する Enter ではファイル名を確定せず、続けて打てる (#668)`, async ({
      page,
    }) => {
      await openEditor(page);
      await open(page);
      const input = page.locator("#file-tabs .file-tab-input");
      await expect(input).toBeFocused();
      const cdp = await page.context().newCDPSession(page);

      await compose(cdp, "背景");
      await pressDuringComposition(cdp, "Enter");
      await cdp.send("Input.insertText", { text: "背景" });

      await expect(input).toBeVisible();
      await expect(input).toHaveValue("背景");
      await page.keyboard.type(".js");
      await input.press("Enter");

      await expect(fileTab(page, "背景.js")).toHaveAttribute(
        "aria-selected",
        "true"
      );
      await expect(fileTabNames(page)).toHaveText(
        label === "追加"
          ? ["index.html", "style.css", "sketch.js", "背景.js"]
          : ["index.html", "style.css", "背景.js"]
      );
    });

    test(`${label}: 変換中の Escape では編集を続ける (#668)`, async ({
      page,
    }) => {
      await openEditor(page);
      await open(page);
      const input = page.locator("#file-tabs .file-tab-input");
      await expect(input).toBeFocused();
      const cdp = await page.context().newCDPSession(page);

      await compose(cdp, "はいけい");
      await pressDuringComposition(cdp, "Escape");
      // IME は Escape で未確定の文字を捨てる。
      await compose(cdp, "");

      await expect(input).toBeVisible();
      await expect(input).toBeFocused();
      await page.keyboard.type("ok.js");
      await input.press("Enter");
      await expect(fileTab(page, "ok.js")).toHaveAttribute(
        "aria-selected",
        "true"
      );
    });
  }

  test("index.html は実行の起点なので消せない", async ({ page }) => {
    await openEditor(page);

    // 消せないものに × を出さない (押せる見た目にしてから断らない)。
    await expect(
      fileTab(page, "index.html").locator(".file-tab-remove")
    ).toHaveCount(0);

    await fileTab(page, "index.html").press("Delete");

    await expect(toasts(page, "error")).toContainText(
      "index.html は実行の起点なので削除できません"
    );
    await expect(fileTab(page, "index.html")).toBeVisible();
  });

  test("中身のあるファイルの削除は確認を挟む", async ({ page }) => {
    await openEditor(page);
    await addFile(page, "memo.txt");
    await typeIntoEditor(page, "e2e-memo");

    // 取り消せない操作なので、まず断ったときに残ることを見る。
    await fileTab(page, "memo.txt").locator(".file-tab-remove").click();
    await answerConfirm(page, "やめる");
    await expect(fileTab(page, "memo.txt")).toBeVisible();

    await fileTab(page, "memo.txt").locator(".file-tab-remove").click();
    await answerConfirm(page, "削除する");
    await expect(fileTab(page, "memo.txt")).toHaveCount(0);
  });

  test("undo 履歴はファイルごとに分かれている", async ({ page }) => {
    await openEditor(page);

    // 移植元は単一モデルの setValue 切替だったため、タブを移ると別ファイルの
    // 編集が undo で戻ってしまう。モデルを分けた効果をここで固定する。
    await typeIntoEditor(page, "e2e-sketch");
    await addFile(page, "memo.txt");
    await typeIntoEditor(page, "e2e-memo");

    await openFile(page, "sketch.js");
    await page.locator("#editor .view-lines").click();
    // Monaco が編集をどこで区切るかは打鍵の間合いで変わるので、
    // 戻せなくなるまで戻す (最初の内容より前には戻らない)。
    const modifier = await editorModifier(page);
    for (let i = 0; i < 5; i += 1) {
      await page.keyboard.press(`${modifier}+z`);
    }

    // sketch.js は既定のテンプレートまで戻る。
    await expect(page.locator("#editor")).not.toContainText("e2e-sketch");
    await expect(page.locator("#editor")).toContainText("function setup()");
    // memo.txt には波及しない。
    await openFile(page, "memo.txt");
    await expect(page.locator("#editor")).toContainText("e2e-memo");
  });
});

/** IME の未確定の文字を置く (空文字で変換の取り消し)。 */
async function compose(cdp: CDPSession, text: string): Promise<void> {
  await cdp.send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });
}

/** 変換中のキーを送る。IME を通ったキーと同じく旧 keyCode は 229 になる。 */
async function pressDuringComposition(
  cdp: CDPSession,
  key: "Enter" | "Escape"
): Promise<void> {
  for (const type of ["rawKeyDown", "keyUp"] as const) {
    await cdp.send("Input.dispatchKeyEvent", {
      type,
      key,
      code: key,
      windowsVirtualKeyCode: 229,
    });
  }
}
