/**
 * 四隅を手で置く形の道具 (#1225)。`MappingEditor` の状態を画面に出し、つまみ・数値・ボタンをつなぐ。
 * 骨格は `components/cast/OutputTools.astro` と `OutputMap.astro`。
 *
 * 枠の中の絵は、開いている間だけ動く受け側で、出力窓と同じ並びを映す。取り込みが 1 つ増えるので、
 * 閉じたら外す。
 */

import {
  CAST_COLOR_KEYS,
  MAX_CAST_FACES,
  MAX_CAST_MASKS,
  MAX_CAST_MASK_POINTS,
  MIN_CAST_MASK_POINTS,
  PLAIN_CAST_COLOR,
  QUAD_CORNERS,
  type CastColor,
  type OutputLayout,
  type Point,
} from "@p5stage/shared";

import { castMessages } from "../../lib/i18n/cast";
import { castSurfaceMessages } from "../../lib/i18n/cast-surfaces";
import { pageLocale } from "../ui/page-locale";
import { SHARP, type MappingEditor, type MappingSelection } from "./mapping";
import { showNumber, watchTyping } from "./number-field";
import { ReceiverFrame } from "./receiver-frame";
import { ZoomView } from "./zoom";

const t = castMessages(pageLocale());

const surfaces = castSurfaceMessages(pageLocale());

const EDGES = ["top", "right", "bottom", "left"] as const;
const MARKS = ["hidden", "locked"] as const;
const markOf = (row: HTMLElement, mark: string) =>
  row.querySelector<HTMLButtonElement>(`[data-row="${mark}"]`)!;

const SVG = "http://www.w3.org/2000/svg";

/** 子の数だけを合わせる。作り直すと、つまみのドラッグとフォーカスが切れる。 */
function resize<T extends Element>(
  container: Pick<Node, "appendChild"> &
    Pick<ParentNode, "children" | "lastElementChild">,
  count: number,
  create: (index: number) => T
): T[] {
  while (container.children.length > count)
    container.lastElementChild!.remove();
  while (container.children.length < count) {
    container.appendChild(create(container.children.length));
  }
  return [...container.children] as T[];
}

export class MappingPanel {
  readonly #root: HTMLElement;
  readonly #editor: MappingEditor;
  #open = false;
  #runOrigin: string | null = null;
  #preview: ReceiverFrame | null = null;
  #outputNames: readonly string[] = [];
  readonly #zoom: ZoomView;

  constructor(root: HTMLElement, editor: MappingEditor) {
    this.#root = root;
    this.#editor = editor;
    this.#zoom = new ZoomView(this.#part("map"), this.#part("box"));
    this.#connect();
  }

  /** ステージで付けた機器の名前。出力と同じ並び。 */
  nameOutputs(names: readonly string[]): void {
    this.#outputNames = names;
  }

