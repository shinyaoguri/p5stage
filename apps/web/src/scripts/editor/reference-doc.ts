/**
 * p5.js の型定義の説明文 (JSDoc) を、読む順に組み直せる形へ分ける (#1378)。DOM には触らない。
 *
 * 説明文は第三者の文章なので、HTML としては扱わない。読みにくくするだけのタグを外し、残りは文字の
 * まま渡す。リンクは加工済みの公式の資料 (`vite/p5-reference-links.ts`) だけを有効にする。
 */

export type Inline =
  | { readonly kind: "text" | "code"; readonly text: string }
  | { readonly kind: "link"; readonly text: string; readonly href: string };

export type Block =
  | { readonly kind: "paragraph"; readonly content: readonly Inline[] }
  | { readonly kind: "list"; readonly items: readonly (readonly Inline[])[] }
  | { readonly kind: "code"; readonly text: string };

export interface ReferenceDoc {
  /** 最初の段落。何をする関数かが 1 文で書いてある。 */
  readonly summary: readonly Inline[];
  readonly blocks: readonly Block[];
  /** 引数の名前 → 説明。 */
  readonly parameters: ReadonlyMap<string, readonly Inline[]>;
  readonly returns: readonly Inline[];
}

export function parseReference(text: string): ReferenceDoc {
  const first = text.search(/^@(?:param|returns?)\b/m);
  const blocks = parseBlocks(first < 0 ? text : text.slice(0, first));
  const parameters = new Map<string, readonly Inline[]>();
  let returns: readonly Inline[] = [];
  const tags = first < 0 ? [] : text.slice(first).split(/^(?=@\w)/m);
  for (const entry of tags) {
    const param = /^@param\s+(\S+)\s*([\s\S]*)$/.exec(entry);
    if (param) {
      const content = parseInline(param[2]!);
      if (content.length > 0 && !parameters.has(param[1]!))
        parameters.set(param[1]!, content);
    } else {
      const found = /^@returns?\s+([\s\S]*)$/.exec(entry);
      if (found) returns = parseInline(found[1]!);
    }
  }
  const [head, ...rest] = blocks;
  return head?.kind === "paragraph"
    ? { summary: head.content, blocks: rest, parameters, returns }
    : { summary: [], blocks, parameters, returns };
}

/**
 * 複数行のバッククォートはコード例、単一行は文中の語。閉じ忘れがある説明では、その先の文章が
 * まるごとコードに化けるので、単一行だけを文中の語として読む。
 */
function parseBlocks(text: string): Block[] {
  const unbalanced = text.split("`").length % 2 === 0;
  const blocks: Block[] = [];
  let prose = "";
  const flush = () => {
    for (const part of prose.split(/\n\s*\n/)) blocks.push(...parseProse(part));
    prose = "";
  };
  let start = 0;
  for (const match of text.matchAll(
    unbalanced ? /`([^`\n]+)`/g : /`([^`]+)`/g
  )) {
    prose += text.slice(start, match.index);
    if (match[1]!.includes("\n")) {
      flush();
      blocks.push({ kind: "code", text: indentCode(match[1]!.trim()) });
    } else prose += match[0];
    start = match.index + match[0].length;
  }
  prose += text.slice(start);
  flush();
  return blocks;
}

function parseProse(text: string): Block[] {
  const [lead, ...items] = text.trim().split(/^\s*[-*] +/m);
  const content = parseInline(lead!);
  const blocks: Block[] =
    content.length > 0 ? [{ kind: "paragraph", content }] : [];
  if (items.length > 0)
    blocks.push({ kind: "list", items: items.map(parseInline) });
  return blocks;
}

const REFERENCE_LINK = String.raw`\[([^\]\n]+)\]\((https:\/\/p5js\.org\/reference\/[\w./-]+)\)`;

function parseInline(text: string): Inline[] {
  const plain = text
    .split(/(`[^`]*`)/)
    .map((part, index) => (index % 2 === 1 ? part : stripTags(part)))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  const content: Inline[] = [];
  let start = 0;
  const push = (value: string) => {
    if (value) content.push({ kind: "text", text: value });
  };
  for (const match of plain.matchAll(
    new RegExp("`([^`]+)`|" + REFERENCE_LINK, "g")
  )) {
    push(plain.slice(start, match.index));
    content.push(
      match[1] !== undefined
        ? { kind: "code", text: match[1] }
        : {
            kind: "link",
            text: match[2]!.replace(/`/g, ""),
            href: match[3]!,
          }
    );
    start = match.index + match[0].length;
  }
  push(plain.slice(start));
  return content;
}

/**
 * 文を飾るだけのタグを外す。`<div>` のように、文が話題にしているタグは残す。
 * 画像は公式サイトの相対パスなので、ここでは出せない。
 */
function stripTags(text: string): string {
  return text
    .replace(/<code>([^<`]*)<\/code>/gi, "`$1`")
    .replace(/^\s*<\/?div>\s*/gim, "")
    .replace(/<sup>/gi, "^")
    .replace(/<\/?(?:a|em|strong|b|i|var|sup|p|br|img)(?:\s[^<>]*)?\/?>/gi, "");
}

const STRING_OR_COMMENT =
  /\/\/.*|\/\*.*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;

/**
 * コード例の字下げを、括弧の深さから戻す。型定義に書き出された時点で行頭の空白が落ちている。
 * 1 行で開いた括弧は、いくつあっても 1 段と数える。
 */
export function indentCode(code: string): string {
  const lines = code.split("\n");
  if (lines.some((line) => /^\s+\S/.test(line))) return code;
  /** 開いたままの括弧があった行。 */
  const open: number[] = [];
  return lines
    .map((line, index) => {
      const brackets = line.replace(STRING_OR_COMMENT, "").replace(/\s/g, "");
      const closing = /^[)\]}]*/.exec(brackets)![0].length;
      const outer = open.slice(0, Math.max(0, open.length - closing));
      const chained = /^\.\w/.test(line) ? 1 : 0;
      const depth = new Set(outer).size + chained;
      for (const char of brackets) {
        if ("([{".includes(char)) open.push(index);
        else if (")]}".includes(char)) open.pop();
      }
      return line === "" ? "" : "  ".repeat(depth) + line;
    })
    .join("\n");
}
