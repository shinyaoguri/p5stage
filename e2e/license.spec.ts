/**
 * 作品のライセンス (#289 / ADR 0044 の決定 2〜5)。前半はデータとサーバの側 —
 * **正本 (Gist) に何が書かれたか**。後半 (「画面から」) は、設定・作品の情報・派生の
 * ダイアログ・作品ページから選んだ値が、同じ正本まで届くか。
 *
 * `LICENSE` は Gist にしか現れない (エディタのファイル一覧にも、作品ページのコピーにも
 * 出ない) ので、偽 GitHub を直接読んで確かめる。単体テストでは「送る形」までしか
 * 見られず、PATCH が送らなかったファイルを残すこと・fork が親のファイルを写すことは
 * 偽 GitHub の意味論と合わせて初めて確かめられる。
 *
 * 他人の作品は種 (`e2e/seed.sql`) の公開の親で、CC BY-SA 4.0 を持つ。偽 GitHub 側の
 * 親の Gist には p5stage が書いた体の `LICENSE` (`PARENT_LICENSE_MARKER`) が置いてある。
 */

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "@playwright/test";

import {
  FAKE_AUTHOR,
  FAKE_VIEWER,
  FOREIGN_GIST_ID,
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
  readStoredDraft,
  saveAgain,
  saveButton,
  saveNewSketch,
  setDefaultLicense,
  toasts,
  typeIntoEditor,
} from "./helpers";
import { FAKE_GITHUB_ORIGIN, WEB_ORIGIN } from "./origins";

/** アセットに使う PNG (`asset-panel.spec.ts` と同じ種)。 */
const DOT_PNG = readFileSync(
  fileURLToPath(new URL("fixtures/dot.png", import.meta.url))
);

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

