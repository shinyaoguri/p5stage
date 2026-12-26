/**
 * 描画の前に走らせる小さなインラインスクリプト (ADR 0075)。
 *
 * 端末が覚えたテーマ (ADR 1298) とタイルの大きさ (#417) は、最初の描画の前に `<html>` へ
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

import {
  SKETCH_GRID_SIZES,
  SKETCH_GRID_SIZE_STORAGE_KEY,
} from "../sketches/grid-size";
import {
  LEGACY_SCHEME_STORAGE_KEY,
  THEME_STORAGE_KEY,
  THEME_TOKENS,
} from "../theme";

/**
 * 覚えたテーマを当てる。値の組み立ては `serializeTheme` (lib/theme.ts) が済ませてある。
 * 色は `#rrggbb` だけを採り、1 つでも形が違えば全部を捨てて既定のまま描く。
 */
export const THEME_PRE_PAINT_SCRIPT =
  `try{` +
  `const r=document.documentElement,` +
  `t=JSON.parse(localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)}))` +
  `??{scheme:localStorage.getItem(${JSON.stringify(LEGACY_SCHEME_STORAGE_KEY)})},` +
  `n=${JSON.stringify(THEME_TOKENS)},c=t.tokens;` +
  `if(!c||n.every(k=>/^#[0-9a-f]{6}$/i.test(c[k]))){` +
  `if(t.scheme==="light")r.dataset.scheme="light";` +
  `if(c)for(const k of n)r.style.setProperty("--"+k,c[k]);` +
  `}}catch{}`;

/** 覚えたタイルの大きさを当てる。4 段階のどれかのときだけ採り、読めなければ初期値。 */
export const SKETCH_GRID_SIZE_PRE_PAINT_SCRIPT =
  `try{` +
  `const s=localStorage.getItem(${JSON.stringify(SKETCH_GRID_SIZE_STORAGE_KEY)});` +
  `if(${JSON.stringify(SKETCH_GRID_SIZES)}.includes(s)){document.documentElement.dataset.tileSize=s;}` +
  `}catch{}`;

/** 描画の前に走らせるスクリプトのすべて。CSP はこの全部のハッシュを許す。 */
export const PRE_PAINT_SCRIPTS = [
  THEME_PRE_PAINT_SCRIPT,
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
