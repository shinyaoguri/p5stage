/**
 * Gist へ後から push する保存 (#1014 / ADR 0153)。
 *
 * push の対象の利用者 (`FAKE_PUSH_VIEWERS`。Worker の `GIST_PUSH_USER_IDS` に載る) は、2 回目の
 * 保存から Gist を書かずに版を控えに積み、作者ごとの DO が後からまとめて push する。
 * 偽 GitHub はこの人の Gist だけを実際の Git のリポジトリで持ち、push を待たせる口がある
 * (`fake-github/git-repo.ts`)。ここで見るのは、Gist が遅れている間と追いついた後の振る舞い。
 *
 * - 届く前でも、エディタは最新の版で開き直せ、続けて保存できる (遅れた Gist を編集元にしない)
 * - 編集を終えると、Gist に届くのを待たずに作品ページが最新の版になる (#1173)。次の回の保存は
 *   作者以外に見えず、作者以外が開いて閲覧時の再検証が走っても、後から Gist が追いついても、
 *   表示は巻き戻らない
 * - 待たせていた push を通すと、保存した版が順に Gist へ届く (`LICENSE`・タイトルファイル付き)
 * - 続けて実行した版は 1 組で送り、出口から移っても閉じても、途中の版まで順に届く (#913)
 * - 作品名の変更も版として届く
 * - 派生は、届く前でも親の最後の版を写す (遅れた Gist を写さない)
 * - 保存のボタンの説明は、待てば届く間も届いた後も同期のことを言わない (#1188)。言うのは作者の
 *   操作が要るときだけ (#1041): 送り手が止まったら理由とできること、GitHub がトークンを断ったら
 *   ログインし直す案内。ログインし直すと続きから送る
 * - スタジオへの提出は、届く前でも受け付けた時刻と版で「提出済み」になる (#1188)。主催にも通常の
 *   提出として見え、Gist をまとめて取得するときだけ、まだ届いていないと言う
 * - Gist が外で編集されても、別のファイルなら両方の変更が残る形で続ける (#1183)
 * - 同じファイルを変えて止まったら、作者が残すほうを選んで再開できる。選ばなかったほうも履歴に残る (#1219)
 * - どちらも捨てたくなければ、GitHub のほうを別の作品として保存し、元の作品を続けられる (#1230)
 * - 止まっている間も、Gist が消えて凍結した後も、届いていない版を途中の版も含めて取り出せる (#1226)
 */

import { readFile } from "node:fs/promises";

import {
  expect,
  request,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import { readZip } from "../apps/web/test/helpers/read-zip";
import {
  FAKE_GIT_CONTROL_PATH,
  FAKE_LOGIN_COOKIE,
  FAKE_PUSH_VIEWERS,
  type FakePushViewer,
} from "./fake-github/viewer";
import {
  editorModifier,
  login,
  logout,
  openEditor,
  openFile,
  openInspector,
  openShareMenu,
  replaceEditorContent,
  saveAgain,
  saveState,
  saveNewSketch,
  saveStatus,
  setProjectName,
  toasts,
  waitForSeal,
  saveNow,
} from "./helpers";
import { FAKE_GITHUB_ORIGIN, WEB_ORIGIN } from "./origins";
import {
  addCollection,
  callApi,
  createStudioAsHost,
  entry,
  gotoCollection,
  inviteUrl,
  joinAsMember,
  memberContext,
} from "./studio-helpers";

/**
 * このテストの push の対象の利用者。並列の枠ごとに別の人にする (#1195)。送り手は作者ごとに 1 本で、
 * 同じ人だと、並列に走るほかのテストが push を待たせる・断られる間、こちらの版も届かない。
 */
function pusher(): FakePushViewer {
  const { parallelIndex } = test.info();
  const viewer = FAKE_PUSH_VIEWERS[parallelIndex];
  if (viewer === undefined) {
    throw new Error(
      `並列の枠 ${parallelIndex} に割り当てる push の利用者がいません。--workers を ${FAKE_PUSH_VIEWERS.length} 以下にしてください`
    );
  }
  return viewer;
}

/** push の対象の利用者 (`pusher`) でログインする。 */
async function loginAsPusher(page: Page): Promise<void> {
  await page.context().addCookies([
    {
      name: FAKE_LOGIN_COOKIE,
      value: pusher().login,
      url: FAKE_GITHUB_ORIGIN,
    },
  ]);
  await login(page);
}

interface PushedRevision {
  readonly sha: string;
  readonly files: Record<string, string>;
}

/** 偽 GitHub の Git のリポジトリにある版 (新しい順)。 */
async function gitHistory(
  context: APIRequestContext,
  gistId: string
): Promise<PushedRevision[]> {
  const response = await context.get(
    `${FAKE_GITHUB_ORIGIN}${FAKE_GIT_CONTROL_PATH}/${gistId}`
  );
  expect(response.status()).toBe(200);
  return ((await response.json()) as { history: PushedRevision[] }).history;
}

async function controlPush(
  context: APIRequestContext,
  gistId: string,
  action: "pause" | "resume" | "deny" | "allow"
): Promise<void> {
  const response = await context.post(
    `${FAKE_GITHUB_ORIGIN}${FAKE_GIT_CONTROL_PATH}/${gistId}/${action}`
  );
  expect(response.status()).toBe(200);
}

/** エディタが開く中身 (作者として)。 */
async function openedContent(page: Page, sketchId: string) {
  const response = await page.request.get(`/api/sketches/${sketchId}/files`);
  expect(response.status()).toBe(200);
  return (await response.json()) as {
    gist: { id: string; revision: string };
    files: Record<string, string>;
  };
}

/** 今の配信の版 (`page` の文脈なら作者として、cookie の無い文脈なら作者以外として)。 */
async function head(context: APIRequestContext, sketchId: string) {
  const response = await context.get(
    `${WEB_ORIGIN}/api/sketches/${sketchId}/head`
  );
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { revision: string | null }).revision;
}

