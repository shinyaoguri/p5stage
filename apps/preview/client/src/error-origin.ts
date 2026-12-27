/**
 * 作品のエラーが、作者のどのファイルの何行目で起きたかを求める (#1294)。
 *
 * ブリッジ (スケッチの文書の中のスクリプト) はスタックの文字列と `error` イベントの URL を
 * そのまま渡してくる。それを作者のファイル名に直すのは、配り先の URL を知っているランナーの役目。
 */

import type { ConsoleErrorInfo } from "@p5stage/shared";

/** ブリッジが送ってくるエラーの素材。中身はスケッチの側から来るので、型は確かめてから使う。 */
export interface RawError {
  readonly summary: string;
  readonly stack: string;
  readonly url: string;
  readonly line: number;
  readonly column: number;
}

interface Frame {
  readonly url: string;
  readonly line: number;
  readonly column: number;
}

export function parseRawError(value: unknown): RawError | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.summary !== "string") return null;
  return {
    summary: raw.summary,
    stack: typeof raw.stack === "string" ? raw.stack : "",
    url: typeof raw.url === "string" ? raw.url : "",
    line: typeof raw.line === "number" ? raw.line : 0,
    column: typeof raw.column === "number" ? raw.column : 0,
  };
}

/**
 * スタックの呼び出し元を上から並べる。書式は規格に無く、Chrome は
 * `at draw (URL:行:列)`、Firefox と Safari は `draw@URL:行:列`。
 */
function parseFrames(stack: string): Frame[] {
  const frames: Frame[] = [];
  for (const text of stack.split("\n")) {
    const match =
      /(?:^|[\s(@])([a-z][a-z\d+.-]*:[^\s()]+?):(\d+):(\d+)\)?$/i.exec(
        text.trim()
      );
    if (match === null) continue;
    frames.push({
      url: match[1] as string,
      line: Number(match[2]),
      column: Number(match[3]),
    });
  }
  return frames;
}

/**
 * 作者のファイルのうち、いちばん内側の呼び出しを選ぶ。p5.js などのライブラリの中で投げられた
 * エラーでも、作者が直せるのはそれを呼んだ行なので。構文エラーはスタックに場所が無く、
 * `error` イベントの URL だけが頼りになる。
 *
 * `index.html` に直に書いたスクリプトの行は求めない。文書を組み立てるときに前へ差し込みがあり、
 * 作者が見ている行番号と合わないため、文だけを出す。
 *
 * @param fileNames 配り先の URL → ファイル名
 */
export function locateError(
  raw: RawError,
  fileNames: ReadonlyMap<string, string>
): ConsoleErrorInfo {
  for (const { url, line, column } of [...parseFrames(raw.stack), raw]) {
    const file = fileNames.get(url);
    if (file !== undefined && line > 0) {
      return { summary: raw.summary, location: { file, line, column } };
    }
  }
  return { summary: raw.summary, location: null };
}
