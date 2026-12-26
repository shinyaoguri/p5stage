/**
 * 新規スケッチの初期内容。
 *
 * p5.js は jsDelivr から**完全なバージョン指定**で読み込む (ADR 0029)。
 * この URL は作品の `index.html` として Gist に残り、その作品がずっと読む版になる。
 */

import sharedPackage from "../package.json";

import { ENTRY_FILE, type SketchFiles } from "./files";

/**
 * 既定テンプレートが読み込む p5.js の版。
 *
 * **正本はこのパッケージの `devDependencies.p5`** (ADR 0030)。Dependabot が
 * そこを上げ、CI の E2E が新しい版で実行・入力・補完を確かめてから入る。
 * エディタの補完もこの版に同梱された型定義を使う (`apps/web/vite/p5-types.ts`)
 * ので、実行と補完の版は食い違わない。
 *
 * `p5@2` のようなメジャーだけの指定にしない。浮いた指定は CDN 側の最新へ解決され、
 * 保存した作品と過去のリビジョンが、書いたときと違う p5.js で動いてしまう
 * (ADR 0029)。上げても既存の作品は書いたときの版のまま動く。
 */
export const P5_VERSION: string = sharedPackage.devDependencies.p5;

/** 既定テンプレートが読み込む p5.js。 */
export const P5_CDN_URL = `https://cdn.jsdelivr.net/npm/p5@${P5_VERSION}/lib/p5.min.js`;

const DEFAULT_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>sketch</title>
    <script src="${P5_CDN_URL}"></script>
    <link rel="stylesheet" href="style.css" />
  </head>
  <body>
    <script src="sketch.js"></script>
  </body>
</html>
`;

/**
 * 既定の `style.css`。キャンバスを実行面の中央に置く (#642)。
 *
 * コメントは、画面の言語によらず英語の短い 1 行にする (#1315)。言語ごとに雛形を分けると、
 * 「雛形のまま」の判定も言語ごとに要る。
 *
 * 配置は作品の持ち物にしておく (runner から注入しない)。Gist やローカルで開いても
 * 同じ見た目になり、作者が消せば左上に戻せる。`createCanvas(windowWidth, windowHeight)`
 * では面いっぱいのキャンバスがそのまま収まる (`display: block` で行の下の隙間を消す)。
 */
const DEFAULT_CSS = `html,
body {
  margin: 0;
  padding: 0;
  overflow: hidden;
}

/* Center the canvas. Remove this rule to place it at the top left */
body {
  display: grid;
  place-items: center;
  height: 100vh;
}

canvas {
  display: block;
}
`;

/** #642 より前の既定の `style.css`。余白を消すだけで、キャンバスは左上に出た。 */
const LEFT_TOP_CSS = `html,
body {
  margin: 0;
  padding: 0;
  overflow: hidden;
}
`;

/** #1315 より前の既定の `index.html`。文書の言語が日本語だった。 */
const JAPANESE_HTML = DEFAULT_HTML.replace('lang="en"', 'lang="ja"');

const DEFAULT_JS = `function setup() {
  createCanvas(windowWidth, windowHeight);
}

function draw() {
  background(20);
  noStroke();
  fill(255, 120, 160);
  circle(width / 2, height / 2, 120 + sin(frameCount * 0.05) * 40);
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
`;

/** 新規スケッチの既定ファイル。 */
export const DEFAULT_SKETCH_FILES: SketchFiles = {
  [ENTRY_FILE]: DEFAULT_HTML,
  "style.css": DEFAULT_CSS,
  "sketch.js": DEFAULT_JS,
};

/**
 * これまでの既定ファイル (古い順)。テンプレートを変えても、古いテンプレートのまま
 * 保存した作品を「雛形のまま」と見分けるために残す (ADR 0084)。
 * p5.js の版の違いは指紋の側で畳むので、版を上げただけの改訂はここに足さない。
 */
export const PAST_DEFAULT_SKETCH_FILES: readonly SketchFiles[] = [
  {
    ...DEFAULT_SKETCH_FILES,
    [ENTRY_FILE]: JAPANESE_HTML,
    "style.css": LEFT_TOP_CSS,
  },
  { ...DEFAULT_SKETCH_FILES, [ENTRY_FILE]: JAPANESE_HTML },
];