/** sketch.js を書き換えて保存する。 */
async function saveSketchJs(page: Page, code: string): Promise<void> {
  await openFile(page, "sketch.js");
  await replaceEditorContent(page, code);
  await saveAgain(page);
}

test.describe("Gist へ後から push する保存 (#1014)", () => {
  test("届く前でも最新の版で開き直せ、通すと全版が順に届く", async ({
    page,
  }) => {
    await openEditor(page);
    await loginAsPusher(page);
    const id = await saveNewSketch(page, "E2E 後から送る", "unlisted");
    const { gist } = await openedContent(page, id);
    const created = await gitHistory(page.request, gist.id);
    expect(created.map((revision) => revision.sha)).toEqual([gist.revision]);

    await controlPush(page.request, gist.id, "pause");
    try {
      await saveSketchJs(page, "// PUSH_ONE\n");
      await saveSketchJs(page, "// PUSH_TWO\n");

      // Gist はまだ最初の版のまま。エディタは控えにある最後の版を開く。
      expect(await gitHistory(page.request, gist.id)).toHaveLength(1);
      const latest = await openedContent(page, id);
      expect(latest.files["sketch.js"]).toBe("// PUSH_TWO\n");
      expect(latest.gist.revision).not.toBe(gist.revision);
      expect(await head(page.request, id)).toBe(latest.gist.revision);

      // 開き直しても、最後の版を編集元にして続けて保存できる (競合にならない)。
      await page.reload();
      await saveSketchJs(page, "// PUSH_THREE\n");
      await expect(page.locator("#save-conflict-banner")).toBeHidden();
    } finally {
      await controlPush(page.request, gist.id, "resume");
    }

    // 通すと、保存した版が順に届く。最後の版は作者のファイルに LICENSE とタイトルファイルを添えた一式。
    const final = await openedContent(page, id);
    await expect
      .poll(async () => (await gitHistory(page.request, gist.id))[0]?.sha, {
        timeout: 15_000,
      })
      .toBe(final.gist.revision);
    const history = await gitHistory(page.request, gist.id);
    expect(history.at(-1)?.sha).toBe(gist.revision);
    const pushed = history.map((revision) => revision.files["sketch.js"]);
    expect(pushed.slice(0, 3)).toEqual([
      "// PUSH_THREE\n",
      "// PUSH_TWO\n",
      "// PUSH_ONE\n",
    ]);
    expect(Object.keys(history[0]?.files ?? {})).toEqual(
      expect.arrayContaining(["LICENSE", "!E2E 後から送る.md", "index.html"])
    );
  });

  test("作品名の変更は版として届き、古いタイトルファイルは消える", async ({
    page,
  }) => {
    await openEditor(page);
    await loginAsPusher(page);
    const id = await saveNewSketch(page, "E2E 後から送る名前", "unlisted");
    const { gist } = await openedContent(page, id);

    // 同期を始める (2 回目の保存から push)。
    await saveSketchJs(page, "// BEFORE_RENAME\n");

    const renamed = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/sketches/${id}/gist-title`) &&
        response.ok()
    );
    await setProjectName(page, "E2E 後から送る名前 (改)");
    await renamed;
    await expect(saveState(page)).toHaveAttribute("data-save-status", "saved");

    await expect
      .poll(
        async () =>
          Object.keys(
            (await gitHistory(page.request, gist.id))[0]?.files ?? {}
          ),
        { timeout: 15_000 }
      )
      .toContain("!E2E 後から送る名前 (改).md");
    // Gist の先端は p5stage が組んだ最後の版そのもの (PATCH で別の版を立てていない)。
    const [newest] = await gitHistory(page.request, gist.id);
    expect(newest?.sha).toBe((await openedContent(page, id)).gist.revision);
    expect(Object.keys(newest?.files ?? {})).not.toContain(
      "!E2E 後から送る名前.md"
    );
    expect(newest?.files["sketch.js"]).toBe("// BEFORE_RENAME\n");
  });

  test("編集を終えると Gist が遅れていても作品ページが最新になり、追いついた後も戻らない (#1173)", async ({
    page,
  }) => {
    await openEditor(page);
    await loginAsPusher(page);
    const id = await saveNewSketch(page, "E2E 後から送る顔", "unlisted");
    const { gist } = await openedContent(page, id);
    const pagePath = `${WEB_ORIGIN}/@${pusher().login}/${id}`;
    const anonymous = await request.newContext();
    /** 作者以外が開いた作品ページの HTML。 */
    const viewed = async () => {
      const response = await anonymous.get(pagePath);
      expect(response.status()).toBe(200);
      return response.text();
    };
    const latestRevision = async () =>
      (await openedContent(page, id)).gist.revision;
    try {
      await controlPush(page.request, gist.id, "pause");
      let second: string;
      try {
        await saveSketchJs(page, "// FIRST_SESSION\n");
        const first = await latestRevision();
        // 区切るまでは、作者以外には見えない。
        expect(await head(anonymous, id)).toBeNull();
        const sealed = await page.request.post(`/api/sketches/${id}/seal`, {
          headers: { Origin: WEB_ORIGIN },
        });
        expect(sealed.status()).toBe(204);
        // Gist は最初の版のまま、作品ページは区切った版になる。
        expect(await gitHistory(page.request, gist.id)).toHaveLength(1);
        expect(await head(anonymous, id)).toBe(first);
        expect(await viewed()).toContain("// FIRST_SESSION");

        // 次の編集の回の保存は、区切るまで作者以外に見せない。
        await saveSketchJs(page, "// SECOND_SESSION\n");
        second = await latestRevision();
        expect(await viewed()).not.toContain("// SECOND_SESSION");
        const hidden = await anonymous.get(
          `${WEB_ORIGIN}/api/sketches/${id}/revisions/${second}`
        );
        expect(hidden.status()).toBe(404);
        // 再検証は応答の後ろで走る。巻き戻すなら終わっている頃まで待ってから見る
        // (巻き戻らないことの確認なので、待つ間に見るものは無い)。
        await page.waitForTimeout(3_000);
        expect(await head(page.request, id)).toBe(second);
        expect(await head(anonymous, id)).toBe(first);

        // エディタを閉じると (作者の接続が切れると)、Gist が遅れたままその回も見える。
        await page.goto("/explore");
        await waitForSeal(page, id);
        expect(await head(anonymous, id)).toBe(second);
        expect(await gitHistory(page.request, gist.id)).toHaveLength(1);
      } finally {
        await controlPush(page.request, gist.id, "resume");
      }

      // 遅れていた版が順に届いても、表示は戻らない。
      await expect
        .poll(async () => (await gitHistory(page.request, gist.id))[0]?.sha, {
          timeout: 15_000,
        })
        .toBe(second);
      expect(await head(anonymous, id)).toBe(second);
      expect(await viewed()).toContain("// SECOND_SESSION");
      const sketch = await anonymous.get(`${WEB_ORIGIN}/api/sketches/${id}`);
      expect(await sketch.json()).toMatchObject({
        sketch: { visibility: "unlisted" },
      });
    } finally {
      await anonymous.dispose();
    }
  });

  test("続けて実行した版は 1 組で送り、出口から移っても閉じても、すべて順に届いて作者以外にも出る (#913)", async ({
    page,
    playwright,
  }) => {
    test.slow();
    await openEditor(page);
    await loginAsPusher(page);
    const id = await saveNewSketch(page, "E2E まとめて送る", "public");
    const { gist } = await openedContent(page, id);
    // 2 回目の保存で、後から送る作品になる。
    await saveSketchJs(page, "// GROUP_0\n");

    const sent: { path: string; versions: number }[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname.split("/").at(-1) ?? "";
      if (path !== "runs" && !(path === "files" && request.method() === "PUT"))
        return;
      const body = request.postDataJSON() as { runs?: unknown[] };
      sent.push({ path, versions: body.runs?.length ?? 1 });
    });
    const modifier = await editorModifier(page);
    const run = async (name: string) => {
      await replaceEditorContent(page, `// ${name}\n`);
      await page.keyboard.press(`${modifier}+Enter`);
    };
    const anonymous = await playwright.request.newContext();
    const shown = async () => (await head(anonymous, id)) ?? "";

    for (const name of ["GROUP_1", "GROUP_2", "GROUP_3"]) await run(name);
    // 溜めている間は、保存していない変更があると言う。
    await expect(saveState(page)).toHaveAttribute("data-save-status", "dirty");
    expect(sent).toEqual([]);
    await page.locator("#sketch-page-exit").click();
    await expect(page.locator(".sketch-page")).toBeVisible();
    expect(sent).toEqual([{ path: "runs", versions: 3 }]);
    const exited = (await openedContent(page, id)).gist.revision;
    expect(await shown()).toBe(exited);

    // もう一度開いて実行し、送る前に閉じる。
    await page.goto(`/edit?sketch=${id}`);
    await openFile(page, "sketch.js");
    await run("GROUP_4");
    await expect.poll(() => sent.length, { timeout: 10_000 }).toBe(2);
    await expect(saveState(page)).toHaveAttribute("data-save-status", "saved");
    for (const name of ["GROUP_5", "GROUP_6"]) await run(name);
    await expect(saveState(page)).toHaveAttribute("data-save-status", "dirty");
    const probe = await page.context().newPage();
    await page.close();

    const names = async () =>
      (await gitHistory(probe.request, gist.id))
        .map((revision) => revision.files["sketch.js"] ?? "")
        .filter((code) => code.startsWith("// GROUP_"))
        .reverse();
    await expect
      .poll(names, { timeout: 20_000 })
      .toEqual([0, 1, 2, 3, 4, 5, 6].map((n) => `// GROUP_${n}\n`));
    const last = (await openedContent(probe, id)).gist.revision;
    // 作者の接続が切れた後に届いた版も、区切りが付いて作者以外に出る。
    await expect.poll(shown, { timeout: 30_000 }).toBe(last);
    // まとめて置いた途中の版も開ける。
    const [middle] = (await gitHistory(probe.request, gist.id)).slice(1);
    const opened = await anonymous.get(
      `${WEB_ORIGIN}/api/sketches/${id}/revisions/${middle?.sha ?? ""}`
    );
    expect(opened.status()).toBe(200);
    expect(await opened.text()).toContain("GROUP_5");

    await probe.close();
    await anonymous.dispose();
  });

  test("届く前に派生させても、親の最後の版を写す", async ({ page }) => {
    await openEditor(page);
    await loginAsPusher(page);
    const id = await saveNewSketch(page, "E2E 後から送る親", "unlisted");
    const { gist } = await openedContent(page, id);

    await controlPush(page.request, gist.id, "pause");
    try {
      await saveSketchJs(page, "// PARENT_LATEST\n");
      expect(await gitHistory(page.request, gist.id)).toHaveLength(1);

      // 作者本人の派生は顔に差し替えず、親の今の版をそのまま写す。
      const forked = await page.request.post(`/api/sketches/${id}/fork`, {
        headers: { Origin: WEB_ORIGIN },
        data: { title: "E2E 後から送る子" },
      });
      expect(forked.status()).toBe(201);
      const child = (await forked.json()) as { sketch: { id: string } };
      const copied = await openedContent(page, child.sketch.id);
      expect(copied.files["sketch.js"]).toBe("// PARENT_LATEST\n");
    } finally {
      await controlPush(page.request, gist.id, "resume");
    }
  });
});

