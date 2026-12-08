/**
 * 色の値に色見本とピッカーを出す (Issue #193)。
 *
 * どこに色があるか・数値を色と読んでよいか・選んだ色をどう書き戻すかは
 * color-swatch.ts (Monaco に触れない純ロジック)。ここはその結果を Monaco の形に
 * 直すだけ。
 */

import type { ColorSource } from "./color-sources";
import {
  colorPresentation,
  findColorLiterals,
  usesCustomColorMode,
} from "./color-swatch";
import { monaco } from "./monaco";

/**
 * @param scriptsFor そのモデルが属する作品の、JavaScript のファイルの中身
 *   (そのモデル自身も含む)。属していなければ null。`colorMode` を切り替えているかは
 *   ファイルを跨いで見る (`setup` で切り替え、別のファイルの関数で `fill` する)。
 *   **訊かれるたびに読む** (コピーを持たない)
 */
export function colorSwatchSource(
  scriptsFor: (model: monaco.editor.ITextModel) => readonly string[] | null
): ColorSource {
  return {
    language: "javascript",
    provideColors(model) {
      // 属していないモデルにも空の配列を返す (Monaco の既定の検出に戻さない —
      // color-sources.ts)。
      const scripts = scriptsFor(model);
      if (scripts === null) return [];

      const numeric = !scripts.some(usesCustomColorMode);
      return findColorLiterals(model.getValue(), { numeric }).map(
        (literal) => ({
          range: monaco.Range.fromPositions(
            model.getPositionAt(literal.start),
            model.getPositionAt(literal.end)
          ),
          color: literal.color,
        })
      );
    },
    providePresentations(model, info) {
      // 今そこに書いてある文字を元の書き方として読む。色を選んで書き換えた後も、
      // Monaco は書き換えた範囲を追いかけて渡してくる。
      const text = colorPresentation(
        model.getValueInRange(info.range),
        info.color
      );
      if (text === null) return [];
      return [{ label: text, textEdit: { range: info.range, text } }];
    },
  };
}
