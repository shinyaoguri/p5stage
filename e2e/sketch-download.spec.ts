/**
 * 作品を ZIP 一つで取り出す (#1170 / ADR 1170)。
 *
 * エディタの「情報」の「ZIP でダウンロード」から、p5stage に保存済みの最新版のコードと素材が
 * 1 つの ZIP で落ちることを、実際のダウンロードを展開して確かめる。
 *
 * - 中身: 作品名のフォルダに、保存した版のファイル・`assets.json`・`LICENSE`・素材のバイト列
 * - 未保存の変更は入らず、押したときに「最後に保存した版をダウンロードします」と知らせる
 * - 保存する前は項目が出ない
 * - 作者以外は事前確認も本体も 404 (ログインしていなければ 401)
 *
 * ZIP の書式そのもの (CRC・データ記述子・日本語の名前) と版の決め方は単体テスト
 * (`apps/web/test/zip.test.ts`・`sketch-archive.test.ts`) が見る。
 */

import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "@playwright/test";

import { readZip } from "../apps/web/test/helpers/read-zip";
import {
  assetRow,
  closeAssets,
  login,
  loginAsSecondViewer,
  openAssets,
  openEditor,
  openInfoPanel,
  saveButton,
  saveNewSketch,
  toasts,
  typeIntoEditor,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";

const DOT_PNG = await readFile(
  fileURLToPath(new URL("fixtures/dot.png", import.meta.url))
);

const SAVED_CODE = `let img;
async function setup() {
  createCanvas(40, 20);
  img = await loadImage("cat.png");
}
function draw() {
  image(img, 0, 0, width, height);
}
`;

/** 持ち込む画像。ローカルの R2 は実行をまたいで残るので、毎回中身を変える。 */
function pngUpload() {
  return {
    name: "cat.png",
    mimeType: "image/png",
    buffer: Buffer.concat([DOT_PNG, randomBytes(16)]),
  };
}

async function downloadZip(page: Page) {
  const panel = await openInfoPanel(page);
  const event = page.waitForEvent("download");
  await panel.locator("#sketch-download").press("Enter");
  const download = await event;
  const path = await download.path();
  return {
    name: download.suggestedFilename(),
    entries: readZip(new Uint8Array(await readFile(path))),
  };
}

test("保存済みの最新版のコードと素材が ZIP 一つで落ち、未保存の変更は入らない", async ({
  page,
}) => {
  await openEditor(page);
  await login(page);

  const upload = pngUpload();
  await openAssets(page);
  await page.locator("#assets-picker").setInputFiles(upload);
  await expect(assetRow(page, upload.name)).toBeVisible();
  await closeAssets(page);

  await typeIntoEditor(page, SAVED_CODE);
  const title = `ねこ ${randomUUID().slice(0, 8)}`;
  await saveNewSketch(page, title, "unlisted");

  // 保存した後の、まだ送っていない変更。ZIP には入らない。
  await typeIntoEditor(page, "// 未保存の変更\n");
  await expect(saveButton(page)).not.toHaveAttribute(
    "data-save-status",
    "saving"
  );

  const zip = await downloadZip(page);
  await expect(
    toasts(page, "info").filter({
      hasText: "最後に保存した版をダウンロードします",
    })
  ).toBeVisible();

  expect(zip.name).toBe(`${title}.zip`);
  const byName = new Map(zip.entries.map((e) => [e.name, e.data]));
  expect([...byName.keys()].sort()).toEqual(
    [
      `${title}/LICENSE`,
      `${title}/assets.json`,
      `${title}/cat.png`,
      `${title}/index.html`,
      `${title}/sketch.js`,
      `${title}/style.css`,
    ].sort()
  );
  const decoder = new TextDecoder();
  // エディタが字下げを整えるので、形ではなく中身の要点で照合する。
  const code = decoder.decode(byName.get(`${title}/sketch.js`));
  expect(code).toContain('loadImage("cat.png")');
  expect(code).not.toContain("未保存の変更");
  expect(Buffer.from(byName.get(`${title}/cat.png`)!)).toEqual(upload.buffer);
  expect(decoder.decode(byName.get(`${title}/LICENSE`))).toContain(
    "SPDX-License-Identifier: CC-BY-4.0"
  );
  expect(
    JSON.parse(decoder.decode(byName.get(`${title}/assets.json`))).assets[
      "cat.png"
    ].size
  ).toBe(upload.buffer.length);
});

test("保存する前は「ZIP でダウンロード」が出ない", async ({ page }) => {
  await openEditor(page);
  await login(page);
  const panel = await openInfoPanel(page);
  await expect(panel.locator("#sketch-download")).toBeHidden();
});

test("作者以外は ZIP を取れない", async ({ browser, page }) => {
  await openEditor(page);
  await login(page);
  await typeIntoEditor(page, "function draw() { background(0); }\n");
  const sketchId = await saveNewSketch(page, `他人 ${randomUUID()}`, "public");

  const ready = await page.request.get(
    `${WEB_ORIGIN}/api/sketches/${sketchId}/archive`
  );
  expect(ready.status()).toBe(200);
  const { url } = (await ready.json()) as { url: string };

  const guest = await browser.newContext();
  try {
    expect((await guest.request.get(`${WEB_ORIGIN}${url}`)).status()).toBe(401);

    const other = await guest.newPage();
    await openEditor(other);
    await loginAsSecondViewer(other);
    for (const path of [`/api/sketches/${sketchId}/archive`, url]) {
      expect((await other.request.get(`${WEB_ORIGIN}${path}`)).status()).toBe(
        404
      );
    }
  } finally {
    await guest.close();
  }
});