test.describe("Gist の外部編集と競合しない変更の統合 (#1183)", () => {
  test("別のファイルの編集なら両方が Gist と作品に残り、開いたままのエディタは合わせてから保存できる", async ({
    page,
  }) => {
    // Gist に届くのを 2 回続けて待つ。
    test.slow();
    // 作者の在席の接続をサーバへ通さない (繋がったように見せるだけ)。通すと、保存が 8 秒
    // (`EDIT_SEAL_IDLE_SECONDS`) 止まったところで在席の見回りが MINE_TWO まで区切り、下の
    // 「作者以外に見えるのは区切った版だけ」が、Gist に届くまでの時間しだいで成り立たなくなる
    // (#1195)。このテストの区切りは `/seal` で打つ 1 回だけにする。
    await page.routeWebSocket("**/api/sketches/*/live/author", () => {});
    await openEditor(page);
    await loginAsPusher(page);
    const id = await saveNewSketch(page, "E2E 外部編集と統合", "unlisted");
    const { gist } = await openedContent(page, id);
    const anonymous = await request.newContext();
    try {
      await controlPush(page.request, gist.id, "pause");
      let shared: string;
      try {
        await saveSketchJs(page, "// MINE_ONE\n");
        shared = (await openedContent(page, id)).gist.revision;
        // 編集を終えた版の URL が共有される。Gist にはまだ届いていない。
        const sealed = await page.request.post(`/api/sketches/${id}/seal`, {
          headers: { Origin: WEB_ORIGIN },
        });
        expect(sealed.status()).toBe(204);
        await saveSketchJs(page, "// MINE_TWO\n");

        // その間に、GitHub の画面で別のファイルを足した。
        const edited = await page.request.patch(
          `${FAKE_GITHUB_ORIGIN}/gists/${gist.id}`,
          {
            headers: { Authorization: "Basic e2e" },
            data: { files: { "theirs.js": { content: "// THEIRS\n" } } },
          }
        );
        expect(edited.status()).toBe(200);
      } finally {
        await controlPush(page.request, gist.id, "resume");
      }

      // 止まらずに届く。外部編集の上に、保存した版が順に並ぶ。
      await expect
        .poll(
          async () =>
            (await gitHistory(page.request, gist.id)).map(
              (revision) => revision.files["sketch.js"]
            ),
          { timeout: 20_000 }
        )
        .toHaveLength(4);
      const history = await gitHistory(page.request, gist.id);
      expect(history[0]?.files).toMatchObject({
        "sketch.js": "// MINE_TWO\n",
        "theirs.js": "// THEIRS\n",
      });
      expect(history[1]?.files).toMatchObject({
        "sketch.js": "// MINE_ONE\n",
        "theirs.js": "// THEIRS\n",
      });
      expect(history[2]?.files["theirs.js"]).toBe("// THEIRS\n");
      expect(history[3]?.sha).toBe(gist.revision);
      // 作品も統合した版になり、共有した旧い版の URL もそのまま開ける。
      const latest = await openedContent(page, id);
      expect(latest.gist.revision).toBe(history[0]?.sha);
      expect(latest.files["theirs.js"]).toBe("// THEIRS\n");
      // 作者以外に見えるのは区切った版 (付け直した MINE_ONE) だけで、区切っていない版は見えない。
      expect(await head(anonymous, id)).toBe(history[1]?.sha);
      const old = await anonymous.get(
        `${WEB_ORIGIN}/@${pusher().login}/${id}?rev=${shared}`
      );
      expect(old.status()).toBe(200);
      expect(await old.text()).toContain("// MINE_ONE");

      // 開いたままのタブには外部編集が無いので、次の保存は上書きせずに合わせるかを聞く。
      await openFile(page, "sketch.js");
      await replaceEditorContent(page, "// MINE_THREE\n");
      await saveNow(page);
      await expect(page.locator("#save-conflict-banner")).toBeVisible();
      await page.locator("#save-conflict-merge").click();
      await expect(page.locator("#save-conflict-banner")).toBeHidden();
      await saveAgain(page);
      await expect
        .poll(async () => (await gitHistory(page.request, gist.id))[0]?.files, {
          timeout: 20_000,
        })
        .toMatchObject({
          "sketch.js": "// MINE_THREE\n",
          "theirs.js": "// THEIRS\n",
        });
    } finally {
      await anonymous.dispose();
    }
  });
});

