import { editorMessages } from "../../lib/i18n/editor";
import { pageLocale } from "../ui/page-locale";
import { P5_VERSION } from "@p5stage/shared";

import {
  description,
  GLOBAL_TYPES,
  searchReference,
  type ReferenceRow,
} from "./reference-data";
import {
  followReference,
  knownVersion,
  type Editor,
  type Models,
} from "./reference-follow";

const t = editorMessages(pageLocale());

let index: readonly ReferenceRow[] | undefined;

/** 本文は文字列として扱い、加工済みの公式リファレンスへのリンクだけを有効にする。 */
function renderDescription(container: HTMLElement, text: string) {
  const content = document.createDocumentFragment();
  let start = 0;
  // JSDoc の単一行は文中の語、複数行はコード例。HTML は文字のまま残す。
  const token =
    /`([^`]+)`|\[([^\]\n]+)\]\((https:\/\/p5js\.org\/reference\/[\w./-]+)\)/g;
  const prose = (value: string) =>
    document.createTextNode(value.replace(/([^\n])\n(?=[^\n@])/g, "$1 "));
  for (const match of text.matchAll(token)) {
    content.appendChild(prose(text.slice(start, match.index)));
    if (match[1] !== undefined) {
      const code = document.createElement(
        match[1].includes("\n") ? "pre" : "code"
      );
      code.textContent = match[1];
      content.appendChild(code);
    } else {
      const anchor = document.createElement("a");
      anchor.textContent = match[2]!;
      anchor.href = match[3]!;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      content.appendChild(anchor);
    }
    start = match.index + match[0].length;
  }
  content.appendChild(prose(text.slice(start)));
  container.replaceChildren(content);
}

export async function loadReference(
  editor: Editor,
  models: Models,
  signal: AbortSignal
) {
  if (!index) {
    const response = await fetch(`/p5-reference.json?v=${P5_VERSION}`, {
      signal,
    });
    if (!response.ok) throw new Error("資料を取得できませんでした");
    const data = await response.json<{
      version: string;
      rows: ReferenceRow[];
    }>();
    if (
      data.version !== P5_VERSION ||
      !Array.isArray(data.rows) ||
      !data.rows.length
    )
      throw new Error("資料の版を確認できません");
    index = data.rows;
  }
  const rows = index;
  return (active: AbortSignal) => activate(editor, models, rows, active);
}

function activate(
  editor: Editor,
  models: Models,
  rows: readonly ReferenceRow[],
  signal: AbortSignal
) {
  const panel = document.querySelector<HTMLElement>("#reference")!;
  const query = panel.querySelector<HTMLInputElement>("#reference-query")!;
  const select = panel.querySelector("select")!;
  const pin = panel.querySelector<HTMLButtonElement>("#reference-pin")!;
  const status = panel.querySelector<HTMLElement>("#reference-status")!;
  const article = panel.querySelector("article")!;
  const title = article.querySelector("h2")!;
  const signatures = article.querySelector<HTMLElement>(
    "#reference-signatures"
  )!;
  const body = article.querySelector<HTMLElement>("#reference-description")!;
  const retry = panel.querySelector<HTMLButtonElement>("#reference-retry")!;
  const official = article.querySelector<HTMLAnchorElement>(
    "a#reference-official"
  )!;
  const byName = new Map(rows.map((row) => [row[0], row]));
  let following: ReturnType<typeof followReference> | undefined;
  let request = 0;
  const pinned = () => pin.getAttribute("aria-pressed") === "true";

  async function explain(span: ReferenceRow[2]) {
    const id = ++request;
    delete body.dataset.loaded;
    retry.hidden = true;
    if (!span.length) {
      body.textContent = t.noDescription;
      return;
    }
    body.textContent = t.loadingDescription;
    try {
      const files = (await import("virtual:p5-types")).default;
      if (signal.aborted || request !== id) return;
      const source = files.find((file) => file.filePath === GLOBAL_TYPES);
      if (!source) throw new Error("型定義がありません");
      renderDescription(body, description(source.content, span));
      body.dataset.loaded = "true";
    } catch {
      if (signal.aborted || request !== id) return;
      body.textContent = t.descriptionFailed;
      retry.hidden = false;
    }
  }
  function show(name: string) {
    const row = byName.get(name);
    if (title.textContent !== name + "()")
      panel.querySelector("#reference-body")!.scrollTop = 0;
    article.hidden = !row;
    pin.disabled = !row;
    if (!row) {
      request++;
      status.textContent = t.noFunction;
      return;
    }
    status.textContent = knownVersion(models) ? "" : t.searchOnly;
    select.value = name;
    title.textContent = name + "()";
    signatures.replaceChildren(
      ...row[1].map((signature) => {
        const code = document.createElement("code");
        code.textContent = signature
          .replace(/^function /, "")
          .replace(/;$/, "");
        return code;
      })
    );
    official.href = `https://p5js.org/reference/p5/${encodeURIComponent(name)}/`;
    void explain(row[2]);
  }

  function search(preferred?: string) {
    following?.invalidate();
    const results = searchReference(rows, query.value);
    select.hidden = results.length === 0;
    select.replaceChildren(...results.map(([name]) => new Option(name, name)));
    show(
      preferred && results.some(([name]) => name === preferred)
        ? preferred
        : (results[0]?.[0] ?? "")
    );
  }

  function sync() {
    following?.dispose();
    if (pinned()) return;
    following = followReference(
      editor,
      models,
      new Set(byName.keys()),
      (name) => {
        if (
          select.value === name ||
          (panel.contains(document.activeElement) &&
            document.activeElement !== panel.querySelector("#reference-close"))
        )
          return;
        if (query.value) {
          query.value = "";
          search(name);
        } else show(name);
      }
    );
  }
  pin.addEventListener(
    "click",
    () => {
      const on = !pinned();
      pin.setAttribute("aria-pressed", String(on));
      pin.textContent = on ? t.unpin : t.pin;
      sync();
    },
    { signal }
  );
  select.addEventListener(
    "change",
    () => {
      following?.invalidate();
      show(select.value);
    },
    { signal }
  );
  query.addEventListener("input", () => search(), { signal });
  query.addEventListener("focus", () => following?.invalidate(), { signal });
  retry.addEventListener("click", () => show(select.value), { signal });
  signal.addEventListener("abort", () => following?.dispose(), { once: true });
  // 本文の組み直しで、閉じる前に読んでいた位置を失わないようにする。
  if (query.disabled) {
    query.disabled = false;
    search("createCanvas");
  } else if (!article.hidden) {
    const row = byName.get(select.value);
    if (row && !body.dataset.loaded) void explain(row[2]);
  }
  sync();
}
