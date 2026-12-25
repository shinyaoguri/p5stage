/**
 * 本番の更新をまたいで、開いたままの画面が作業を失わないこと (#833 / ADR 0158)。
 *
 * 更新の順は preview → D1 → web (`deploy.yml`)。授業や展示で開いたままのタブは、その途中と後に
 * 「古い画面 × 新しい配信」の組み合わせで動く。テストの中で版を 2 つ立てることはできないので、
 * 更新で画面から見て変わるものを差し替えて作る (`switchDelivery`)。
 *
 * - 配信中の版 (`/api/revision`) が別の SHA を返す (ADR 0128)
 * - 前のビルドのハッシュ付きのファイル (本体の `/_astro/`・実行環境の `/assets/`) が配られなくなる。
 *   Workers の静的アセットは更新で丸ごと入れ替わるので、開いたままの画面がまだ読んでいない
 *   チャンクを後から取りに行くと 404 になる
 * - ライブの Durable Object が入れ替わり、繋いでいた WebSocket が切れる
 *
 * やり取りの形が変わらないこと自体は、すでに配った形を固定した単体テスト (ADR 0158 決定 2 の一覧) と、
 * ここの「開いたままの画面が送る要求」の節が見る。
 */

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  expect,
  test,
  type Browser,
  type Page,
  type WebSocketRoute,
} from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  addFile,
  assetRow,
  closeAssets,
  fileTab,
  login,
  openAssets,
  openEditor,
  openFile,
  readDraftFile,
  readGistFiles,
  replaceEditorContent,
  runButton,
  saveAgain,
  saveButton,
  saveNewSketch,
  startLive,
  typeIntoEditor,
} from "./helpers";
import { PREVIEW_PORT, WEB_ORIGIN, WEB_PORT } from "./origins";

/** 更新後に配信中になった版 (ADR 0128)。テスト対象のビルドの版とは違う値。 */
const NEXT_BUILD = "d".repeat(40);

/** 2x1 の PNG。左が赤・右が青 (`asset-sketch.spec.ts` と同じ種)。 */
const DOT_PNG = readFileSync(
  fileURLToPath(new URL("fixtures/dot.png", import.meta.url))
);

/** 画像を読んで描くスケッチ (1 行 — Monaco の自動閉じと喧嘩しないため)。 */
function imageSketch(marker: string): string {
  return (
    `// ${marker}\n` +
    "let sketchImage; async function setup(){ createCanvas(120,120); noSmooth(); noLoop();" +
    ' sketchImage = await loadImage("cat.png"); }' +
    " function draw(){ background(0); image(sketchImage,0,0,width,height); }\n"
  );
}

type Pixel = [number, number, number, number];
const RED: Pixel = [255, 0, 0, 255];
const BLUE: Pixel = [0, 0, 255, 255];

/** 実行中のスケッチの canvas の左寄りと右寄りの画素。描かれていなければ null。 */
async function imagePixels(page: Page): Promise<Pixel[] | null> {
  for (const frame of page.frames()) {
    if (frame.url() !== "about:srcdoc") continue;
    try {
      const pixels = await frame.evaluate(() => {
        const canvas = document.querySelector("canvas");
        const context = canvas?.getContext("2d");
        if (canvas === null || canvas === undefined || !context) return null;
        return [0.2, 0.8].map((ratio) =>
          Array.from(
            context.getImageData(
              Math.floor(canvas.width * ratio),
              Math.floor(canvas.height / 2),
              1,
              1
            ).data
          )
        );
      });
      if (pixels !== null) return pixels as Pixel[];
    } catch {
      // 差し替えの途中でフレームが外れた。次の呼び出しで見直す。
    }
  }
  return null;
}

/** 素材を持ち込む。中身は毎回変える (同じ中身だと「もうある」状態から始まる)。 */
async function bringInImage(page: Page): Promise<void> {
  await openAssets(page);
  await page.locator("#assets-picker").setInputFiles({
    name: "cat.png",
    mimeType: "image/png",
    buffer: Buffer.concat([DOT_PNG, randomBytes(16)]),
  });
  await expect(assetRow(page, "cat.png")).toBeVisible();
  await closeAssets(page);
}

/**
 * 開いたままの `page` から見て、本番が新しい版へ入れ替わった状態にする。
 *
 * 返す配列には、入れ替わりの後にこの画面が取りに行って断られた前のビルドのファイルが入る
 * (どこで要ったかを失敗の手がかりとして残す)。
 */
