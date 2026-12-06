/**
 * p5 の FES が取りに行く翻訳ファイル (#229)。
 *
 * p5 2.x は起動時に `localStorage["<言語>-<版>"]` → 文書相対の `./<言語>.json` →
 * CDN の `translations/<言語>/extracted.json` の順に翻訳を探す。スケッチは srcdoc
 * なので 2 本目はランナー文書の URL 基準になり、ランナーにも CDN にも無いため
 * 実行のたびに 404 が 2 本出ていた。
 *
 * ランナーは 2 本目に空の翻訳で答える (bridge-scripts.ts)。ここで押さえるのは、
 * その結果ネットワークに出ないことと、利用者が同じ名前のファイルを置いたときは
 * そちらが勝つこと。
 */

import { expect, type Frame, type Page, test } from "@playwright/test";

import {
  addFile,
  hasSketchCanvas,
  openEditor,
  runnerFrame,
  typeIntoEditor,
} from "./helpers";
import { PREVIEW_ORIGIN } from "./origins";

/** 翻訳を取りに行くリクエスト (ランナー相対の `<言語>.json` と CDN の翻訳)。 */
function isTranslationRequest(url: string): boolean {
  const { origin, pathname } = new URL(url);
  if (origin === PREVIEW_ORIGIN && /^\/runner\/[^/]+\.json$/.test(pathname)) {
    return true;
  }
  return /\/translations\/[^/]+\/extracted\.json$/.test(pathname);
}

/** canvas を描いている方のスケッチ文書 (ランナーは 2 枚を入れ替えて使う)。 */
async function liveSketchFrame(page: Page): Promise<Frame> {
  await expect.poll(() => hasSketchCanvas(page)).toBe(true);
  for (const frame of page.frames()) {
    if (frame.url() !== "about:srcdoc") continue;
    if ((await frame.locator("canvas").count()) > 0) return frame;
  }
  throw new Error("canvas を描いているスケッチ文書が見つかりません");
}

/** p5 がしまった翻訳 (`<言語>-<版>` の鍵)。 */
async function cachedTranslation(page: Page): Promise<string | null> {
  const frame = await liveSketchFrame(page);
  return frame.evaluate(() => {
    const version = (window as unknown as { p5: { VERSION: string } }).p5
      .VERSION;
    return localStorage.getItem(`${navigator.language}-${version}`);
  });
}

test.describe("p5 の翻訳ファイル", () => {
  test("実行しても翻訳を取りに通信せず、空の翻訳がしまわれる", async ({
    page,
  }) => {
    const requested: string[] = [];
    page.on("request", (request) => {
      if (isTranslationRequest(request.url())) requested.push(request.url());
    });

    await openEditor(page);

    await expect.poll(() => cachedTranslation(page)).toBe("{}");
    expect(requested).toEqual([]);
  });

  test("スケッチに同じ名前のファイルがあれば、そちらを翻訳として読む", async ({
    page,
  }) => {
    await openEditor(page);
    const language = await page.evaluate(() => navigator.language);

    await addFile(page, `${language}.json`);
    await typeIntoEditor(page, '{"e2e": "from sketch file"}');
    // 最初の実行で空の翻訳がしまわれている。消さないと p5 は取りに行かない。
    await runnerFrame(page, PREVIEW_ORIGIN).evaluate(() =>
      localStorage.clear()
    );
    await page.keyboard.press("ControlOrMeta+Enter");

    await expect
      .poll(async () => {
        const cached = await cachedTranslation(page);
        return cached === null ? null : JSON.parse(cached);
      })
      .toEqual({ e2e: "from sketch file" });
  });
});
