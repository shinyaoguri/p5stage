import ts from "typescript";
import type { ReferenceRow } from "../src/scripts/editor/reference-data";

/** 加工後の global.d.ts をそのまま解析。位置は UTF-16 なのでブラウザの slice に渡せる。 */
export function referenceIndex(content: string): ReferenceRow[] {
  const source = ts.createSourceFile(
    "global.d.ts",
    content,
    ts.ScriptTarget.Latest,
    true
  );
  const groups = new Map<string, ReferenceRow>();
  for (const block of source.statements) {
    if (
      !ts.isModuleDeclaration(block) ||
      block.name.text !== "global" ||
      !block.body ||
      !ts.isModuleBlock(block.body)
    )
      continue;
    for (const fn of block.body.statements) {
      if (!ts.isFunctionDeclaration(fn) || !fn.name) continue;
      const name = fn.name.text;
      const row: ReferenceRow = groups.get(name) ?? [name, [], []];
      row[1].push(fn.getText(source).replace(/\s+/g, " "));
      if (!row[2].length) {
        const doc = ts.getJSDocCommentsAndTags(fn).find(ts.isJSDoc);
        if (doc) row[2] = [doc.getStart(source), doc.getWidth(source)];
      }
      groups.set(name, row);
    }
  }
  return [...groups.values()];
}
