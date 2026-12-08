/**
 * どの作品からも引けなくなった Gist のコピーの回収 (#169 / ADR 0027)。
 *
 * 種 (`e2e/seed.sql` の …000a) は台帳と R2 のコピー・サムネイルだけを持ち、作品の行が
 * 無い。切り離し (ADR 0012、0026 で廃止) が残した形そのもの。
 *
 * 消えたことは**サムネイルの配信** (`/t/`) で見る。配信は D1 を引かず R2 にあるものを
 * 配るだけなので、R2 から消えたかどうかが外から読める唯一の場所になる。
 *
 * 「マークした直後は消えない」は確かめない。アセットの回収のテストが並行して
 * `/__scheduled` を叩くので、このテストが始まる頃には猶予が過ぎていることがある。
 */

import { expect, test, type Page } from "@playwright/test";

import { ASSETS_ORIGIN, WEB_ORIGIN } from "./origins";

const SEED_REVISION = "e2e1111111111111111111111111111111111111";

/** どの作品からも引けない種。 */
const ORPHAN_GIST_ID = "e2e1000000000000000000000000000a";

/** 作品が付いている種 (公開)。同じ回収で消えてはいけない側。 */
const LIVE_GIST_ID = "e2e10000000000000000000000000001";

/** playwright.config.ts の `ASSET_GC_GRACE_HOURS` (約 7 秒) より確実に長く取る。 */
const GRACE_WAIT_MS = 9_000;

async function runGc(page: Page): Promise<void> {
  const response = await page.request.get(`${WEB_ORIGIN}/__scheduled`);
  expect(response.status()).toBe(200);
}

async function thumbnailStatus(page: Page, gistId: string): Promise<number> {
  const response = await page.request.get(
    `${ASSETS_ORIGIN}/t/${gistId}/${SEED_REVISION}.png`
  );
  return response.status();
}

test.describe("どの作品からも引けない Gist の回収", () => {
  test("作品の無い Gist のコピーは消え、作品のある Gist のコピーは残る", async ({
    page,
  }) => {
    // 1 回目でマークが付く (台帳のバックフィルが済んでいなければ、その回は埋めるだけ)。
    await runGc(page);
    await page.waitForTimeout(GRACE_WAIT_MS);

    await expect
      .poll(
        async () => {
          await runGc(page);
          return thumbnailStatus(page, ORPHAN_GIST_ID);
        },
        { timeout: 60_000, intervals: [1_000] }
      )
      .toBe(404);

    expect(await thumbnailStatus(page, LIVE_GIST_ID)).toBe(200);
  });
});
