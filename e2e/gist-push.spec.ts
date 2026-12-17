/**
 * Gist へ後から push する保存 (#1014 / ADR 0153)。
 *
 * push の対象の利用者 (`FAKE_PUSH_VIEWER`。Worker の `GIST_PUSH_USER_IDS` に載る) は、2 回目の
 * 保存から Gist を書かずに版を控えに積み、作者ごとの DO が後からまとめて push する。
 * 偽 GitHub はこの人の Gist だけを実際の Git のリポジトリで持ち、push を待たせる口がある
 * (`fake-github/git-repo.ts`)。ここで見るのは、Gist が遅れている間と追いついた後の振る舞い。
 *
 * - 届く前でも、エディタは最新の版で開き直せ、続けて保存できる (遅れた Gist を編集元にしない)
 * - 区切った版は、Gist に届いた時点で作品の顔になる (#1017)。顔がある作品で Gist がまた
 *   遅れても、作者以外が作品ページを開いて閲覧時の再検証が走っても、配信の版が巻き戻らない
 * - 待たせていた push を通すと、保存した版が順に Gist へ届く (`LICENSE`・タイトルファイル付き)
 * - 作品名の変更も版として届く
 * - 派生は、届く前でも親の最後の版を写す (遅れた Gist を写さない)
 */

import {
  expect,
  request,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import {
  FAKE_GIT_CONTROL_PATH,
  FAKE_LOGIN_COOKIE,
  FAKE_PUSH_VIEWER,
} from "./fake-github/viewer";
import {
  login,
  openEditor,
  openFile,
  replaceEditorContent,
  saveAgain,
  saveButton,
  saveNewSketch,
  setProjectName,
  waitForSeal,
} from "./helpers";
import { FAKE_GITHUB_ORIGIN, WEB_ORIGIN } from "./origins";

/** push の対象の利用者でログインする。 */
async function loginAsPusher(page: Page): Promise<void> {
  await page.context().addCookies([
    {
      name: FAKE_LOGIN_COOKIE,
      value: FAKE_PUSH_VIEWER.login,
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
  action: "pause" | "resume"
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
    await expect(saveButton(page)).toHaveAttribute("data-save-status", "saved");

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

  test("区切った版は Gist に届いてから顔になり、作者以外が開いても配信の版は巻き戻らない", async ({
    page,
  }) => {
    await openEditor(page);
    await loginAsPusher(page);
    const id = await saveNewSketch(page, "E2E 後から送る顔", "unlisted");
    const { gist } = await openedContent(page, id);
    const anonymous = await request.newContext();
    try {
      // 届く前に区切っても (エディタの出口)、作品の顔にはしない (#1017)。
      await controlPush(page.request, gist.id, "pause");
      let latest: string;
      try {
        await saveSketchJs(page, "// SEALED_LATEST\n");
        latest = (await openedContent(page, id)).gist.revision;
        const sealed = await page.request.post(`/api/sketches/${id}/seal`, {
          headers: { Origin: WEB_ORIGIN },
        });
        expect(sealed.status()).toBe(204);
        expect(await head(anonymous, id)).toBeNull();
        expect(await head(page.request, id)).toBe(latest);
        expect(await gitHistory(page.request, gist.id)).toHaveLength(1);
      } finally {
        await controlPush(page.request, gist.id, "resume");
      }
      // 通すと、届いた時点でその版が顔になる。
      await waitForSeal(page, id);
      expect((await gitHistory(page.request, gist.id))[0]?.sha).toBe(latest);

      // 顔がある作品で Gist がまた遅れても、作者以外の閲覧 (配信の再検証を起こす —
      // `delivery-plan.ts`) が、配信の版を遅れた Gist へ巻き戻さない。
      await controlPush(page.request, gist.id, "pause");
      try {
        await saveSketchJs(page, "// AFTER_SEAL\n");
        const editing = (await openedContent(page, id)).gist.revision;
        const view = await anonymous.get(
          `${WEB_ORIGIN}/@${FAKE_PUSH_VIEWER.login}/${id}`
        );
        expect(view.ok()).toBe(true);
        // 再検証は応答の後ろで走る。巻き戻すなら終わっている頃まで待ってから見る
        // (巻き戻らないことの確認なので、待つ間に見るものは無い)。
        await page.waitForTimeout(3_000);
        expect(await head(page.request, id)).toBe(editing);
        expect(await head(anonymous, id)).toBe(latest);
        expect((await gitHistory(page.request, gist.id))[0]?.sha).toBe(latest);
      } finally {
        await controlPush(page.request, gist.id, "resume");
      }
    } finally {
      await anonymous.dispose();
    }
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
