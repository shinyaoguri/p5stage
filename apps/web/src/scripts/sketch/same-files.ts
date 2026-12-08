/**
 * 2 つのファイル一式が同じ中身か (#334)。
 *
 * サムネイルは「最後に実行した中身」の描画で、それを付ける先は「保存が送った中身」の版。
 * 実行した後に書き換えて実行せずに保存すると両者が食い違うので、撮る前にここで比べる。
 */

import type { SketchFiles } from "@p5stage/shared";

/**
 * ファイル名の集合と、それぞれの中身がすべて一致すれば true。
 *
 * **並びは見ない。** `SketchFiles` は名前 → 中身の表で、ランナーも保存先もファイルを
 * 名前で引く。並びはエディタがモデルを持った順に過ぎず、同じ中身を実行しても保存しても
 * 描画は変わらない。
 */
export function sameSketchFiles(a: SketchFiles, b: SketchFiles): boolean {
  const names = Object.keys(a);
  if (names.length !== Object.keys(b).length) return false;
  // 数が同じで、a の名前がすべて b にあれば、名前の集合も同じ。`in` ではなく
  // 自前の持ち物かを見る (`constructor` のような名前のファイルを取り違えない)。
  return names.every((name) => Object.hasOwn(b, name) && a[name] === b[name]);
}
