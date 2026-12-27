/**
 * 時間差の公開 — 編集の回の区切り (#679 / ADR 0108 決定 1)。
 *
 * 作者がエディタで保存した版は、区切りが付くまで作者以外に見せない。区切りは
 * 作者の接続が切れた (エディタを閉じた) ときか、保存が止まってしばらく経ったとき。
 * ライブ中は作業中を見せると作者が選んでいるので、保存のたびに見ている人へ届く。
 *
 * 判断と SQL は単体テストが固定している (`edit-seal.test.ts`・`delivery-plan.test.ts`
 * など)。ここで確かめるのは、**エディタ → Worker → Durable Object (区切り) → D1** の
 * 経路が実際につながり、作者以外への入口 (今の版の API・版の中身の API) が伏せた版を
 * 出さないこと。
 *
 * 観測は今の版の API (`GET /api/sketches/:id/head`) で行う。作者には作者の最新を、
 * 作者以外には作品の顔 (最後に区切りが付いた版) を返す。作者以外は cookie の無い
 * 別の文脈から引く。
 *
 * 保存の無い時間は `EDIT_SEAL_IDLE_SECONDS` (8 秒) に、生存確認は
 * `LIVE_PRESENCE_PING_SECONDS` (2 秒) に縮めてある (playwright.config.ts)。
 */

