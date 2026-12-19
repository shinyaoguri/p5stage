import { DEFAULT_SKETCH_FILES, ENTRY_FILE } from "@p5stage/shared";

import { getJavaScriptWorker, type monaco } from "./monaco";
import { fromP5 } from "./reference-data";

export type Editor = monaco.editor.IStandaloneCodeEditor;
export type Models = ReadonlyMap<string, monaco.editor.ITextModel>;

/** 独自の HTML や旧版の実行環境を、補完の型だけで既定版とみなさない。 */
export function knownVersion(models: Models): boolean {
  return (
    models.get(ENTRY_FILE)?.getValue() === DEFAULT_SKETCH_FILES[ENTRY_FILE]
  );
}

/** カーソルが関数名か同じ行の引数にあるとき、呼び出し先を Worker に照会する。 */
export function followReference(
  editor: Editor,
  models: Models,
  names: ReadonlySet<string>,
  show: (name: string) => void
) {
  let generation = 0;
  let timer: number | undefined;
  function invalidate() {
    generation++;
    window.clearTimeout(timer);
  }
  async function lookup(id: number) {
    const model = editor.getModel();
    const position = editor.getPosition();
    if (
      !model ||
      !position ||
      editor.inComposition ||
      model.getLanguageId() !== "javascript" ||
      !knownVersion(models)
    )
      return;
    const line = model.getLineContent(position.lineNumber);
    const cursor = position.column - 1;
    const word = model.getWordAtPosition(position);
    const end = word ? word.endColumn - 1 : cursor;
    const match = /([a-zA-Z_$][\w$]*)\s*\([^()]*$/.exec(
      line.slice(0, end) + (line.slice(end).match(/^\s*\(/)?.[0] ?? "")
    );
    const name = match?.[1];
    if (
      !match ||
      !name ||
      !names.has(name) ||
      /\.\s*$/.test(line.slice(0, match.index))
    )
      return;
    const offset = model.getOffsetAt({
      lineNumber: position.lineNumber,
      column: match.index + 1,
    });
    const scripts = [...models.values()].filter(
      (m) => m.getLanguageId() === "javascript"
    );
    const versions = scripts.map((m) => m.getVersionId());
    const current = () =>
      id === generation &&
      !editor.inComposition &&
      editor.getModel() === model &&
      scripts.every(
        (m, i) => !m.isDisposed() && m.getVersionId() === versions[i]
      );
    try {
      const workerFor = await getJavaScriptWorker();
      if (!current()) return;
      // 別タブの同名関数も含めて判定する。
      const worker = await workerFor(...scripts.map((m) => m.uri));
      if (!current()) return;
      const definitions = await worker.getDefinitionAtPosition(
        model.uri.toString(),
        offset
      );
      if (current() && fromP5(definitions)) show(name);
    } catch {
      // 補完の起動前・再起動中は手動で読んでいる資料を保つ。
    }
  }
  function schedule() {
    invalidate();
    const id = generation;
    if (!editor.inComposition)
      timer = window.setTimeout(() => void lookup(id), 120);
  }
  const subscriptions = [
    editor.onDidChangeCursorPosition(schedule),
    editor.onDidChangeModel(schedule),
    editor.onDidChangeModelContent(schedule),
    editor.onDidCompositionStart(invalidate),
    editor.onDidCompositionEnd(schedule),
  ];
  schedule();
  return {
    invalidate,
    dispose() {
      invalidate();
      for (const subscription of subscriptions) subscription.dispose();
    },
  };
}