async function switchDelivery(page: Page): Promise<string[]> {
  const missing: string[] = [];
  await page.route("**/api/revision", (route) =>
    route.fulfill({ json: { sha: NEXT_BUILD } })
  );
  await page.route(
    (url) =>
      (url.port === String(WEB_PORT) &&
        url.hostname === "localhost" &&
        url.pathname.startsWith("/_astro/")) ||
      (url.port === String(PREVIEW_PORT) &&
        url.pathname.startsWith("/assets/")),
    (route) => {
      missing.push(route.request().url());
      return route.fulfill({ status: 404, body: "Not Found" });
    }
  );
  return missing;
}

async function gistIdOf(page: Page, sketchId: string): Promise<string> {
  const response = await page.request.get(`/api/sketches/${sketchId}/files`);
  expect(response.status()).toBe(200);
  return ((await response.json()) as { gist: { id: string } }).gist.id;
}

test.describe("編集中に配信が切り替わる", () => {
  test("未保存の複数ファイルを保存でき、素材を使う作品を実行し直せる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await bringInImage(page);
    await replaceEditorContent(page, imageSketch("SAVED_BEFORE_SWITCH"));
    const id = await saveNewSketch(page, "E2E 更新をまたぐ保存", "unlisted");
    const gistId = await gistIdOf(page, id);

    // 保存していない変更を 2 つのファイルに持つ (実行もしない = 自動保存も走らない)。
    await addFile(page, "notes.js");
    await typeIntoEditor(page, "// NOTES_BEFORE_SWITCH");
    await openFile(page, "sketch.js");
    await replaceEditorContent(page, imageSketch("EDITED_BEFORE_SWITCH"));

    const missing = await switchDelivery(page);

    await saveAgain(page);
    const saved = await readGistFiles(page.request, gistId);
    expect(saved["notes.js"]).toContain("NOTES_BEFORE_SWITCH");
    expect(saved["sketch.js"]).toContain("EDITED_BEFORE_SWITCH");
    // 素材の表 (assets.json) も同じ保存に残っている。
    expect(saved["assets.json"]).toContain("cat.png");

    // 実行し直すと、素材を読んで描く (実行環境の文書は開いたときのまま)。
    const before = Number(
      await runButton(page).getAttribute("data-generation")
    );
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(runButton(page)).toHaveAttribute(
      "data-generation",
      String(before + 1)
    );
    await expect
      .poll(() => imagePixels(page), { timeout: 20_000 })
      .toEqual([RED, BLUE]);
    test.info().annotations.push({
      type: "前のビルドのファイルを取りに行った数",
      description: String(missing.length),
    });
  });

  test("別の画面で保存が進んでいたら上書きせず、手元の変更を残したまま合わせて保存できる", async ({
    page,
    browser,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 更新をまたぐ競合", "unlisted");
    const gistId = await gistIdOf(page, id);

    // 古いタブで、保存していない変更を 2 つのファイルに持つ。
    await addFile(page, "old-tab.js");
    await typeIntoEditor(page, "// WRITTEN_IN_OLD_TAB");
    await openFile(page, "sketch.js");
    await typeIntoEditor(page, "// EDITED_IN_OLD_TAB");
    await switchDelivery(page);

    // 更新の後に開いた別の画面 (新しいビルドの画面) で、ファイルを足して保存する。
    //
    // 下書きを共有しない別のブラウザの文脈で開く (#1051)。同じ文脈の別のタブは、古いタブの
    // 書きかけが作品ごとの下書きの置き場に着いた後に開くと、それを採って始め、開いたときの
    // 実行で保存まで進める (ADR 0113 決定 2。その振る舞いの是非は #1057)。どちらで始まるかは
    // 開く時刻で変わり、ここで確かめる約束 (古い画面の保存は断られる・手元の変更は残る・
    // 合わせると両方残る) はその振る舞いに依らない。
    const freshContext = await browser.newContext({ baseURL: WEB_ORIGIN });
    try {
      const fresh = await freshContext.newPage();
      await openEditor(fresh);
      await login(fresh);
      await fresh.goto(`/edit?sketch=${id}`);
      await expect(saveButton(fresh)).toHaveAttribute(
        "data-save-status",
        "saved"
      );
      await addFile(fresh, "new-tab.js");
      await typeIntoEditor(fresh, "// WRITTEN_IN_NEW_TAB");
      await saveAgain(fresh);

      // 古いタブの保存は書かずに断られ、保存できたとは言わない。
      await page.locator("#save").click();
      await expect(page.locator("#save-conflict-banner")).toBeVisible();
      await expect(saveButton(page)).toHaveAttribute(
        "data-save-status",
        "error"
      );
      const kept = await readGistFiles(page.request, gistId);
      expect(kept["new-tab.js"]).toContain("WRITTEN_IN_NEW_TAB");
      expect(kept["old-tab.js"]).toBeUndefined();
      expect(kept["sketch.js"]).not.toContain("EDITED_IN_OLD_TAB");

      // 手元の変更は画面と下書きに残っている。
      await expect(fileTab(page, "old-tab.js")).toBeVisible();
      await expect
        .poll(() => readDraftFile(page, "old-tab.js"))
        .toContain("WRITTEN_IN_OLD_TAB");
      await expect
        .poll(() => readDraftFile(page))
        .toContain("EDITED_IN_OLD_TAB");

      // 合わせると、別の画面の追加も手元の変更も両方残る。
      await page.locator("#save-conflict-merge").click();
      await expect(fileTab(page, "new-tab.js")).toBeVisible();
      await saveAgain(page);
      const merged = await readGistFiles(page.request, gistId);
      expect(merged["new-tab.js"]).toContain("WRITTEN_IN_NEW_TAB");
      expect(merged["old-tab.js"]).toContain("WRITTEN_IN_OLD_TAB");
      expect(merged["sketch.js"]).toContain("EDITED_IN_OLD_TAB");
    } finally {
      await freshContext.close();
    }
  });
});

