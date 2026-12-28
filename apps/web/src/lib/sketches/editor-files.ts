/** 作品のうち、エディタに当てるファイル (#491 / ADR 0491)。サーバーとエディタの両方が使う。 */

import { DEFAULT_SKETCH_FILES, type SketchFiles } from "@p5stage/shared";

export const EDITOR_CSS_FILE = "editor.css";
export const EDITOR_SCRIPT_FILE = "editor.js";

export interface EditorFiles {
  readonly css: string;
  readonly script: string;
}

export const EMPTY_EDITOR_FILES: EditorFiles = { css: "", script: "" };

export function readEditorFiles(files: SketchFiles): EditorFiles {
  return {
    css: files[EDITOR_CSS_FILE] ?? "",
    script: files[EDITOR_SCRIPT_FILE] ?? "",
  };
}

/** エディタに当てるファイルを持つ作品か。 */
export function hasEditorFiles(files: SketchFiles): boolean {
  return (
    files[EDITOR_CSS_FILE] !== undefined ||
    files[EDITOR_SCRIPT_FILE] !== undefined
  );
}

/** 初めて作るときの中身。ふつうの作品としても動くよう、既定のテンプレートに足す。 */
export const EDITOR_SKETCH_TEMPLATE: SketchFiles = {
  [EDITOR_CSS_FILE]: `#editor .view-line {
  text-shadow: 0 0 12px #ff78a0;
}
`,
  [EDITOR_SCRIPT_FILE]: `// document.title = "My editor";
`,
  ...DEFAULT_SKETCH_FILES,
};
