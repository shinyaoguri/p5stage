/**
 * エラーの起きた行の印と、その行への移動 (#1294)。
 *
 * 場所は作品の側から届く値なので、実行したときの中身に実在する行だけを使う。行番号は
 * **実行したときの中身**のもので、その後に上の行が増減するとずれる。中身の同じ行を探して合わせ、
 * 見つからなければ (その行を書き換えたら) 印は付けない。
 */

import type { ConsoleErrorLocation, SketchFiles } from "@p5stage/shared";

import type { monaco } from "./monaco";

/** 同時に残す印の数。フレームごとに違う行で失敗する作品でも、増やし続けない。 */
const MAX_MARKS = 20;

/** 中身が `text` の行のうち、`line` にいちばん近いもの (1 から数える)。無ければ null。 */
export function nearestLine(
  lines: readonly string[],
  text: string,
  line: number
): number | null {
  let nearest: number | null = null;
  for (const [index, current] of lines.entries()) {
    if (current !== text) continue;
    const candidate = index + 1;
    if (
      nearest === null ||
      Math.abs(candidate - line) < Math.abs(nearest - line)
    )
      nearest = candidate;
  }
  return nearest;
}

interface Mark {
  readonly model: monaco.editor.ITextModel;
  readonly decoration: string;
  /** 実行したときの、その行の中身。 */
  readonly text: string;
}

export class ErrorMarks {
  readonly #models: ReadonlyMap<string, monaco.editor.ITextModel>;
  /** 実行した中身の行。使うファイルだけを分ける。 */
  readonly #ranLines = new Map<string, readonly string[]>();
  readonly #marks = new Map<string, Mark>();
  /** 書き換えて消した場所。同じエラーが届き続けても、実行し直すまで付け直さない。 */
  readonly #dismissed = new Set<string>();
  #ran: SketchFiles = {};

  constructor(models: ReadonlyMap<string, monaco.editor.ITextModel>) {
    this.#models = models;
  }

  /** 実行した。前の実行の印は消す。 */
  start(files: SketchFiles): void {
    for (const mark of this.#marks.values()) this.#erase(mark);
    this.#marks.clear();
    this.#dismissed.clear();
    this.#ranLines.clear();
    this.#ran = files;
  }

  /** 印を付ける。実行した中身に無い場所なら false (画面にも場所を出さない)。 */
  mark(location: ConsoleErrorLocation): boolean {
    const key = keyOf(location);
    if (this.#marks.has(key) || this.#dismissed.has(key)) return true;
    const text = this.#ranLine(location);
    if (text === null) return false;

    const model = this.#models.get(location.file);
    const line = this.#currentLine(location, text);
    if (model === undefined || line === null || this.#marks.size >= MAX_MARKS)
      return true;
    const [decoration] = model.deltaDecorations(
      [],
      [
        {
          range: {
            startLineNumber: line,
            startColumn: 1,
            endLineNumber: line,
            endColumn: 1,
          },
          options: {
            isWholeLine: true,
            className: "sketch-error-line",
            marginClassName: "sketch-error-margin",
          },
        },
      ]
    );
    if (decoration !== undefined)
      this.#marks.set(key, { model, decoration, text });
    return true;
  }

  /** 中身が変わった。書き換えた行の印を消す (上に行が増えただけなら、印も一緒に動く)。 */
  sync(): void {
    for (const [key, mark] of this.#marks) {
      const line = markedLine(mark);
      if (line !== null && mark.model.getLineContent(line) === mark.text)
        continue;
      this.#erase(mark);
      this.#marks.delete(key);
      this.#dismissed.add(key);
    }
  }

  /** いまの中身での場所。その行がもう無ければ、元の行番号に近い行。ファイルが無ければ null。 */
  resolve(
    location: ConsoleErrorLocation
  ): { readonly lineNumber: number; readonly column: number } | null {
    const model = this.#models.get(location.file);
    const text = this.#ranLine(location);
    if (model === undefined || text === null) return null;
    const mark = this.#marks.get(keyOf(location));
    const line =
      (mark === undefined ? null : markedLine(mark)) ??
      this.#currentLine(location, text);
    return line === null
      ? { lineNumber: Math.min(location.line, model.getLineCount()), column: 1 }
      : { lineNumber: line, column: Math.max(1, location.column) };
  }

  #ranLine({ file, line }: ConsoleErrorLocation): string | null {
    let lines = this.#ranLines.get(file);
    if (lines === undefined) {
      if (!Object.hasOwn(this.#ran, file)) return null;
      lines = (this.#ran[file] ?? "").split(/\r\n|\r|\n/);
      this.#ranLines.set(file, lines);
    }
    return lines[line - 1] ?? null;
  }

  #currentLine({ file, line }: ConsoleErrorLocation, text: string) {
    const model = this.#models.get(file);
    if (model === undefined) return null;
    return nearestLine(model.getLinesContent(), text, line);
  }

  #erase(mark: Mark): void {
    if (!mark.model.isDisposed())
      mark.model.deltaDecorations([mark.decoration], []);
  }
}

function markedLine({ model, decoration }: Mark): number | null {
  if (model.isDisposed()) return null;
  return model.getDecorationRange(decoration)?.startLineNumber ?? null;
}

function keyOf({ file, line }: ConsoleErrorLocation): string {
  return `${line}:${file}`;
}
