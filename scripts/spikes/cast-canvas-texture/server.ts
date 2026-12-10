/**
 * cast の試作 (#521): preview の中の別の iframe にある作品の canvas を、WebGL のテクスチャとして
 * 直接読めるかを確かめるサーバ。
 *
 * 試作 1 (#520) で、作品・主の窓・出力窓が同じイベントループで動くこと、ブラックアウトは
 * cast のオリジンの側に置く必要があることが分かった。そこで、読む側の置き場を 2 通り比べる。
 *
 * - `main`: cast の画面に preview の主の窓 (iframe) を置き、その中の作品の iframe の canvas を
 *   主の窓が読む (変形とマスクの合成・3D の模擬投影の形)
 * - `popup`: cast が出力窓 (cast のオリジン) を開き、その中の preview の iframe が
 *   `parent.opener.frames[0]` を辿って、cast の画面にある作品の canvas を読む
 *   (出力窓を cast のオリジンにして、ブラックアウトの覆いを cast 側に置く形)
 *
 * 作品は手元の p5.js (node_modules/p5) で動かす。比べる作品は 4 つ:
 *
 * - `2d`: 既定の 2D
 * - `webgl`: WEBGL (p5.js 2 の既定は `preserveDrawingBuffer: true`)
 * - `webgl-nopreserve`: WEBGL で作品が `setAttributes("preserveDrawingBuffer", false)` にした場合
 * - `tainted`: CORS 無しの別オリジンの画像を描いた 2D (canvas が汚れる)
 *
 * preview には試作 1 の結論どおり `Origin-Agent-Cluster: ?1` を付ける。
 *
 * 使い方: `node scripts/spikes/cast-canvas-texture/server.ts` で立て、表示される URL を開く。
 * 自動で測るのは同じディレクトリの measure.ts。
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

export const CAST_PORT = 8800;
const PREVIEW_PORT = 8801;
const OTHER_PORT = 8802;

const CAST = `http://localhost:${CAST_PORT}`;
const PREVIEW = `http://localhost:${PREVIEW_PORT}`;
const OTHER = `http://127.0.0.1:${OTHER_PORT}`;

export const MODES = ["2d", "webgl", "webgl-nopreserve", "tainted"] as const;
export type Mode = (typeof MODES)[number];
export const PLACES = ["main", "popup"] as const;
export type Place = (typeof PLACES)[number];

export const castUrl = (mode: Mode, place: Place): string =>
  `${CAST}/?mode=${mode}&place=${place}`;

/** 作品の大きさ。プロジェクタ 1 台ぶん。 */
const WIDTH = 1920;
const HEIGHT = 1080;

// p5 の package.json は lib/ を exports に載せていないので、パスで読む。
const p5Source = readFileSync(
  fileURLToPath(
    new URL("../../../node_modules/p5/lib/p5.min.js", import.meta.url)
  )
);

/** 1x1 の白い PNG。CORS のヘッダを付けずに配り、canvas を汚す。 */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==",
  "base64"
);

/** cast の画面。preview の主の窓を置き、popup なら出力窓を開くボタンも置く。 */
const castPage = (mode: Mode, place: Place) => `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<title>cast 試作 #521 (${mode} / ${place})</title>
<style>body { font: 14px system-ui; margin: 16px; } iframe { width: 640px; height: 360px; border: 1px solid #888; }</style>
<h1>cast 試作 #521 — ${mode} / ${place}</h1>
${place === "popup" ? '<p><button id="open">出力窓を開く</button></p>' : ""}
<iframe id="main" src="${PREVIEW}/main?mode=${mode}&sample=${place === "main" ? 1 : 0}"></iframe>
<script>
  document.getElementById("open")?.addEventListener("click", () => {
    window.open("${CAST}/output", "output", "popup,width=680,height=420");
  });
</script>
</html>`;

/** 出力窓 (cast のオリジン)。中に preview の iframe を置き、その上にブラックアウトの覆いを重ねられる。 */
const outputPage = `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<title>出力窓</title>
<style>body { margin: 0; } iframe { width: 640px; height: 360px; border: 0; }</style>
<iframe src="${PREVIEW}/sampler"></iframe>
</html>`;

/**
 * 作品の canvas を WebGL のテクスチャにして描き、中心の 1 画素を読み戻して、作品が
 * 直前に塗った色と合っているかを数える。主の窓と出力窓の両方で使う。
 */
