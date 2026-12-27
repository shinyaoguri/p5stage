import { editorMessages } from "../../lib/i18n/editor";
import { pageLocale } from "../ui/page-locale";
import { P5_VERSION } from "@p5stage/shared";

import {
  description,
  GLOBAL_TYPES,
  searchReference,
  type ReferenceRow,
  type Signature,
} from "./reference-data";
import { parseReference, type ReferenceDoc } from "./reference-doc";
import { groupByGenre, type Genre } from "./reference-genres";
import {
  add,
  block,
  element,
  inline,
  loadTokenizer,
  parametersOf,
  signature,
} from "./reference-render";
import {
  followReference,
  knownVersion,
  type Editor,
  type Models,
} from "./reference-follow";

const locale = pageLocale();
const t = editorMessages(locale);

let index: readonly ReferenceRow[] | undefined;

/**
 * いま見せているもの。分類 → 関数の一覧 → 説明の順に、同じ場所で入れ替える (#1378)。
 * 検索している間は、一覧の代わりに結果を出す。タブを移っても続きから読めるよう、外に持つ。
 */
type View =
  | { readonly at: "genres" }
  | { readonly at: "genre"; readonly genre: Genre }
  | { readonly at: "results" }
  | { readonly at: "entry"; readonly name: string };
let view: View = { at: "genres" };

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
  const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
    panel.querySelector<T>(selector)!;
  const query = find<HTMLInputElement>("#reference-query");
  const pin = find<HTMLButtonElement>("#reference-pin");
  const back = find<HTMLButtonElement>("#reference-back");
  const scroller = find("#reference-body");
  const status = find("#reference-status");
  const browse = find("#reference-browse");
  const article = find("article");
  const body = find("#reference-description");
  const retry = find<HTMLButtonElement>("#reference-retry");

  const byName = new Map(rows.map((row) => [row[0], row]));
  const genres = groupByGenre(rows);
  const genreOf = new Map(
    genres.flatMap((genre) =>
      genre.sections.flatMap(({ names }) =>
        names.map((name) => [name, genre] as const)
      )
    )
  );
  let following: ReturnType<typeof followReference> | undefined;
  let request = 0;
  const pinned = () => pin.getAttribute("aria-pressed") === "true";

  // ---- 分類と関数の一覧 ----

  function item(label: Node, hint: string, action: () => void) {
    const button = element("button", "menu-item", label);
    button.type = "button";
    if (hint) add(button, element("span", "reference-hint", hint));
    button.addEventListener("click", action, { signal });
    return button;
  }
  const functionItem = (name: string, hint = "") => {
    const button = item(
      element("span", "menu-item-label reference-name", name),
      hint,
      () => go({ at: "entry", name })
    );
    button.dataset.name = name;
    button.classList.toggle("menu-item-wide", name.length > 15);
    return button;
  };

  function drawList() {
    if (view.at === "genres")
      browse.replaceChildren(
        ...genres.map((genre) => {
          const button = item(
            element("span", "", genre.label[locale]),
            genre.samples.join(", "),
            () => go({ at: "genre", genre })
          );
          button.dataset.name = genre.id;
          return button;
        })
      );
    else if (view.at === "genre")
      browse.replaceChildren(
        element("h2", "", view.genre.label[locale]),
        ...view.genre.sections.flatMap(({ label, names }, _, all) => [
          ...(all.length > 1 ? [element("h3", "", label[locale])] : []),
          element(
            "div",
            "reference-names",
            ...names.map((n) => functionItem(n))
          ),
        ])
      );
    else if (view.at === "results")
      browse.replaceChildren(
        ...searchReference(rows, query.value).map(([name]) =>
          functionItem(name, genreOf.get(name)?.label[locale])
        )
      );
  }

  // ---- 1 つの関数の説明 ----

  async function explain([name, signatures, span]: ReferenceRow) {
    const id = ++request;
    const summary = find("#reference-summary");
    const say = (message: string) => {
      summary.replaceChildren(element("p", "", message));
    };
    delete body.dataset.loaded;
    retry.hidden = true;
    drawFacts(signatures);
    body.replaceChildren();
    if (!span.length) return say(t.noDescription);
    say(t.loadingDescription);
    try {
      const [{ default: files }] = await Promise.all([
        import("virtual:p5-types"),
        loadTokenizer(),
      ]);
      if (signal.aborted || request !== id) return;
      const source = files.find((file) => file.filePath === GLOBAL_TYPES);
      if (!source) throw new Error("型定義がありません");
      const doc = parseReference(description(source.content, span));
      summary.replaceChildren(
        ...(doc.summary.length
          ? [element("p", "", ...inline(doc.summary))]
          : [])
      );
      drawFacts(signatures, doc);
      body.replaceChildren(...doc.blocks.map((entry) => block(entry, name)));
      body.dataset.loaded = "true";
    } catch {
      if (signal.aborted || request !== id) return;
      say(t.descriptionFailed);
      retry.hidden = false;
    }
  }

  /** 引数と戻り値。型は索引にあるので、説明が届く前と届かないときにも出せる。 */
  function drawFacts(signatures: readonly Signature[], doc?: ReferenceDoc) {
    const parameters = parametersOf(signatures);
    find("#reference-parameters").hidden = parameters.length === 0;
    find("#reference-parameters dl").replaceChildren(
      ...parameters.map(({ name, types, optional }) => {
        const term = element(
          "dt",
          "",
          element("code", "", name),
          element("code", "reference-type", types.join(" | "))
        );
        if (optional)
          add(term, element("span", "reference-optional", t.optional));
        const text = doc?.parameters.get(name);
        return element(
          "div",
          "",
          term,
          ...(text ? [element("dd", "", ...inline(text))] : [])
        );
      })
    );
    const types = [...new Set(signatures.map(([, type]) => type))].filter(
      (type) => type !== "void"
    );
    const returns = find("#reference-returns");
    returns.hidden = types.length === 0;
    returns
      .querySelector("p")!
      .replaceChildren(
        element("code", "reference-type", types.join(" | ")),
        ...inline(doc?.returns ?? [])
      );
  }

  function drawEntry(row: ReferenceRow) {
    find("article h2").textContent = row[0] + "()";
    find("#reference-signatures").replaceChildren(
      ...row[1].map((entry) => signature(row[0], entry))
    );
    find<HTMLAnchorElement>("#reference-official").href =
      `https://p5js.org/reference/p5/${encodeURIComponent(row[0])}/`;
    void explain(row);
  }

  // ---- 行き来 ----

  /** 1 つ手前。検索から来たときは結果へ、それ以外はその関数の分類へ戻る。 */
  function parent(): { readonly to: View; readonly label: string } | undefined {
    if (view.at === "genre" || view.at === "results")
      return { to: { at: "genres" }, label: t.allGenres };
    if (view.at === "genres") return;
    if (query.value.trim())
      return { to: { at: "results" }, label: t.searchResults };
    const genre = genreOf.get(view.name)!;
    return { to: { at: "genre", genre }, label: genre.label[locale] };
  }

  function show(next: View) {
    view = next;
    const entry = view.at === "entry" ? byName.get(view.name) : undefined;
    article.hidden = !entry;
    browse.hidden = !!entry;
    pin.disabled = !entry && !pinned();
    const up = parent();
    back.hidden = !up;
    back.querySelector(".menu-item-label")!.textContent = up?.label ?? "";
    if (entry) drawEntry(entry);
    else {
      request++;
      drawList();
    }
    const empty = view.at === "results" && !browse.hasChildNodes();
    status.textContent = empty
      ? t.noFunction
      : knownVersion(models)
        ? ""
        : t.searchOnly;
    // 高さの無い画面では、本文ではなくパネルの側が流れる。
    scroller.scrollTop = panel.scrollTop = 0;
  }

  /** 押して移る。押した項目は消えるので、フォーカスを移った先に置き直す。 */
  function go(next: View, from?: string) {
    following?.invalidate();
    show(next);
    const target = from
      ? browse.querySelector<HTMLElement>(`[data-name="${CSS.escape(from)}"]`)
      : null;
    target?.scrollIntoView({ block: "center" });
    (target ?? (back.hidden ? query : back)).focus({ preventScroll: true });
  }

  back.addEventListener(
    "click",
    () => {
      const up = parent();
      if (!up) return;
      const from =
        view.at === "entry"
          ? view.name
          : view.at === "genre"
            ? view.genre.id
            : undefined;
      if (up.to.at === "genres") query.value = "";
      go(up.to, from);
    },
    { signal }
  );

  function sync() {
    following?.dispose();
    if (pinned()) return;
    following = followReference(
      editor,
      models,
      new Set(byName.keys()),
      (name) => {
        if (
          (view.at === "entry" && view.name === name) ||
          panel.contains(document.activeElement)
        )
          return;
        query.value = "";
        show({ at: "entry", name });
      }
    );
  }
  pin.addEventListener(
    "click",
    () => {
      const on = !pinned();
      pin.setAttribute("aria-pressed", String(on));
      pin.textContent = on ? t.unpin : t.pin;
      pin.disabled = !on && view.at !== "entry";
      sync();
    },
    { signal }
  );
  query.addEventListener(
    "input",
    () => {
      following?.invalidate();
      show({ at: query.value.trim() ? "results" : "genres" });
    },
    { signal }
  );
  query.addEventListener("focus", () => following?.invalidate(), { signal });
  query.addEventListener(
    "keydown",
    (event) => {
      if (event.isComposing || browse.hidden) return;
      const first = browse.querySelector<HTMLElement>(".menu-item");
      if (event.key === "Enter" && view.at === "results") first?.click();
      else if (event.key === "ArrowDown") first?.focus();
      else return;
      event.preventDefault();
    },
    { signal }
  );
  browse.addEventListener(
    "keydown",
    (event) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[
        event.key
      ];
      if (step === undefined) return;
      event.preventDefault();
      const items = [...browse.querySelectorAll<HTMLElement>(".menu-item")];
      const next = items.indexOf(event.target as HTMLElement) + step;
      (next < 0 ? query : items[next])?.focus();
    },
    { signal }
  );
  retry.addEventListener("click", () => show(view), { signal });
  signal.addEventListener("abort", () => following?.dispose(), { once: true });
  // 本文の組み直しで、閉じる前に読んでいた位置を失わないようにする。
  if (query.disabled) {
    query.disabled = false;
    show(view);
  } else if (view.at !== "entry") drawList();
  else if (!body.dataset.loaded) void explain(byName.get(view.name)!);
  sync();
}
