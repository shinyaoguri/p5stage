/**
 * 作品のライセンス (#289 / ADR 0044 の決定 2〜5)。画面はまだ無く、ここで見るのは
 * データとサーバの側 — **正本 (Gist) に何が書かれたか**。
 *
 * `LICENSE` は Gist にしか現れない (エディタのファイル一覧にも、作品ページの写しにも
 * 出ない) ので、偽 GitHub を直接読んで確かめる。単体テストでは「送る形」までしか
 * 見られず、PATCH が送らなかったファイルを残すこと・fork が親のファイルを写すことは
 * 偽 GitHub の意味論と合わせて初めて確かめられる。
 *
 * 他人の作品は種 (`e2e/seed.sql`) の公開の親で、CC BY-SA 4.0 を持つ。偽 GitHub 側の
 * 親の Gist には p5stage が書いた体の `LICENSE` (`PARENT_LICENSE_MARKER`) が置いてある。
 */

import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import {
  FAKE_AUTHOR,
  FAKE_VIEWER,
  FOREIGN_GIST_ID,
  PARENT_LICENSE_MARKER,
} from "./fake-github/viewer";
import {
  fileTab,
  fileTabNames,
  login,
  openEditor,
  saveNewSketch,
} from "./helpers";
import { FAKE_GITHUB_ORIGIN, WEB_ORIGIN } from "./origins";

/** 種の公開の親 (CC BY-SA 4.0)。 */
const FOREIGN_ID = "E2EForeignSkt001";

/** 作品が持っている値 (D1)。 */
async function readSketch(
  page: Page,
  sketchId: string
): Promise<{
  gistId: string | null;
  license: string | null;
  forkedFromLicense: string | null;
}> {
  const response = await page.request.get(`/api/sketches/${sketchId}`);
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as {
    sketch: {
      gistId: string | null;
      license: string | null;
      forkedFromLicense: string | null;
    };
  };
  return body.sketch;
}

/** 正本 (Gist) のファイル一式。`LICENSE` も含む (p5stage の読み出しを通さない)。 */
async function readGistFiles(
  request: APIRequestContext,
  gistId: string
): Promise<Record<string, string>> {
  // 偽 GitHub は資格の無い要求を 401 で返す。中身は問わないので app 側の形で足りる。
  const response = await request.get(`${FAKE_GITHUB_ORIGIN}/gists/${gistId}`, {
    headers: { Authorization: "Basic e2e" },
  });
  expect(response.status()).toBe(200);
  const body = (await response.json()) as {
    files: Record<string, { content: string }>;
  };
  return Object.fromEntries(
    Object.entries(body.files).map(([name, file]) => [name, file.content])
  );
}

/** 作品の Gist の `LICENSE`。 */
async function readGistLicense(
  page: Page,
  sketchId: string
): Promise<string | undefined> {
  const { gistId } = await readSketch(page, sketchId);
  expect(gistId).not.toBeNull();
  return (await readGistFiles(page.request, gistId ?? "")).LICENSE;
}

/** 作品ページの「派生させる」から派生を作り、できた作品の ID を返す。 */
async function forkFromPage(page: Page, sketchId: string): Promise<string> {
  await page.goto(`/@${FAKE_AUTHOR.login}/${sketchId}`);
  await expect(
    page.locator(".sketch-actions[data-ready='true']")
  ).toBeAttached();
  await page.locator("#sketch-fork-button").click();
  await expect(page.locator("#fork-dialog")).toBeVisible();
  // 今の画面は本文なしで POST する。それでも派生が作れること自体がここの確認の 1 つ。
  await page.locator("#fork-confirm").click();

  await page.waitForURL(/\/edit\?sketch=/);
  const id = new URL(page.url()).searchParams.get("sketch") ?? "";
  expect(id).not.toBe("");
  return id;
}

