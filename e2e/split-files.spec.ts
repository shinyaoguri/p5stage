/**
 * ファイルを分けて書いたスケッチが、ファイルの中の相対参照まで含めて動くことの回帰テスト
 * (#619 / #620 / ADR 0096)。
 *
 * ランナーはスケッチのファイルを Service Worker から階層のある URL で配り、スケッチの
 * 文書に `<base>` でそのフォルダを指させる。module の import・CSS の `@import`・
 * `new Worker` の解決はブラウザの内部で起き、ブリッジ (fetch / src の振り替え) では
 * 拾えない。Service Worker・2 段の iframe を通して初めて観測できるので、
 * ここで実際に動かして確かめる。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  addFile,
  consoleLines,
  consolePanel,
  expectGeneration,
  fileTab,
  openEditor,
  openFile,
  replaceEditorContent,
} from "./helpers";

/** ファイルを足して (既にあれば開いて) 中身を置き換える。 */
async function writeFile(page: Page, name: string, content: string) {
  if ((await fileTab(page, name).count()) > 0) await openFile(page, name);
  else await addFile(page, name);
  await replaceEditorContent(page, content);
}

async function run(page: Page, gen: number) {
  await page.keyboard.press("ControlOrMeta+Enter");
  await expectGeneration(page, gen);
}

test.describe("ファイルを分けたスケッチ", () => {
  test("ES モジュールのファイル間 import が通る (#619)", async ({ page }) => {
    await openEditor(page);

    await writeFile(page, "util.js", "export const value = 42;\n");
    await writeFile(
      page,
      "main.js",
      [
        'import { value } from "./util.js";',
        'console.log("module:" + value);',
        'import("./util.js").then((m) => console.log("dynamic:" + m.value));',
        "",
      ].join("\n")
    );
    await writeFile(
      page,
      "index.html",
      [
        "<!doctype html>",
        "<html>",
        "  <head></head>",
        "  <body>",
        '    <script type="module" src="main.js"></script>',
        '    <script type="module">import { value } from "./util.js"; console.log("inline:" + value);</script>',
        "  </body>",
        "</html>",
        "",
      ].join("\n")
    );
    await run(page, 2);

    await expect(consolePanel(page)).toContainText("module:42");
    await expect(consolePanel(page)).toContainText("inline:42");
    await expect(consolePanel(page)).toContainText("dynamic:42");
  });

  test("CSS の @import・script.src の代入・new Worker からファイルを読める (#620)", async ({
    page,
  }) => {
    await openEditor(page);

    await writeFile(page, "other.css", "#probe { color: rgb(1, 2, 3); }\n");
    await openFile(page, "style.css");
    await replaceEditorContent(page, '@import "other.css";\n');
    await writeFile(page, "extra.js", 'console.log("script-src:ok");\n');
    await writeFile(page, "worker.js", 'postMessage("worker:ok");\n');
    await writeFile(
      page,
      "index.html",
      [
        "<!doctype html>",
        "<html>",
        '  <head><link rel="stylesheet" href="style.css" /></head>',
        '  <body><div id="probe">probe</div><script src="sketch.js"></script></body>',
        "</html>",
        "",
      ].join("\n")
    );
    await openFile(page, "sketch.js");
    await replaceEditorContent(
      page,
      [
        'addEventListener("load", () => console.log("css:" + getComputedStyle(document.getElementById("probe")).color));',
        'const s = document.createElement("script");',
        's.src = "extra.js";',
        "document.head.appendChild(s);",
        'const w = new Worker("worker.js");',
        "w.onmessage = (e) => console.log(e.data);",
        "",
      ].join("\n")
    );
    await run(page, 2);

    await expect(consolePanel(page)).toContainText("css:rgb(1, 2, 3)");
    await expect(consolePanel(page)).toContainText("script-src:ok");
    await expect(consolePanel(page)).toContainText("worker:ok");
  });

  test("Service Worker が止められてメモリを失っても、ランナーから取り戻して答える", async ({
    page,
  }) => {
    await openEditor(page);

    await writeFile(page, "data.txt", "kept");
    await openFile(page, "sketch.js");
    await replaceEditorContent(
      page,
      [
        "let n = 0;",
        // 同じ文言が続くとコンソールが 1 行にまとめるので、回数を入れて分ける。
        'setInterval(() => { const i = n++; fetch("data.txt?n=" + i).then(async (r) => console.log("poll:" + i + ":" + r.status + ":" + (await r.text()))); }, 300);',
        "",
      ].join("\n")
    );
    await run(page, 2);
    const polls = consoleLines(page).filter({ hasText: "poll:" });
    await expect(polls.first()).toContainText(":200:kept");

    // ブラウザが暇な Service Worker を止めたときと同じ状態にする。
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("ServiceWorker.enable");
    await cdp.send("ServiceWorker.stopAllWorkers");
    const before = await polls.count();

    await expect.poll(() => polls.count()).toBeGreaterThan(before + 3);
    expect(
      (await polls.allTextContents()).every((line) =>
        line.includes(":200:kept")
      )
    ).toBe(true);
  });

  test("無いファイルを import すると、黙らずにコンソールへ出る (#619)", async ({
    page,
  }) => {
    await openEditor(page);

    await writeFile(page, "main.js", 'import "./missing.js";\n');
    await writeFile(
      page,
      "index.html",
      [
        "<!doctype html>",
        "<html>",
        "  <head></head>",
        "  <body>",
        '    <script type="module" src="main.js"></script>',
        '    <script type="module">import "./also-missing.js";</script>',
        "  </body>",
        "</html>",
        "",
      ].join("\n")
    );
    await run(page, 2);

    await expect(consolePanel(page)).toContainText(
      "スクリプトを読み込めませんでした: main.js"
    );
    await expect(consolePanel(page)).toContainText(
      "module を読み込めませんでした"
    );
  });

  test("無いスタイルシートを読み込むと、黙らずにコンソールへ出る (#935)", async ({
    page,
  }) => {
    await openEditor(page);

    await writeFile(
      page,
      "index.html",
      [
        "<!doctype html>",
        "<html>",
        '  <head><link rel="stylesheet" href="missing.css" /></head>',
        "  <body></body>",
        "</html>",
        "",
      ].join("\n")
    );
    await run(page, 2);

    await expect(consolePanel(page)).toContainText(
      "スタイルシートを読み込めませんでした: missing.css"
    );
  });
});