/** 1 行で書ける作品。実行面に目印を残す (`live.spec.ts` と同じ形)。 */
function liveSketch(marker: string): string {
  return `function setup(){ createCanvas(120,120); background(20); noLoop(); createDiv('${marker}').id('marker'); }`;
}

/** 実行中のスケッチが残した目印 (ランナーはダブルバッファなので、どれか 1 つにあればよい)。 */
async function sketchMarkers(page: Page): Promise<string[]> {
  const found: string[] = [];
  for (const frame of page.frames()) {
    if (frame.url() !== "about:srcdoc") continue;
    try {
      const text = await frame.evaluate(
        () => document.getElementById("marker")?.textContent ?? null
      );
      if (text !== null) found.push(text);
    } catch {
      // 差し替えの途中でフレームが外れた。次の呼び出しで見直す。
    }
  }
  return found;
}

/**
 * 閲覧者のページのライブの接続を、本物のサーバへ中継しながら切れるようにする。
 *
 * `cut` の間は、繋いでいる接続を Durable Object が入れ替わったときと同じく切り、繋ぎ直しも
 * 受けない (今の版を尋ねる `/head` も届かない — 更新の途中で本体が答えられない間にあたる)。
 *
 * `restore` の後は、サーバからの版の知らせ (`revision`) を閲覧者へ渡さない。入れ替わった
 * Durable Object は切れている間の保存を覚えておらず、繋ぎ直した閲覧者へ改めて知らせない
 * (ADR 0017)。E2E では編集の回の区切り (`EDIT_SEAL_IDLE_SECONDS`) が数秒で付き、その知らせで
 * 追いついたように見えてしまうので、繋ぎ直した側が自分で追いつくことだけを見るために止める。
 */
async function relayLive(
  page: Page,
  sketchId: string
): Promise<{ cut(): Promise<void>; restore(): Promise<void> }> {
  let down = false;
  let muteRevisions = false;
  const open = new Set<WebSocketRoute>();
  await page.routeWebSocket(`**/api/sketches/${sketchId}/live`, (socket) => {
    if (down) {
      void socket.close({ code: 1012, reason: "service restart" });
      return;
    }
    const server = socket.connectToServer();
    open.add(socket);
    socket.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      if (
        muteRevisions &&
        typeof message === "string" &&
        message.includes('"type":"revision"')
      ) {
        return;
      }
      socket.send(message);
    });
    socket.onClose(() => {
      open.delete(socket);
      void server.close();
    });
    server.onClose(() => {
      open.delete(socket);
      void socket.close();
    });
  });
  const head = `**/api/sketches/${sketchId}/head`;
  return {
    async cut() {
      down = true;
      await page.route(head, (route) => route.abort("connectionrefused"));
      for (const socket of [...open]) {
        await socket.close({ code: 1012, reason: "service restart" });
      }
    },
    async restore() {
      muteRevisions = true;
      await page.unroute(head);
      down = false;
    },
  };
}

async function openViewer(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ baseURL: WEB_ORIGIN });
  return context.newPage();
}

