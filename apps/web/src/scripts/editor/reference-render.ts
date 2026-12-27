/** p5.js の資料の本文を DOM に組む (#1378)。説明文はすべて文字として入れる。 */
import type { Signature } from "./reference-data";
import type { Block, Inline } from "./reference-doc";
import { monaco } from "./monaco";

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  add(node, ...children);
  return node;
}

/** 子を後ろに足す。文字は文字のまま入る。 */
export function add(parent: Node, ...children: (Node | string)[]): void {
  for (const child of children)
    parent.appendChild(
      typeof child === "string" ? document.createTextNode(child) : child
    );
}

export function inline(content: readonly Inline[]): Node[] {
  return content.map((part) => {
    if (part.kind === "text") return document.createTextNode(part.text);
    if (part.kind !== "link") return element("code", "", part.text);
    const anchor = element("a", "", part.text);
    anchor.href = part.href;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    return anchor;
  });
}

export function block(item: Block, name: string): HTMLElement {
  if (item.kind === "paragraph")
    return element("p", "", ...inline(item.content));
  if (item.kind === "list")
    return element(
      "ul",
      "",
      ...item.items.map((entry) => element("li", "", ...inline(entry)))
    );
  return codeBlock(item.text, name);
}

/** `fill(gray, [alpha])`。公式の資料と同じく、省ける引数を角括弧で囲む。 */
export function signature(name: string, [parameters]: Signature): HTMLElement {
  const code = element("code", "", element("b", "", name), "(");
  parameters.forEach(([parameter], index) => {
    const optional = parameter.endsWith("?");
    const label = element("var", "", parameter.replace(/\?$/, ""));
    if (index > 0) add(code, ", ");
    add(code, ...(optional ? ["[", label, "]"] : [label]));
  });
  add(code, ")");
  return code;
}

export interface Parameter {
  readonly name: string;
  readonly types: readonly string[];
  readonly optional: boolean;
}

/** すべての呼び方の引数を、最初に出てくる順に 1 度ずつ並べる。 */
export function parametersOf(signatures: readonly Signature[]): Parameter[] {
  const found = new Map<string, Parameter>();
  for (const [parameters] of signatures) {
    for (const [raw, type] of parameters) {
      const name = raw.replace(/^\.\.\.|\?$/g, "");
      const known = found.get(name);
      found.set(name, {
        name,
        types: [...new Set([...(known?.types ?? []), ...type.split(" | ")])],
        optional: raw.endsWith("?") || known?.optional === true,
      });
    }
  }
  return [...found.values()];
}

/** JavaScript の字句の定義は遅れて届く。届くまで待たせ、届かなければ色を付けずに出す。 */
export async function loadTokenizer(): Promise<void> {
  try {
    await monaco.editor.colorize("", "javascript", {});
  } catch {
    // 色が無くても読める。
  }
}

/** エディタと同じ字句の分け方で色を付ける。`name` はいま読んでいる関数。 */
function codeBlock(text: string, name: string): HTMLElement {
  const tokens = monaco.editor.tokenize(text, "javascript");
  const code = element("code");
  text.split("\n").forEach((line, index) => {
    const row = element("span");
    row.dataset.line = "";
    row.style.setProperty("--indent", String(/^ */.exec(line)![0].length));
    const parts = tokens[index] ?? [];
    let start = 0;
    parts.forEach((token, order) => {
      const end = parts[order + 1]?.offset ?? line.length;
      const value = line.slice(start, end);
      start = end;
      const kind = token.type.split(".")[0];
      if (kind === "identifier" && value === name)
        add(row, element("mark", "", value));
      else if (/^(comment|keyword|string|regexp|number|type)$/.test(kind!)) {
        const span = element("span", "", value);
        span.dataset.token = kind;
        add(row, span);
      } else add(row, value);
    });
    add(row, line.slice(start), "\n");
    add(code, row);
  });
  return element("pre", "", code);
}