test.describe("作品のライセンス", () => {
  test("保存すると Gist に LICENSE が書かれ、エディタのファイルには出ない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    // 公開の作品にする。作品自身の URL を書くのは公開の作品だけ。
    const id = await saveNewSketch(page, "E2E ライセンスの保存", "public");

    // 新しい作品は既定の CC BY-SA 4.0 (決定 2)。
    expect((await readSketch(page, id)).license).toBe("CC-BY-SA-4.0");

    const license = await readGistLicense(page, id);
    expect(license).toContain("SPDX-License-Identifier: CC-BY-SA-4.0");
    expect(license).toContain(FAKE_VIEWER.login);
    // 改名で変わらない恒久リンク。
    expect(license).toContain(`Sketch: ${WEB_ORIGIN}/s/${id}`);

    // 開き直しても、LICENSE はタブに並ばない (読み出しで外れる)。
    await page.goto(`/edit?sketch=${id}`);
    await expect(fileTab(page, "sketch.js")).toBeVisible();
    expect(await fileTabNames(page).allTextContents()).not.toContain("LICENSE");
    await expect(fileTab(page, "LICENSE")).toHaveCount(0);
  });

  test("ライセンスを変えると Gist の LICENSE だけが書き換わる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E ライセンスの変更", "unlisted");
    const { gistId } = await readSketch(page, id);
    const before = await readGistFiles(page.request, gistId ?? "");

    const changed = await page.request.put(`/api/sketches/${id}/license`, {
      headers: { Origin: WEB_ORIGIN },
      data: { license: "MIT" },
    });
    expect(changed.status()).toBe(200);
    expect(await changed.json()).toMatchObject({ license: "MIT" });

    const after = await readGistFiles(page.request, gistId ?? "");
    expect(after.LICENSE).toContain("SPDX-License-Identifier: MIT");
    // 限定公開の作品の URL は書かない (Gist が公開のこともあり、GitHub 上で辿れてしまう)。
    expect(after.LICENSE).not.toContain(id);
    // 作者のファイルには触れない (PATCH は送らなかったファイルを残す)。
    expect(after["sketch.js"]).toBe(before["sketch.js"]);
    expect((await readSketch(page, id)).license).toBe("MIT");

    // 未指定へは戻せず、知らない値も断る。
    for (const license of [null, "GPL-3.0"]) {
      const rejected = await page.request.put(`/api/sketches/${id}/license`, {
        headers: { Origin: WEB_ORIGIN },
        data: { license },
      });
      expect(rejected.status()).toBe(400);
    }
  });

  test("他人の CC BY-SA の作品からの派生は CC BY-SA になり、LICENSE に元作品が書かれる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const forkedId = await forkFromPage(page, FOREIGN_ID);

    expect(await readSketch(page, forkedId)).toMatchObject({
      license: "CC-BY-SA-4.0",
      forkedFromLicense: "CC-BY-SA-4.0",
    });

    const license = await readGistLicense(page, forkedId);
    expect(license).toContain("SPDX-License-Identifier: CC-BY-SA-4.0");
    expect(license).toContain(`${WEB_ORIGIN}/s/${forkedId}`);
    expect(license).toContain(`Derived from: ${WEB_ORIGIN}/s/${FOREIGN_ID}`);
    expect(license).toContain(`Original author: ${FAKE_AUTHOR.login}`);
    expect(license).toContain("Original license: CC-BY-SA-4.0");
    // fork は親のファイルを写すが、親の LICENSE は子のもので上書きされている。
    expect(license).not.toContain(PARENT_LICENSE_MARKER.trim());

    // 子は SA に固定される。後から別のライセンスへは変えられない (決定 4)。
    const locked = await page.request.put(`/api/sketches/${forkedId}/license`, {
      headers: { Origin: WEB_ORIGIN },
      data: { license: "MIT" },
    });
    expect(locked.status()).toBe(409);
    expect(await locked.json()).toMatchObject({ error: "license_locked" });
  });

  test("他人の CC BY-SA の作品から別のライセンスを選んで派生させようとすると断る", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);

    const response = await page.request.post(
      `/api/sketches/${FOREIGN_ID}/fork`,
      { headers: { Origin: WEB_ORIGIN }, data: { license: "MIT" } }
    );
    expect(response.status()).toBe(422);
    expect(await response.json()).toMatchObject({
      error: "license_not_allowed",
    });
  });

  test("他人の作品のライセンスは変えられない (存在も漏らさない 404)", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);

    const response = await page.request.put(
      `/api/sketches/${FOREIGN_ID}/license`,
      { headers: { Origin: WEB_ORIGIN }, data: { license: "MIT" } }
    );
    expect(response.status()).toBe(404);
    // Gist にも何も書いていない (所有の確認は GitHub へ行く前)。
    const parentFiles = await readGistFiles(page.request, FOREIGN_GIST_ID);
    expect(parentFiles.LICENSE).toBe(PARENT_LICENSE_MARKER);
  });

  test("作者自身の LICENSE を持つ Gist は未指定で取り込み、保存してもその LICENSE を消さない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);

    // p5stage の外で作った自分の Gist。作者が自分で LICENSE を置いている。
    const authorLicense = "E2E_AUTHOR_OWN_LICENSE\n";
    const created = await page.request.post(`${FAKE_GITHUB_ORIGIN}/gists`, {
      headers: { Authorization: "Basic e2e" },
      data: {
        description: "E2E 作者のライセンス付き",
        public: false,
        files: {
          "index.html": { content: "<!doctype html>\n" },
          "sketch.js": { content: "// before\n" },
          LICENSE: { content: authorLicense },
        },
      },
    });
    expect(created.status()).toBe(201);
    const gistId = ((await created.json()) as { id: string }).id;

    const adopted = await page.request.post("/api/sketches/adopt", {
      headers: { Origin: WEB_ORIGIN },
      data: { gist: gistId },
    });
    expect(adopted.status()).toBe(201);
    const body = (await adopted.json()) as {
      sketch: { id: string; license: string | null };
      files: Record<string, string>;
    };
    expect(body.sketch.license).toBeNull();
    // 取り込んだ中身にも LICENSE は出てこない (読み出しで外れる)。
    expect(body.files).not.toHaveProperty("LICENSE");

    // 保存を 2 回。どちらも今の Gist との差分を作る経路 (Gist はもう付いている)。
    for (const marker of ["// first\n", "// second\n"]) {
      const saved = await page.request.put(
        `/api/sketches/${body.sketch.id}/files`,
        {
          headers: { Origin: WEB_ORIGIN },
          data: {
            files: { "index.html": "<!doctype html>\n", "sketch.js": marker },
          },
        }
      );
      expect(saved.status()).toBe(200);
    }

    const files = await readGistFiles(page.request, gistId);
    expect(files["sketch.js"]).toBe("// second\n");
    // 未指定の作品の保存は LICENSE を書かず、消しもしない。
    expect(files.LICENSE).toBe(authorLicense);
  });
});
