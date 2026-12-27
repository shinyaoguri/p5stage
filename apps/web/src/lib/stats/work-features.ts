/**
 * 作品の特徴を、研究用の記録に付ける区間に丸める (#1342 / ADR 0815 決定 2・3)。
 *
 * コードはブラウザの中で数えるだけで、送るのは区間の名前だけ。行数や描画方式は作品の難しさを表さない。
 */

import {
  ASSET_MANIFEST_FILE,
  type ResearchLogValues,
  type SketchFiles,
} from "@p5stage/shared";

type Open = ResearchLogValues<"open">;
export type WorkFeatures = Pick<
  Open,
  "lines" | "files" | "renderer" | "assets" | "history" | "origin"
>;

/** 境を超えない最大の区間の名前を返す。`steps` は下限の大きい順。 */
function band<T>(value: number, steps: readonly [number, T][], least: T): T {
  return steps.find(([from]) => value >= from)?.[1] ?? least;
}

function lineCount(text: string): number {
  return text.split("\n").filter((line) => line.trim() !== "").length;
}

/** `createCanvas` の書き方から分かる描画方式。変数で渡すなど、読めない書き方は `unknown`。 */
function rendererOf(code: string): WorkFeatures["renderer"] {
  if (/\bcreateCanvas\s*\([^;]*\bWEBGL2?\b/.test(code)) return "webgl";
  if (/\bcreateCanvas\s*\(/.test(code)) return "2d";
  return "unknown";
}

export function workFeatures(input: {
  readonly files: SketchFiles;
  readonly revisions: number;
  readonly remix: boolean;
}): WorkFeatures {
  const code = Object.entries(input.files).filter(
    ([name]) => name !== ASSET_MANIFEST_FILE
  );
  const texts = code.map(([, text]) => text);
  const lines = texts.reduce((sum, text) => sum + lineCount(text), 0);
  return {
    lines: band<WorkFeatures["lines"]>(
      lines,
      [
        [500, "500-"],
        [200, "200-499"],
        [100, "100-199"],
        [50, "50-99"],
      ],
      "0-49"
    ),
    files: band<WorkFeatures["files"]>(
      code.length,
      [
        [5, "5-"],
        [2, "2-4"],
      ],
      "1"
    ),
    renderer: rendererOf(texts.join("\n")),
    assets: ASSET_MANIFEST_FILE in input.files ? "some" : "none",
    history: band<WorkFeatures["history"]>(
      input.revisions,
      [
        [50, "50-"],
        [10, "10-49"],
        [2, "2-9"],
      ],
      "1"
    ),
    origin: input.remix ? "remix" : "original",
  };
}

/** 最新からいくつ前の版か。 */
export function revisionBack(
  back: number
): ResearchLogValues<"revision">["back"] {
  return band<ResearchLogValues<"revision">["back"]>(
    back,
    [
      [50, "50-"],
      [10, "10-49"],
      [5, "5-9"],
      [2, "2-4"],
      [1, "1"],
    ],
    "latest"
  );
}
