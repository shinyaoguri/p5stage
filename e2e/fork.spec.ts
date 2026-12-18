/**
 * 他人の作品から派生させる (Phase 4-3 / #44 / ADR 0018)。画面では「派生」と呼ぶ
 * (ADR 0041)。GitHub 側では相手を問わず新しい Gist を作り、fork API は使わない (#445)。
 * 偽 GitHub は `/forks` に答えないので、呼べばこのテストが落ちる。
 *
 * ここでしか確かめられないのは 4 つ。**GitHub 側で別の Gist が立つこと**、
 * **中身がそのまま複製されること**、**系譜が出ること**、そして**限定公開の親の URL を
 * 漏らさないこと**。
 *
 * 相手は種の作品 (`e2e/seed.sql`)。作者は 424242 / e2e-author で、ログインする
 * 偽利用者とは別人。偽 GitHub 側にも同じ `gist_id` で実物が置いてある (親を読むため)。
 */

import { expect, test, type Page } from "@playwright/test";

import { FOREIGN_GIST_ID } from "./fake-github/viewer";
import {
  expectGeneration,
  login,
  openEditor,
  openShareMenu,
  projectName,
  readGistFiles,
  saveAgain,
  saveButton,
  saveNewSketch,
  switchVisibility,
  typeIntoEditor,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";

const AUTHOR = "e2e-author";
/** 公開の親。 */
const FOREIGN_ID = "E2EForeignSkt001";
/** 限定公開の親。 */
const FOREIGN_UNLISTED_ID = "E2EForeignUnl001";
/** アセットを使う親。 */
const FOREIGN_ASSET_ID = "E2EForeignAst001";
/** 旧版を持つ作品 (過去の版ではフォークさせない)。 */
const PAST_REVISION = "e2e0000000000000000000000000000000000000";
const WITH_HISTORY_ID = "E2EPublicSketch0";

/**
 * 作品ページが指している Gist。別の Gist が立ったかを見るのに使う。
 *
 * リンクは**作者にだけ**、セッションを引いた後に JS が差し込む (#445)。ここで開く
 * 作品はどれもログインした本人のもの。
 */
async function gistHref(page: Page): Promise<string | null> {
  const link = page.locator("#sketch-gist");
  await expect(link).toHaveAttribute("href", /gist\.github\.com/);
  return link.getAttribute("href");
}

/** セッションを引き終えるまで待つ。「まだ」と「出ない」は見た目が同じ。 */
async function settled(page: Page): Promise<void> {
  await expect(
    page.locator(".sketch-actions[data-ready='true']")
  ).toBeAttached();
}

/**
 * フォークして、できた作品の ID を返す。
 *
 * 押すと確認が出る (押した瞬間には何も作らない — 取り消せない操作なので)。
 */
async function fork(page: Page, sketchId: string): Promise<string> {
  await page.goto(`/@${AUTHOR}/${sketchId}`);
  await settled(page);

  const button = page.locator("#sketch-fork-button");
  // 相手によらず同じ名前 (ADR 0041)。
  await expect(button).toHaveText("派生させる");
  await button.click();
  await expect(page.locator("#fork-dialog")).toBeVisible();
  await page.locator("#fork-confirm").click();

  // 行き先はエディタ。フォークの次にやることは編集なので。
  await page.waitForURL(/\/edit\?sketch=/);
  const id = new URL(page.url()).searchParams.get("sketch") ?? "";
  expect(id).not.toBe("");
  return id;
}

/** 作成の応答本文は遷移と競合するため、遷移先の ID で保存された値を読む。 */
async function createdSketch(page: Page) {
  await page.waitForURL(/\/edit\?sketch=/);
  const id = new URL(page.url()).searchParams.get("sketch");
  const response = await page.request.get(`/api/sketches/${id}`);
  expect(response.ok()).toBe(true);
  const { sketch } = (await response.json()) as {
    sketch: { id: string; gistId: string };
  };
  return sketch;
}

test.describe("派生", () => {
  test("派生の入力が不正なときと、公開のつもりだった元が限定公開のときは作らない (#975)", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const url = `/api/sketches/${FOREIGN_UNLISTED_ID}/fork`;
    const headers = { Origin: WEB_ORIGIN };
    for (const data of [
      { title: "a".repeat(101) },
      { title: "　 " },
      { visibility: "private" },
      { visibility: null },
      [],
    ]) {
      expect((await page.request.post(url, { headers, data })).status()).toBe(
        400
      );
    }
    expect(
      (await page.request.post(url, { headers, data: "{" })).status()
    ).toBe(400);
    expect(
      (
        await page.request.post(url, {
          headers,
          data: { title: "a".repeat(4096) },
        })
      ).status()
    ).toBe(413);
    const stale = await page.request.post(url, {
      headers,
      data: { visibility: "public", sourceVisibility: "public" },
    });
    expect(stale.status()).toBe(409);
    // 従来の本文なしの POST では両方とも親を引き継ぐ。
    const legacy = await page.request.post(url, { headers });
    expect(legacy.status()).toBe(201);
    expect(await legacy.json()).toMatchObject({
      sketch: { title: "E2E 他人の限定公開スケッチ", visibility: "unlisted" },
    });
  });

  test("作成画面を開いた後に元が限定公開になったら作品名を保って選び直せる (#975)", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "変更前", "public");
    await page.goto(`/s/${id}`);
    await openShareMenu(page);
    await page.locator("#sketch-copy-button").click();
    const dialog = page.locator("#fork-dialog");
    await dialog.getByRole("textbox").fill("変更後");
    const changed = await page.request.patch(`/api/sketches/${id}`, {
      headers: { Origin: WEB_ORIGIN },
      data: { visibility: "unlisted" },
    });
    expect(changed.ok()).toBe(true);
    await dialog.locator("#fork-confirm").click();
    await expect(dialog.getByRole("alert")).toContainText(
      "公開範囲を選び直してください"
    );
    await expect(dialog.getByRole("radio", { name: "限定公開" })).toBeChecked();
    await expect(dialog.getByRole("textbox")).toHaveValue("変更後");
    await dialog.getByRole("radio", { name: "公開", exact: true }).check();
    await expect(dialog.getByText(/元の作品は限定公開/)).toBeVisible();
    await dialog.locator("#fork-confirm").click();
    expect(await createdSketch(page)).toMatchObject({
      title: "変更後",
      visibility: "public",
    });
  });

  test("作成時から指定した作品名と限定公開が Gist と作品に反映される (#975)", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await page.goto(`/@${AUTHOR}/${FOREIGN_ID}`);
    await page.locator("#sketch-fork-button").click();
    const dialog = page.locator("#fork-dialog");
    const title = dialog.getByRole("textbox", { name: "作品名" });
    await expect(title).toHaveValue("E2E 他人のスケッチ");
    await expect(
      dialog.getByRole("link", { name: "@e2e-author / E2E 他人のスケッチ" })
    ).toHaveAttribute("href", `/@${AUTHOR}/${FOREIGN_ID}`);
    await expect(dialog).toContainText("GitHub に新しい Gist");
    await expect(
      dialog.getByRole("radio", { name: "公開", exact: true })
    ).toBeChecked();
    await title.fill("星の軌道");
    await dialog.getByRole("radio", { name: "限定公開" }).check();
    await expect(
      dialog.getByText("URL を知っている人は誰でも見られます")
    ).toBeVisible();
    await expect(dialog.getByText(/元の作品は限定公開/)).toBeHidden();
    const url = `/api/sketches/${FOREIGN_ID}/fork`;
    const submit = dialog.getByRole("button", { name: "派生を作る" });
    await page.route(
      url,
      (route) =>
        route.fulfill({ status: 409, json: { message: "再試行してください" } }),
      { times: 1 }
    );
    await submit.click();
    await expect(dialog.getByRole("alert")).toHaveText("再試行してください");
    await expect(title).toHaveValue("星の軌道");
    await expect(dialog.getByRole("radio", { name: "限定公開" })).toBeChecked();
    await submit.click();
    const sketch = await createdSketch(page);
    expect(sketch).toMatchObject({
      title: "星の軌道",
      visibility: "unlisted",
      gistPublic: false,
    });
    const files = await readGistFiles(page.request, sketch.gistId);
    expect(files["!星の軌道.md"]).toContain("星の軌道");
    expect(files.LICENSE).not.toContain(sketch.id);
    expect(files.LICENSE).toContain(FOREIGN_ID);
    await expect(projectName(page)).toHaveValue("星の軌道");
    const parent = await page.request.get(`/api/sketches/${FOREIGN_ID}`);
    expect(await parent.json()).toMatchObject({
      sketch: { title: "E2E 他人のスケッチ", visibility: "public" },
    });
  });

  test("限定公開から公開を選ぶときだけ警告し、派生元のリンクは公開しない (#975)", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(`/@${AUTHOR}/${FOREIGN_UNLISTED_ID}`);
    let posts = 0;
    page.on("request", (r) => {
      if (r.url().endsWith("/fork")) posts++;
    });
    const open = page.locator("#sketch-fork-button");
    await open.click();
    const dialog = page.locator("#fork-dialog");
    const unlisted = dialog.getByRole("radio", { name: "限定公開" });
    const listed = dialog.getByRole("radio", { name: "公開", exact: true });
    const warning = dialog.getByText(
      /コードや素材、説明文、タグも新しい作品で公開/
    );
    await expect(unlisted).toBeChecked();
    await expect(warning).toBeHidden();
    await listed.check();
    await expect(warning).toBeVisible();
    await expect(dialog.locator("#fork-confirm")).toBeInViewport({ ratio: 1 });
    expect(
      await dialog
        .locator(".frame-body")
        .evaluate((el) => el.scrollWidth - el.clientWidth)
    ).toBe(0);
    await unlisted.check();
    await expect(warning).toBeHidden();
    await listed.check();
    await dialog.getByRole("button", { name: "やめる" }).click();
    await open.click();
    await expect(unlisted).toBeChecked();
    await dialog.getByRole("textbox").fill("   ");
    await dialog.locator("#fork-confirm").click();
    await expect(dialog.getByRole("alert")).toContainText("作品名");
    expect(posts).toBe(0);
    await dialog.getByRole("textbox").fill("公開する派生");
    await listed.check();
    await dialog.locator("#fork-confirm").click();
    const sketch = await createdSketch(page);
    expect(sketch).toMatchObject({ visibility: "public", gistPublic: false });
    const files = await readGistFiles(page.request, sketch.gistId);
    expect(files.LICENSE).toContain(sketch.id);
    expect(files.LICENSE).not.toContain(FOREIGN_UNLISTED_ID);
    await page.goto(`/s/${sketch.id}`);
    await expect(page.locator(".sketch-lineage")).toContainText(
      "限定公開の作品から派生"
    );
    await expect(page.locator(".sketch-lineage a")).toHaveCount(0);
  });

  test("何も変えていない公開の派生は、一覧に載らないことを持ち主に知らせ、書き換えて保存すると消える (#551)", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);

    // 公開の親からの派生は公開を継ぐ (#165)。中身は親のまま (ADR 0084 の unchanged_fork)。
    const forkedId = await fork(page, FOREIGN_ID);
    await expect(saveButton(page)).toHaveAttribute("data-save-status", "saved");

    await openShareMenu(page);
    const note = page.locator("#share-visibility-note");
    await expect(note).toHaveText(
      "このままでは一覧に載りません (派生元から変えていません)。書き換えて保存すると載ります"
    );

    // 公開にし直すときの確認も、載ると言わずに載らない理由を言う。
    await switchVisibility(page, "unlisted");
    // 限定公開の間は限定公開の注意だけ (どのみち一覧に載らない)。
    await expect(note).not.toContainText("派生元");
    const asked = await switchVisibility(page, "public");
    expect(asked).toContain(
      "ギャラリーと検索に載りません (派生元から変えていません)"
    );
    await expect(note).toContainText("派生元から変えていません");

    // 書き換えて保存すると、判定が消えて注意も消える。
    await typeIntoEditor(
      page,
      "function setup() { createCanvas(100, 100); background(200); }"
    );
    await saveAgain(page);
    await openShareMenu(page);
    await expect(note).toHaveText("一覧・検索・タグのページに並びます");
    expect(new URL(page.url()).searchParams.get("sketch")).toBe(forkedId);
  });

  test("他人の作品から派生させると、自分の作品として中身ごと複製される", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);

    const forkedId = await fork(page, FOREIGN_ID);
    await expectGeneration(page, 1);
    await page.locator("#credit-author").fill("青木 凪");
    await page.locator("#credit-original").fill("水野 遥");
    const author = page.locator("#project-author");
    await expect(author).toBeVisible();
    await expect(author).toHaveText(
      await page.locator("#viewer-login").innerText()
    );
    await expect(author).not.toContainText(AUTHOR);
    const credit = page.locator("#inspector .editor-credits");
    await expect(credit).toContainText("青木 凪 @");
    await expect(credit).toContainText("Original by 水野 遥 @" + AUTHOR);
    await page.locator("#inspect-close").click();
    await expect(author).toBeVisible();
    await page.locator("#inspect-open").click();
    await expect(credit).toContainText("Original by 水野 遥 @" + AUTHOR);
    await expect(page.locator("#save-revision")).toHaveText(/^[a-f0-9]{7}$/);

    await page.goto(`/s/${forkedId}`);
    // 中身は元の作品と同じ (R2 のコピーまで届いている)。
    await expect(
      page.locator('.sketch-file[data-file="sketch.js"]')
    ).toContainText("E2E_SKETCH_MARKER");

    // **別の Gist が立っている** (元の Gist を指していない)。
    expect(await gistHref(page)).not.toContain(FOREIGN_GIST_ID);

    // 系譜が出る。GitHub 側の `Forked from` ではなく D1 が正本 (#44)。
    await expect(page.locator(".sketch-lineage")).toContainText(
      "E2E 他人のスケッチ"
    );
    await expect(page.locator(".sketch-lineage a")).toHaveAttribute(
      "href",
      `/@${AUTHOR}/${FOREIGN_ID}`
    );

    // 自分の作品になったので、出る操作が入れ替わる。
    await settled(page);
    await expect(page.locator("#sketch-edit-link")).toBeVisible();
    await expect(page.locator("#sketch-fork-button")).toHaveCount(0);
  });

  test("限定公開の作品から派生しても、その URL は出さない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);

    const forkedId = await fork(page, FOREIGN_UNLISTED_ID);
    await expectGeneration(page, 1);
    await expect(page.locator("#credit-original")).toBeHidden();
    await expect(page.locator("#inspector .editor-credits")).not.toContainText(
      AUTHOR
    );

    await page.goto(`/s/${forkedId}`);
    /*
     * 親の URL を出すと、`s-maxage` のエッジ越しに**その URL を知らない全員へ
     * 配られる**。`unlisted` は URL が防御そのもの (要件 3.4)。
     */
    await expect(page.locator(".sketch-lineage")).toContainText(
      "限定公開の作品から派生"
    );
    await expect(page.locator(".sketch-lineage a")).toHaveCount(0);

    // 公開範囲は元を引き継ぐ (作る Gist は常に secret — #165)。
    await expect(page.locator(".sketch-warning")).toContainText("限定公開");
  });

  test("アセットを使う作品から派生させると、実体を引き継いでそのまま保存できる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);

    await fork(page, FOREIGN_ASSET_ID);
    await expectGeneration(page, 1);

    /*
     * **保存が通ること自体が、計上できている証拠**。
     *
     * 保存経路は「自分に計上されていない実体を参照するマニフェスト」を断る (3-2)。
     * フォークが `user_blobs` に行を増やしていなければ、この保存は 400 で落ちる
     * (種の実体は誰にも計上されていない状態から始まる)。
     */
    await typeIntoEditor(page, "// FORKED_ASSET_SKETCH");
    await saveAgain(page);
  });

  test("自分の作品からも、「共有」の「派生を作る」で新しい作品にできる (#711)", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "複製のもと", "public");

    await page.goto(`/s/${id}`);
    await settled(page);
    const sourceGist = await gistHref(page);

    /*
     * 言葉は他人の作品と同じ「派生」(ADR 0041)。作者の入口は帯ではなく「共有」の中
     * (#sketch-copy-button — ADR 0110 決定 2)。
     */
    await expect(page.locator("#sketch-fork-button")).toHaveCount(0);
    await openShareMenu(page);
    const copy = page.locator("#sketch-copy-button");
    await expect(copy).toHaveText("派生を作る");
    await copy.click();
    const dialog = page.locator("#fork-dialog");
    await expect(dialog.getByRole("textbox")).toHaveValue("複製のもと");
    await dialog.getByRole("textbox").fill("複製の続き");
    await page.locator("#fork-confirm").click();

    await page.waitForURL(/\/edit\?sketch=/);
    const copiedId = new URL(page.url()).searchParams.get("sketch") ?? "";
    expect(copiedId).not.toBe(id);
    await expect(projectName(page)).toHaveValue("複製の続き");

    await page.goto(`/s/${copiedId}`);
    // 新しい Gist ができている (元を PATCH したのではない = 履歴を伸ばしていない)。
    expect(await gistHref(page)).not.toBe(sourceGist);
    // 系譜は D1 が持つ。GitHub 側にリンクが無くても閲覧体験は同じ (#44)。
    await expect(page.locator(".sketch-lineage")).toContainText("複製のもと");
  });

  test("過去の版を見ているときは出さない", async ({ page }) => {
    await openEditor(page);
    await login(page);

    // 派生は必ず最新の版から分かれる。見ているものと違う結果に
    // なるので、過去の版を見ている人にはボタンを見せない。版はシークバーで
    // 行き来する (#399) ので、隠すのは CSS (`data-past`)。
    await page.goto(`/@${AUTHOR}/${WITH_HISTORY_ID}?rev=${PAST_REVISION}`);
    await settled(page);

    // 置いてはあり (最新へ戻れば見える)、見えないこと。
    await expect(page.locator("#sketch-fork-button")).toBeAttached();
    await expect(page.locator("#sketch-fork-button")).toBeHidden();
  });

  test("未ログインでは出ない", async ({ page }) => {
    await page.goto(`/@${AUTHOR}/${FOREIGN_ID}`);
    await settled(page);

    await expect(page.locator("#sketch-fork-button")).toHaveCount(0);
  });
});