const samplerScript = (findCanvas: string) => `
  const out = document.createElement("canvas");
  out.width = 320; out.height = 180;
  document.body.append(out);
  const gl = out.getContext("webgl2");
  const vs = gl.createShader(gl.VERTEX_SHADER);
  gl.shaderSource(vs, "#version 300 es\\nout vec2 uv; void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); uv = vec2(p.x, 1.0 - p.y); gl_Position = vec4(p * 2.0 - 1.0, 0, 1); }");
  gl.compileShader(vs);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  gl.shaderSource(fs, "#version 300 es\\nprecision mediump float; in vec2 uv; uniform sampler2D t; out vec4 c; void main() { c = texture(t, uv); }");
  gl.compileShader(fs);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
  gl.useProgram(prog);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const result = { frames: 0, match: 0, black: 0, error: null, uploadMs: [] };
  window.__result = result;
  const pixel = new Uint8Array(4);
  const near = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) <= 12;

  function tick() {
    requestAnimationFrame(tick);
    let found;
    try { found = ${findCanvas}; } catch (e) { result.error = "find: " + e.name + ": " + e.message; return; }
    if (!found?.canvas) return;
    try {
      const t0 = performance.now();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, found.canvas);
      result.uploadMs.push(performance.now() - t0);
    } catch (e) {
      result.error = e.name + ": " + e.message;
      return;
    }
    gl.viewport(0, 0, out.width, out.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.readPixels(160, 90, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    result.frames += 1;
    if (pixel[0] + pixel[1] + pixel[2] === 0) result.black += 1;
    if ((found.win.__colors ?? []).some((c) => near(c, pixel))) result.match += 1;
  }
  requestAnimationFrame(tick);
`;

/** preview の主の窓。作品の iframe を持ち、sample=1 なら自分でも読む。 */
const mainPage = (mode: Mode, sample: boolean) => `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<style>body { margin: 0; display: flex; gap: 4px; } iframe { width: 320px; height: 180px; border: 0; }</style>
<iframe id="sketch" src="${PREVIEW}/sketch?mode=${mode}"></iframe>
${
  sample
    ? `<script>${samplerScript(`(() => {
        const win = document.getElementById("sketch").contentWindow;
        return { win, canvas: win.document.querySelector("canvas") };
      })()`)}</script>`
    : ""
}
</html>`;

/** 出力窓の中の preview の iframe。cast の画面にある主の窓 → 作品の iframe を辿る。 */
const samplerPage = `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<style>body { margin: 0; }</style>
<body>
<script>${samplerScript(`(() => {
  const win = window.parent.opener.frames[0].frames[0];
  return { win, canvas: win.document.querySelector("canvas") };
})()`)}</script>
</html>`;

/** 作品。毎フレーム全面を 1 色で塗り、直近に塗った色を `__colors` に残す。 */
const sketchPage = (mode: Mode) => `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<style>body { margin: 0; overflow: hidden; } canvas { width: 100% !important; height: auto !important; }</style>
<script src="/p5.min.js"></script>
<script>
  window.__colors = [];
  let img;
  window.setup = () => {
    pixelDensity(1);
    ${mode.startsWith("webgl") ? `createCanvas(${WIDTH}, ${HEIGHT}, WEBGL);` : `createCanvas(${WIDTH}, ${HEIGHT});`}
    ${mode === "webgl-nopreserve" ? 'setAttributes("preserveDrawingBuffer", false);' : ""}
    ${mode === "tainted" ? `img = new Image(); img.src = "${OTHER}/img.png";` : ""}
  };
  window.draw = () => {
    const c = [(frameCount * 7) % 200 + 40, (frameCount * 13) % 200 + 40, (frameCount * 3) % 200 + 40];
    background(c[0], c[1], c[2]);
    if (img?.complete) drawingContext.drawImage(img, 0, 0, 8, 8);
    __colors.push(c);
    if (__colors.length > 10) __colors.shift();
  };
</script>
</html>`;

const send = (
  res: import("node:http").ServerResponse,
  body: string | Buffer,
  type: string,
  headers: Record<string, string> = {}
) => res.writeHead(200, { "content-type": type, ...headers }).end(body);

const HTML = "text/html; charset=utf-8";

/** 3 つのポートで立てる。戻り値で閉じる。 */
export function startServers(): Promise<() => Promise<void>> {
  const servers = [
    createServer((req, res) => {
      const url = new URL(req.url ?? "/", CAST);
      const mode = url.searchParams.get("mode") as Mode;
      const place = url.searchParams.get("place") as Place;
      if (url.pathname === "/output") return send(res, outputPage, HTML);
      if (
        url.pathname === "/" &&
        MODES.includes(mode) &&
        PLACES.includes(place)
      ) {
        return send(res, castPage(mode, place), HTML);
      }
      res.writeHead(404).end();
    }).listen(CAST_PORT),
    createServer((req, res) => {
      const url = new URL(req.url ?? "/", PREVIEW);
      const mode = url.searchParams.get("mode") as Mode;
      const oac = { "origin-agent-cluster": "?1" };
      if (url.pathname === "/p5.min.js") {
        return send(res, p5Source, "text/javascript");
      }
      if (url.pathname === "/sampler") return send(res, samplerPage, HTML, oac);
      if (!MODES.includes(mode)) return void res.writeHead(404).end();
      if (url.pathname === "/main") {
        return send(
          res,
          mainPage(mode, url.searchParams.get("sample") === "1"),
          HTML,
          oac
        );
      }
      if (url.pathname === "/sketch")
        return send(res, sketchPage(mode), HTML, oac);
      res.writeHead(404).end();
    }).listen(PREVIEW_PORT),
    createServer((_req, res) => send(res, PNG, "image/png")).listen(OTHER_PORT),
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
  for (const place of PLACES) {
    for (const mode of MODES) console.log(castUrl(mode, place));
  }
  console.log("Ctrl+C で止める");
}
