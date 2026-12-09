/**
 * どの作品からも引けなくなった Gist のコピーの回収 (#169 / ADR 0027)。
 *
 * 種 (`e2e/seed.sql` の …000a) は台帳と R2 のコピーだけを持ち、作品の行が
 * 無い。切り離し (ADR 0012、0026 で廃止) が残した形そのもの。
 *
 * 消えたことは**手元の R2 を直接読んで**見る (`wrangler r2 object get --local`)。
 * 作品の無い Gist のコピーは、閲覧者に向けたどの経路からも引けない — 以前は
 * サムネイルの配信 (`/t/<gistId>/…`) が外から読める唯一の場所だったが、サムネイルの
 * 鍵は作品に移り、Gist の場所は閲覧者に出さなくなった (#445)。
 *
 * 「マークした直後は消えない」は確かめない。アセットの回収のテストが並行して
 * `/__scheduled` を叩くので、このテストが始まる頃には猶予が過ぎていることがある。
 */

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "@playwright/test";

import { WEB_ORIGIN } from "./origins";

const SEED_REVISION = "e2e1111111111111111111111111111111111111";

/** どの作品からも引けない種。 */
const ORPHAN_GIST_ID = "e2e1000000000000000000000000000a";

/** 作品が付いている種 (公開)。同じ回収で消えてはいけない側。 */
const LIVE_GIST_ID = "e2e10000000000000000000000000001";

/** playwright.config.ts の `ASSET_GC_GRACE_HOURS` (約 7 秒) より確実に長く取る。 */
const GRACE_WAIT_MS = 9_000;

/** 本体の作業ディレクトリ。R2 の永続化先 (`PERSIST_DIR`) はここから見た相対。 */
const WEB_DIR = fileURLToPath(new URL("../apps/web", import.meta.url));

/** playwright.config.ts の `PERSIST_DIR` と同じ値。 */
const PERSIST_DIR = ".wrangler/e2e";

async function runGc(page: Page): Promise<void> {
  const response = await page.request.get(`${WEB_ORIGIN}/__scheduled`);
  expect(response.status()).toBe(200);
}

/** 手元の R2 に、その Gist のリビジョンのコピーが残っているか。 */
function hasRevisionCopy(gistId: string): boolean {
  const result = spawnSync(
    "npx",
    [
      "wrangler",
      "r2",
      "object",
      "get",
      `p5stage-content/gists/${gistId}/${SEED_REVISION}.json`,
      "--pipe",
      "--local",
      "--persist-to",
      PERSIST_DIR,
    ],
    { cwd: WEB_DIR, encoding: "utf8" }
  );
  // 無ければ wrangler は失敗で終わる。中身が JSON として読めたら「ある」。
  if (result.status !== 0) return false;
  try {
    JSON.parse(result.stdout);
    return true;
  } catch {
    return false;
  }
}

test.describe("どの作品からも引けない Gist の回収", () => {
  test("作品の無い Gist のコピーは消え、作品のある Gist のコピーは残る", async ({
    page,
  }) => {
    // wrangler を起こすたびに数秒かかる。待ちの上限は既定より長く取る。
    test.setTimeout(120_000);

    // 1 回目でマークが付く (台帳のバックフィルが済んでいなければ、その回は埋めるだけ)。
    await runGc(page);
    await page.waitForTimeout(GRACE_WAIT_MS);

    await expect
      .poll(
        async () => {
          await runGc(page);
          return hasRevisionCopy(ORPHAN_GIST_ID);
        },
        { timeout: 90_000, intervals: [2_000] }
      )
      .toBe(false);

    expect(hasRevisionCopy(LIVE_GIST_ID)).toBe(true);
  });
});