/** 送り手の間隔 (E2E では 1 秒) と、確かめ直しの最初の 2 回 (15 秒・45 秒後) を見込んだ待ち。 */
const SETTLE = { timeout: 55_000 };

/** 説明にもホバーにも、保存できたことだけが出ている。再開を促す帯も無い。 */
async function expectQuiet(page: Page): Promise<void> {
  await expect(page.locator("#sync-stopped-banner")).toBeHidden();
  await expect(saveState(page)).toHaveAttribute("data-save-status", "saved");
  await expect(saveStatus(page)).toHaveText(/^(保存しました|.+ に保存)$/);
  await expect(saveState(page)).toHaveAttribute("title", /^[^。]+ に保存$/);
}

/** GitHub の画面で sketch.js を直接直したのと同じ。Gist の先端が p5stage の外で進む。 */
async function editOnGitHub(
  context: APIRequestContext,
  gistId: string,
  content: string
): Promise<void> {
  const edited = await context.patch(`${FAKE_GITHUB_ORIGIN}/gists/${gistId}`, {
    headers: { Authorization: "Basic e2e" },
    data: { files: { "sketch.js": { content } } },
  });
  expect(edited.status()).toBe(200);
}

/** 開いている画面から届いていない版の ZIP を落とし、版ごとの sketch.js を並びの順に返す (#1226)。 */
async function downloadUnsent(page: Page): Promise<string[]> {
  const event = page.waitForEvent("download");
  await page
    .locator("#sync-unsent")
    .getByRole("link", { name: "ZIP でダウンロード" })
    .click();
  const download = await event;
  expect(download.suggestedFilename()).toMatch(/-未同期の版\.zip$/);
  const entries = readZip(
    new Uint8Array(await readFile(await download.path()))
  );
  return entries
    .filter((item) => item.name.endsWith("/sketch.js"))
    .map((item) => new TextDecoder().decode(item.data));
}

