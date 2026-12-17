/**
 * トーストの作法 (#41 の 5)。
 *
 * ここで見るのは**面そのものの振る舞い** — 積み方・消え方・種別。どの操作が
 * どの知らせを出すかは、その操作を持つ spec 側 (draft / files / flow) が見る。
 *
 * 材料にファイル名のエラーを使うのは、**続けて何度も起こせて文言を選べる**ため
 * (`index.html は既にあります` / `. は名前として使えません`)。入力は不正な名前でも
 * 閉じないので (file-tabs.ts)、開いたまま次を打てる。
 *
 * 動き (#977) は作品ページでも見る。作品ページはエディタの CSS を読まないので、
 * 動きを減らす設定の効き方が違いうる。材料は、ログインしなくても出せる URL のコピーの知らせ。
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  draftIndicator,
  openEditor,
  openShareMenu,
  openSideDrawer,
  toasts,
  typeIntoEditor,
} from "./helpers";

/** 追加の入力を開く。以後は fill + Enter を繰り返せる。 */
async function openAddFileInput(page: Page): Promise<Locator> {
  await page.locator("#file-tabs .file-tab-add").click();
  return page.locator("#file-tabs .file-tab-input");
}

/** 成功の知らせを出したままにする時間 (toast.ts の `DURATION_MS`)。 */
const SUCCESS_MS = 4_000;

/** 関連作品のある種の作品 (e2e/seed.sql)。ログインしなくても開ける。 */
const SKETCH_PATH = "/@e2e-author/E2EForeignSkt001";

/**
 * 知らせの動きの記録 (#977)。
 *
 * 動いたかは位置ではなく、ブラウザが動きを始めたか (`animationstart` / `transitionrun`) で
 * 見る。0.25s の入る動きは、Playwright が位置を読みに行く頃には終わっていることがある。
 */
interface ToastMotion {
  /** 知らせの入る・消える動きが始まった回数。 */
  readonly animations: number;
  /** 置き場 (`#toast-container`) がドロワーを避けて滑った回数。 */
  readonly slides: number;
  /** 消える印 (`toast-exit`) が付いた後も DOM に残っていた知らせの数。 */
  readonly lingered: number;
  /** 出てから DOM を外れるまでの時間 (ms)。外れた順。 */
  readonly shownFor: readonly number[];
}

/** 以後の知らせの出入りを記録し始める。読むのは `toastMotion`。 */
async function recordToastMotion(page: Page): Promise<void> {
  await page.evaluate(() => {
    const record = {
      animations: 0,
      slides: 0,
      lingered: 0,
      shownFor: [] as number[],
    };
    const shownAt = new WeakMap<Node, number>();
    const isToast = (node: unknown): node is HTMLElement =>
      node instanceof HTMLElement && node.classList.contains("toast");

    document.addEventListener("animationstart", (event) => {
      if (isToast(event.target)) record.animations += 1;
    });
    document.addEventListener("transitionrun", (event) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.id === "toast-container") {
        record.slides += 1;
      }
    });
    new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (isToast(node)) shownAt.set(node, performance.now());
        }
        for (const node of mutation.removedNodes) {
          const at = shownAt.get(node);
          if (at !== undefined) record.shownFor.push(performance.now() - at);
        }
        // 印を付けたのと同じタスクで外していれば、ここではもう DOM に無い。
        const target = mutation.target;
        if (
          mutation.type === "attributes" &&
          isToast(target) &&
          target.classList.contains("toast-exit") &&
          target.isConnected
        ) {
          record.lingered += 1;
        }
      }
    }).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class"],
    });
    (window as unknown as { toastMotion: ToastMotion }).toastMotion = record;
  });
}

function toastMotion(page: Page): Promise<ToastMotion> {
  return page.evaluate(async () => {
    // 動きの始まりは次の描画で届く。2 フレーム待ってから読む。
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    );
    return (window as unknown as { toastMotion: ToastMotion }).toastMotion;
  });
}

/**
 * 作品ページで URL をコピーし、成功の知らせを出す。その後「関連作品」のドロワーを開き、
 * 置き場がドロワーを避けるのを待つ。知らせが時間で消えて DOM を外れるまで待ってから返す。
 */
async function showSketchPageToast(page: Page): Promise<void> {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(SKETCH_PATH);
  await expect(
    page.locator(".sketch-actions[data-ready='true']")
  ).toBeAttached();
  await recordToastMotion(page);

  await openShareMenu(page);
  await page.locator("#share-copy-url").click();
  await expect(
    toasts(page, "success").filter({ hasText: "URL をコピーしました" })
  ).toBeVisible();

  const drawer = await openSideDrawer(page, "related");
  const width = await drawer.evaluate((el) => el.clientWidth);
  await expect
    .poll(() =>
      page
        .locator("#toast-container")
        .evaluate((el) => parseFloat(getComputedStyle(el).right))
    )
    .toBeGreaterThanOrEqual(width);

  await expect(page.locator("#toast-container .toast")).toHaveCount(0, {
    timeout: SUCCESS_MS * 3,
  });
}

