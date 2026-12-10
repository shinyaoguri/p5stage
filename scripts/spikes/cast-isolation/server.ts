/**
 * cast の試作 (#520): 作品の無限ループで cast の画面まで固まらないかを確かめるサーバ。
 *
 * 本番の構成 (`cast.p5stage.org` と `preview.p5stage.org`) は**同じサイトの別オリジン**になる。
 * ブラウザは「サイト」(スキーム + 登録可能ドメイン) 単位でプロセスを分けるので、同じサイトの
 * iframe は親と同じプロセス・同じイベントループで動きうる。そうなると、作品の `while (true) {}` で
 * cast の画面 (ブラックアウトの覆い) まで固まる。
 *
 * 手元では、ポートだけが違う `localhost` を同じサイトの別オリジンとして使う (ポートはサイトに
 * 含まれない。E2E の web と preview も同じ関係 — e2e/origins.ts)。比べる構成は 3 つ:
 *
 * - `same-site`: 今の本番と同じ関係。preview にヘッダを付けない
 * - `oac`: preview に `Origin-Agent-Cluster: ?1` を付ける
 * - `cross-site`: preview を別のサイトに置いた場合 (`127.0.0.1`)。分かれなかったときの逃げ道の候補
 *
 * 構成ごとに preview のポートを分けるのは、オリジンが site-keyed か origin-keyed かが
 * 閲覧コンテキストグループの中で最初の読み込みに固定されるため (HTML 仕様の
 * "historical agent cluster key map")。ポートを分ければ、同じタブで構成を行き来しても混ざらない。
 *
 * 読み込み直しの比較用に、構成ごとにもう 1 つ別のオリジン (`fresh`) も立てる。
 *
 * 使い方: `node scripts/spikes/cast-isolation/server.ts` で立て、表示される URL を開く。
 * 自動で測るのは同じディレクトリの measure.ts。
 */
import { createServer } from "node:http";

export const CAST_PORT = 8795;
const PREVIEW_PORT = 8796;
const PREVIEW_OAC_PORT = 8797;
const FRESH_PORT = 8798;
const FRESH_OAC_PORT = 8799;

/**
 * 構成ごとの preview のオリジン。`fresh` は「次の作品を、固まった作品とは別のオリジンで
 * 読み込み直す」場合 (作品ごとに使い捨てのサブドメインを振る形を模す) に使う。
 */
export const VARIANTS = {
  "same-site": {
    preview: `http://localhost:${PREVIEW_PORT}`,
    fresh: `http://localhost:${FRESH_PORT}`,
  },
  oac: {
    preview: `http://localhost:${PREVIEW_OAC_PORT}`,
    fresh: `http://localhost:${FRESH_OAC_PORT}`,
  },
  "cross-site": {
    preview: `http://127.0.0.1:${PREVIEW_PORT}`,
    fresh: `http://127.0.0.1:${FRESH_PORT}`,
  },
} as const;

export type Variant = keyof typeof VARIANTS;

export const castUrl = (variant: Variant): string =>
  `http://localhost:${CAST_PORT}/?variant=${variant}`;

