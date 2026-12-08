/**
 * いいねの頻度の上限 (#201 / ADR 0033 の決定 1 の補足)。
 *
 * 付ける・外すは rate limiting binding (`LIKE_RATE_LIMITER`) で利用者ごとに数える。
 * ローカルの `wrangler dev` (miniflare) も**本物と同じ設定で数える** — 窓は時計に
 * 揃った固定の 60 秒で、上限に達した後の要求は数に足されない。ここでは本番と同じ
 * 上限のまま、実際に使い切って確かめる。
 *
 * - **2 人目の利用者でログインする。** ほかの spec は全部が同じ利用者で並列に走るので、
 *   その人の上限を使い切ると巻き込む (`loginAsSecondViewer`)
 * - **使い切るのは無い作品への要求で。** 上限は作品を引く前に数えるので、404 になる
 *   要求も 1 回に数えられ、D1 には何も残らない
 * - 窓は時計に揃っているので、使い切っている途中で窓が変わることがある。固定の窓が
 *   2 つにまたがっても、上限の 2 倍 + 1 回送れば必ずどちらかで超える
 * - 2 つのテストは同じ 2 人目の利用者で並列に走りうるが、どちらも「断られること」を
 *   見るので、相手が数を使っても結果は変わらない
 */

import { expect, test, type Page } from "@playwright/test";

import { loginAsSecondViewer, openEditor, toasts } from "./helpers";

/**
 * `apps/web/wrangler.jsonc` の `LIKE_RATE_LIMITER` の `simple` と組。上限を上げて
 * ここを直し忘れると、送る回数が足りずに 429 へ届かないので落ちて気付ける。
 */
const LIMIT = 20;
const PERIOD_SECONDS = 60;

/** 形は正しいが無い作品。 */
const MISSING_ID = "E2ENoSuchSketch0";

/**
 * 画面から押す種の他人の作品 (e2e/seed.sql)。いいねの件数を見るほかの spec が
 * 使っていないものにする — 窓が変わった直後に押せてしまうと、件数が 1 動く。
 */
const TARGET_ID = "E2EAssetSketch01";
const TARGET_PATH = `/@e2e-author/${TARGET_ID}`;

interface Attempt {
  /** 何回目で止まったか。 */
  readonly attempts: number;
  readonly status: number;
  readonly retryAfter: string | null;
  readonly cacheControl: string | null;
  readonly error: unknown;
}

/**
 * 429 が返るまで無い作品へいいねを送る。ページの中から叩くのは、出どころの検査
 * (同じオリジンからの要求) を通すため。404 と 429 以外が返ったらそこで止める。
 */
function useUpLimit(page: Page, method: "PUT" | "DELETE"): Promise<Attempt> {
  return page.evaluate(
    async ({ id, max, method }) => {
      let last: Response | null = null;
      for (let attempt = 1; attempt <= max; attempt += 1) {
        last = await fetch(`/api/sketches/${id}/like`, { method });
        if (last.status !== 404) {
          const body = (await last.json().catch(() => null)) as {
            error?: unknown;
          } | null;
          return {
            attempts: attempt,
            status: last.status,
            retryAfter: last.headers.get("Retry-After"),
            cacheControl: last.headers.get("Cache-Control"),
            error: body?.error,
          };
        }
      }
      return {
        attempts: max,
        status: last?.status ?? 0,
        retryAfter: null,
        cacheControl: null,
        error: null,
      };
    },
    { id: MISSING_ID, max: 2 * LIMIT + 1, method }
  );
}

/** セッションを引き終えるまで待つ (`SketchActions` の `data-ready` 属性)。 */
async function settled(page: Page): Promise<void> {
  await expect(
    page.locator(".sketch-actions[data-ready='true']")
  ).toBeAttached();
}

test.describe("いいねの頻度の上限", () => {
  test("使い切ると 429 になり、付けるのも外すのも断られるが、状態は引ける", async ({
    page,
  }) => {
    await openEditor(page);
    await loginAsSecondViewer(page);

    const put = await useUpLimit(page, "PUT");
    expect(put.status).toBe(429);
    expect(put.error).toBe("rate_limited");
    expect(put.retryAfter).toBe(String(PERIOD_SECONDS));
    expect(put.cacheControl).toBe("no-store");

    // 外すのも同じ数に入る (付け外しを繰り返して件数を揺らせない)。
    const remove = await useUpLimit(page, "DELETE");
    expect(remove.status).toBe(429);

    // 状態を引く GET は数えない (作品ページを開くたびに引く)。
    const state = await page.evaluate(async (id) => {
      const response = await fetch(`/api/sketches/${id}/like`);
      return response.status;
    }, TARGET_ID);
    expect(state).toBe(200);
  });

  test("画面で押して断られたら、押す前の表示に戻して知らせる", async ({
    page,
  }) => {
    await openEditor(page);
    await loginAsSecondViewer(page);
    await page.goto(TARGET_PATH);
    await settled(page);

    const button = page.locator("#sketch-like-button");
    await expect(button).toBeVisible();

    // 使い切った直後に窓が変わると押せてしまう。そのときは押せた状態から
    // もう一度使い切ってやり直す (押すたびに付ける・外すが入れ替わるだけ)。
    for (let round = 0; round < 3; round += 1) {
      const before = (await button.getAttribute("aria-pressed")) ?? "";
      const label = (await button.textContent()) ?? "";
      expect((await useUpLimit(page, "PUT")).status).toBe(429);

      const response = page.waitForResponse(
        (candidate) =>
          candidate.url().endsWith(`/${TARGET_ID}/like`) &&
          candidate.request().method() !== "GET"
      );
      await button.click();
      const status = (await response).status();
      if (status !== 429) {
        await expect(button).not.toHaveAttribute("aria-pressed", before);
        continue;
      }

      await expect(button).toHaveAttribute("aria-pressed", before);
      await expect(button).toHaveText(label);
      await expect(
        toasts(page, "error").filter({ hasText: "いいねの操作が続いた" })
      ).toBeVisible();
      return;
    }
    throw new Error(
      "3 回続けて窓の変わり目に当たり、断られるのを確かめられなかった"
    );
  });
});