  /** 選んでいる出力の絵。計算した絵には、機器から見た面の形を下絵に付ける (#1415)。 */
  get #layout(): OutputLayout {
    const layout = this.#editor.layout(this.#editor.selection.output);
    const { view } = layout;
    return view ? { ...layout, view: { ...view, shade: true } } : layout;
  }

  /** 開け閉めする。閉じている間は、枠の中の絵を動かさない。 */
  toggle(open: boolean): void {
    if (open === this.#open) return;
    this.#open = open;
    this.#part("map").hidden = !open;
    this.#rebuildPreview();
    this.render();
  }

  /** 映している作品のオリジンを替える。 */
  show(runOrigin: string | null): void {
    this.#runOrigin = runOrigin;
    this.#rebuildPreview();
  }

  render(): void {
    if (!this.#open) return;
    const editor = this.#editor;
    const { mapping, selection, output, face, mask, points } = editor;
    const { width, height } = output.size;
    this.#zoom.show(String(selection.output));
    const select = (name: string) => this.#part<HTMLSelectElement>(name);

    // 投影面に配る形では、出力の一覧から選ぶ。
    this.#part("output-row").hidden =
      editor.onSurfaces || mapping.outputs.length < 2;
    const options = resize(select("output"), mapping.outputs.length, () =>
      document.createElement("option")
    );
    mapping.outputs.forEach(({ size }, index) => {
      options[index]!.value = String(index);
      options[index]!.textContent =
        `${index + 1} (${[this.#outputNames[index], `${size.width}×${size.height}`].filter(Boolean).join(" · ")})`;
    });
    select("output").value = String(selection.output);

    this.#part("items-title").textContent = editor.onSurfaces
      ? t.fixes
      : t.items;
    const items = [
      ...output.faces.map((_, index) => ({ kind: "face", index }) as const),
      ...output.masks.map((_, index) => ({ kind: "mask", index }) as const),
    ];
    const selected = (item: Pick<MappingSelection, "kind" | "index">) =>
      item.kind === selection.kind && item.index === selection.index;
    const rows = resize(this.#part("items"), items.length, () =>
      this.#createRow()
    );
    items.forEach((item, at) => {
      const row = rows[at]!;
      row.toggleAttribute("data-selected", selected(item));
      const button = row.querySelector<HTMLButtonElement>(".cast-row-name")!;
      button.dataset.kind = item.kind;
      button.dataset.index = String(item.index);
      button.textContent =
        item.kind === "mask"
          ? t.mask(item.index + 1)
          : editor.onSurfaces
            ? t.whole
            : t.face(item.index + 1);
      button.setAttribute("aria-pressed", String(selected(item)));
      const marks = item.kind === "mask" ? editor.maskMarks(item.index) : null;
      for (const mark of MARKS) {
        const toggle = markOf(row, mark);
        const label = (mark === "hidden" ? surfaces.hideOne : surfaces.lockOne)(
          button.textContent
        );
        toggle.hidden = marks === null;
        toggle.title = label;
        toggle.setAttribute("aria-label", label);
        toggle.setAttribute("aria-pressed", String(marks?.[mark] === true));
      }
    });

    const disable = (name: string, disabled: boolean) => {
      this.#part<HTMLButtonElement>(name).disabled = disabled;
    };
    disable("add-face", output.faces.length >= MAX_CAST_FACES);
    disable("add-mask", output.masks.length >= MAX_CAST_MASKS);
    const locked = editor.maskLocked;
    disable("remove", locked || (face !== null && output.faces.length <= 1));
    disable("point-x", locked);
    disable("point-y", locked);
    this.#part("drag-note").textContent = locked ? surfaces.locked : t.dragNote;
    // 投影面に配る形では、計算した絵の全体の四隅を 1 組だけ動かす。
    this.#part("add-face").hidden = editor.onSurfaces;
    this.#part("remove").hidden = editor.onSurfaces && face !== null;
    disable("add-point", locked || points.length >= MAX_CAST_MASK_POINTS);
    disable("remove-point", locked || points.length <= MIN_CAST_MASK_POINTS);
    this.#part("reset").hidden = face === null;
    this.#part("source").hidden = face === null || editor.onSurfaces;
    this.#part("fade").hidden = face === null || editor.onSurfaces;
    this.#part("blur").hidden = mask === null;
    disable("mask-blur", locked);
    this.#part("add-point").hidden = mask === null;
    this.#part("remove-point").hidden = mask === null;
    this.#part("remove").textContent =
      face === null ? t.removeMask : t.removeFace;

    this.#renderColor();

    const nameOf = (point: number): string =>
      face === null ? t.vertex(point + 1) : t.corner(point);
    const setNumber = (name: string, value: number) => {
      showNumber(this.#part(name), String(Math.round(value)));
    };
    this.#part("point-name").textContent = nameOf(selection.point);
    const at = points[selection.point]!;
    setNumber("point-x", at.x);
    setNumber("point-y", at.y);
    if (face !== null) {
      for (const edge of ["x", "y", "width", "height"] as const) {
        setNumber(`source-${edge}`, face.source[edge]);
      }
      for (const edge of EDGES)
        setNumber(`fade-${edge}`, (face.fade ?? SHARP)[edge]);
    } else setNumber("mask-blur", editor.maskMarks(selection.index).blur ?? 0);

    this.#part("box").style.setProperty(
      "--output-ratio",
      String(width / height)
    );
    const lines = this.#part<SVGSVGElement>("lines");
    lines.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const polygons = resize(lines, items.length, () =>
      document.createElementNS(SVG, "polygon")
    );
    items.forEach((item, index) => {
      const outline: readonly Point[] =
        item.kind === "face"
          ? QUAD_CORNERS.map((key) => output.faces[item.index]!.quad[key])
          : output.masks[item.index]!;
      const polygon = polygons[index]!;
      polygon.dataset.kind = item.kind;
      polygon.toggleAttribute("data-selected", selected(item));
      polygon.toggleAttribute(
        "data-hidden",
        item.kind === "mask" && editor.maskMarks(item.index).hidden === true
      );
      polygon.setAttribute(
        "points",
        outline.map(({ x, y }) => `${x},${y}`).join(" ")
      );
    });

    const handles = resize(this.#part("handles"), points.length, (index) =>
      this.#createHandle(index)
    );
    points.forEach(({ x, y }, index) => {
      const handle = handles[index]!;
      handle.style.left = `${(x / width) * 100}%`;
      handle.style.top = `${(y / height) * 100}%`;
      handle.title = nameOf(index);
      handle.setAttribute("aria-label", nameOf(index));
      handle.setAttribute("aria-pressed", String(index === selection.point));
      handle.disabled = locked;
    });

    this.#preview?.arrange(this.#layout, editor.venue?.mesh ?? null);
  }

  #renderColor(): void {
    const { color } = this.#editor.output;
    this.#part("color-changed").hidden = color === undefined;
    this.#part<HTMLButtonElement>("reset-color").disabled = color === undefined;
    for (const key of CAST_COLOR_KEYS) {
      const percent = Math.round(this.#editor.color[key] * 100);
      this.#colorField(key).value = String(percent);
      this.#root.querySelector(`[data-color-value="${key}"]`)!.textContent =
        `${percent}%`;
    }
  }

  #colorField(key: keyof CastColor): HTMLInputElement {
    return this.#root.querySelector(`[data-color="${key}"]`)!;
  }

  #connectColor(): void {
    const editor = this.#editor;
    this.#part("reset-color").addEventListener("click", () =>
      editor.setColor(PLAIN_CAST_COLOR)
    );
    for (const key of CAST_COLOR_KEYS) {
      const field = this.#colorField(key);
      let sliding = false;
      field.addEventListener("input", () => {
        if (!sliding) editor.startGesture();
        sliding = true;
        editor.setColor({ [key]: field.valueAsNumber / 100 });
      });
      field.addEventListener("change", () => {
        sliding = false;
        editor.endGesture();
      });
    }
  }

  #part<T = HTMLElement>(name: string): T {
    const found = this.#root.querySelector(`[data-map="${name}"]`);
    if (found === null) throw new Error(`部品がありません: ${name}`);
    return found as T;
  }

  #rebuildPreview(): void {
    this.#preview?.remove();
    this.#preview =
      this.#open && this.#runOrigin !== null
        ? new ReceiverFrame({
            view: window,
            container: this.#part("picture"),
            place: "console",
            runOrigin: this.#runOrigin,
            layout: this.#layout,
            mesh: this.#editor.venue?.mesh ?? null,
          })
        : null;
  }

  #connect(): void {
    const editor = this.#editor;
    const onChange = (name: string, apply: (value: string) => void) => {
      const field = this.#part<HTMLInputElement | HTMLSelectElement>(name);
      field.addEventListener("change", () => {
        apply(field.value);
        // 受け付けなかった値を欄に残さない。
        this.render();
      });
    };
    const onNumber = (name: string, apply: (value: number) => void) => {
      watchTyping(this.#part(name));
      onChange(name, (text) => {
        if (text !== "" && Number.isFinite(Number(text))) apply(Number(text));
      });
    };
    const point = (): Point => editor.points[editor.selection.point]!;

    this.#connectColor();
    onChange("output", (value) => editor.selectOutput(Number(value)));
    onNumber("point-x", (x) => editor.movePoint({ ...point(), x }));
    onNumber("point-y", (y) => editor.movePoint({ ...point(), y }));
    for (const edge of ["x", "y", "width", "height"] as const) {
      onNumber(`source-${edge}`, (value) =>
        editor.setSource({ [edge]: value })
      );
    }
    for (const edge of EDGES)
      onNumber(`fade-${edge}`, (value) => editor.setFade({ [edge]: value }));
    onNumber("mask-blur", (value) => editor.setMaskBlur(value));
    for (const [name, action] of [
      ["add-face", () => editor.addFace()],
      ["add-mask", () => editor.addMask()],
      ["remove", () => editor.removeItem()],
      ["reset", () => editor.resetQuad()],
      ["add-point", () => editor.addPoint()],
      ["remove-point", () => editor.removePoint()],
    ] as const) {
      this.#part(name).addEventListener("click", action);
    }
  }

  #createRow(): HTMLElement {
    const editor = this.#editor;
    const template = this.#part<HTMLTemplateElement>("row");
    const row = document.importNode(template.content, true)
      .firstElementChild as HTMLElement;
    const button = row.querySelector<HTMLButtonElement>(".cast-row-name")!;
    button.addEventListener("click", () =>
      editor.selectItem(
        button.dataset.kind as MappingSelection["kind"],
        Number(button.dataset.index)
      )
    );
    for (const mark of MARKS) {
      const toggle = markOf(row, mark);
      toggle.addEventListener("click", () =>
        editor.markMask(
          Number(button.dataset.index),
          mark,
          toggle.getAttribute("aria-pressed") !== "true"
        )
      );
    }
    return row;
  }

  #createHandle(index: number): HTMLButtonElement {
    const editor = this.#editor;
    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "output-map-handle";
    handle.addEventListener("focus", () => editor.selectPoint(index));

    /** ポインタの位置 (出力の画素)。 */
    const locate = (event: PointerEvent): Point => {
      const box = this.#part("box").getBoundingClientRect();
      const { width, height } = editor.output.size;
      return {
        x: ((event.clientX - box.left) / box.width) * width,
        y: ((event.clientY - box.top) / box.height) * height,
      };
    };
    // つまみの中のどこを持っても、持った瞬間に点が動かないようにする。
    let grip: Point = { x: 0, y: 0 };
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      editor.selectPoint(index);
      editor.startGesture();
      const at = locate(event);
      const from = editor.points[index]!;
      grip = { x: from.x - at.x, y: from.y - at.y };
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener("pointermove", (event) => {
      if (!handle.hasPointerCapture(event.pointerId)) return;
      const at = locate(event);
      editor.movePoint({
        x: Math.round(at.x + grip.x),
        y: Math.round(at.y + grip.y),
      });
    });
    for (const end of ["pointerup", "pointercancel"])
      handle.addEventListener(end, () => editor.endGesture());
    return handle;
  }
}
