/**
 * 作品のライセンス (#630 / ADR 0098)。すべての作品が CC BY 4.0 で、作者に選ばせない。
 *
 * 確かめるのは**正本 (Gist) に何が書かれたか**と、画面がそれを言うか。`LICENSE` は Gist に
 * しか現れない (エディタのファイル一覧にも、作品ページのコピーにも出ない) ので、偽 GitHub を
 * 直接読んで確かめる。単体テストでは「送る形」までしか見られず、PATCH が送らなかった
 * ファイルを残すこと・fork が親のファイルを写すことは、偽 GitHub の意味論と合わせて
 * 初めて確かめられる。
 *
 * 他人の作品は種 (`e2e/seed.sql`) の公開の親。偽 GitHub 側の親の Gist には p5stage が
 * 書いた体の `LICENSE` (`PARENT_LICENSE_MARKER`) が置いてある。
 */

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "@playwright/test";

import {
  FAKE_AUTHOR,
  FAKE_VIEWER,
  PARENT_LICENSE_MARKER,
} from "./fake-github/viewer";
import {
  assetRow,
  closeAssets,
  fileTab,
  fileTabNames,
  login,
  openAdopt,
  openAssets,
  openEditor,
  openSketchInfo,
  readGistFiles,
  saveAgain,
  saveNewSketch,
  toasts,
} from "./helpers";
import { FAKE_GITHUB_ORIGIN, WEB_ORIGIN } from "./origins";

/** アセットに使う PNG (`asset-panel.spec.ts` と同じ種)。 */
const DOT_PNG = readFileSync(
  fileURLToPath(new URL("fixtures/dot.png", import.meta.url))
);

/** 種の公開の親。 */
const FOREIGN_ID = "E2EForeignSkt001";

const CC_BY_URL = "https://creativecommons.org/licenses/by/4.0/";

/** 作品の Gist の `LICENSE`。 */
async function readGistLicense(
  page: Page,
  sketchId: string
): Promise<string | undefined> {
  const response = await page.request.get(`/api/sketches/${sketchId}`);
  expect(response.ok()).toBe(true);
  const { sketch } = (await response.json()) as {
    sketch: { gistId: string | null };
  };
  expect(sketch.gistId).not.toBeNull();
  return (await readGistFiles(page.request, sketch.gistId ?? "")).LICENSE;
}

/** 作品ページを開き、操作 (派生など) が押せるようになるまで待つ。 */
async function openSketchPage(
  page: Page,
  login: string,
  sketchId: string
): Promise<void> {
  await page.goto(`/@${login}/${sketchId}`);
  await expect(
    page.locator(".sketch-actions[data-ready='true']")
  ).toBeAttached();
}

/** 作者自身の `LICENSE` を持つ自分の Gist を偽 GitHub に作り、ID を返す。 */
async function createGistWithAuthorLicense(page: Page): Promise<string> {
  const created = await page.request.post(`${FAKE_GITHUB_ORIGIN}/gists`, {
    headers: { Authorization: "Basic e2e" },
    data: {
      description: "E2E 作者のライセンス付き",
      public: false,
      files: {
        "index.html": { content: "<!doctype html>\n" },
        "sketch.js": { content: "// before\n" },
        LICENSE: { content: "E2E_AUTHOR_OWN_LICENSE\n" },
      },
    },
  });
  expect(created.status()).toBe(201);
  return ((await created.json()) as { id: string }).id;
}

