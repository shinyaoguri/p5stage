/** 作品のうち、エディタに当てるファイル (#491・#1585 / ADR 0491・1585)。サーバーとエディタの両方が使う。 */

import { DEFAULT_SKETCH_FILES, type SketchFiles } from "@p5stage/shared";

export const EDITOR_SETTINGS_FILE = "editor.json";
export const EDITOR_CSS_FILE = "editor.css";
export const EDITOR_SCRIPT_FILE = "editor.js";

export const EDITOR_FILES = [
  EDITOR_SETTINGS_FILE,
  EDITOR_CSS_FILE,
  EDITOR_SCRIPT_FILE,
] as const;

export type EditorFileName = (typeof EDITOR_FILES)[number];

/** この名前の作品は、本人のエディタ全体に効く。大文字と小文字は区別しない。 */
export const BACKSTAGE_TITLE = "backstage";

export const isBackstageTitle = (title: string): boolean =>
  title.trim().toLowerCase() === BACKSTAGE_TITLE;

export interface EditorFiles {
  readonly settings: string;
  readonly css: string;
  readonly script: string;
}

export const EMPTY_EDITOR_FILES: EditorFiles = {
  settings: "",
  css: "",
  script: "",
};

export function readEditorFiles(files: SketchFiles): EditorFiles {
  return {
    settings: files[EDITOR_SETTINGS_FILE] ?? "",
    css: files[EDITOR_CSS_FILE] ?? "",
    script: files[EDITOR_SCRIPT_FILE] ?? "",
  };
}

/** 初めて作るときの中身。ふつうの作品としても動くよう、既定のテンプレートに足す。 */
export const BACKSTAGE_TEMPLATE: SketchFiles = {
  // 開くと、いまの設定が入る。
  [EDITOR_SETTINGS_FILE]: "{}\n",
  [EDITOR_CSS_FILE]: `#editor .view-line {
  text-shadow: 0 0 12px #ff78a0;
}
`,
  [EDITOR_SCRIPT_FILE]: `// Alt+N types noise(). p5stage.editor is the Monaco editor.
// const { editor, monaco } = p5stage;
// editor.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.KeyN, () => {
//   editor.trigger("", "type", { text: "noise()" });
// });
`,
  ...DEFAULT_SKETCH_FILES,
};
