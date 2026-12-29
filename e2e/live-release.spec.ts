/**
 * ライブの公開判定 (#1182)。
 *
 * 環境と段階はローカル専用のビルドでだけ要求ごとに替える (`fixtures/release-context.ts`)。ライブは
 * WebSocket も使うので、ヘッダーではなく cookie で渡す (ハンドシェイクには追加のヘッダーが付かない)。
 *
 * API の全部の操作と、配信中に段階を戻した後の Durable Object の振る舞いは
 * `apps/web/test/live-release.test.ts` が見る。ここでは画面の入口・直接 URL・キャッシュ・本物の
 * 接続と、作者の編集と保存が続くことを確かめる。
 */

import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  login,
  openEditor,
  openShareMenu,
  replaceEditorContent,
  saveAgain,
  saveNewSketch,
  startLive,
  toasts,
  typeIntoEditor,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";
import {
  addCollection,
  addOwn,
  createStudioAsHost,
  inviteUrl,
  joinAsMember,
  memberContext,
} from "./studio-helpers";

type Phase = "dev" | "beta" | "production";

interface Policy {
  readonly viewing?: Phase;
  readonly broadcasting?: Phase;
  readonly participation?: Phase;
  readonly environment?: Phase;
}

/** この文脈の要求 (画面・API・WebSocket) に、環境と段階を当てる。 */
async function apply(context: BrowserContext, policy: Policy): Promise<void> {
  const cookies = {
    "X-Test-Environment": policy.environment ?? "production",
    "X-Test-Others": "production",
    "X-Test-Live-Viewing": policy.viewing ?? "production",
    "X-Test-Live-Broadcasting": policy.broadcasting ?? "production",
    "X-Test-Participation": policy.participation ?? "production",
  };
  await context.addCookies(
    Object.entries(cookies).map(([name, value]) => ({
      name,
      value,
      url: WEB_ORIGIN,
    }))
  );
}

const frame = (background: number) =>
  `function setup(){ createCanvas(80,80); background(${String(background)}); noLoop(); }`;

/** ログインし、一覧に載る公開作品を 1 つ保存したエディタ。作品 ID を返す。 */
async function savePublicSketch(page: Page, title: string): Promise<string> {
  await openEditor(page);
  await login(page);
  // 雛形のままの作品は一覧に載らない (ADR 0084)。
  await typeIntoEditor(page, frame(30));
  return saveNewSketch(page, title, "public");
}

/** この人に見える最新の版。 */
async function headOf(
  request: APIRequestContext,
  id: string
): Promise<string | null> {
  const response = await request.get(`${WEB_ORIGIN}/api/sketches/${id}/head`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { revision: string | null }).revision;
}

/** 閲覧者として本物の WebSocket を張り、閉じられた理由を返す。閉じられなければ null。 */
function closeOf(
  page: Page,
  id: string
): Promise<{ code: number; reason: string } | null> {
  return page.evaluate(
    (url) =>
      new Promise((resolve) => {
        const socket = new WebSocket(url);
        const timer = setTimeout(() => {
          resolve(null);
          socket.close();
        }, 2_000);
        socket.addEventListener("close", (event) => {
          clearTimeout(timer);
          resolve({ code: event.code, reason: event.reason });
        });
      }),
    `${WEB_ORIGIN.replace(/^http/, "ws")}/api/sketches/${id}/live`
  );
}

test("視聴の段階で、棚・並び・印・接続・編集中の版をまとめて出し分ける", async ({
  page,
  browser,
}) => {
  test.slow();
  const title = `ライブの公開判定 ${String(Date.now())}`;
  const id = await savePublicSketch(page, title);
  await startLive(page);
  const watching = await browser.newContext({ baseURL: WEB_ORIGIN });
  try {
    const viewer = await watching.newPage();
    const before = await headOf(watching.request, id);
    await replaceEditorContent(page, frame(200));
    await saveAgain(page);
    // ライブ中に保存した版は、区切りを待たずに閲覧者へ届く。
    const latest = await headOf(page.request, id);
    expect(latest).not.toBe(before);

    for (const [policy, seen] of [
      [{}, true],
      [{ broadcasting: "beta" }, true],
      [{ viewing: "beta" }, false],
      [{ environment: "beta", viewing: "beta", broadcasting: "dev" }, true],
      [{ environment: "beta", viewing: "dev" }, false],
      // Dev は指定した開発者に限る。閲覧者はログインしていない。
      [{ environment: "dev" }, false],
    ] as const) {
      const label = JSON.stringify(policy);
      await apply(watching, policy);

      const home = await viewer.goto("/");
      expect(home?.headers()["cache-control"], label).toContain(
        "environment" in policy && policy.environment === "dev"
          ? "no-store"
          : "public"
      );
      await expect(viewer.locator(".live-shelf"), label).toHaveCount(
        seen ? 1 : 0
      );

      const sorted = await viewer.goto("/explore?sort=live");
      expect(sorted?.status(), label).toBe(seen ? 200 : 404);
      if (!seen)
        expect(sorted?.headers()["cache-control"], label).toContain("no-store");
      await viewer.goto("/explore");
      await expect(
        viewer.locator('main a[href*="sort=live"]'),
        label
      ).toHaveCount(seen ? 1 : 0);

      // 作品そのものは、見せないときも一覧と作品ページに残る。
      await viewer.goto(`/search?q=${encodeURIComponent(title)}`);
      const card = viewer.locator(`a.card[href$="/${id}"]`);
      await expect(card, label).toHaveCount(1);
      await expect(card.locator(".card-live"), label).toHaveCount(seen ? 1 : 0);
      const work = await viewer.goto(`/@${FAKE_VIEWER.login}/${id}`);
      expect(work?.status(), label).toBe(200);
      await expect(viewer.locator(".sketch-broadcast"), label).toHaveCount(
        seen ? 1 : 0
      );

      const closed = await closeOf(viewer, id);
      expect(closed, label).toEqual(
        seen ? null : { code: 4001, reason: "unavailable" }
      );
      const live = await watching.request.get("/api/sketches/live");
      expect(live.headers()["cache-control"], label).toContain(
        seen ? "public" : "no-store"
      );
      expect((await live.text()).includes(id), label).toBe(seen);

      // 編集の回が区切られるまで、見せない相手には前の版だけが見える。
      if (seen) expect(await headOf(watching.request, id), label).toBe(latest);
    }
  } finally {
    await watching.close();
  }
});

