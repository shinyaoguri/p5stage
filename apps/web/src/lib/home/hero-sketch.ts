/**
 * トップページのヒーローで動かす、運営の見本スケッチ (#204)。
 *
 * **実在の誰かの作品には依存しない。** 公開作品を動かすと、作者が消す・書き換える
 * たびにサイトの入口の見え方が変わる (#204 の決定 3)。見本はリポジトリに持ち、
 * D1 にも R2 にも触れずに出す。
 *
 * 動かすのは作品ページやエディタと同じ**別オリジンの実行 iframe** (要件 5.1 /
 * ADR 0007)。運営が書いたコードでも本体のオリジンでは実行しない — 道を 2 つ持つと、
 * 片方だけが検証されなくなる。
 *
 * 中身は**新規スケッチの既定テンプレートの `sketch.js` だけを差し替えたもの**。
 * 「スケッチを書き始める」を押した先で最初に見る構成と同じなので、p5.js の版も
 * 既定テンプレートに追従する (ADR 0030)。
 *
 * 見本に求めること (`test/hero-sketch.test.ts` が固定する):
 *
 * - **描く量を枠の大きさに比例させない。** 粒の間隔を幅から決めるので、大きな画面でも
 *   1 フレームに描く数が増えない
 * - **動きを減らす設定 (`prefers-reduced-motion`) では最初の 1 枚で止める**
 * - 30fps に落とす。滑らかさより、開いているだけで CPU を食わないことを取る
 *
 * 画面外に出たときに止めるのは本体側の仕事 (`scripts/sketch/hero-stage.ts`)。
 * コードはヒーローにそのまま載せて読ませるので、p5.js らしい短さを保つ。
 */

import { DEFAULT_SKETCH_FILES, type SketchFiles } from "@p5stage/shared";

/** 見本が差し替えるファイル。ヒーローに載せるコードもこれ。 */
export const HERO_SKETCH_FILE = "sketch.js";

/**
 * 見本のコード。
 *
 * 1 行は半角 50 文字ぶんまでに収める (ヒーローの枠はスマホ幅で 50 文字ぶんほどしか
 * 無く、はみ出た分は薄れて消える)。
 */
export const HERO_SKETCH_CODE = `function setup() {
  createCanvas(windowWidth, windowHeight);
  frameRate(30);
  noStroke();
  // 動きを減らす設定なら、1 枚だけ描いて止める
  const calm = "(prefers-reduced-motion: reduce)";
  if (matchMedia(calm).matches) noLoop();
}

function draw() {
  background(22, 22, 24);
  // 粒の間隔は幅から決める
  const gap = max(18, width / 26);
  const zoom = 4 / width;
  const t = frameCount * 0.012;
  for (let y = gap / 2; y < height; y += gap) {
    for (let x = gap / 2; x < width; x += gap) {
      const n = noise(x * zoom, y * zoom, t);
      const wave = n * n * 2;
      fill(61, 245, 214, wave * 255);
      circle(x, y, gap * wave);
    }
  }
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
`;

/** 実行に回すファイル一式。既定テンプレートの `sketch.js` だけが違う。 */
export const HERO_SKETCH_FILES: SketchFiles = {
  ...DEFAULT_SKETCH_FILES,
  [HERO_SKETCH_FILE]: HERO_SKETCH_CODE,
};
