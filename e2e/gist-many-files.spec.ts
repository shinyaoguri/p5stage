/**
 * ファイルが 300 を超え、REST の一覧に載りきらない Gist (#1192)。作者が git で足したときに起きる。
 *
 * p5stage には載った分しか見えない。足りないことに気付かずに名前の差分を取ると、
 *
 * - 1 つ消して 300 に収まると、隠れていたファイルが一覧に現れ、次の保存が「作者が消した」と見て消す
 * - 隠れているファイルと同じ名前を足すと、知らずに上書きする
 *
 * そのため、中身の編集だけを通し、ファイルを足す・消す・名前を変える保存と、派生を断る (ADR 1192)。
 */

import { expect, test, type APIRequestContext } from "@playwright/test";

import { FAKE_GIST_FILE_PATH } from "./fake-github/viewer";
import {
  login,
  openEditor,
  openSketchGistId,
  saveNewSketch,
  warningIndicator,
} from "./helpers";
import { FAKE_GITHUB_ORIGIN } from "./origins";

const HIDDEN = "zzz-hidden.js";

async function addGistFile(
  request: APIRequestContext,
  gistId: string,
  name: string,
  content: string
): Promise<void> {
  const response = await request.post(
    `${FAKE_GITHUB_ORIGIN}${FAKE_GIST_FILE_PATH}/${gistId}`,
    { data: { name, base64: Buffer.from(content).toString("base64") } }
  );
  expect(response.status()).toBe(201);
}

/** REST で見える Gist の一覧。 */
async function listed(request: APIRequestContext, gistId: string) {
  const response = await request.get(`${FAKE_GITHUB_ORIGIN}/gists/${gistId}`, {
    headers: { Authorization: "Basic e2e" },
  });
  expect(response.status()).toBe(200);
  return (await response.json()) as {
    files: Record<string, { content: string }>;
    truncated: boolean;
  };
}

interface Opened {
  readonly gist: { readonly revision: string };
  readonly files: Record<string, string>;
  readonly fileListIncomplete?: boolean;
}

test("300 ファイルを超える Gist は中身だけを保存でき、載らないファイルを失わない (#1192)", async ({
  page,
}) => {
  await openEditor(page);
  await login(page);
  const id = await saveNewSketch(page, "E2E ファイルの多い Gist", "unlisted");
  const gistId = await openSketchGistId(page);
  const { request } = page;
  const own = Object.keys((await listed(request, gistId)).files).length;
  // 名前順で最後のファイルだけが一覧からあふれるようにする (合わせて 301 件)。
  for (let i = own; i < 300; i += 1) {
    await addGistFile(request, gistId, `f${i}.js`, "// f\n");
  }
  await addGistFile(request, gistId, HIDDEN, "// hidden\n");

  const api = `/api/sketches/${id}/files`;
  const open = async () => (await (await request.get(api)).json()) as Opened;
  const put = (files: Record<string, string>, baseRevision: string) =>
    request.put(api, {
      headers: { Origin: new URL(page.url()).origin },
      data: { files, baseRevision },
    });

  const opened = await open();
  expect(opened.fileListIncomplete).toBe(true);
  expect(Object.keys(opened.files)).not.toContain(HIDDEN);

  // 中身だけの編集は保存できる。
  const edited = { ...opened.files, "sketch.js": "// EDITED\n" };
  const saved = await put(edited, opened.gist.revision);
  expect(saved.status()).toBe(200);
  const { revision } = ((await saved.json()) as Opened).gist;

  // 1 つ消す・隠れているファイルと同じ名前を足す保存は、何も書かずに断る。
  const removed = Object.fromEntries(
    Object.entries(edited).filter(([name]) => name !== "f299.js")
  );
  for (const files of [removed, { ...removed, [HIDDEN]: "// mine\n" }]) {
    const refused = await put(files, revision);
    expect(refused.status()).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe(
      "file_list_incomplete"
    );
  }

  // 載った分だけを写した、欠けた派生を作らない。
  const fork = await request.post(`/api/sketches/${id}/fork`, {
    headers: { Origin: new URL(page.url()).origin },
  });
  expect(fork.status()).toBe(422);
  expect(((await fork.json()) as { error: string }).error).toBe("incomplete");

  // 開くと、載りきらないことを警告に出す。
  await page.goto(`/edit?sketch=${id}`);
  await expect(warningIndicator(page)).toHaveAttribute(
    "aria-label",
    /ファイルが 300 を超えて/
  );

  // 断った保存は何も書いていない。
  const now = await listed(request, gistId);
  expect(now.truncated).toBe(true);
  expect(now.files["f299.js"]?.content).toBe("// f\n");
  expect(now.files["sketch.js"]?.content).toBe("// EDITED\n");
});