/** 主催が取る、Gist をまとめて取得するスクリプト。 */
async function cloneScript(host: Page, studioId: string): Promise<string> {
  const response = await host.request.get(
    `/api/studios/${studioId}/gist-clone`
  );
  expect(response.status()).toBe(200);
  return response.text();
}

test.describe("保存のボタンの説明は、作者の操作が要るときだけ同期のことを言う (#1041 / #1188)", () => {
  test("Gist が外で編集されて送り手が止まったら、理由といまできることを言う", async ({
    page,
  }) => {
    test.slow();
    await openEditor(page);
    await loginAsPusher(page);
    const id = await saveNewSketch(page, "E2E 同期を止める", "unlisted");
    const { gist } = await openedContent(page, id);
    await saveSketchJs(page, "// SYNCED_FIRST\n");
    await expect
      .poll(async () => (await gitHistory(page.request, gist.id)).length, {
        timeout: 15_000,
      })
      .toBe(2);

    await editOnGitHub(page.request, gist.id, "// EDITED_ON_GITHUB\n");

    await saveSketchJs(page, "// AFTER_GITHUB_EDIT\n");
    await expect(saveState(page)).toHaveAttribute(
      "title",
      /Gist が p5stage の外で変更されたため、Gist への同期を止めています。保存した版は p5stage に残っています。「確かめて再開する」を押すと続けられます/,
      SETTLE
    );
    // Gist は上書きしていない。
    const history = await gitHistory(page.request, gist.id);
    expect(history[0]?.files["sketch.js"]).toBe("// EDITED_ON_GITHUB\n");
  });
});

