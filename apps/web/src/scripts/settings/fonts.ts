/**
 * エディタで選べる書体 (#1377)。どれも自分のオリジンから配る (ADR 0048)。
 *
 * 持っていない文字 (日本語など) は、後ろに続ける既定の書体 (M PLUS 1 Code) で出す。
 * 読み込みは font-loader.ts が持つ。ここはサーバーでも読むので、書体の CSS を取り込まない
 * (取り込むと、選んでいない人のページにも `@font-face` の宣言が入る)。
 */

import { DEFAULT_FONT_FAMILY } from "./definitions";

/** 既定の書体の名前。どのページも読むので (BaseLayout.astro)、下の表には入れない。 */
export const DEFAULT_FONT_NAME = "M PLUS 1 Code";

/** `name` は一覧に出す名前 (書体の名前なので訳さない)、`face` は `@font-face` の名前。 */
export const EDITOR_FONTS = [
  { name: "Cascadia Code", face: "Cascadia Code Variable" },
  { name: "Fira Code", face: "Fira Code Variable" },
  { name: "Google Sans Code", face: "Google Sans Code Variable" },
  { name: "IBM Plex Mono", face: "IBM Plex Mono" },
  { name: "Inconsolata", face: "Inconsolata Variable" },
  { name: "JetBrains Mono", face: "JetBrains Mono Variable" },
  { name: "Noto Sans Mono", face: "Noto Sans Mono Variable" },
  { name: "Roboto Mono", face: "Roboto Mono Variable" },
  { name: "Source Code Pro", face: "Source Code Pro Variable" },
  { name: "Space Mono", face: "Space Mono" },
  { name: "DotGothic16", face: "DotGothic16" },
  { name: "VT323", face: "VT323" },
] as const satisfies readonly { name: string; face: string }[];

export type EditorFont = (typeof EDITOR_FONTS)[number];

/** その書体を選んだときの設定の値。 */
export function familyOf(font: EditorFont): string {
  return `"${font.face}", ${DEFAULT_FONT_FAMILY}`;
}

/** 設定の値が、配っている書体のどれか。端末の書体を打ってあるときは undefined。 */
export function editorFontOf(family: string): EditorFont | undefined {
  return EDITOR_FONTS.find((font) => familyOf(font) === family);
}
