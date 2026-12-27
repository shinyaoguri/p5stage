import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import ts from "typescript";
import type {
  ReferenceRow,
  Signature,
} from "../src/scripts/editor/reference-data";

/** 名前 → p5 の分類 (`Shape/2D Primitives`)。 */
export type Sections = ReadonlyMap<string, string>;

/**
 * 加工後の global.d.ts をそのまま解析する。位置は UTF-16 なのでブラウザの slice に渡せる。
 * 分類は型定義には残っていないので、`collectSections` が読んだものを添える。
 */
export function referenceIndex(
  content: string,
  sections: Sections = new Map()
): ReferenceRow[] {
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
      const row: ReferenceRow = groups.get(name) ?? [
        name,
        [],
        [],
        sections.get(name) ?? "",
      ];
      const signature = signatureOf(fn, source);
      // 戻り値の型違いを落とした上流の宣言には、同じ形が並ぶものがある。
      if (!row[1].some((known) => isDeepStrictEqual(known, signature)))
        row[1].push(signature);
      if (!row[2].length) {
        const doc = ts.getJSDocCommentsAndTags(fn).find(ts.isJSDoc);
        if (doc) row[2] = [doc.getStart(source), doc.getWidth(source)];
      }
      groups.set(name, row);
    }
  }
  return [...groups.values()];
}

function signatureOf(
  fn: ts.FunctionDeclaration,
  source: ts.SourceFile
): Signature {
  const type = (node: ts.TypeNode | undefined) =>
    (node?.getText(source) ?? "any")
      .replace(/\s+/g, " ")
      // `typeof P5.WEBGL` は定数の名前、`P5.Color` は公式の資料の書き方 (p5.Color) にする。
      .replace(/\btypeof P5\.(?=[A-Z][A-Z0-9_]*\b)/g, "")
      .replace(/\bP5\./g, "p5.");
  return [
    fn.parameters.map((parameter) => [
      (parameter.dotDotDotToken ? "..." : "") +
        parameter.name.getText(source) +
        (parameter.questionToken ? "?" : ""),
      type(parameter.type),
    ]),
    type(fn.type),
  ];
}

/**
 * 公式の資料と同じ分類を、p5 のコードに残っている `@module` / `@submodule` から読む (#1378)。
 *
 * 注記はファイルの先頭にあり、その後ろの `@method` に効く。束ねられたファイル
 * (`rendering-<hash>.js`) には複数の分類が続くので、分かれたままのファイルを優先し、
 * 小分類の無いものは後に回す。注記の無い関数 (シェーダーの型など) は載せない。
 */
export function collectSections(packageDirectory: string): Sections {
  const dist = join(packageDirectory, "dist");
  const found = new Map<string, { section: string; rank: number }>();
  const files = (readdirSync(dist, { recursive: true }) as string[])
    .filter((file) => file.endsWith(".js") && !/^app\.(node\.)?js$/.test(file))
    .sort();
  for (const file of files) {
    let module = "";
    let submodule = "";
    const text = readFileSync(join(dist, file), "utf8");
    for (const [comment] of text.matchAll(/\/\*\*[\s\S]*?\*\//g)) {
      const tag = (name: string) =>
        new RegExp(`\\*\\s*@${name}[ \\t]+(.+?)\\s*(?:\\*/)?$`, "m").exec(
          comment
        )?.[1] ?? "";
      if (tag("module")) {
        module = tag("module");
        submodule = tag("submodule");
      }
      const name = tag("method").match(/^[\w$]+/)?.[0];
      const owner = tag("for") || "p5";
      if (!name || !module || owner !== "p5") continue;
      const sub = tag("submodule") || submodule;
      const rank = (/[\\/]/.test(file) ? 0 : 1) + (sub ? 0 : 2);
      const known = found.get(name);
      if (!known || rank < known.rank)
        found.set(name, { section: `${module}/${sub}`, rank });
    }
  }
  return new Map([...found].map(([name, { section }]) => [name, section]));
}