test.describe("止まった同期を、残すほうを選んで再開する (#1219)", () => {
  /** Gist の版ごとの sketch.js (新しい順)。 */
  const codeHistory = async (page: Page, gistId: string) =>
    (await gitHistory(page.request, gistId)).map(
      (revision) => revision.files["sketch.js"]
    );

  /** p5stage と GitHub で同じファイルを変えて同期を止め、帯から再開の画面を開く。 */
  async function stopAndOpen(page: Page, title: string) {
    await openEditor(page);
    await loginAsPusher(page);
    const id = await saveNewSketch(page, title, "unlisted");
    const { gist } = await openedContent(page, id);
    // 同期は 2 回目の保存で始まる。届いてから、外で編集する。
    await saveSketchJs(page, "// SYNCED_FIRST\n");
    await expect
      .poll(async () => (await codeHistory(page, gist.id))[0], {
        timeout: 15_000,
      })
      .toBe("// SYNCED_FIRST\n");
    await editOnGitHub(page.request, gist.id, "// ON_GITHUB\n");
    await saveSketchJs(page, "// ON_P5STAGE\n");

    const banner = page.locator("#sync-stopped-banner");
    await expect(banner).toBeVisible(SETTLE);
    await expect(banner).toContainText("Gist への同期が止まっています");
    await page.locator("#sync-resolve").click();
    await expect(page).toHaveURL(`${WEB_ORIGIN}/edit/sync?sketch=${id}`);
    const file = page.locator('[data-sync-file="sketch.js"]');
    await expect(file).toContainText("// ON_P5STAGE");
    return { id, gistId: gist.id, file };
  }

  test("GitHub のほうを選ぶとその内容で続けられ、p5stage のほうも履歴に残る。作者以外は開けない", async ({
    page,
    browser,
  }) => {
    test.slow();
    const { id, gistId, file } = await stopAndOpen(page, "E2E 選んで再開する");
    await expect(file).toContainText("// ON_GITHUB");

    // 届いていない版を手元に取り出せる。取り出しても、選ぶ画面はそのまま続けられる (#1226)。
    expect(await downloadUnsent(page)).toEqual(["// ON_P5STAGE\n"]);

    // 作者以外には、画面も操作も無い。
    const other = await browser.newContext();
    try {
      const url = `${WEB_ORIGIN}/edit/sync?sketch=${id}`;
      expect((await other.request.get(url)).status()).toBe(404);
      const visitor = await other.newPage();
      await openEditor(visitor);
      await login(visitor);
      expect((await other.request.get(url)).status()).toBe(404);
      const refused = await other.request.post(
        `${WEB_ORIGIN}/api/sketches/${id}/sync`,
        {
          headers: { Origin: WEB_ORIGIN },
          data: { tip: null, revision: null, choices: {} },
        }
      );
      expect(refused.status()).toBe(404);
    } finally {
      await other.close();
    }

    // 英語の画面にも、日本語は残らない (#1312)。
    const english = await page.request.get(
      `${WEB_ORIGIN}/edit/sync?sketch=${id}`,
      {
        headers: {
          "X-Test-Environment": "production",
          "X-Test-English": "production",
        },
      }
    );
    const main = /<main[\s\S]*<\/main>/.exec(await english.text())?.[0] ?? "";
    expect(main).toContain("Use GitHub&#39;s version");
    expect(main.replaceAll("E2E 選んで再開する", "")).not.toMatch(
      /[\u3040-\u30ff\u4e00-\u9fff]/
    );

    // 両側で変わったファイルは、選ぶまで送れない。
    await expect(file.locator("input:checked")).toHaveCount(0);
    await page.locator("#sync-submit").click();
    await expect(page.locator("#sync-status")).toBeEmpty();
    await file.getByLabel("GitHub の内容を使う").check();
    await page.locator("#sync-submit").click();

    await page.waitForURL(`${WEB_ORIGIN}/edit?sketch=${id}`);
    await expect(page.locator("#sync-stopped-banner")).toBeHidden();
    const opened = await openedContent(page, id);
    expect(opened.files["sketch.js"]).toBe("// ON_GITHUB\n");

    // 選ばなかった p5stage の版と、選んだ結果の版が、GitHub の編集の後に並ぶ。
    await expect
      .poll(() => codeHistory(page, gistId), { timeout: 15_000 })
      .toEqual([
        "// ON_GITHUB\n",
        "// ON_P5STAGE\n",
        "// ON_GITHUB\n",
        "// SYNCED_FIRST\n",
        expect.any(String),
      ]);
    expect((await gitHistory(page.request, gistId))[0]?.sha).toBe(
      opened.gist.revision
    );

    // 続けて保存しても止まらない。
    await saveSketchJs(page, "// AFTER_RESUME\n");
    await expect
      .poll(async () => (await codeHistory(page, gistId))[0], {
        timeout: 15_000,
      })
      .toBe("// AFTER_RESUME\n");
    await expectQuiet(page);
  });

  test("GitHub のほうを別の作品として保存し、元の作品は p5stage のほうで続けられる (#1230)", async ({
    page,
  }) => {
    test.slow();
    const { id, gistId } = await stopAndOpen(page, "E2E 両方を残す");
    const edited = (await gitHistory(page.request, gistId))[0]?.sha;
    await page.locator("#sync-copy-save").click();
    const open = page.locator("#sync-copy-open");
    await expect(open).toBeVisible(SETTLE);
    await expect(page.locator("#sync-copy-save")).toBeHidden();
    const copyId = new URL(
      (await open.getAttribute("href")) ?? "",
      WEB_ORIGIN
    ).searchParams.get("sketch")!;
    expect(copyId).not.toBe(id);

    // 開き直しても、もう 1 つは作らせず、p5stage のほうを選んである。
    await page.reload();
    await expect(open).toHaveAttribute("href", `/edit?sketch=${copyId}`);
    await expect(page.locator("#sync-copy-save")).toBeHidden();
    await page.locator("#sync-submit").click();
    await page.waitForURL(`${WEB_ORIGIN}/edit?sketch=${id}`);
    await expect
      .poll(async () => (await codeHistory(page, gistId))[0], {
        timeout: 15_000,
      })
      .toBe("// ON_P5STAGE\n");
    expect(
      (await gitHistory(page.request, gistId)).map(({ sha }) => sha)
    ).toContain(edited);

    // 新しい作品は GitHub の内容で開け、続けて保存できる。
    await page.goto(`/edit?sketch=${copyId}`);
    expect((await openedContent(page, copyId)).files["sketch.js"]).toBe(
      "// ON_GITHUB\n"
    );
    await saveSketchJs(page, "// COPY_CONTINUES\n");
    await expectQuiet(page);
  });

  test("選んでいる間に Gist が変わったら何も書かず、最新の状態で選び直せる", async ({
    page,
  }) => {
    test.slow();
    const { id, gistId, file } = await stopAndOpen(page, "E2E 選び直す");
    await editOnGitHub(page.request, gistId, "// ON_GITHUB_AGAIN\n");
    const before = await codeHistory(page, gistId);

    await file.getByLabel("p5stage の内容を使う").check();
    await page.locator("#sync-submit").click();
    await expect(page.locator("#sync-status")).toContainText(
      "最新の状態で選び直してください"
    );
    await expect(page.locator("#sync-submit")).toBeHidden();
    expect(await codeHistory(page, gistId)).toEqual(before);

    await page.locator("#sync-reload").click();
    await expect(file).toContainText("// ON_GITHUB_AGAIN");
    await file.getByLabel("p5stage の内容を使う").check();
    await page.locator("#sync-submit").click();
    await page.waitForURL(`${WEB_ORIGIN}/edit?sketch=${id}`);
    await expect
      .poll(() => codeHistory(page, gistId), { timeout: 15_000 })
      .toEqual(["// ON_P5STAGE\n", ...before]);
    // 開き直したエディタも、止まっていたことをもう言わない。
    await expect(saveStatus(page)).toHaveText("保存済み");
    await expect(page.locator("#sync-stopped-banner")).toBeHidden();
    // 止まっていなければ、届いていない版のことも言わない (#1188)。
    await page.goto(`/edit/sync?sketch=${id}`);
    await expect(page.locator("#sync-unsent")).toHaveCount(0);
  });
});

