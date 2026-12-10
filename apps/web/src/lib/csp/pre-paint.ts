/**
 * 描画の前に走らせる小さなインラインスクリプト (ADR 0075)。
 *
 * 端末が覚えた明暗 (ADR 0070) とタイルの大きさ (#417) は、最初の描画の前に `<html>` へ
 * 当てないと、一度違う見た目で描いてから組み直すことになる。束ねたスクリプト
 * (`type="module"`) は描画の後に走るので、ここだけはインラインで置く。
 *
 * 本体の CSP はインラインスクリプトをハッシュでしか許さない。Astro が自動で数えるのは
 * 自分が処理したスクリプトだけで、`is:inline` は数えないので、**本文とハッシュを
 * この 1 つの定数から作る** (`<script is:inline set:html={...}>` と、`astro.config.mjs`
 * の `scriptDirective.hashes`)。ハッシュをビルド時の設定に置くのは、ページを流しながら
 * 描く (streaming) とき、描画の途中で足したハッシュがヘッダーに間に合わないため。
 * `define:vars` は使わない — 包み方が Astro の内部の出力で、ハッシュを外から合わせ
 * られないため。
 */

import { COLOR_SCHEMES, COLOR_SCHEME_STORAGE_KEY } from "../color-scheme";
import {
  SKETCH_GRID_SIZES,
  SKETCH_GRID_SIZE_STORAGE_KEY,
} from "../sketches/grid-size";

/**
 * 覚えた明暗を当てる。端末に従う (`system`) なら属性を付けず、`tokens.css` の
 * メディアクエリに任せる。読めなければ端末に従う。
 */
export const COLOR_SCHEME_PRE_PAINT_SCRIPT =
  `try{` +
  `const s=localStorage.getItem(${JSON.stringify(COLOR_SCHEME_STORAGE_KEY)});` +
  `if(s!=="system"&&${JSON.stringify(COLOR_SCHEMES)}.includes(s)){document.documentElement.dataset.scheme=s;}` +
  `}catch{}`;

/** 覚えたタイルの大きさを当てる。4 段階のどれかのときだけ採り、読めなければ初期値。 */
export const SKETCH_GRID_SIZE_PRE_PAINT_SCRIPT =
  `try{` +
  `const s=localStorage.getItem(${JSON.stringify(SKETCH_GRID_SIZE_STORAGE_KEY)});` +
  `if(${JSON.stringify(SKETCH_GRID_SIZES)}.includes(s)){document.documentElement.dataset.tileSize=s;}` +
  `}catch{}`;

/** 描画の前に走らせるスクリプトのすべて。CSP はこの全部のハッシュを許す。 */
export const PRE_PAINT_SCRIPTS = [
  COLOR_SCHEME_PRE_PAINT_SCRIPT,
  SKETCH_GRID_SIZE_PRE_PAINT_SCRIPT,
] as const;

/** CSP の `'sha256-…'` に入れる形 (引用符は付けない。Astro が付ける)。 */
export async function cspScriptHash(
  source: string
): Promise<`sha256-${string}`> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(source)
  );
  let binary = "";
  for (const byte of new Uint8Array(digest)) {
    binary += String.fromCharCode(byte);
  }
  return `sha256-${btoa(binary)}`;
}