test.describe("作品のライセンス (CC BY 4.0 に一本化)", () => {
  test("保存すると Gist に CC BY 4.0 の LICENSE が書かれ、エディタのファイルには出ない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    // 公開の作品にする。作品自身の URL を書くのは公開の作品だけ。
    const id = await saveNewSketch(page, "E2E ライセンスの保存", "public");

    // 尋ねずに決まる以上、何で作ったかを言う (公開範囲と同じ)。
    await expect(toasts(page, "success")).toContainText(
      "ライセンスは CC BY 4.0"
    );

    const license = await readGistLicense(page, id);
    expect(license).toContain("SPDX-License-Identifier: CC-BY-4.0");
    expect(license).toContain(CC_BY_URL);
    expect(license).toContain(FAKE_VIEWER.login);
    // 改名で変わらない恒久リンク。
    expect(license).toContain(`Sketch: ${WEB_ORIGIN}/s/${id}`);

    // 開き直しても、LICENSE はタブに並ばない (読み出しで外れる)。
    await page.goto(`/edit?sketch=${id}`);
    await expect(fileTab(page, "sketch.js")).toBeVisible();
    expect(await fileTabNames(page).allTextContents()).not.toContain("LICENSE");
    await expect(fileTab(page, "LICENSE")).toHaveCount(0);
  });

  test("ライセンスを変えるエンドポイントは無い", async ({ page }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(
      page,
      "E2E ライセンスは変えられない",
      "unlisted"
    );

    const response = await page.request.put(`/api/sketches/${id}/license`, {
      headers: { Origin: WEB_ORIGIN },
      data: { license: "MIT" },
    });
    expect(response.status()).toBe(404);
    expect(await readGistLicense(page, id)).toContain(
      "SPDX-License-Identifier: CC-BY-4.0"
    );
  });

  test("他人の作品からの派生も CC BY 4.0 で、LICENSE に元の作者と元作品が書かれる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await openSketchPage(page, FAKE_AUTHOR.login, FOREIGN_ID);
    await page.locator("#sketch-fork-button").click();
    await expect(page.locator("#fork-dialog")).toBeVisible();

    // ダイアログは選ばせず、何になるかを言うだけ。
    await expect(page.locator("#fork-license-select")).toHaveCount(0);
    await expect(page.locator("#fork-license-note")).toContainText(
      "派生の作品も CC BY 4.0"
    );

    await page.locator("#fork-confirm").click();
    await page.waitForURL(/\/edit\?sketch=/);
    const forkedId = new URL(page.url()).searchParams.get("sketch") ?? "";
    expect(forkedId).not.toBe("");

    const license = await readGistLicense(page, forkedId);
    expect(license).toContain("SPDX-License-Identifier: CC-BY-4.0");
    expect(license).toContain(`${WEB_ORIGIN}/s/${forkedId}`);
    expect(license).toContain(`Derived from: ${WEB_ORIGIN}/s/${FOREIGN_ID}`);
    expect(license).toContain(`Original author: ${FAKE_AUTHOR.login}`);
    // fork は親のファイルを写すが、親の LICENSE は子のもので上書きされている。
    expect(license).not.toContain(PARENT_LICENSE_MARKER.trim());
  });

  test("派生の派生でも、保存の後も、LICENSE に最初の作者が残る", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);

    /** API で派生させ、できた作品の ID を返す (画面の流れは上のテストが見る)。 */
    const fork = async (id: string): Promise<string> => {
      const response = await page.request.post(`/api/sketches/${id}/fork`, {
        headers: { Origin: WEB_ORIGIN },
        data: {},
      });
      expect(response.status()).toBe(201);
      const body = (await response.json()) as { sketch: { id: string } };
      return body.sketch.id;
    };
    const child = await fork(FOREIGN_ID);
    const grandchild = await fork(child);

    const upstream = [
      `- Author: ${FAKE_AUTHOR.login} (https://github.com/${FAKE_AUTHOR.login})`,
      `  Sketch: ${WEB_ORIGIN}/s/${FOREIGN_ID}`,
    ].join("\n");
    const forked = await readGistLicense(page, grandchild);
    expect(forked).toContain(`Derived from: ${WEB_ORIGIN}/s/${child}`);
    expect(forked).toContain(upstream);
    expect(forked).not.toContain("Changes:");

    const opened = (await (
      await page.request.get(`/api/sketches/${grandchild}/files`)
    ).json()) as { gist: { revision: string } };
    const saved = await page.request.put(`/api/sketches/${grandchild}/files`, {
      headers: { Origin: WEB_ORIGIN },
      data: {
        files: {
          "index.html": "<!doctype html>\n",
          "sketch.js": "circle(1, 2, 3);\n",
        },
        baseRevision: opened.gist.revision,
      },
    });
    expect(saved.status()).toBe(200);
    const after = await readGistLicense(page, grandchild);
    expect(after).toContain(upstream);
    expect(after).toContain(`Changes: modified by ${FAKE_VIEWER.login}`);
  });

  test("派生の本文にライセンスを送っても無視して CC BY 4.0 で作る", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);

    const response = await page.request.post(
      `/api/sketches/${FOREIGN_ID}/fork`,
      { headers: { Origin: WEB_ORIGIN }, data: { license: "MIT" } }
    );
    expect(response.status()).toBe(201);
    const { sketch } = (await response.json()) as { sketch: { id: string } };
    expect(await readGistLicense(page, sketch.id)).toContain(
      "SPDX-License-Identifier: CC-BY-4.0"
    );
  });

  test("作者自身の LICENSE を持つ Gist を取り込むと置き換わると知らせ、保存すると CC BY 4.0 になる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const gistId = await createGistWithAuthorLicense(page);

    await openAdopt(page);
    await page.locator("#adopt-ref").fill(gistId);
    await page.locator("#adopt-confirm").click();
    await expect(page.locator("#adopt-dialog")).toBeHidden();
    await page.waitForURL(/\/edit\?sketch=/);
    const id = new URL(page.url()).searchParams.get("sketch") ?? "";

    await expect(toasts(page, "info")).toContainText(
      "LICENSE は CC BY 4.0 の表記に置き換わります"
    );
    // 取り込んだ中身にも LICENSE は出てこない (読み出しで外れる)。
    await expect(fileTab(page, "LICENSE")).toHaveCount(0);

    // 保存には編集元の版が要る (#664)。取り込んだ今の版を読んでから送る。
    const opened = (await (
      await page.request.get(`/api/sketches/${id}/files`)
    ).json()) as { gist: { revision: string } };
    const saved = await page.request.put(`/api/sketches/${id}/files`, {
      headers: { Origin: WEB_ORIGIN },
      data: {
        files: { "index.html": "<!doctype html>\n", "sketch.js": "// after\n" },
        baseRevision: opened.gist.revision,
      },
    });
    expect(saved.status()).toBe(200);

    const files = await readGistFiles(page.request, gistId);
    expect(files["sketch.js"]).toBe("// after\n");
    expect(files.LICENSE).toContain("SPDX-License-Identifier: CC-BY-4.0");
    expect(files.LICENSE).not.toContain("E2E_AUTHOR_OWN_LICENSE");
  });

  test("アセットを使う作品は、ライセンス欄で数と出典の書き方を言い、LICENSE にファイル名を並べる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(
      page,
      "E2E アセットを使う作品のライセンス",
      "unlisted"
    );

    await openAssets(page);
    // 毎回違う中身にする (ローカルの R2 / D1 は実行をまたいで残る — asset-panel.spec.ts)。
    await page.locator("#assets-picker").setInputFiles({
      name: "cat.png",
      mimeType: "image/png",
      buffer: Buffer.concat([DOT_PNG, randomBytes(16)]),
    });
    await expect(assetRow(page, "cat.png")).toBeVisible();
    await closeAssets(page);
    await saveAgain(page);
    expect(await readGistLicense(page, id)).toContain("\n- cat.png\n");

    await openSketchInfo(page);
    await expect(page.locator("#license-assets-note")).toHaveText(
      "この作品は画像などのファイルを 1 個使っています。他の人の素材は、説明に出典とライセンスを書いてください"
    );
    // 選ぶ欄は無い。
    await expect(page.locator("#license-select")).toHaveCount(0);
  });

  test("作品ページのバッジは CC BY 4.0 で、ライセンスの本文へリンクする", async ({
    page,
  }) => {
    // 列が未指定のまま残っている種の作品でも、言うのは CC BY 4.0。
    for (const sketchId of [FOREIGN_ID, "E2EPublicSketch0"]) {
      await page.goto(`/@${FAKE_AUTHOR.login}/${sketchId}`);
      const badge = page.locator("#sketch-license");
      await expect(badge).toHaveText("CC BY 4.0");
      await expect(badge).toHaveAttribute("href", CC_BY_URL);
      await expect(badge).toHaveAttribute("rel", /\blicense\b/);
    }
  });
});