test("配信の段階を戻すと、始められない理由を出し、続いていた回は繋ぎ直しで終わる。編集と保存は続く", async ({
  page,
  browser,
}) => {
  test.slow();
  const id = await savePublicSketch(page, `配信を戻す ${String(Date.now())}`);
  await startLive(page);
  const watching = await browser.newContext({ baseURL: WEB_ORIGIN });
  try {
    const viewer = await watching.newPage();
    await viewer.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(viewer.locator(".sketch-broadcast")).toBeVisible();

    // 段階を戻しただけでは、続いている回を切らない。
    await apply(page.context(), { broadcasting: "beta" });
    await expect(page.locator("#editor-root")).toHaveAttribute(
      "data-broadcast",
      "connected"
    );

    // 繋ぎ直すと終わる。選んでいたライブは取り消し、理由を言う。
    await page.reload();
    await expect(
      toasts(page, "error").filter({ hasText: "ライブを終えました" })
    ).toBeVisible();
    await expect(page.locator("#editor-root")).toHaveAttribute(
      "data-broadcast",
      "off"
    );
    // 開いたままの作品ページからも印が消える。
    await expect(viewer.locator(".sketch-broadcast")).toBeHidden();

    await openShareMenu(page);
    const start = page.locator("#share-live");
    await expect(start).toContainText("ライブを始める");
    await expect(start).toHaveAttribute("aria-disabled", "true");
    await expect(page.locator("#share-live-status")).toContainText(
      "ライブを始められません"
    );

    // 編集と保存はそのまま続く。
    await replaceEditorContent(page, frame(120));
    await saveAgain(page);
    const reactions = await page.request.put(
      `/api/sketches/${id}/live/reactions`,
      { headers: { Origin: WEB_ORIGIN }, data: { enabled: true } }
    );
    expect(reactions.status()).toBe(403);

    // 段階を進めれば、また始められる。
    await apply(page.context(), {});
    await page.reload();
    await startLive(page);
  } finally {
    await watching.close();
  }
});

test("スタジオの参加の段階を戻すと、所属を理由に見せるライブだけが止まる", async ({
  page,
  browser,
}) => {
  test.slow();
  const id = await createStudioAsHost(page, {
    title: `スタジオのライブ ${String(Date.now())}`,
  });
  await addCollection(page, { title: "お題" });
  const invite = await inviteUrl(page);
  const context = await memberContext(browser);
  const outside = await browser.newContext({ baseURL: WEB_ORIGIN });
  try {
    const member = await context.newPage();
    await joinAsMember(member, id, invite);
    const title = "所属者にだけ見せる作品";
    await openEditor(member);
    await typeIntoEditor(member, frame(30));
    const sketchId = await saveNewSketch(member, title, "unlisted");
    await member.goto(`/studios/${id}`);
    await addOwn(member, "お題", { id: sketchId, title });

    const editor = await context.newPage();
    await editor.goto(`/edit?sketch=${sketchId}`);
    await startLive(editor);
    const face = await headOf(outside.request, sketchId);
    await replaceEditorContent(editor, frame(200));
    await saveAgain(editor);
    const latest = await headOf(editor.request, sketchId);
    expect(latest).not.toBe(face);

    // 所属者 (主催) には届き、所属していない人には届かない。
    expect(await headOf(page.request, sketchId)).toBe(latest);
    expect(await headOf(outside.request, sketchId)).toBe(face);

    // ライブの視聴か、スタジオの参加のどちらかが閉じていれば、所属者にも届かない。
    for (const policy of [
      { participation: "beta" },
      { viewing: "beta" },
    ] as const) {
      await apply(page.context(), policy);
      expect(await headOf(page.request, sketchId)).toBe(face);
      const hidden = await page.request.get(
        `/api/sketches/${sketchId}/revisions/${latest ?? ""}`
      );
      expect(hidden.status()).toBe(404);
    }

    // 作者は、スタジオに見せるライブだけを始められない。
    await apply(context, { participation: "beta" });
    await editor.reload();
    await expect(editor.locator("#editor-root")).toHaveAttribute(
      "data-broadcast",
      "off"
    );
    await openShareMenu(editor);
    await expect(editor.locator("#share-live")).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    await expect(editor.locator("#share-live-status")).toContainText(
      "スタジオの所属者にライブを見せられません"
    );

    // 公開の作品の外へのライブは、スタジオの段階に関係なく続けられる。
    const open = await context.newPage();
    await openEditor(open);
    await typeIntoEditor(open, frame(60));
    await saveNewSketch(open, `外へのライブ ${String(Date.now())}`, "public");
    await startLive(open);
  } finally {
    await outside.close();
    await context.close();
  }
});