test("Gist が消えて凍結した作品でも、届いていない版を帯から取り出せる (#1226)", async ({
  page,
}) => {
  test.slow();
  await openEditor(page);
  await loginAsPusher(page);
  const id = await saveNewSketch(page, "E2E 消えた Gist", "unlisted");
  const { gist } = await openedContent(page, id);
  await saveSketchJs(page, "// SYNCED\n");
  await expect
    .poll(async () => (await gitHistory(page.request, gist.id)).length, {
      timeout: 15_000,
    })
    .toBe(2);

  const deleted = await page.request.delete(
    `${FAKE_GITHUB_ORIGIN}/gists/${gist.id}`,
    { headers: { Authorization: "Basic e2e" } }
  );
  expect(deleted.status()).toBe(204);
  await saveSketchJs(page, "// NEVER_SENT\n");
  await expect
    .poll(
      async () => {
        const response = await page.request.get(`/api/sketches/${id}/files`);
        const { sketch } = (await response.json()) as {
          sketch: { gistDeletedAt: number | null };
        };
        return sketch.gistDeletedAt;
      },
      { timeout: 15_000 }
    )
    .not.toBeNull();

  // 開いたままのエディタは、次の保存を断られて凍結を知る。その場の帯からも取り出せる。
  await replaceEditorContent(page, "// REFUSED\n");
  await openInspector(page);
  await saveNow(page);
  await expect(page.locator("#frozen-banner")).toBeVisible();
  await expect(page.locator("#frozen-export")).toBeVisible();

  await page.goto(`/edit?sketch=${id}`);
  await expect(page.locator("#frozen-banner")).toBeVisible();
  await page.locator("#frozen-export").click();
  await expect(page).toHaveURL(`${WEB_ORIGIN}/edit/sync?sketch=${id}`);
  await expect(page.locator("#sync-form")).toHaveCount(0);
  expect(await downloadUnsent(page)).toEqual(["// NEVER_SENT\n"]);
});

