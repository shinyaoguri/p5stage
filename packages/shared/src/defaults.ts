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
<html lang="ja">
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

const DEFAULT_CSS = `html,
body {
  margin: 0;
  padding: 0;
  overflow: hidden;
}
`;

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