test.describe("ライブの切断をまたぐ", () => {
  test("切れている間に作者が保存しても、開いたままの作品ページは繋ぎ直して最新に追いつく", async ({
    page,
    browser,
  }) => {
    await openEditor(page);
    await login(page);
    await typeIntoEditor(page, liveSketch("LIVE_BEFORE_CUT"));
    const id = await saveNewSketch(page, "E2E 切断をまたぐライブ", "public");
    await startLive(page);

    const viewer = await openViewer(browser);
    try {
      const relay = await relayLive(viewer, id);
      await viewer.goto(`/@${FAKE_VIEWER.login}/${id}`);
      const root = viewer.locator(".sketch-page");
      await expect(root).toHaveAttribute("data-live-state", "live");
      await expect
        .poll(() => sketchMarkers(viewer), { timeout: 15_000 })
        .toContain("LIVE_BEFORE_CUT");

      // 本番が入れ替わる: 前のビルドのファイルは消え、ライブの接続が切れる。
      await switchDelivery(viewer);
      await relay.cut();
      await expect(root).toHaveAttribute("data-live-state", "connecting");

      // 切れている間に作者が 2 回保存する。知らせは閲覧者に届かない。
      await typeIntoEditor(page, liveSketch("LIVE_DURING_CUT"));
      await saveAgain(page);
      await typeIntoEditor(page, liveSketch("LIVE_AFTER_CUT"));
      await saveAgain(page);
      await expect(
        viewer.locator('.sketch-file[data-file="sketch.js"]')
      ).toContainText("LIVE_BEFORE_CUT");

      // 繋ぎ直すと、途中の版を飛ばして最新に追いつき、実行し直す。
      await relay.restore();
      await expect(root).toHaveAttribute("data-live-state", "live", {
        timeout: 30_000,
      });
      await expect(
        viewer.locator('.sketch-file[data-file="sketch.js"]')
      ).toContainText("LIVE_AFTER_CUT");
      await expect
        .poll(() => sketchMarkers(viewer), { timeout: 15_000 })
        .toContain("LIVE_AFTER_CUT");
    } finally {
      await viewer.context().close();
    }
  });
});

/** ページがすでに積んだタイマーと次の描画を、早送りせずに済ませる (`update-notice.spec.ts`)。 */
async function settleTimers(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => setTimeout(resolve));
      })
  );
}

/** 5 分おきの版の照合を 2 回起こし、新しい版を確かめさせる (ADR 0128 決定 4)。 */
async function confirmNextBuild(page: Page): Promise<void> {
  for (const time of ["05:00", "02:00"]) {
    const checked = page.waitForRequest("**/api/revision");
    await settleTimers(page);
    await page.clock.fastForward(time);
    await checked;
  }
}

/**
 * 互換を保てない更新の後に、古い画面の保存へ返りうる答え。
 *
 * - 新しい API が古い画面の要求を断る (4xx と、読み直しを勧める文言 — `revision_required` と
 *   同じ作法)
 * - 2xx だが、古い画面が読む版 (`gist`) が無い (応答の形が変わった・保存のエンドポイントでないものが答えた)
 */
const INCOMPATIBLE_ANSWERS = [
  {
    name: "新しい API が古い画面の要求を断る",
    status: 400,
    body: {
      error: "revision_required",
      message:
        "エディタが古いままです。ページを読み込み直してください (編集は下書きに残っています)",
    },
  },
  {
    name: "2xx だが、保存できた版が読めない",
    status: 200,
    body: { ok: true },
  },
] as const;

test.describe("互換を保てない更新", () => {
  for (const answer of INCOMPATIBLE_ANSWERS) {
    test(`${answer.name}ときも保存できたとは言わず、下書きに退避してから読み直すと保存される`, async ({
      page,
    }) => {
      await page.clock.install();
      await openEditor(page);
      await login(page);
      const id = await saveNewSketch(page, "E2E 互換の無い更新", "unlisted");
      const gistId = await gistIdOf(page, id);

      await typeIntoEditor(page, "// UNSENT_ACROSS_UPDATE");
      await switchDelivery(page);
      await page.route(`**/api/sketches/${id}/files`, (route) =>
        route.request().method() === "PUT"
          ? route.fulfill({ status: answer.status, json: answer.body })
          : route.fallback()
      );

      await page.locator("#save").click();
      await expect(saveButton(page)).toHaveAttribute(
        "data-save-status",
        "error"
      );
      // 保存できたと言わないので、下書きも消えない。
      await expect
        .poll(() => readDraftFile(page))
        .toContain("UNSENT_ACROSS_UPDATE");
      expect(
        (await readGistFiles(page.request, gistId))["sketch.js"]
      ).not.toContain("UNSENT_ACROSS_UPDATE");

      // 札から読み直す。送っていない変更があることと、下書きに残ることを確かめてから進む。
      await confirmNextBuild(page);
      const tag = page.locator("#update-tag");
      await expect(tag).toBeVisible();
      await tag.click();
      const dialog = page.locator("dialog.confirm-dialog[open]");
      await expect(dialog).toContainText("保存していない変更があります");
      await expect(dialog).toContainText("下書き");
      // 読み直した画面は新しいビルド (差し替えを外す)。
      await page.unrouteAll({ behavior: "ignoreErrors" });
      const reloaded = page.waitForEvent("load");
      await dialog
        .getByRole("button", { name: "再読み込みする", exact: true })
        .click();
      await reloaded;

      await expect(page.locator("#editor")).toContainText(
        "UNSENT_ACROSS_UPDATE"
      );
      // 押した保存は端末の列に残っていて、新しい画面が続きから送る (#1228)。押し直さなくてよい。
      await expect(saveButton(page)).toHaveAttribute(
        "data-save-status",
        "saved"
      );
      expect(
        (await readGistFiles(page.request, gistId))["sketch.js"]
      ).toContain("UNSENT_ACROSS_UPDATE");
    });
  }
});