test.describe("送り手が待っている間も止められた後も、作者と主催に見えるもの (#1041 / #1188)", () => {
  test("届くのを待つ間も届いた後も、手動保存でも自動保存でも、保存できたことだけを言う", async ({
    page,
  }) => {
    test.slow();
    await openEditor(page);
    await loginAsPusher(page);
    const id = await saveNewSketch(page, "E2E 同期の様子", "unlisted");
    const { gist } = await openedContent(page, id);
    await expectQuiet(page);

    await controlPush(page.request, gist.id, "pause");
    try {
      await saveSketchJs(page, "// QUIET_MANUAL\n");
      await expectQuiet(page);

      // 開き直した後の最初の実行は、溜めずに届く (#913)。
      await page.reload();
      await openFile(page, "sketch.js");
      const autosaved = page.waitForResponse(
        (response) =>
          response.request().method() === "PUT" &&
          response.url().endsWith(`/api/sketches/${id}/files`)
      );
      await replaceEditorContent(page, "// QUIET_AUTOSAVED\n");
      await page.keyboard.press("ControlOrMeta+Enter");
      expect((await autosaved).status()).toBe(200);
      await expectQuiet(page);

      // 裏の確かめ直しでまだ届いていないと分かっても、言わない。
      const checked = await page.waitForResponse(
        (response) => response.url().endsWith(`/api/sketches/${id}/sync`),
        SETTLE
      );
      const { sync } = (await checked.json()) as {
        sync: { pending: number };
      };
      expect(sync.pending).toBeGreaterThan(0);
      await expectQuiet(page);
      expect(await gitHistory(page.request, gist.id)).toHaveLength(1);
    } finally {
      await controlPush(page.request, gist.id, "resume");
    }

    // 何もしなくても届く。届いたことも言わない。
    await expect
      .poll(
        async () =>
          (await gitHistory(page.request, gist.id))[0]?.files["sketch.js"],
        { timeout: 15_000 }
      )
      .toBe("// QUIET_AUTOSAVED\n");
    await expectQuiet(page);
  });

  test("Gist に届く前でも提出済みになり、後の編集でも版は変わらず、一括取得だけが未到達と言う", async ({
    page: host,
    browser,
  }) => {
    test.slow();
    const studioId = await createStudioAsHost(host, {
      title: `E2E 届く前の提出 ${Date.now()}`,
    });
    // 締切のある課題。受付の時刻で判定するので、締切後の印は付かない。
    await addCollection(host, { title: "課題", deadline: "2099-01-01T00:00" });
    expect(
      await callApi(host, "PATCH", `/api/studios/${studioId}`, {
        gistClone: true,
      })
    ).toBe(200);
    const invite = await inviteUrl(host);

    const context = await memberContext(browser, pusher().login);
    try {
      const page = await context.newPage();
      await joinAsMember(page, studioId, invite);
      await openEditor(page);
      const id = await saveNewSketch(page, "E2E 届く前に出す", "unlisted");
      const { gist } = await openedContent(page, id);

      await controlPush(page.request, gist.id, "pause");
      let submitted: string;
      try {
        await saveSketchJs(page, "// SUBMITTED\n");
        submitted = (await openedContent(page, id)).gist.revision;
        await openShareMenu(page);
        await page.locator("#studio-submit").click();
        const dialog = page.locator("#studio-submit-dialog");
        // この人はほかのテストのスタジオにも入っていることがあるので、スタジオで絞る。
        await dialog
          .locator(`fieldset[data-studio-id="${studioId}"] input`)
          .check();
        await dialog.locator("#studio-submit-confirm").click();
        await expect(
          toasts(page, "success").filter({ hasText: "提出済み — " })
        ).toContainText("「課題」に出しました");

        // 出した直後に編集しても、出した版は変わらない。Gist にはどちらもまだ届いていない。
        await saveSketchJs(page, "// AFTER_SUBMIT\n");
        expect(await gitHistory(page.request, gist.id)).toHaveLength(1);

        // 主催には通常の提出として見え、同期のことは出ない。
        await host.goto(`/studios/${studioId}`);
        await gotoCollection(host, "課題", studioId);
        const card = entry(host, "課題", "E2E 届く前に出す");
        await expect(card.locator("[data-entry-when]")).toContainText(
          "出した日時"
        );
        await expect(card.locator("[data-after-deadline]")).toHaveCount(0);
        await expect(card).not.toContainText(/未同期|届いていません/);
        await host.goto(`${new URL(host.url()).pathname}/progress`);
        const row = host.locator(`[data-progress-sketch="${id}"]`);
        await expect(
          row.locator(`[data-revision="${submitted}"]`)
        ).toContainText("出した版");
        await expect(row).not.toContainText(/未同期|届いていません/);

        // 一括取得だけが、まだ届いていないことを言う。
        const script = await cloneScript(host, studioId);
        expect(script).toContain(`https://gist.github.com/${gist.id}.git`);
        expect(script).toContain(
          "# 出された版はまだ作者の Gist に届いていません。"
        );
      } finally {
        await controlPush(page.request, gist.id, "resume");
      }

      await expect
        .poll(() => cloneScript(host, studioId), { timeout: 20_000 })
        .not.toContain("届いていません");
      const pushed = (await gitHistory(page.request, gist.id)).find(
        (revision) => revision.sha === submitted
      );
      expect(pushed?.files["sketch.js"]).toBe("// SUBMITTED\n");
      // 届いた後も、出した版は受け付けたときのまま。
      await host.reload();
      await expect(
        host.locator(
          `[data-progress-sketch="${id}"] [data-revision="${submitted}"]`
        )
      ).toContainText("出した版");
    } finally {
      await context.close();
    }
  });

  test("GitHub がトークンを断ったらログインし直す案内を出し、ログインし直すと続きから送る", async ({
    page,
  }) => {
    test.slow();
    await openEditor(page);
    await loginAsPusher(page);
    const id = await saveNewSketch(page, "E2E 連携が切れる", "unlisted");
    const { gist } = await openedContent(page, id);

    await controlPush(page.request, gist.id, "deny");
    try {
      await saveSketchJs(page, "// SAVED_WHILE_DENIED\n");
      await expect(saveStatus(page)).toHaveText("Gist に未送信", SETTLE);
      await expect(
        saveState(page).getByRole("button", { name: "ログインし直す" })
      ).toBeVisible();
      // 待っても送り手は勝手に送り直さない (ログインし直す合図を待つ)。
      expect(await gitHistory(page.request, gist.id)).toHaveLength(1);
    } finally {
      await controlPush(page.request, gist.id, "allow");
    }

    // ログインし直すと案内は消え、送り手が続きから送る。
    await logout(page);
    await login(page);
    await expect(saveState(page)).not.toContainText("ログインし直す");
    const latest = await openedContent(page, id);
    await expect
      .poll(async () => (await gitHistory(page.request, gist.id))[0]?.sha, {
        timeout: 15_000,
      })
      .toBe(latest.gist.revision);
    // ログインで開き直したので、保存の時刻は言わない。
    await expect(saveStatus(page)).toHaveText("保存済み");
  });
});