/** 作品の Gist の `LICENSE`。 */
async function readGistLicense(
  page: Page,
  sketchId: string
): Promise<string | undefined> {
  const { gistId } = await readSketch(page, sketchId);
  expect(gistId).not.toBeNull();
  return (await readGistFiles(page.request, gistId ?? "")).LICENSE;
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

/** 派生のダイアログの「派生させる」を押し、できた作品の ID を返す。 */
async function confirmFork(page: Page): Promise<string> {
  await page.locator("#fork-confirm").click();
  await page.waitForURL(/\/edit\?sketch=/);
  const id = new URL(page.url()).searchParams.get("sketch") ?? "";
  expect(id).not.toBe("");
  return id;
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
    // 今選べる範囲も添える (画面が古い値で選ばせていても、ここから組み直せる)。
    expect(await response.json()).toMatchObject({
      error: "license_not_allowed",
      parentLicense: "CC-BY-SA-4.0",
      choices: ["CC-BY-SA-4.0"],
      initial: "CC-BY-SA-4.0",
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

/** 作者自身の `LICENSE` を持つ自分の Gist を偽 GitHub に作り、ID を返す。 */
async function createGistWithAuthorLicense(page: Page): Promise<string> {
  const created = await page.request.post(`${FAKE_GITHUB_ORIGIN}/gists`, {
    headers: { Authorization: "Basic e2e" },
    data: {
      description: "E2E 未指定のライセンス",
      public: false,
      files: {
        "index.html": { content: "<!doctype html>\n" },
        "sketch.js": { content: "// unspecified\n" },
        LICENSE: { content: "E2E_AUTHOR_OWN_LICENSE\n" },
      },
    },
  });
  expect(created.status()).toBe(201);
  return ((await created.json()) as { id: string }).id;
}

/**
 * **未指定の自分の作品**を作る。
 *
 * 未指定の作品を作る道は、今は作者自身の `LICENSE` を持つ Gist の取り込み (と未指定の
 * 親からの派生) しか無い — 新しく保存する作品には必ず既定のライセンスが入る (決定 5)。
 * `keepAuthorLicense: false` なら取り込んだ後に GitHub 側でその `LICENSE` を消し、
 * 「未指定で、作者自身のライセンスのファイルも無い」(促す対象) 作品にする。
 */
async function adoptUnspecifiedSketch(
  page: Page,
  { keepAuthorLicense }: { readonly keepAuthorLicense: boolean }
): Promise<string> {
  const gistId = await createGistWithAuthorLicense(page);

  const adopted = await page.request.post("/api/sketches/adopt", {
    headers: { Origin: WEB_ORIGIN },
    data: { gist: gistId },
  });
  expect(adopted.status()).toBe(201);
  const body = (await adopted.json()) as {
    sketch: { id: string; license: string | null };
  };
  expect(body.sketch.license).toBeNull();

  if (!keepAuthorLicense) {
    // 作者が GitHub 上で自分の LICENSE を消した体。PATCH の null はファイルを消す。
    const removed = await page.request.patch(
      `${FAKE_GITHUB_ORIGIN}/gists/${gistId}`,
      {
        headers: { Authorization: "Basic e2e" },
        data: { files: { LICENSE: null } },
      }
    );
    expect(removed.ok()).toBe(true);
  }
  return body.sketch.id;
}

/** 作品の情報のライセンス欄に、作者自身のライセンスのファイルについて添える文言。 */
const AUTHOR_LICENSE_FILE_NOTE =
  "Gist にある作者自身のライセンスのファイルは、ここで選ぶと p5stage の LICENSE に置き換わります";

test.describe("作品のライセンス (画面から)", () => {
  test("設定の既定を MIT にして保存すると、作品も Gist の LICENSE も MIT になる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await setDefaultLicense(page, "MIT");
    const id = await saveNewSketch(page, "E2E ライセンスの既定", "unlisted");

    // 尋ねずに作った以上、何で作ったかを言う (公開範囲と同じ)。
    await expect(toasts(page, "success")).toContainText("ライセンスは MIT");
    expect((await readSketch(page, id)).license).toBe("MIT");
    expect(await readGistLicense(page, id)).toContain(
      "SPDX-License-Identifier: MIT"
    );
  });

  test("作品の情報でライセンスを変えると、作品と Gist の LICENSE が変わる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(
      page,
      "E2E ライセンスを選び直す",
      "unlisted"
    );

    await openSketchInfo(page);
    const select = page.locator("#license-select");
    // 派生でない作品は 5 つのどれにでも変えられる。今の値 (既定) が選ばれている。
    await expect(select).toBeEnabled();
    await expect(select).toHaveValue("CC-BY-SA-4.0");
    await expect(select.locator("option")).toHaveCount(5);
    // 対象の断り (他人の素材は対象外) を必ず添える。
    await expect(page.locator("#license-scope-note")).toContainText(
      "あなたが権利を持つ部分に限ります"
    );

    await select.selectOption("CC0-1.0");
    await expect(page.locator("#license-hint")).toContainText(
      "素材・テンプレート"
    );
    await page.locator("#sketch-info-confirm").click();
    await expect(page.locator("#sketch-info")).toBeHidden();
    // 保存の知らせがまだ残っていることがあるので、文言で絞る。
    await expect(
      toasts(page, "success").filter({
        hasText: "ライセンスを CC0 1.0 にしました",
      })
    ).toHaveCount(1);

    expect((await readSketch(page, id)).license).toBe("CC0-1.0");
    expect(await readGistLicense(page, id)).toContain(
      "SPDX-License-Identifier: CC0-1.0"
    );

    // 開き直すと、開く応答から今の値が戻る。選んだ作品には促しを出さない。
    await page.goto(`/edit?sketch=${id}`);
    await openSketchInfo(page);
    await expect(page.locator("#license-select")).toHaveValue("CC0-1.0");
    await expect(page.locator("#license-prompt-action")).toHaveCount(0);
  });

  test("選択肢は平易な名前で、BY-SA・BY・CC0 を前に出し NC-SA と MIT を「その他」にまとめる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "E2E ライセンスの並び", "unlisted");

    await openSketchInfo(page);
    const select = page.locator("#license-select");
    await expect(select.locator(":scope > option")).toHaveText([
      "クレジットを残せば自由に使える。改変したら同じ条件で (CC BY-SA 4.0)",
      "クレジットを残せば自由に使える (CC BY 4.0)",
      "条件なしで誰でも自由に使える (CC0 1.0)",
    ]);
    const other = select.locator("optgroup");
    await expect(other).toHaveAttribute("label", "その他");
    await expect(other.locator("option")).toHaveCount(2);
    await expect(other.locator("option").first()).toHaveAttribute(
      "value",
      "CC-BY-NC-SA-4.0"
    );
    // アセットを使っていない作品には、アセットの断りを出さない。
    await expect(page.locator("#license-assets-note")).toBeHidden();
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

    // ライセンスだけを変えても (Gist の LICENSE だけを書き換える経路)、並びは残る。
    await page.locator("#license-select").selectOption("CC-BY-4.0");
    await page.locator("#sketch-info-confirm").click();
    await expect(page.locator("#sketch-info")).toBeHidden();
    await expect
      .poll(() => readGistLicense(page, id))
      .toContain("SPDX-License-Identifier: CC-BY-4.0");
    expect(await readGistLicense(page, id)).toContain("\n- cat.png\n");
  });

  test("他人の CC BY-SA の作品の派生ダイアログは CC BY-SA に固定され、派生も固定のまま", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await openSketchPage(page, FAKE_AUTHOR.login, FOREIGN_ID);
    await page.locator("#sketch-fork-button").click();

    const select = page.locator("#fork-license-select");
    await expect(select).toBeDisabled();
    await expect(select).toHaveValue("CC-BY-SA-4.0");
    await expect(page.locator("#fork-license-hint")).toHaveText(
      "元の作品が CC BY-SA 4.0 なので、派生も CC BY-SA 4.0 になります"
    );

    const forkedId = await confirmFork(page);
    expect((await readSketch(page, forkedId)).license).toBe("CC-BY-SA-4.0");

    // 派生した作品の情報でも、固定と理由が見える (範囲はサーバが系譜から求める)。
    await openSketchInfo(page);
    await expect(page.locator("#license-select")).toBeDisabled();
    await expect(page.locator("#license-hint")).toHaveText(
      "系譜の元にある他人の作品のライセンス (CC BY-SA 4.0) により、ライセンスは CC BY-SA 4.0 に固定です"
    );
  });

  test("他人の SA の作品の派生 (自分の作品) からの派生も、ダイアログで SA に固定される", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    // 他人の SA → 自分の派生 (公開を引き継ぐ) → その派生からさらに派生させる。
    const childId = await forkFromPage(page, FOREIGN_ID);

    await openSketchPage(page, FAKE_VIEWER.login, childId);
    await page.locator("#sketch-copy-button").click();

    // 自分の作品なので、直の親 (自分の派生) が今変えられる範囲を持ち主向けの API から引く。
    // 引けないと 5 つを並べてしまう (選んだ値はサーバが断る) — 固定で出ること自体が
    // 範囲を引けていることの確かめ。
    const select = page.locator("#fork-license-select");
    await expect(page.locator("#fork-license-hint")).toHaveText(
      "系譜の元にある他人の作品のライセンス (CC BY-SA 4.0) により、派生も CC BY-SA 4.0 に固定です"
    );
    await expect(select).toBeDisabled();
    await expect(select).toHaveValue("CC-BY-SA-4.0");

    const grandchildId = await confirmFork(page);
    expect((await readSketch(page, grandchildId)).license).toBe("CC-BY-SA-4.0");
  });

  test("作品ページの古いライセンスで選ばせても、断られた後に今の範囲で選び直せる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    // 作品ページは共有キャッシュに載る。キャッシュに残った HTML では元の作品が MIT
    // だった (その後で作者が CC BY-SA に変えた) 体を、HTML の書き換えで作る。
    await page.route(
      `**/@${FAKE_AUTHOR.login}/${FOREIGN_ID}`,
      async (route) => {
        const response = await route.fetch();
        const html = await response.text();
        expect(html).toContain('data-license="CC-BY-SA-4.0"');
        await route.fulfill({
          response,
          body: html.replace(
            'data-license="CC-BY-SA-4.0"',
            'data-license="MIT"'
          ),
        });
      }
    );
    await openSketchPage(page, FAKE_AUTHOR.login, FOREIGN_ID);
    await page.locator("#sketch-fork-button").click();

    // 古い値 (MIT) で組まれ、5 つから選べてしまう。MIT のまま送ると断られる。
    const select = page.locator("#fork-license-select");
    await expect(select).toBeEnabled();
    await expect(select).toHaveValue("MIT");
    await page.locator("#fork-confirm").click();

    // 行き止まりにしない: 選び直しを促し、サーバが添えた今の範囲で組み直す。
    await expect(page.locator("#fork-error")).toHaveText(
      "元の作品のライセンスが変わりました。選び直してください"
    );
    await expect(select).toBeDisabled();
    await expect(select).toHaveValue("CC-BY-SA-4.0");
    await expect(page.locator("#fork-license-hint")).toHaveText(
      "元の作品が CC BY-SA 4.0 なので、派生も CC BY-SA 4.0 になります"
    );

    // 組み直した後はそのまま派生させられる。
    const forkedId = await confirmFork(page);
    expect((await readSketch(page, forkedId)).license).toBe("CC-BY-SA-4.0");
  });

  test("自分の作品の派生ダイアログは、元の作品が今変えられる範囲から選べる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await setDefaultLicense(page, "MIT");
    const id = await saveNewSketch(page, "E2E 自分の作品からの派生", "public");

    await openSketchPage(page, FAKE_VIEWER.login, id);
    await page.locator("#sketch-copy-button").click();

    // 範囲は持ち主にだけ答える API から引く。引き終えると選べるようになる。
    const select = page.locator("#fork-license-select");
    await expect(select).toBeEnabled();
    await expect(select.locator("option")).toHaveCount(5);
    // 初期値は元の作品と同じ。
    await expect(select).toHaveValue("MIT");
  });

  test("作品ページにライセンスのバッジが出て、ライセンスの本文へリンクする", async ({
    page,
  }) => {
    await page.goto(`/@${FAKE_AUTHOR.login}/${FOREIGN_ID}`);
    await expect(page.locator("main.sketch-page")).toHaveAttribute(
      "data-license",
      "CC-BY-SA-4.0"
    );
    const badge = page.locator("#sketch-license");
    await expect(badge).toHaveText("CC BY-SA 4.0");
    await expect(badge).toHaveAttribute(
      "href",
      "https://creativecommons.org/licenses/by-sa/4.0/"
    );
    await expect(badge).toHaveAttribute("rel", /\blicense\b/);

    // 未指定の作品 (この仕組みより前の種) は控えめに言うだけで、リンクは出さない。
    await page.goto(`/@${FAKE_AUTHOR.login}/E2EPublicSketch0`);
    const none = page.locator("#sketch-license");
    // ドロワーの「ライセンス」の行に並ぶので、値は「未指定」だけ (#466)。
    await expect(none).toHaveText("未指定");
    await expect(none).not.toHaveAttribute("href", /.*/);
    await expect(page.locator("main.sketch-page")).not.toHaveAttribute(
      "data-license",
      /.*/
    );
  });

  test("未指定の自分の作品を開くと選ぶよう促され、そこから選べる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await adoptUnspecifiedSketch(page, { keepAuthorLicense: false });

    await page.goto(`/edit?sketch=${id}`);
    await expect(toasts(page, "info")).toContainText(
      "この作品のライセンスはまだ選ばれていません"
    );
    await page.locator("#license-prompt-action").click();

    // 押すと作品の情報が開く。未指定は今の姿として出るだけで、選び直せる値ではない。
    await expect(page.locator("#sketch-info")).toBeVisible();
    // 押したボタンは知らせごと消えている。
    await expect(page.locator("#license-prompt-action")).toHaveCount(0);
    const select = page.locator("#license-select");
    await expect(select).toBeEnabled();
    await expect(select).toHaveValue("");
    await select.selectOption("MIT");
    await page.locator("#sketch-info-confirm").click();
    await expect(page.locator("#sketch-info")).toBeHidden();

    // 閉じた後のフォーカスは、消えたボタンではなく作品メニューの開閉ボタンへ戻る。
    await expect(page.locator("#work-menu-toggle")).toBeFocused();

    expect((await readSketch(page, id)).license).toBe("MIT");
    expect(await readGistLicense(page, id)).toContain(
      "SPDX-License-Identifier: MIT"
    );
  });

  test("促しの知らせは、ボタンにポインタやフォーカスがある間は消えない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await adoptUnspecifiedSketch(page, { keepAuthorLicense: false });

    // 時計をテスト側で制御してから開く (消えるまでの 12 秒を待たずに進める)。
    await page.clock.install();
    await page.goto(`/edit?sketch=${id}`);
    const action = page.locator("#license-prompt-action");
    await expect(action).toBeVisible();

    // 知らせの領域は押せない (下の操作列やスケッチへのクリックを吸わない)。押せるのは
    // ボタンだけ。
    const toast = page.locator(".toast.has-action");
    await expect(toast).toHaveCSS("pointer-events", "none");
    await expect(action).toHaveCSS("pointer-events", "auto");

    await action.focus();
    await page.clock.runFor(30_000);
    await expect(action).toBeVisible();

    // 離れたら測り直し、時間が来れば消える。
    await action.blur();
    await page.clock.runFor(30_000);
    await expect(action).toHaveCount(0);
  });

  test("作者自身の LICENSE を持つ未指定の作品には促さず、置き換わることを作品の情報で言う", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const gistId = await createGistWithAuthorLicense(page);

    // 画面の「Gist から開く」で取り込む。取り込んだ直後の作品の情報でも選べること
    // (取り込みの応答が変えられる先を持ってくる) を確かめる。
    await openAdopt(page);
    await page.locator("#adopt-ref").fill(gistId);
    await page.locator("#adopt-confirm").click();
    await expect(page.locator("#adopt-dialog")).toBeHidden();
    await page.waitForURL(/\/edit\?sketch=/);
    const id = new URL(page.url()).searchParams.get("sketch") ?? "";

    await openSketchInfo(page);
    const select = page.locator("#license-select");
    await expect(select).toBeEnabled();
    await expect(select).toHaveValue("");
    // 5 つ + 今の姿としての「未指定」。
    await expect(select.locator("option:not([disabled])")).toHaveCount(5);
    await expect(page.locator("#license-hint")).toHaveText(
      AUTHOR_LICENSE_FILE_NOTE
    );
    await page.locator("#sketch-info .sketch-drawer-close").click();

    // 開き直しても促さない (作者自身の条件をもう持っている)。開く応答も同じことを言う。
    await page.goto(`/edit?sketch=${id}`);
    await expect(saveButton(page)).toHaveAttribute("data-save-status", "saved");
    await openSketchInfo(page);
    await expect(page.locator("#license-hint")).toHaveText(
      AUTHOR_LICENSE_FILE_NOTE
    );
    await expect(page.locator("#license-prompt-action")).toHaveCount(0);
    await expect(toasts(page, "info")).toHaveCount(0);
  });

  test("保存していない変更があるままライセンスを変えても、開き直して古い下書きとは言わない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E ライセンスと下書き", "unlisted");

    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(120,120); noLoop(); } // UNSENT_WITH_LICENSE"
    );
    await expect
      .poll(async () => JSON.stringify(await readStoredDraft(page, id)))
      .toContain("UNSENT_WITH_LICENSE");
    const before = (await readStoredDraft(page, id)) as {
      baseRevision: string | null;
    };

    // LICENSE を書くと Gist の版が進む。下書きの版もそこへ進まないと、開き直したときに
    // 「古い版から書いた下書き」と読まれる。
    await openSketchInfo(page);
    await page.locator("#license-select").selectOption("MIT");
    await page.locator("#sketch-info-confirm").click();
    await expect(page.locator("#sketch-info")).toBeHidden();
    await expect
      .poll(
        async () =>
          ((await readStoredDraft(page, id)) as { baseRevision: string | null })
            .baseRevision
      )
      .not.toBe(before.baseRevision);

    await page.goto(`/edit?sketch=${id}`);
    await expect(page.locator("#editor")).toContainText("UNSENT_WITH_LICENSE");
    await expect(toasts(page, "info")).toContainText("下書きを復元しました");
    await expect(page.locator("#stale-draft-banner")).toBeHidden();
  });
});