/**
 * 今の画面が送る要求を、そのままの形で API に送る (旧画面 × 新 API)。
 *
 * 画面がこの形で送ること・応答のどの値で保存を確かめるかは `apps/web/test/sketch-saver.test.ts` が
 * 固定している。ここが落ちたら、開いたままの画面が更新の後に保存・追従できなくなる変更で、
 * 古い形を受け続けるか、断るなら 4xx と読み直しを勧める文言で返す (ADR 0158)。
 */
test.describe("開いたままの画面が送る要求を、今の API が受ける", () => {
  test("保存・今の版・版の中身", async ({ page }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 固定した要求", "unlisted");
    const opened = (await (
      await page.request.get(`/api/sketches/${id}/files`)
    ).json()) as {
      files: Record<string, string>;
      gist: { revision: string };
    };
    const put = (data: unknown) =>
      page.request.put(`/api/sketches/${id}/files`, {
        headers: { Origin: WEB_ORIGIN },
        data,
      });
    const readGist = async (
      response: Awaited<ReturnType<typeof put>>
    ): Promise<{ id: unknown; url: unknown; revision: unknown }> =>
      ((await response.json()) as { gist: never }).gist;

    // 明示の保存 (#1017 から `urgent` を添える)。
    const explicit = await put({
      files: { ...opened.files, "sketch.js": "// PINNED_EXPLICIT\n" },
      baseRevision: opened.gist.revision,
      urgent: true,
    });
    expect(explicit.status()).toBe(200);
    const first = await readGist(explicit);
    expect(first).toEqual(
      expect.objectContaining({
        id: expect.any(String),
        url: expect.any(String),
        revision: expect.any(String),
      })
    );
    expect(first.revision).not.toBe(opened.gist.revision);

    // 自動保存 (と #1017 より前の画面) は `urgent` を添えない。
    const auto = await put({
      files: { ...opened.files, "sketch.js": "// PINNED_AUTO\n" },
      baseRevision: first.revision,
    });
    expect(auto.status()).toBe(200);
    const second = await readGist(auto);
    expect(second.revision).toEqual(expect.any(String));

    // 古い版の上の保存は書かずに断り、今の版を返す (#664)。
    const stale = await put({
      files: { ...opened.files, "sketch.js": "// PINNED_STALE\n" },
      baseRevision: first.revision,
    });
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toEqual(
      expect.objectContaining({
        error: "revision_conflict",
        currentRevision: second.revision,
        message: expect.any(String),
      })
    );

    // 編集元の版を添えない画面 (#664 より前) は、保存できたと言わせずに断る。
    const versionless = await put({
      files: { ...opened.files, "sketch.js": "// PINNED_VERSIONLESS\n" },
    });
    expect(versionless.ok()).toBe(false);
    expect(await versionless.json()).toEqual(
      expect.objectContaining({ message: expect.any(String) })
    );

    // 作品ページの追従が読む今の版と、版の中身。
    const head = await page.request.get(`/api/sketches/${id}/head`);
    expect(head.status()).toBe(200);
    expect(await head.json()).toEqual(
      expect.objectContaining({ revision: second.revision })
    );
    const content = await page.request.get(
      `/api/sketches/${id}/revisions/${String(second.revision)}`
    );
    expect(content.status()).toBe(200);
    expect(
      ((await content.json()) as { files: Record<string, string> }).files[
        "sketch.js"
      ]
    ).toContain("PINNED_AUTO");
  });
});
