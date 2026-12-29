/** `editor.json` に書ける、パネルに無い設定の表 (settings/monaco-settings.ts) を、Monaco から作る。 */

import { monacoSettingTable } from "../settings/monaco-settings";
import { monaco } from "./monaco";

/** パネルに出さない、Monaco の既定から替えてあるもの。`editor.json` に書けば変えられる。 */
export const MONACO_DEFAULTS = {
  minimap: { enabled: false },
  // 作品へポインタを動かすだけで色見本のパネルが開き、隣の実行面を覆うのを防ぐ。
  colorDecoratorsActivatedOn: "click",
  renderLineHighlight: "all",
  // スケッチの上に重ねるので、文字以外の塗りはできるだけ描かない。
  glyphMargin: false,
  hideCursorInOverviewRuler: true,
  overviewRulerBorder: false,
} as const satisfies monaco.editor.IEditorOptions;

export const MONACO_SETTINGS = monacoSettingTable(
  Object.values(monaco.editor.EditorOptions),
  MONACO_DEFAULTS
);
