import { DomUtils, parseDocument } from "htmlparser2";

type Node = ReturnType<typeof parseDocument>["children"][number];

const OMIT = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "iframe",
  "nav",
  "footer",
  "dialog",
  "button",
  "form",
  "select",
  "textarea",
]);

function escapeText(text: string): string {
  return text.replace(/[\\*_`[\]<>]/g, "\\$&");
}

/** コードの中に同じ長さの区切りがあっても途中で閉じない。 */
function codeSpan(text: string, block: boolean): string {
  let width = block ? 3 : 1;
  for (const run of text.matchAll(/`+/g)) {
    width = Math.max(width, run[0].length + 1);
  }
  const fence = "`".repeat(width);
  if (block)
    return fence + "\n" + text + (text.endsWith("\n") ? "" : "\n") + fence;
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return fence + pad + text + pad + fence;
}

/**
 * main の外の共通メニュー・フッターは読まない。main 内の header は作品や
 * スタジオの題を含むので残す。カード内の見出しと作者はリンク 1 個の名前にまとめる。
 */
export function pageMarkdown(html: string): string {
  const doc = parseDocument(html);
  const main = DomUtils.findOne((el) => el.name === "main", doc.children);
  if (!main) return "";

  const blocks: string[] = [];
  let line = "";
  let prefix = "";
  function flush() {
    const value = line.trim();
    if (value) blocks.push(prefix + value);
    line = "";
    prefix = "";
  }

  function visit(node: Node, inline = false): void {
    if (node.type === "text") {
      line += escapeText(node.data.replace(/\s+/g, " "));
      return;
    }
    if (node.type !== "tag") return;

    const { name, attribs, children } = node;
    if (
      OMIT.has(name) ||
      "data-markdown-ignore" in attribs ||
      "hidden" in attribs ||
      attribs["aria-hidden"] === "true" ||
      "inert" in attribs
    )
      return;
    if (name === "pre") {
      flush();
      blocks.push(codeSpan(DomUtils.textContent(node), true));
      return;
    }
    if (name === "code") {
      line += codeSpan(DomUtils.textContent(node), false);
      return;
    }
    if (name === "br") {
      line += inline ? " " : "\n";
      return;
    }
    if (name === "a" && attribs.href) {
      const before = line;
      line = "";
      for (const child of children) {
        visit(child, true);
        line += " ";
      }
      const label = line.trim().replace(/\s+/g, " ");
      const href = attribs.href.replace(/[\s()<>\\]/g, (c) =>
        encodeURIComponent(c).replace("(", "%28").replace(")", "%29")
      );
      const gap = before.endsWith(")") ? " " : "";
      line = before + (label ? gap + "[" + label + "](" + href + ")" : "");
      return;
    }
    if (name === "time" && line) line += " ";
    const heading = /^h[1-6]$/.test(name);
    const block =
      heading ||
      /^(p|div|section|article|header|ul|ol|li|dt|dd|tr|blockquote)$/.test(
        name
      );
    if (block && !inline && name !== "dd") {
      flush();
      if (heading) prefix = "#".repeat(Number(name[1])) + " ";
      if (name === "li" || name === "dt") prefix = "- ";
    }
    for (const child of children)
      visit(child, inline || heading || name === "li");
    if (block && !inline && name !== "dt") flush();
    else if (block || name === "td" || name === "th") line += " ";
  }

  visit(main);
  flush();
  return blocks.join("\n\n") + "\n";
}
