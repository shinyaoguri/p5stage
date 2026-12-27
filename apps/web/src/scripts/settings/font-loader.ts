/**
 * 選んだ書体の読み込み (#1377)。選ばれるまで、`@font-face` の宣言も届かない。
 *
 * CSS は `import()` ではなく URL で受け取り、選ばれたときに `<link>` で足す。`import()` だと、
 * Astro がページの CSS にまとめ、選んでいない人にも宣言が届く。
 */

import cascadiaCode from "@fontsource-variable/cascadia-code/wght.css?url&no-inline";
import firaCode from "@fontsource-variable/fira-code/wght.css?url&no-inline";
import googleSansCode from "@fontsource-variable/google-sans-code/wght.css?url&no-inline";
import inconsolata from "@fontsource-variable/inconsolata/wght.css?url&no-inline";
import jetBrainsMono from "@fontsource-variable/jetbrains-mono/wght.css?url&no-inline";
import notoSansMono from "@fontsource-variable/noto-sans-mono/wght.css?url&no-inline";
import robotoMono from "@fontsource-variable/roboto-mono/wght.css?url&no-inline";
import sourceCodePro from "@fontsource-variable/source-code-pro/wght.css?url&no-inline";
import dotGothic16 from "@fontsource/dotgothic16/400.css?url&no-inline";
import iBMPlexMono400 from "@fontsource/ibm-plex-mono/400.css?url&no-inline";
import iBMPlexMono700 from "@fontsource/ibm-plex-mono/700.css?url&no-inline";
import spaceMono400 from "@fontsource/space-mono/400.css?url&no-inline";
import spaceMono700 from "@fontsource/space-mono/700.css?url&no-inline";
import vT323 from "@fontsource/vt323/400.css?url&no-inline";

import { editorFontOf, type EditorFont } from "./fonts";

const FONT_SHEETS: Record<EditorFont["name"], readonly string[]> = {
  "Cascadia Code": [cascadiaCode],
  "Fira Code": [firaCode],
  "Google Sans Code": [googleSansCode],
  "IBM Plex Mono": [iBMPlexMono400, iBMPlexMono700],
  Inconsolata: [inconsolata],
  "JetBrains Mono": [jetBrainsMono],
  "Noto Sans Mono": [notoSansMono],
  "Roboto Mono": [robotoMono],
  "Source Code Pro": [sourceCodePro],
  "Space Mono": [spaceMono400, spaceMono700],
  DotGothic16: [dotGothic16],
  VT323: [vT323],
};

const loaded = new Set<string>();

/**
 * 設定の値の書体を読み込む。読めなくても、後ろに続けた既定の書体で書ける。
 * 届いた後の文字幅の測り直しは code-editor.ts が持つ。
 */
export function loadEditorFont(family: string): void {
  const font = editorFontOf(family);
  if (font === undefined) return;
  for (const href of FONT_SHEETS[font.name]) {
    if (loaded.has(href)) continue;
    loaded.add(href);
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    document.head.appendChild(link);
  }
}
