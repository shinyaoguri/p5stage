/**
 * 投影面の一覧 (#1448)。面が 2 つ以上ある立体は 1 行に畳み、行の右端で隠す・ロックする・置く。
 * 行のひな形は `components/cast/SurfaceTools.astro`。
 */

import { MAX_CAST_PLACEMENTS, type CastPlacement } from "@p5stage/shared";

import { castSurfaceMessages } from "../../lib/i18n/cast-surfaces";
import { stageNames } from "../../lib/i18n/stage-names";
import type { Venue, VenueSurface } from "../../lib/stages/venue-view";
import { pageLocale } from "../ui/page-locale";
import type { MappingEditor, Solo } from "./mapping";

const t = castSurfaceMessages(pageLocale());
const names = stageNames(pageLocale());

/** 色だけに頼らずに配置を見分ける、線の種類。 */
export const LINES = ["none", "8 4", "2 4", "10 3 2 3"];

const MARKS = ["hidden", "locked"] as const;

interface Leaf {
  readonly key: string;
  readonly surface: string;
  readonly label: string;
  /** 読み上げる名前。立体の中の面では、立体の名前も付ける。 */
  readonly full: string;
  /** 置いた作品の番号。置いていなければ null。 */
  readonly placed: number | null;
}

interface Group {
  readonly key: string;
  readonly label: string;
  readonly leaves: readonly Leaf[];
  readonly surfaces: number;
}

/** 一覧の 1 行。立体か、面とその上に置いた作品。 */
type Row =
  { readonly group: Group } | { readonly leaf: Leaf; readonly child: boolean };

const plain = ({ solid, key }: VenueSurface): string =>
  [names.name(solid.name), key && names.faceName(key)]
    .filter(Boolean)
    .join(" ");

/** 面の名前。同じ名前の立体があれば、識別子を添える。 */
export function surfaceLabel(venue: Venue | null, code: string): string {
  const surfaces = venue?.surfaces;
  const face = surfaces?.get(code);
  if (surfaces === undefined) return code;
  if (face === undefined) return t.missing(code);
  const label = plain(face);
  const same = [...surfaces.values()].filter((one) => plain(one) === label);
  return same.length > 1 ? `${label} (${names.code(face.solid.code)})` : label;
}

/** 選んだものだけを映しているときの、その名前。 */
export function soloLabel(
  venue: Venue | null,
  code: string,
  solo: Solo
): string {
  const solid = venue?.surfaces.get(code)?.solid;
  return solo === "solid" && solid
    ? names.name(solid.name)
    : surfaceLabel(venue, code);
}

/** 一覧に出す並び。模型の立体の順で、模型に無い面に置いたものは最後。 */
function groupsOf(
  venue: Venue | null,
  placements: readonly CastPlacement[]
): Group[] {
  const leavesOn = (surface: string, label: string, full: string): Leaf[] => {
    const placed = placements.flatMap((one, index) =>
      one.surface === surface ? [index] : []
    );
    if (placed.length === 0)
      return [{ key: surface, surface, label, full, placed: null }];
    return placed.map((index, at) => {
      const nth = placed.length > 1 ? ` ${at + 1}` : "";
      return {
        key: `${surface}\n${at}`,
        surface,
        label: label + nth,
        full: full + nth,
        placed: index,
      };
    });
  };
  const solids = new Map<string, [string, VenueSurface][]>();
  for (const entry of venue?.surfaces ?? []) {
    const { code } = entry[1].solid;
    solids.set(code, [...(solids.get(code) ?? []), entry]);
  }
  const known = [...solids].map(([solid, faces]): Group => {
    const twins = [...solids.values()].filter(
      ([one]) => one![1].solid.name === faces[0]![1].solid.name
    );
    const name = names.name(faces[0]![1].solid.name);
    return {
      key: solid,
      label: twins.length > 1 ? `${name} (${names.code(solid)})` : name,
      surfaces: faces.length,
      leaves: faces.flatMap(([code, { key }]) => {
        const full = surfaceLabel(venue, code);
        return leavesOn(
          code,
          faces.length > 1 ? names.faceName(key) : full,
          full
        );
      }),
    };
  });
  const missing = new Set(
    placements.flatMap(({ surface }) =>
      venue?.surfaces.has(surface) ? [] : [surface]
    )
  );
  return [
    ...known,
    ...[...missing].map((surface): Group => {
      const label = surfaceLabel(venue, surface);
      return {
        key: surface,
        label,
        surfaces: 1,
        leaves: leavesOn(surface, label, label),
      };
    }),
  ];
}

export class SurfaceList {
  readonly #root: HTMLElement;
  readonly #row: DocumentFragment;
  readonly #editor: MappingEditor;
  /** 開いている立体。 */
  readonly #open = new Set<string>();
  /** 前に描いたときに選んでいた面。変わったら、その面が見えるようにする。 */
  #shown: string | null = null;
  /** 今の行の並び。変わったときだけ行を作り直す。 */
  #listed = "";

  constructor(
    root: HTMLElement,
    row: HTMLTemplateElement,
    editor: MappingEditor
  ) {
    this.#root = root;
    this.#row = row.content;
    this.#editor = editor;
  }

