/**
 * スケッチの解説 (#1403)。スケッチのファイルの 1 つ `README.md` をそのまま使う。
 *
 * 別の置き場を作らないので、Gist に残り、版の履歴にも派生にも付いていく。GitHub の Gist の
 * 画面でも同じ文章が読める。
 */

import type { SketchFiles } from "@p5stage/shared";

/** 解説を書くファイル。 */
export const README_FILE = "README.md";

/**
 * 解説として扱うファイルの名前。無ければ null。Gist から来た作品は `readme.md` のように
 * 書いていることがあるので、`README.md` が無ければ大文字と小文字の違いを無視して探す。
 */
export function readmeName(names: readonly string[]): string | null {
  if (names.includes(README_FILE)) return README_FILE;
  const wanted = README_FILE.toLowerCase();
  return names.find((name) => name.toLowerCase() === wanted) ?? null;
}

/** 解説の本文。無いか、空白だけなら null。 */
export function readmeText(files: SketchFiles): string | null {
  const name = readmeName(Object.keys(files));
  const text = name === null ? "" : (files[name] ?? "");
  return text.trim() === "" ? null : text;
}