test.describe("トースト", () => {
  test("同じ知らせは積まない", async ({ page }) => {
    await openEditor(page);
    const input = await openAddFileInput(page);

    for (let i = 0; i < 3; i += 1) {
      await input.fill("index.html");
      await input.press("Enter");
      await expect(toasts(page)).toHaveText(["index.html は既にあります"]);
    }
  });

  test("積み上がるのは 3 件まで。溢れたら古い方から消える", async ({
    page,
  }) => {
    await openEditor(page);
    const input = await openAddFileInput(page);

    for (const name of ["index.html", "style.css", "sketch.js"]) {
      await input.fill(name);
      await input.press("Enter");
    }
    await expect(toasts(page)).toHaveText([
      "index.html は既にあります",
      "style.css は既にあります",
      "sketch.js は既にあります",
    ]);

    // 4 件目。一番古いものが押し出される。
    await input.fill(".");
    await input.press("Enter");
    await expect(toasts(page)).toHaveText([
      "style.css は既にあります",
      "sketch.js は既にあります",
      ". は名前として使えません",
    ]);
  });

  test("失敗は error として出る", async ({ page }) => {
    await openEditor(page);
    const input = await openAddFileInput(page);

    await input.fill("index.html");
    await input.press("Enter");

    await expect(toasts(page, "error")).toHaveCount(1);
    // 面そのものは触れない。右上は操作列やスケッチを触る場所でもある。
    await expect(page.locator("#toast-container")).toHaveCSS(
      "pointer-events",
      "none"
    );
  });

  test("知らせは黙って消える", async ({ page }) => {
    await openEditor(page);

    // 下書きの復元の知らせ (info) を出す。保存前の新規なので「捨てて新しく始める」の
    // 操作が添わる (ADR 0115 決定 4) — 操作付きは長く残るが、それでも押さなければ消える。
    await typeIntoEditor(page, 'console.log("e2e-toast");');
    await expect(draftIndicator(page)).toBeVisible();
    await page.reload();
    await expect(toasts(page, "info")).toContainText(["下書きを復元しました"]);

    // 押さなくても消える。操作付きの長さ (12s) と消える動き (0.3s) の分まで待つ。
    await expect(toasts(page)).toHaveCount(0, { timeout: 20_000 });
    // 出し入れのたびに積み上がる要素ではない (閉じた後は DOM からも外れる)。
    await expect(page.locator("#toast-container .toast")).toHaveCount(0);
  });

  test("通常の設定では、降りてきて上へ消え、ドロワーを滑って避ける", async ({
    page,
  }) => {
    await showSketchPageToast(page);

    const motion = await toastMotion(page);
    // 入る動きと消える動き。
    expect(motion.animations).toBe(2);
    expect(motion.slides).toBeGreaterThan(0);
    // 消える動きの間は DOM に残し、終わってから外す。
    expect(motion.lingered).toBe(1);
    expect(motion.shownFor).toHaveLength(1);
    expect(motion.shownFor[0]).toBeGreaterThanOrEqual(SUCCESS_MS);
  });
});

/*
 * 動きを減らす設定 (ADR 0064 追記「動き」、#977)。作品ページはエディタの全体規則
 * (styles/editor-chrome.css) を読まないので、両方で見る。
 */
test.describe("トースト (動きを減らす設定)", () => {
  test.use({ reducedMotion: "reduce" });

  test("作品ページでも動かさずに出し、時間が来たら待たずに外す", async ({
    page,
  }) => {
    await showSketchPageToast(page);

    const motion = await toastMotion(page);
    expect(motion.animations).toBe(0);
    expect(motion.slides).toBe(0);
    expect(motion.lingered).toBe(0);
    // 読むための時間は縮めない。記録は変化の後のマイクロタスクで取るので、その分だけ緩める。
    expect(motion.shownFor).toHaveLength(1);
    expect(motion.shownFor[0]).toBeGreaterThanOrEqual(SUCCESS_MS - 50);
  });

  test("エディタでも動かさずに出し、溢れて閉じる知らせを待たずに外す", async ({
    page,
  }) => {
    await openEditor(page);
    await recordToastMotion(page);
    const input = await openAddFileInput(page);

    for (const name of ["index.html", "style.css", "sketch.js", "."]) {
      await input.fill(name);
      await input.press("Enter");
    }
    await expect(toasts(page)).toHaveText([
      "style.css は既にあります",
      "sketch.js は既にあります",
      ". は名前として使えません",
    ]);
    await expect(page.locator("#toast-container .toast")).toHaveCount(3);

    const motion = await toastMotion(page);
    expect(motion.animations).toBe(0);
    expect(motion.lingered).toBe(0);
    expect(motion.shownFor).toHaveLength(1);
  });
});