  render(): void {
    const { venue, surface, placed, mapping } = this.#editor;
    const { placements = [] } = mapping;
    const groups = groupsOf(venue, placements);
    const moved = surface !== this.#shown;
    this.#shown = surface;
    if (moved)
      for (const { key, leaves } of groups)
        if (leaves.some((leaf) => leaf.surface === surface))
          this.#open.add(key);

    const rows = groups.flatMap((group): Row[] => {
      const { key, leaves, surfaces } = group;
      const lines = leaves.map((leaf) => ({ leaf, child: surfaces > 1 }));
      if (surfaces === 1) return lines;
      return [{ group }, ...(this.#open.has(key) ? lines : [])];
    });
    const listed = JSON.stringify(rows);
    if (listed !== this.#listed) {
      this.#listed = listed;
      this.#rebuild(() =>
        rows.map((row) =>
          "group" in row
            ? this.#groupRow(row.group)
            : this.#leafRow(row.leaf, row.child)
        )
      );
    }

    const full = placements.length >= MAX_CAST_PLACEMENTS;
    rows.forEach((row, at) => {
      const item = this.#root.children[at] as HTMLElement;
      const leaves = "group" in row ? row.group.leaves : [row.leaf];
      const selected =
        "leaf" in row &&
        row.leaf.surface === surface &&
        row.leaf.placed === placed;
      item.toggleAttribute("data-selected", selected);
      const name = partOf(item, "name");
      if ("leaf" in row) name.setAttribute("aria-pressed", String(selected));
      (partOf(item, "place") as HTMLButtonElement).disabled = full;
      const own = leaves.flatMap(({ placed: index }) =>
        index === null ? [] : [placements[index]!]
      );
      for (const mark of MARKS) {
        const count = own.filter((one) => one[mark]).length;
        partOf(item, mark).setAttribute(
          "aria-pressed",
          count === 0 ? "false" : count === own.length ? "true" : "mixed"
        );
      }
    });
    if (moved)
      this.#root
        .querySelector("[data-selected]")
        ?.scrollIntoView({ block: "nearest" });
  }

  /** 行を作り直しても、キーボードの位置を失わない。押して消えたボタンの代わりは、その行の名前。 */
  #rebuild(rows: () => HTMLElement[]): void {
    const at = this.#root.contains(document.activeElement)
      ? document.activeElement!.closest<HTMLElement>(".cast-row")
      : null;
    const part = (document.activeElement as HTMLElement | null)?.dataset.row;
    this.#root.replaceChildren(...rows());
    if (at === null) return;
    const [surface] = at.dataset.key!.split("\n");
    const items = [...this.#root.children] as HTMLElement[];
    const item =
      items.find(({ dataset }) => dataset.key === at.dataset.key) ??
      items.find(({ dataset }) => dataset.key!.split("\n")[0] === surface);
    if (item === undefined) return;
    const target = partOf(item, part ?? "name");
    (target.hidden ? partOf(item, "name") : target).focus();
  }

  #groupRow({ key, label, leaves, surfaces }: Group): HTMLElement {
    const item = this.#clone(`group:${key}`, label, label);
    const name = partOf(item, "name");
    name.setAttribute("aria-expanded", String(this.#open.has(key)));
    name.addEventListener("click", () => {
      if (!this.#open.delete(key)) this.#open.add(key);
      this.render();
    });
    item.querySelector("path")!.setAttribute("d", "M5 0 L9 4 L5 8");
    const filled = new Set(
      leaves.flatMap(({ surface, placed }) =>
        placed === null ? [] : [surface]
      )
    );
    const count = partOf(item, "count");
    count.textContent = t.placed(filled.size, surfaces);
    count.hidden = false;
    this.#marks(item, label, leaves);
    return item;
  }

  #leafRow(leaf: Leaf, child: boolean): HTMLElement {
    const { key, label, full, surface, placed } = leaf;
    const editor = this.#editor;
    const item = this.#clone(key, label, full);
    item.toggleAttribute("data-child", child);
    partOf(item, "name").addEventListener("click", () =>
      placed === null
        ? editor.selectSurface(surface)
        : editor.selectPlacement(placed)
    );
    if (placed !== null) {
      const line = item.querySelector("path")!;
      line.setAttribute("d", "M0 4H16");
      line.setAttribute("stroke-dasharray", LINES[placed % LINES.length]!);
      this.#marks(item, full, [leaf]);
      return item;
    }
    const place = partOf(item, "place");
    place.hidden = false;
    place.setAttribute("aria-label", t.placeOn(full));
    place.addEventListener("click", () => {
      editor.selectSurface(surface);
      editor.place();
    });
    return item;
  }

  /** 隠す・ロックする。立体の行では、その面に置いたもの全部に効く。 */
  #marks(item: HTMLElement, label: string, leaves: readonly Leaf[]): void {
    const indices = leaves.flatMap(({ placed }) =>
      placed === null ? [] : [placed]
    );
    if (indices.length === 0) return;
    for (const mark of MARKS) {
      const button = partOf(item, mark);
      const text = (mark === "hidden" ? t.hideOne : t.lockOne)(label);
      button.hidden = false;
      button.title = text;
      button.setAttribute("aria-label", text);
      button.addEventListener("click", () =>
        this.#editor.markPlacements(
          indices,
          mark,
          button.getAttribute("aria-pressed") !== "true"
        )
      );
    }
  }

  #clone(key: string, label: string, full: string): HTMLElement {
    const item = document.importNode(this.#row, true)
      .firstElementChild as HTMLElement;
    item.dataset.key = key;
    const text = partOf(item, "label");
    text.textContent = label;
    const name = partOf(item, "name");
    name.title = full;
    if (full !== label) name.setAttribute("aria-label", full);
    return item;
  }
}

function partOf(item: HTMLElement, name: string): HTMLElement {
  return item.querySelector<HTMLElement>(`[data-row="${name}"]`)!;
}