import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import {
  login,
  openEditor,
  replaceEditorContent,
  saveAgain,
  saveNewSketch,
  typeIntoEditor,
  openShareMenu,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";

/** 保存の無い時間 (秒)。playwright.config.ts の `EDIT_SEAL_IDLE_SECONDS` と組。 */
const IDLE_SECONDS = 8;

/** 作者がいる間、Durable Object が区切りを見に起きる間隔 (生存確認 2 回ぶん)。 */
const SWEEP_SECONDS = 2 * 2;

/** 起床の揺れ・D1 へのラウンドトリップのぶん。 */
const SLACK_MS = 6_000;

/** 保存が止まってから区切りが付くまでの最長。 */
const IDLE_SEAL_MAX_MS = (IDLE_SECONDS + SWEEP_SECONDS) * 1000 + SLACK_MS;

/**
 * エディタを閉じてから区切りが付くまでの最長。閉じた知らせが届けばすぐだが、届かなければ
 * 失効 (生存確認 3 回ぶん) を見に起きる (2 回ぶん) まで待つ。
 */
const CLOSE_SEAL_MAX_MS = 2 * 1000 * (3 + 2) + SLACK_MS;

const SKETCH_V1 =
  "function setup(){ createCanvas(80,80); background(30); noLoop(); }";
const SKETCH_V2 =
  "function setup(){ createCanvas(80,80); background(200); noLoop(); }";

/** 今の版の API が返す版。 */
async function headOf(
  request: APIRequestContext,
  id: string
): Promise<string | null> {
  const response = await request.get(`${WEB_ORIGIN}/api/sketches/${id}/head`);
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { revision: string | null };
  return body.revision;
}

/** 作者として保存した最新の版 (作者のセッションで今の版の API を引く)。 */
function latestOf(page: Page, id: string): Promise<string | null> {
  return headOf(page.request, id);
}

/** ログインして、公開の作品を 1 つ保存したエディタ。作品 ID を返す。 */
async function savePublicSketch(page: Page, title: string): Promise<string> {
  await openEditor(page);
  await login(page);
  await typeIntoEditor(page, SKETCH_V1);
  return saveNewSketch(page, title, "public");
}

test.describe("時間差の公開 (編集の回の区切り)", () => {
  test("保存した版はエディタを閉じるまで作者以外に出ず、閉じると出る", async ({
    page,
    context,
    playwright,
  }, testInfo) => {
    test.setTimeout(testInfo.timeout + CLOSE_SEAL_MAX_MS);
    const anonymous = await playwright.request.newContext();

    const id = await savePublicSketch(page, "e2e-閉じると出る");
    const saved = await latestOf(page, id);
    expect(saved).not.toBeNull();

    // 最初の編集の回の途中。作者以外にはまだ中身が無い。
    expect(await headOf(anonymous, id)).toBeNull();
    const hidden = await anonymous.get(
      `${WEB_ORIGIN}/api/sketches/${id}/revisions/${saved ?? ""}`
    );
    expect(hidden.status()).toBe(404);

    // エディタを閉じる (作者の接続が切れる) と区切りが付く。
    const probe = await context.newPage();
    await page.close();
    await expect
      .poll(() => headOf(anonymous, id), { timeout: CLOSE_SEAL_MAX_MS })
      .toBe(saved);

    // 区切った版の中身は作者以外にも返り、共有キャッシュに載せてよい。
    const shown = await anonymous.get(
      `${WEB_ORIGIN}/api/sketches/${id}/revisions/${saved ?? ""}`
    );
    expect(shown.status()).toBe(200);
    expect(shown.headers()["cache-control"]).toContain("immutable");

    await probe.close();
    await anonymous.dispose();
  });

  test("エディタの出口から作品ページへ移ると、その場で自分の保存が出る", async ({
    page,
    playwright,
  }) => {
    // 出口は移る前に区切る (`/api/sketches/:id/seal`)。最初の編集の回でも、作者が移った
    // 先の作品ページに「まだ保存されていない」が出ない。
    const anonymous = await playwright.request.newContext();
    const id = await savePublicSketch(page, "e2e-出口で区切る");
    const saved = await latestOf(page, id);

    await page.locator("#sketch-page-exit").click();
    await expect(page.locator(".sketch-page")).toBeVisible();
    await expect(page.locator(".sketch-page")).toHaveAttribute(
      "data-revision",
      saved ?? ""
    );
    // 待たずに、作者以外にも同じ版が返る。
    expect(await headOf(anonymous, id)).toBe(saved);

    await anonymous.dispose();
  });

  // 最初の編集の回の途中は作品の顔がまだ無い (HTML は「まだ保存されていません」)。作者には
  // 開いた後の追い付きで最新を出す (#718)。エディタは開いたままにして、区切りを付けない。
  for (const visibility of ["public", "unlisted"] as const) {
    test(`区切りの前に作品ページを開いても、作者には自分の保存が出る (${visibility})`, async ({
      page,
      context,
      browser,
    }) => {
      await openEditor(page);
      await login(page);
      await typeIntoEditor(page, SKETCH_V1);
      const id = await saveNewSketch(
        page,
        `e2e-顔の前 ${visibility}`,
        visibility
      );
      const saved = await latestOf(page, id);
      expect(saved).not.toBeNull();

      const own = await context.newPage();
      await own.goto(`/s/${id}`);
      const sketchPage = own.locator(".sketch-page");
      await expect(sketchPage).toHaveAttribute("data-revision", saved ?? "");
      await expect(
        own.locator('.sketch-file[data-file="sketch.js"]')
      ).toContainText("background(30)");
      await expect(own.locator("#stage iframe")).toHaveCount(1);
      await expect(own.locator(".sketch-notice")).toHaveCount(0);

      // 作者以外には、区切りが付くまで中身を出さない (今までどおり)。
      const stranger = await browser.newContext();
      const other = await stranger.newPage();
      await other.goto(`/s/${id}`);
      await expect(other.locator(".sketch-notice")).toContainText(
        "まだ保存されていません"
      );
      await expect(other.locator(".sketch-file")).toHaveCount(0);
      await expect(other.locator("#stage iframe")).toHaveCount(0);
      await stranger.close();
      await own.close();
    });
  }

  test("エディタを開いたままでも、保存が止まってしばらく経てば出る", async ({
    page,
    context,
    playwright,
  }, testInfo) => {
    test.setTimeout(testInfo.timeout + CLOSE_SEAL_MAX_MS + IDLE_SEAL_MAX_MS);
    const anonymous = await playwright.request.newContext();

    // 1 回目の編集の回を閉じて区切っておく。
    const id = await savePublicSketch(page, "e2e-止まると出る");
    const first = await latestOf(page, id);
    const editor = await context.newPage();
    await page.close();
    await expect
      .poll(() => headOf(anonymous, id), { timeout: CLOSE_SEAL_MAX_MS })
      .toBe(first);

    // 2 回目の編集の回。保存した直後は作者にだけ見える。
    await editor.goto(`/edit?sketch=${id}`);
    await replaceEditorContent(editor, SKETCH_V2);
    await saveAgain(editor);
    const second = await latestOf(editor, id);
    expect(second).not.toBe(first);
    expect(await headOf(anonymous, id)).toBe(first);
    const pending = `${WEB_ORIGIN}/api/sketches/${id}/revisions/${second ?? ""}`;
    expect((await anonymous.get(pending)).status()).toBe(404);
    // 作者には返すが、共有キャッシュには載せない。
    const own = await editor.request.get(pending);
    expect(own.status()).toBe(200);
    expect(own.headers()["cache-control"]).toBe("private, no-store");

    // 開いたまま、保存しないで待つと区切りが付く。
    await expect
      .poll(() => headOf(anonymous, id), { timeout: IDLE_SEAL_MAX_MS })
      .toBe(second);

    await anonymous.dispose();
  });

  test("引っ込めた回の版は作者以外のどこにも出ず、作品の顔は残る (#1499)", async ({
    page,
    context,
    playwright,
  }, testInfo) => {
    test.setTimeout(testInfo.timeout + CLOSE_SEAL_MAX_MS);
    const anonymous = await playwright.request.newContext();
    const id = await savePublicSketch(page, "e2e-引っ込める");
    const first = (await latestOf(page, id)) ?? "";
    const seal = () =>
      page.request.post(`${WEB_ORIGIN}/api/sketches/${id}/seal`, {
        headers: { Origin: WEB_ORIGIN },
      });
    expect((await seal()).status()).toBe(204);
    await replaceEditorContent(page, SKETCH_V2);
    await saveAgain(page);
    const second = (await latestOf(page, id)) ?? "";
    expect((await seal()).status()).toBe(204);

    const revision = (sha: string) =>
      `${WEB_ORIGIN}/api/sketches/${id}/revisions/${sha}`;
    const listed = async () => {
      const response = await anonymous.get(
        `${WEB_ORIGIN}/api/sketches/${id}/revisions`
      );
      const body = (await response.json()) as {
        revisions: { revision: string }[];
      };
      return body.revisions.map((entry) => entry.revision);
    };
    expect(await listed()).toEqual([second, first]);

    const hide = (request: APIRequestContext, seq: number, hidden: boolean) =>
      request.put(`${WEB_ORIGIN}/api/sketches/${id}/sessions/${seq}`, {
        headers: { Origin: WEB_ORIGIN },
        data: { hidden },
      });
    expect((await hide(anonymous, 1, true)).status()).toBe(401);
    expect((await hide(page.request, 9, true)).status()).toBe(404);
    expect((await hide(page.request, 1, true)).status()).toBe(204);

    expect(await listed()).toEqual([second]);
    expect((await anonymous.get(revision(first))).status()).toBe(404);
    const past = await anonymous.get(`${WEB_ORIGIN}/s/${id}?rev=${first}`);
    expect(past.status()).toBe(404);
    // 作者には返すが、共有キャッシュには載せない。
    const own = await page.request.get(revision(first));
    expect(own.status()).toBe(200);
    expect(own.headers()["cache-control"]).toBe("private, no-store");

    // 顔を含む回を引っ込めても、作品は今までどおり見える。
    expect((await hide(page.request, 2, true)).status()).toBe(204);
    expect((await anonymous.get(revision(second))).status()).toBe(200);
    const face = await context.newPage();
    await face.goto(`/s/${id}`);
    await expect(face.locator(".sketch-page")).toHaveAttribute(
      "data-revision",
      second
    );
    await face.close();

    expect((await hide(page.request, 1, false)).status()).toBe(204);
    expect((await anonymous.get(revision(first))).status()).toBe(200);
    await anonymous.dispose();
  });

  test("ライブ中は、保存した版がその場で見ている人に届く", async ({
    page,
    playwright,
  }) => {
    const anonymous = await playwright.request.newContext();

    const id = await savePublicSketch(page, "e2e-ライブなら届く");
    // 「共有」のメニューからライブを始める (#691)。
    await openShareMenu(page);
    await page.locator("#share-live").click();
    await expect(page.locator("#share-toggle")).toBeVisible();
    await expect
      .poll(async () => {
        const response = await anonymous.get(
          `${WEB_ORIGIN}/api/sketches/${id}`
        );
        const body = (await response.json()) as {
          sketch?: { liveSince?: number | null };
        };
        return body.sketch?.liveSince ?? null;
      })
      .not.toBeNull();

    // ライブ中なら、区切りを待たずに作者の最新を返す。
    await replaceEditorContent(page, SKETCH_V2);
    await saveAgain(page);
    const latest = await latestOf(page, id);
    expect(await headOf(anonymous, id)).toBe(latest);
    const content = await anonymous.get(
      `${WEB_ORIGIN}/api/sketches/${id}/revisions/${latest ?? ""}`
    );
    expect(content.status()).toBe(200);
    // ライブで見せた版でも、区切りの前は共有キャッシュに載せない。
    expect(content.headers()["cache-control"]).toBe("private, no-store");

    await anonymous.dispose();
  });
});