/** cast の画面。作品の iframe・ブラックアウトの覆い・心拍 (親のイベントループが回っているか) を持つ。 */
const castPage = (variant: Variant): string => `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<title>cast 試作 #520 (${variant})</title>
<style>
  body { font: 14px system-ui; margin: 16px; }
  #stage { position: relative; width: 480px; height: 270px; }
  #stage iframe { width: 100%; height: 100%; border: 1px solid #888; }
  #cover { position: absolute; inset: 0; background: #000; }
  button { margin: 4px 4px 4px 0; }
</style>
<h1>cast 試作 #520 — ${variant}</h1>
<p>preview: <code>${VARIANTS[variant].preview}</code> / 作品の originAgentCluster: <code id="oac">?</code></p>
<p>心拍: <b id="beat">0</b> / 最大の間隔: <b id="gap">0</b> ms</p>
<p>
  <button id="busy">作品を 3 秒止める</button>
  <button id="hang">作品を無限ループさせる</button>
  <button id="blackout">ブラックアウト</button>
  <button id="replace">作品を読み込み直す</button>
  <button id="fresh">別のオリジンで読み込み直す</button>
</p>
<div id="stage"><div id="cover" hidden></div></div>
<script>
  const ORIGINS = ${JSON.stringify(VARIANTS[variant])};
  let current = ORIGINS.preview;
  const stage = document.getElementById("stage");
  const cover = document.getElementById("cover");
  let frame = null;
  let onReady = null;

  // 心拍: 親のイベントループが止まると、この間隔が開く。
  let beats = 0, last = performance.now(), maxGap = 0;
  setInterval(() => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - last);
    last = now;
    beats += 1;
    document.getElementById("beat").textContent = beats;
    document.getElementById("gap").textContent = Math.round(maxGap);
  }, 10);

  addEventListener("message", (event) => {
    if (event.origin !== current || event.data?.type !== "ready") return;
    document.getElementById("oac").textContent = String(event.data.originAgentCluster);
    onReady?.(event.data);
  });

  function load(origin = ORIGINS.preview) {
    current = origin;
    frame?.remove();
    frame = document.createElement("iframe");
    frame.src = origin + "/sketch";
    stage.prepend(frame);
    return new Promise((resolve) => { onReady = resolve; });
  }

  const send = (type, ms) => frame.contentWindow.postMessage({ type, ms }, current);

  window.spike = {
    ready: load(),
    reset() { maxGap = 0; last = performance.now(); },
    maxGap: () => Math.round(maxGap),
    send,
    blackout() { cover.hidden = !cover.hidden; return !cover.hidden; },
    replace: () => load(ORIGINS.preview),
    replaceFresh: () => load(ORIGINS.fresh),
  };

  document.getElementById("busy").onclick = () => { spike.reset(); send("busy", 3000); };
  document.getElementById("hang").onclick = () => { spike.reset(); send("hang"); };
  document.getElementById("blackout").onclick = () => spike.blackout();
  document.getElementById("replace").onclick = () => spike.replace();
  document.getElementById("fresh").onclick = () => spike.replaceFresh();
</script>
</html>`;

/** 作品の代わり。動いていることが見えるよう描き続け、言われたら止まる。 */
const sketchPage = `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<style>body { margin: 0; } canvas { display: block; width: 100%; height: 100vh; }</style>
<canvas width="480" height="270"></canvas>
<script>
  const ctx = document.querySelector("canvas").getContext("2d");
  let t = 0;
  (function draw() {
    t += 1;
    ctx.fillStyle = "hsl(" + (t % 360) + " 70% 50%)";
    ctx.fillRect(0, 0, 480, 270);
    ctx.fillStyle = "#fff";
    ctx.font = "32px system-ui";
    ctx.fillText("frame " + t, 24, 140);
    requestAnimationFrame(draw);
  })();
  addEventListener("message", (event) => {
    if (event.data?.type === "busy") {
      const until = performance.now() + event.data.ms;
      while (performance.now() < until) {}
    }
    if (event.data?.type === "hang") {
      while (true) {}
    }
  });
  parent.postMessage({ type: "ready", originAgentCluster: window.originAgentCluster ?? null }, "*");
</script>
</html>`;

const html = (body: string, headers: Record<string, string> = {}) => ({
  body,
  headers: { "content-type": "text/html; charset=utf-8", ...headers },
});

/** 3 つのポートで立てる。戻り値で閉じる。 */
export function startServers(): Promise<() => Promise<void>> {
  const servers = [
    createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const variant = url.searchParams.get("variant") as Variant | null;
      if (url.pathname !== "/" || !variant || !(variant in VARIANTS)) {
        res.writeHead(404).end();
        return;
      }
      const page = html(castPage(variant));
      res.writeHead(200, page.headers).end(page.body);
    }).listen(CAST_PORT),
    ...[PREVIEW_PORT, FRESH_PORT].map((port) =>
      createServer((_req, res) => {
        const page = html(sketchPage);
        res.writeHead(200, page.headers).end(page.body);
      }).listen(port)
    ),
    ...[PREVIEW_OAC_PORT, FRESH_OAC_PORT].map((port) =>
      createServer((_req, res) => {
        const page = html(sketchPage, { "origin-agent-cluster": "?1" });
        res.writeHead(200, page.headers).end(page.body);
      }).listen(port)
    ),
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
  for (const variant of Object.keys(VARIANTS) as Variant[]) {
    console.log(`${variant.padEnd(10)} ${castUrl(variant)}`);
  }
  console.log("Ctrl+C で止める");
}
