/** 呼び方 1 つ。引数の名前は、省けるものに `?`、いくつでも渡せるものに `...` が付く。 */
export type Signature = [
  parameters: [name: string, type: string][],
  returns: string,
];

/** 索引は補完と同じ文字列の位置を持つ。説明そのものは重複して配らない。 */
export type ReferenceRow = [
  name: string,
  signatures: Signature[],
  comment: [] | [start: number, length: number],
  /** p5 の分類 (`Shape/2D Primitives`)。注記の無い関数は空。 */
  section: string,
];

export const GLOBAL_TYPES = "file:///node_modules/p5/types/global.d.ts";

export function description(source: string, span: ReferenceRow[2]): string {
  if (span.length === 0) return "";
  const [start, length] = span;
  const raw = source.slice(start, start + length);
  if (!raw.startsWith("/**") || !raw.endsWith("*/"))
    throw new Error("資料と型定義が一致しません");
  return raw
    .slice(3, -2)
    .replace(/^[ \t]*\* ?/gm, "")
    .trim();
}

export function searchReference(
  rows: readonly ReferenceRow[],
  text: string
): ReferenceRow[] {
  const query = text.trim().toLowerCase();
  const rank = (name: string) =>
    name.toLowerCase() === query
      ? 0
      : name.toLowerCase().startsWith(query)
        ? 1
        : 2;
  return rows
    .filter(([name]) => name.toLowerCase().includes(query))
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
}

export function fromP5(
  definitions: readonly { fileName: string }[] | undefined
): boolean {
  return (
    !!definitions?.length &&
    definitions.every((d) => d.fileName === GLOBAL_TYPES)
  );
}
