/**
 * 自前の色見本を Monaco へ登録する入口 (Issue #193)。
 *
 * completion-sources.ts (補完の入口) と並ぶもの。色見本は補完と形が違う (位置を訊かれて
 * 候補を返すのではなく、ファイル全体の色の場所を返し、ピッカーで選んだ色を文字に
 * 直す) ので、入口を分けてある。`registerColorProvider` を呼ぶのはこのファイルだけにする。
 *
 * 色の出どころ (供給元) を足すときは、`ColorSource` を 1 つ書いて code-editor.ts の
 * 一覧に並べる。登録と破棄はここがまとめて受け持つ。
 *
 * **登録すると、その言語では Monaco の既定の色の検出が止まる。** Monaco は全言語に
 * 既定の検出 (文字列やコメントの中の `#ff0000`・`rgb(…)` を検出する) を持っていて、
 * エディタ設定の `defaultColorDecorators` が既定の `"auto"` なら、**ほかの供給元が
 * 配列を返したモデルでは既定の検出を使わない** (0.58 の `colorPicker/browser/color.js`)。
 * 自前の供給元が文字列の色も検出するのはこのためで、二重にも出ない。供給元は、
 * 出すものが無くても空の配列を返すこと (返さないと、そのモデルだけ既定の検出に戻る)。
 */

import { monaco } from "./monaco";

/** 色見本の出どころ 1 つ。 */
export interface ColorSource {
  /** 働く言語 (Monaco の言語 ID)。 */
  readonly language: string;
  /**
   * そのモデルの色の場所と色。出すものが無ければ空の配列。
   *
   * Monaco が編集のたびに (少し間を置いて) 訊きに来る。
   */
  provideColors(
    model: monaco.editor.ITextModel
  ): monaco.languages.IColorInformation[];
  /**
   * ピッカーで選んだ色を、その場所に書く文字。書けなければ空の配列。
   *
   * ピッカーを開いたときと、色を動かすたびに訊かれる。書き換えるのは、選び終えた
   * (つまみを離した・見出しを押した) ときだけ。
   */
  providePresentations(
    model: monaco.editor.ITextModel,
    color: monaco.languages.IColorInformation
  ): monaco.languages.IColorPresentation[];
}

/** 供給元をまとめて登録する。返り値を破棄すると全部外れる。 */
export function registerColorSources(
  sources: readonly ColorSource[]
): monaco.IDisposable {
  const registrations = sources.map((source) =>
    monaco.languages.registerColorProvider(source.language, {
      provideDocumentColors: (model) => source.provideColors(model),
      provideColorPresentations: (model, color) =>
        source.providePresentations(model, color),
    })
  );

  return {
    dispose: () => {
      for (const registration of registrations) registration.dispose();
    },
  };
}
