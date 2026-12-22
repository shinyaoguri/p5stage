/**
 * p5stage が中身を読めないファイル (画像など) が作者の Gist にあるとき (#1187)。
 *
 * GitHub の REST は画像の中身を base64 の文字列で返す。それを作者のファイルとして読んで
 * 保存すると、画像がテキストに置き換わる。偽 GitHub は本物と同じ返し方をする
 * (`fake-github/rest-file.ts`)。
 *
 * - 開くと、読めなかったファイルの名前を警告に出し、ほかのファイルは編集できる
 * - 保存しても画像はそのまま残り、同じ名前のファイルを送る保存は断る
 * - 制御文字を含む `sketch.js` は、正しいテキストなので今までどおり開いて保存できる
 */

import { expect, test, type APIRequestContext } from "@playwright/test";

import { FAKE_GIST_FILE_PATH } from "./fake-github/viewer";
import {
  login,
  openEditor,
  openFile,
  openSketchGistId,
  replaceEditorContent,
  saveAgain,
  saveNewSketch,
  warningIndicator,
} from "./helpers";
import { FAKE_GITHUB_ORIGIN } from "./origins";

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff,
]);

/** 作者が GitHub の側でファイルを足す。blob の SHA を返す。 */
async function addGistFile(
  request: APIRequestContext,
  gistId: string,
  name: string,
  bytes: Buffer
): Promise<string> {
  const response = await request.post(
    `${FAKE_GITHUB_ORIGIN}${FAKE_GIST_FILE_PATH}/${gistId}`,
    { data: { name, base64: bytes.toString("base64") } }
  );
  expect(response.status()).toBe(201);
  return ((await response.json()) as { sha: string }).sha;
}

/** Gist の今のファイルを、元のバイト列で読む。 */
async function gistBytes(
  request: APIRequestContext,
  gistId: string
): Promise<Record<string, Buffer>> {
  const response = await request.get(`${FAKE_GITHUB_ORIGIN}/gists/${gistId}`, {
    headers: {
      Authorization: "Basic e2e",
      Accept: "application/vnd.github.base64+json",
    },
  });
  expect(response.status()).toBe(200);
  const { files } = (await response.json()) as {
    files: Record<string, { content: string }>;
  };
  return Object.fromEntries(
    Object.entries(files).map(([name, file]) => [
      name,
      Buffer.from(file.content, "base64"),
    ])
  );
}

test.describe("中身を読めないファイルのある Gist (#1187)", () => {
  test("画像があっても開いて保存でき、画像は元のまま残る", async ({ page }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 画像のある Gist", "unlisted");
    const gistId = await openSketchGistId(page);
    await addGistFile(page.request, gistId, "photo.png", PNG);

    await page.goto(`/edit?sketch=${id}`);
    await expect(warningIndicator(page)).toHaveAttribute(
      "aria-label",
      /テキストでないため読み込めませんでした.*photo\.png/
    );
    await openFile(page, "sketch.js");
    await replaceEditorContent(page, "// AFTER_IMAGE\n");
    await saveAgain(page);

    const files = await gistBytes(page.request, gistId);
    expect(files["sketch.js"]?.toString()).toContain("AFTER_IMAGE");
    expect(files["photo.png"]).toEqual(PNG);

    // 画像を文字列として読んでいた頃から開いているエディタの保存。
    const opened = (await (
      await page.request.get(`/api/sketches/${id}/files`)
    ).json()) as {
      gist: { revision: string };
      files: Record<string, string>;
      truncated: string[];
    };
    expect(opened.truncated).toEqual(["photo.png"]);
    const refused = await page.request.put(`/api/sketches/${id}/files`, {
      headers: { Origin: new URL(page.url()).origin },
      data: {
        files: { ...opened.files, "photo.png": PNG.toString("base64") },
        baseRevision: opened.gist.revision,
      },
    });
    expect(refused.status()).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe(
      "kept_file"
    );
    expect((await gistBytes(page.request, gistId))["photo.png"]).toEqual(PNG);
  });

  test("制御文字のある sketch.js は、元のまま開いて保存できる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 制御文字", "unlisted");
    const gistId = await openSketchGistId(page);
    const text = 'const esc = "\\u001b[1m"; // \u001b\n';
    await addGistFile(page.request, gistId, "ansi.js", Buffer.from(text));

    await page.goto(`/edit?sketch=${id}`);
    await openFile(page, "sketch.js");
    await replaceEditorContent(page, "// AFTER_ANSI\n");
    await saveAgain(page);

    const files = await gistBytes(page.request, gistId);
    expect(files["sketch.js"]?.toString()).toContain("AFTER_ANSI");
    expect(files["ansi.js"]?.toString()).toBe(text);
  });
});
