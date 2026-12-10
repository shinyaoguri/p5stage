/**
 * cast の試作 (#522): 出力窓を、映している作品以外のコードから触られないかを確かめるサーバ。
 *
 * すべての作品は preview の 1 オリジンを共有する。試作 1・2 (#520・#521) で絞った形は、
 * 出力窓を cast のオリジンの窓にし、中に置いた preview の iframe が
 * `parent.opener.frames[0].frames[0]` を辿って作品の canvas を読むもの。ここでは、
 * preview のオリジンで動く別のコードが、その出力窓の中の preview の iframe まで届くかを
 * 経路ごとに見る (経路と判定は measure.ts)。
 *
 * 構成は 2 つの軸で切り替える (URL の query):
 *
 * - `name`: 出力窓を名前付き (`"output"`) で開くか、名前無しで開くか
 * - `sandbox`: cast の画面に置く preview の主の窓 (iframe) に、作品と同じ sandbox
 *   (`allow-scripts allow-same-origin`・`allow-popups` 無し) を当てるか
 *
 * 作品の iframe は本番と同じく `srcdoc` で、同じ sandbox を当てる
 * (`packages/shared/src/embedding.ts` の `SKETCH_SANDBOX`)。
 *
 * 使い方: `node scripts/spikes/cast-output-window/server.ts` で立て、表示される URL を開く。
 * 自動で測るのは同じディレクトリの measure.ts。
 */
import { createServer, type ServerResponse } from "node:http";

import { SKETCH_SANDBOX } from "../../../packages/shared/src/embedding.ts";

export const CAST_PORT = 8810;
const PREVIEW_PORT = 8811;

export const CAST = `http://localhost:${CAST_PORT}`;
export const PREVIEW = `http://localhost:${PREVIEW_PORT}`;

export const OUTPUT_NAME = "output";

export type Config = { named: boolean; sandboxed: boolean };

export const castUrl = ({ named, sandboxed }: Config): string =>
  `${CAST}/?name=${named ? 1 : 0}&sandbox=${sandboxed ? 1 : 0}`;

/** 別のタブで開く、preview のオリジンのページ (ほかの作品が動いているタブに見立てる)。 */
export const otherTabUrl = `${PREVIEW}/other`;

/**
 * 出力窓を探して、中の preview の iframe に印を書く。届いたら `"reached"`。
 * どの経路でも同じ判定にするため、ページに埋め込んで使う。
 */
export const reachSource = `
  function reach(from, label) {
    try {
      const w = from.open("", ${JSON.stringify(OUTPUT_NAME)});
      if (!w) return "null";
      const inner = w.frames[0];
      if (!inner) return "別の空の窓";
      inner.document.body.dataset.touchedBy = label;
      return "reached";
    } catch (e) {
      return e.name;
    }
  }
`;

const sketchDoc = `<!doctype html><meta charset="utf-8"><body>作品<script>${reachSource}</script>`;

/** cast の画面。主の窓・作品の一覧のサムネイルに見立てた別の作品・出力窓を開くボタンを置く。 */
const castPage = ({ named, sandboxed }: Config) => `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<title>cast 試作 #522</title>
<style>body { font: 14px system-ui; margin: 16px; } iframe { width: 320px; height: 120px; border: 1px solid #888; }</style>
<h1>cast 試作 #522 — 出力窓は${named ? "名前付き" : "名前無し"} / 主の窓の sandbox ${sandboxed ? "あり" : "なし"}</h1>
<p><button id="open">出力窓を開く</button> <button id="reload">主の窓を読み込み直す</button></p>
<iframe name="main" src="${PREVIEW}/main"${sandboxed ? ` sandbox="${SKETCH_SANDBOX}"` : ""}></iframe>
<iframe name="thumb" sandbox="${SKETCH_SANDBOX}" src="${PREVIEW}/other"></iframe>
<script>
  ${reachSource}
  document.getElementById("open").onclick = () => {
    ${named ? `window.open("${CAST}/output", ${JSON.stringify(OUTPUT_NAME)}, "popup,width=420,height=200");` : `window.open("${CAST}/output", "_blank", "popup,width=420,height=200");`}
  };
  document.getElementById("reload").onclick = () => {
    document.querySelector('iframe[name="main"]').src = "${PREVIEW}/main?" + Date.now();
  };
</script>
</html>`;

/** 出力窓 (cast のオリジン)。中の preview の iframe が作品の映像を受け取る役。 */
const outputPage = `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<title>出力窓</title>
<iframe name="sampler" src="${PREVIEW}/sampler"></iframe>
</html>`;

/** preview の主の窓。作品の iframe を持ち、作品だけを差し替えられる。 */
const mainPage = `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<body>
<script>
  // 作品の文書が持つ script の閉じタグで外側の script が閉じないよう、< を逃がす。
  const SKETCH = ${JSON.stringify(sketchDoc).replaceAll("<", "\\u003c")};
  window.replaceSketch = () => {
    document.querySelector("iframe")?.remove();
    const frame = document.createElement("iframe");
    frame.name = "sketch";
    frame.setAttribute("sandbox", ${JSON.stringify(SKETCH_SANDBOX)});
    frame.srcdoc = SKETCH;
    document.body.append(frame);
  };
  replaceSketch();
</script>
</html>`;

/** 出力窓の中の preview の iframe。触られたら body に印が残る。BroadcastChannel も聞く。 */
const samplerPage = `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<body>
<script>
  new BroadcastChannel("cast").onmessage = (event) => {
    document.body.dataset.broadcast = String(event.data);
  };
</script>
</html>`;

/** 別のタブの preview のページ。 */
const otherPage = `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<body>別のタブの作品<script>${reachSource}</script>
</html>`;

const HTML = "text/html; charset=utf-8";
const send = (
  res: ServerResponse,
  body: string,
  headers: Record<string, string> = {}
) => res.writeHead(200, { "content-type": HTML, ...headers }).end(body);

/** 2 つのポートで立てる。戻り値で閉じる。 */
export function startServers(): Promise<() => Promise<void>> {
  const servers = [
    createServer((req, res) => {
      const url = new URL(req.url ?? "/", CAST);
      if (url.pathname === "/output") return send(res, outputPage);
      if (url.pathname === "/") {
        return send(
          res,
          castPage({
            named: url.searchParams.get("name") === "1",
            sandboxed: url.searchParams.get("sandbox") === "1",
          })
        );
      }
      res.writeHead(404).end();
    }).listen(CAST_PORT),
    createServer((req, res) => {
      const { pathname } = new URL(req.url ?? "/", PREVIEW);
      const oac = { "origin-agent-cluster": "?1" };
      if (pathname === "/main") return send(res, mainPage, oac);
      if (pathname === "/sampler") return send(res, samplerPage, oac);
      if (pathname === "/other") return send(res, otherPage, oac);
      res.writeHead(404).end();
    }).listen(PREVIEW_PORT),
  ];
  return Promise.all(
    servers.map((s) => new Promise((resolve) => s.once("listening", resolve)))
  ).then(
    () => () =>
      Promise.all(
        servers.map((s) => new Promise((resolve) => s.close(resolve)))
      ).then(() => undefined)
  );
}

if (import.meta.main) {
  await startServers();
  for (const named of [true, false]) {
    for (const sandboxed of [true, false]) {
      console.log(castUrl({ named, sandboxed }));
    }
  }
  console.log(otherTabUrl);
  console.log("Ctrl+C で止める");
}
