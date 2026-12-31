/**
 * 「マッピング」と「出力」のパネルの全体 (#1398 / ADR 1398・1448)。どの絵と道具を出すかを決め、作品を
 * 投影面ごとに配る。面の一覧は `SurfaceList`、出力の上の四隅とマスクは `MappingPanel` が受け持つ。
 *
 * 絵はどれも受け側が描き、この画面は枠とつまみだけを重ねる。受け側は取り込みが 1 つずつ増えるので、
 * 見えている間だけ置く。
 */

import {
  CAST_FIT_MODES,
  MAX_CAST_PLACEMENTS,
  QUAD_CORNERS,
  defaultCastOutput,
  rectQuad,
  type CastBeam,
  type OutputLayout,
  type OutputView,
  type Point,
  type Quad,
  type Edges,
  type Rect,
  type Size,
} from "@p5stage/shared";

import { castMessages } from "../../lib/i18n/cast";
import { castSurfaceMessages } from "../../lib/i18n/cast-surfaces";
import { project, type Optics } from "../../lib/stages/calibrate";
import type { StageScene, Vec3 } from "../../lib/stages/model";
import {
  atSurface,
  frontView,
  orbitFrom,
  orbitOptics,
  pick,
  roamView,
  type Orbit,
  type Venue,
} from "../../lib/stages/venue-view";
import { pageLocale } from "../ui/page-locale";
import { splitDetail } from "./detail-split";
import { SHARP, SOLOS, type MappingEditor } from "./mapping";
import type { MappingPanel } from "./mapping-panel";
import { showNumber, watchTyping } from "./number-field";
import { Panes } from "./panes";
import { poseOf, posed, scaled, shifted, type Pose } from "./placement";
import { ReceiverFrame } from "./receiver-frame";
import { SpreadView } from "./spread-view";
import { LINES, SurfaceList, surfaceLabel } from "./surface-list";
import { VenuePattern } from "./venue-pattern";
import { ZoomView } from "./zoom";

const t = castSurfaceMessages(pageLocale());
const cast = castMessages(pageLocale());

const SVG = "http://www.w3.org/2000/svg";
/** 押したのか、見回したのかを分ける動き (CSS の画素)。 */
const CLICK_SLOP = 4;
/** 視点に客席を選んだときの、目の高さ (m)。ステージエディタと同じ。 */
const EYE = 1.45;
/** 矢印キーで動かす長さ (m)。 */
const NUDGE = 0.01;

const PICTURES = ["art", "front", "venue"] as const;
type Picture = (typeof PICTURES)[number];

const pointsOf = (points: readonly Point[]) =>
  points.map(({ x, y }) => `${x},${y}`).join(" ");
const cornersOf = (quad: Quad): Point[] =>
  QUAD_CORNERS.map((corner) => quad[corner]);

/** 編集のパネル。どちらも同じマッピングを直す。 */
export type EditorView = "mapping" | "output";

export class SurfacePanel {
  readonly #root: HTMLElement;
  readonly #editor: MappingEditor;
  readonly #outputs: MappingPanel;
  readonly #panes: Panes;
  readonly #list: SurfaceList;
  readonly #pictures = new Map<Picture, ReceiverFrame>();
  readonly #pattern: VenuePattern;
  readonly #zooms: Readonly<Record<"art" | "front", ZoomView>>;
  #view: EditorView | null = null;
  #runOrigin: string | null = null;
  #playing = false;
  /** 開いているステージ。開いていなければ、投影面には配れない。 */
  #stage: Pick<StageScene, "seat" | "solids"> | null = null;
  #orbit: Orbit | null = null;
  #outputNames: readonly string[] = [];
  /** 会場の絵で、出力の絵を模型に当てて見せるか (#1404)。 */
  #simulate = false;
  /** 「マッピング」か「出力」を開いていない間も、会場に映した様子を見せるか (#1441)。 */
  #showing = false;
  /** まとめて配る視点を決めている間だけある。 */
  #spread: SpreadView | null = null;
  /** `#orbit` を決めたときの模型。 */
  #seen: Venue | null = null;

  constructor(root: HTMLElement, editor: MappingEditor, outputs: MappingPanel) {
    this.#root = root;
    this.#editor = editor;
    this.#outputs = outputs;
    this.#panes = new Panes(this.#part("panes"), () => this.render());
    this.#list = new SurfaceList(
      this.#part("list"),
      this.#part<HTMLTemplateElement>("row"),
      editor
    );
    this.#pattern = new VenuePattern(
      this.#part("venue-picture"),
      this.#part("sample")
    );
    this.#zooms = {
      art: new ZoomView(this.#part("art-frame"), this.#part("art")),
      front: new ZoomView(this.#part("front-frame"), this.#part("front")),
    };
    splitDetail(this.#part("split"), this.#part("detail"));
    this.#connect();
    new ResizeObserver(() => this.render()).observe(this.#part("venue"));
  }

  /** ステージを開いた。客席から会場を見始める。 */
  openStage(
    stage: Pick<StageScene, "seat" | "solids">,
    outputNames: readonly string[]
  ): void {
    this.#stage = stage;
    this.#outputNames = outputNames;
    this.#outputs.nameOutputs(outputNames);
    this.#spread = null;
    this.render();
  }

  /** 会場に映した様子を、主の窓いっぱいに見せる。編集している間は、編集の絵が先。 */
  simulate(on: boolean): void {
    this.#showing = on;
    this.render();
  }

  /** 直す道具を出しているか。手で四隅を置く形では、「出力」のパネルは窓の開け閉めだけになる。 */
  get editing(): boolean {
    return this.#onVenue || this.#onOutput;
  }

  get #onVenue(): boolean {
    return this.#view === "mapping" && this.#editor.onSurfaces;
  }

  /** 出力 1 台の絵の上で、四隅とマスクを動かしているか。 */
  get #onOutput(): boolean {
    return this.#view === (this.#editor.onSurfaces ? "output" : "mapping");
  }

  get #roaming(): boolean {
    // 作品を映すまでは、テストパターンを当てた会場を見せる。
    const idle = this.#stage !== null && !this.#playing;
    return (this.#showing || idle) && !this.editing;
  }

  open(view: EditorView | null): void {
    this.#view = view;
    this.render();
  }

  /** 受け側を動かすオリジンを替える。`playing` は、作品を映しているか。 */
  show(runOrigin: string | null, playing: boolean): void {
    this.#runOrigin = runOrigin;
    this.#playing = playing;
    this.#outputs.show(runOrigin);
    this.#clearPictures();
    this.render();
  }

  /** 矢印キー。投影面に配っているときは配置を、そうでなければ選んでいる点を動かす。 */
  nudge(by: Point): void {
    const { placement } = this.#editor;
    if (!this.#onVenue) this.#editor.nudge(by);
    else if (this.#spread !== null) {
      this.#spread.move({ x: by.x * 4, y: by.y * 4 });
      this.#spread.settle();
      this.render();
    } else if (placement !== null)
      this.#editor.changePlacement({
        area: shifted(placement.area, { x: by.x * NUDGE, y: by.y * NUDGE }),
      });
  }

  render(): void {
    const editor = this.#editor;
    const { onSurfaces, mapping } = editor;
    const venue = this.#onVenue;
    this.#root.toggleAttribute("data-editing", this.editing);
    // 主の窓に何を出すか。
    this.#root.dataset.main = venue
      ? "panes"
      : this.#onOutput
        ? "output"
        : this.#roaming
          ? "venue"
          : "work";
    this.#outputs.toggle(this.#onOutput);
    this.#outputs.render();
    this.#part("panes").hidden = !venue && !this.#roaming;
    this.#part("tools").hidden = !venue;
    this.#head("output-tools").hidden = !this.#onOutput;
    if (!venue) this.#spread = null;

    this.#head<HTMLSelectElement>("fit").value = mapping.fit;
    this.#head("fit-note").hidden = editor.ownFit === null;
    // ステージを開いていなければ、投影面には配れない。
    const placeable = this.#stage !== null || onSurfaces;
    this.#head("way").hidden = !placeable;
    this.#head("way-note").hidden = placeable;
    for (const button of this.#ways()) {
      const on = (button.dataset.way === "surface") === onSurfaces;
      button.setAttribute("aria-pressed", String(on));
      button.classList.toggle("is-active", on);
    }
    this.#head<HTMLButtonElement>("undo").disabled = !editor.canUndo;
    this.#head<HTMLButtonElement>("redo").disabled = !editor.canRedo;
    if (this.#onOutput) this.#renderOverlap();
    if (this.#roaming) {
      this.#drop("art");
      this.#drop("front");
      this.#faceVenue();
      this.#renderVenue();
      return;
    }
    if (!venue) {
      this.#clearPictures();
      return;
    }

    this.#faceVenue();
    const spreading = this.#spread !== null;
    this.#part("spread-tools").hidden = !spreading;
    this.#part("single").hidden = spreading;
    this.#part("reset-view").hidden = spreading;
    this.#part("simulate").hidden = spreading;
    this.#part("simulate").setAttribute("aria-pressed", String(this.#simulate));
    const start = this.#part<HTMLButtonElement>("spread");
    start.hidden = spreading;
    start.disabled = editor.venue === null;
    this.#part("loading").hidden = editor.venue !== null;
    this.#part<HTMLSelectElement>("solo").value = editor.soloWish ?? "";
    this.#list.render();
    this.#renderSpread();
    this.#renderVenue();
    this.#renderChosen();
  }

  #ways(): NodeListOf<HTMLElement> {
    return this.#head("way").querySelectorAll<HTMLElement>("[data-way]");
  }

  /** 模型が替わったら、客席から見始める。 */
  #faceVenue(): void {
    const { venue } = this.#editor;
    if (venue === null || venue === this.#seen) return;
    this.#seen = venue;
    this.#orbit = orbitFrom(venue, this.#stage?.seat ?? [0, 0, 5]);
  }

  /** 最小化していないか。会場だけを見せている間は、並べ方によらない。 */
  #shows(name: Picture): boolean {
    return this.#roaming ? name === "venue" : this.#panes.isOpen(name);
  }

  /**
   * 模型の中のプロジェクタを、出力の番号で返す。`surface` を渡すと、その面へ光を届けられるものだけにする。
   * 平らな面に重ねて並べたもの (#1493) は自分の壁だけに、ほかのものはそれ以外の面に届く。
   */
  #projectorsOn(surface?: string | null): number[] {
    const outputs = this.#editor.venue?.outputs ?? [];
    const flat = outputs.some(
      (output) => output.kind === "flat" && output.surface === surface
    );
    return outputs.flatMap((output, index) =>
      output.kind !== "display" &&
      (surface === undefined ||
        (output.kind === "flat" ? output.surface === surface : !flat))
        ? [index]
        : []
    );
  }

  /** 重なりの分け方。プロジェクタが 2 台からの話なので、1 台なら出さない。 */
  #renderOverlap(): void {
    const { onSurfaces, mapping } = this.#editor;
    this.#part("overlap-tools").hidden =
      !onSurfaces || this.#projectorsOn().length < 2;
    const { blend } = mapping;
    this.#part<HTMLSelectElement>("overlap").value = !blend
      ? "all"
      : blend.width > 0
        ? "blend"
        : "split";
    this.#part("overlap-width-row").hidden = !blend?.width;
    if (blend)
      this.#part<HTMLInputElement>("overlap-width").valueAsNumber =
        blend.width * 100;
  }

  /** 選んでいる面に映すプロジェクタ。2 台からの話なので、1 台なら出さない。 */
  #renderLitBy(): void {
    const { venue, surface, mapping } = this.#editor;
    const projectors = this.#projectorsOn(surface);
    const screen = venue?.outputs.some(
      (output) => output.kind === "display" && output.surface === surface
    );
    this.#part("lit-by-row").hidden =
      projectors.length < 2 ||
      screen === true ||
      surface === null ||
      !venue?.surfaces.has(surface);
    const list = this.#part("lit-by");
    const listed = projectors.join();
    if (list.dataset.listed !== listed) {
      list.dataset.listed = listed;
      list.replaceChildren(
        ...projectors.map((index) => {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "button button-dense";
          button.addEventListener("click", () =>
            this.#editor.toggleOutput(index)
          );
          return button;
        })
      );
    }
    const lit = projectors.filter(
      (index) =>
        surface === null || !mapping.outputs[index]?.off?.includes(surface)
    );
    projectors.forEach((index, at) => {
      const button = list.children[at]!;
      button.textContent = this.#outputNames[index] ?? "";
      button.setAttribute("aria-pressed", String(lit.includes(index)));
    });
    this.#part("lit-by-value").textContent =
      lit.length === projectors.length
        ? t.litByAll(lit.length)
        : t.litBySome(lit.length, projectors.length);
  }

  /** 会場を見回す絵の画素。枠が隠れていれば 1 × 1。 */
  #venueSize(): Size {
    const { clientWidth, clientHeight } = this.#part("venue");
    return { width: clientWidth || 1, height: clientHeight || 1 };
  }

  #renderVenue(): void {
    const { venue, mapping, placed, surface } = this.#editor;
    if (venue === null || this.#orbit === null) return;
    if (!this.#shows("venue")) {
      this.#drop("venue");
      return;
    }
    const size = this.#venueSize();
    const spread = this.#spread;
    spread?.fit(size);
    const camera = spread?.camera ?? orbitOptics(this.#orbit, size);
    const drafts = spread && this.#editor.spreadable(spread.placements);
    const covered = new Set(drafts?.map((draft) => draft.surface));
    const placements = (mapping.placements ?? [])
      .filter((placement) => !covered.has(placement.surface))
      .concat(drafts ?? []);
    if (drafts)
      this.#part<HTMLButtonElement>("spread-apply").disabled =
        drafts.length === 0 || placements.length > MAX_CAST_PLACEMENTS;
    const simulate = (this.#simulate || this.#roaming) && spread === null;
    if (this.#runOrigin === null)
      this.#pattern.show(venue, this.#stage?.solids ?? [], camera);
    if (simulate)
      this.#draw(
        "venue",
        size,
        roamView(venue, [], camera),
        this.#editor.beams()
      );
    else this.#draw("venue", size, roamView(venue, placements, camera));

    const lines = this.#part<SVGSVGElement>("venue-lines");
    lines.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
    const outline = (code: string, quad: Quad): Point[] | null => {
      const face = venue.surfaces.get(code);
      if (face === undefined) return null;
      const points = cornersOf(quad).map((p) =>
        project(camera, atSurface(face, p))
      );
      return points.every((p) => p !== null)
        ? points.map(([x, y]) => ({ x, y }))
        : null;
    };
    const kind = (polygon: SVGPolygonElement, name: string) => {
      polygon.dataset.kind = name;
      return polygon;
    };
    const whole = (code: string) => {
      const face = venue.surfaces.get(code);
      if (face === undefined) return [];
      const { width, height } = face;
      const quad = rectQuad({ x: -width / 2, y: -height / 2, width, height });
      return [kind(this.#polygon(outline(code, quad), 0, false), "surface")];
    };
    if (spread) {
      const { x, y, width, height } = spread.frame;
      const box = cornersOf(rectQuad({ x, y, width, height }));
      lines.replaceChildren(
        ...[...covered].flatMap(whole),
        kind(this.#polygon(box, 0, false), "frame"),
        ...box.map((corner) =>
          kind(
            this.#polygon(
              cornersOf(
                rectQuad({
                  x: corner.x - 7,
                  y: corner.y - 7,
                  width: 14,
                  height: 14,
                })
              ),
              0,
              false
            ),
            "corner"
          )
        )
      );
      return;
    }
    lines.replaceChildren(
      // 模擬投影では、配置の枠で影や境目を隠さない。
      ...(simulate ? [] : placements).map(({ surface: code, area }, index) =>
        this.#polygon(outline(code, area), index, index === placed)
      ),
      ...(surface === null || this.#roaming ? [] : whole(surface))
    );
  }

  #renderSpread(): void {
    const { venue } = this.#editor;
    const spread = this.#spread;
    if (spread === null || venue === null) return;
    this.#part<HTMLInputElement>("spread-size").valueAsNumber = spread.percent;
    const onto = this.#part("spread-onto");
    const codes = [...venue.surfaces.keys()];
    const listed = codes.join("\n");
    if (onto.dataset.listed !== listed) {
      onto.dataset.listed = listed;
      onto.replaceChildren(
        ...codes.map((code) => {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "button button-dense";
          button.textContent = surfaceLabel(venue, code);
          button.addEventListener("click", () => {
            this.#spread?.toggle(code);
            this.render();
          });
          return button;
        })
      );
    }
    codes.forEach((code, index) =>
      onto.children[index]!.setAttribute(
        "aria-pressed",
        String(spread.has(code))
      )
    );
  }

  #polygon(
    points: readonly Point[] | null,
    index: number,
    selected: boolean
  ): SVGPolygonElement {
    const polygon = document.createElementNS(SVG, "polygon");
    polygon.dataset.index = String(index);
    polygon.toggleAttribute("data-selected", selected);
    polygon.setAttribute("points", pointsOf(points ?? []));
    polygon.setAttribute("stroke-dasharray", LINES[index % LINES.length]!);
    return polygon;
  }

  #renderChosen(): void {
    const { venue, surface, placement, mapping } = this.#editor;
    const { canvas, placements = [] } = mapping;
    this.#draw("art", canvas);
    this.#frame(
      "art",
      { x: 0, y: 0, ...canvas },
      placements.map(({ source }) => rectQuad(source))
    );

    // 何も置いていない面も、選べば形が見える。
    const face = surface === null ? undefined : venue?.surfaces.get(surface);
    this.#part("front").hidden = face === undefined;
    this.#part("front-note").hidden = face !== undefined;
    if (venue !== null && surface !== null && face !== undefined) {
      const { width, height } = face;
      // 絵の画素。細長い面でも、短いほうを潰さない。
      const scale = 1000 / Math.max(width, height);
      const size = {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
      };
      const view = frontView(venue, placements, surface, size);
      if (view !== null) this.#draw("front", size, view);
      this.#frame(
        "front",
        { x: -width / 2, y: -height / 2, width, height },
        placements.map((one) => (one.surface === surface ? one.area : null))
      );
    } else this.#drop("front");

    this.#renderLitBy();
    this.#part("none").hidden = surface !== null;
    this.#part("picked").hidden = surface === null;
    if (surface !== null)
      this.#part("name").textContent = surfaceLabel(venue, surface);
    const place = this.#part<HTMLButtonElement>("place");
    place.hidden = placement !== null;
    place.disabled =
      face === undefined || placements.length >= MAX_CAST_PLACEMENTS;
    for (const name of ["chosen", "duplicate", "remove"])
      this.#part(name).hidden = placement === null;
    const locked = placement?.locked === true;
    this.#part("lock-note").hidden = !locked;
    if (placement === null) return;
    for (const name of ["free", "fill", "ratio", "remove"])
      this.#part<HTMLButtonElement>(name).disabled = locked;
    const pose = poseOf(placement.area);
    const { fade = SHARP } = placement;
    for (const field of this.#numbers()) {
      field.disabled = locked;
      const { number, key } = field.dataset;
      const value =
        number === "source"
          ? placement.source[key as keyof Rect]
          : number === "fade"
            ? fade[key as keyof Edges]
            : pose[key as keyof Pose];
      showNumber(
        field,
        String(
          Number(
            value.toFixed(number === "source" ? 0 : key === "angle" ? 1 : 3)
          )
        )
      );
    }
    const { source } = placement;
    const { top, right, bottom, left } = fade;
    this.#part("fade-value").textContent = placement.fade
      ? [top, right, bottom, left].map((n) => +n.toFixed(2)).join(" · ")
      : t.fadeNone;
    this.#part("area-value").textContent =
      `${pose.width.toFixed(2)}×${pose.height.toFixed(2)}`;
    this.#part("source-value").textContent =
      `${source.x}, ${source.y} · ${source.width}×${source.height}`;
  }

  #numbers(): NodeListOf<HTMLInputElement> {
    return this.#root.querySelectorAll<HTMLInputElement>("[data-number]");
  }

  /** 作品か面の絵に、配置の枠と、選んでいるものの四隅のつまみを重ねる。 */
  #frame(
    name: "art" | "front",
    box: Rect,
    quads: readonly (Quad | null)[]
  ): void {
    const { placed, placement, surface } = this.#editor;
    this.#zooms[name].show(name === "front" ? (surface ?? "") : "");
    this.#part(name).style.setProperty(
      "--ratio",
      String(box.width / box.height)
    );
    const lines = this.#part<SVGSVGElement>(`${name}-lines`);
    lines.setAttribute(
      "viewBox",
      `${box.x} ${box.y} ${box.width} ${box.height}`
    );
    // ドラッグしている枠を作り直すと、ポインタを見失う。
    while (lines.children.length > quads.length)
      lines.lastElementChild!.remove();
    while (lines.children.length < quads.length) {
      const index = lines.children.length;
      const polygon = this.#polygon(null, index, false);
      this.#grab(polygon, name, null, () =>
        this.#editor.selectPlacement(index)
      );
      lines.appendChild(polygon);
    }
    quads.forEach((quad, index) => {
      const polygon = lines.children[index]!;
      polygon.setAttribute("points", quad ? pointsOf(cornersOf(quad)) : "");
      polygon.toggleAttribute("data-selected", index === placed);
    });

    const chosen = placed === null || placement?.locked ? null : quads[placed];
    const handles = this.#part(`${name}-handles`);
    handles.hidden = !chosen;
    if (!chosen) return;
    QUAD_CORNERS.forEach((corner, index) => {
      let handle = handles.children[index] as HTMLButtonElement | undefined;
      if (handle === undefined) {
        handle = document.createElement("button");
        handle.type = "button";
        handle.className = "surface-handle";
        const label = (name === "art" ? t.cropCorner : t.placeCorner)(
          cast.corner(index)
        );
        handle.title = label;
        handle.setAttribute("aria-label", label);
        this.#grab(handle, name, corner);
        handles.appendChild(handle);
      }
      const { x, y } = chosen[corner];
      handle.style.left = `${((x - box.x) / box.width) * 100}%`;
      handle.style.top = `${((y - box.y) / box.height) * 100}%`;
    });
  }

  /** つまみか枠を引く。`corner` が無ければ全体を動かす。 */
  #grab(
    target: HTMLElement | SVGElement,
    name: "art" | "front",
    corner: (typeof QUAD_CORNERS)[number] | null,
    choose?: () => void
  ): void {
    const editor = this.#editor;
    const locate = (event: PointerEvent): Point => {
      const lines = this.#part<SVGSVGElement>(`${name}-lines`);
      const shown = lines.getBoundingClientRect();
      const { x, y, width, height } = lines.viewBox.baseVal;
      return {
        x: x + ((event.clientX - shown.left) / shown.width) * width,
        y: y + ((event.clientY - shown.top) / shown.height) * height,
      };
    };
    let start: { at: Point; source: Rect; area: Quad } | null = null;
    target.addEventListener("pointerdown", ((event: PointerEvent) => {
      if (event.button !== 0) return;
      choose?.();
      const { placement } = editor;
      if (placement === null || placement.locked) return;
      start = {
        at: locate(event),
        source: placement.source,
        area: placement.area,
      };
      editor.startGesture();
      target.setPointerCapture(event.pointerId);
    }) as EventListener);
    target.addEventListener("pointermove", ((event: PointerEvent) => {
      if (start === null || !target.hasPointerCapture(event.pointerId)) return;
      const at = locate(event);
      const by = { x: at.x - start.at.x, y: at.y - start.at.y };
      if (name === "art") this.#crop(start.source, corner, by);
      else
        editor.changePlacement({ area: this.#moved(start.area, corner, by) });
    }) as EventListener);
    for (const end of ["pointerup", "pointercancel"])
      target.addEventListener(end, () => {
        start = null;
        editor.endGesture();
      });
  }

  #moved(
    area: Quad,
    corner: (typeof QUAD_CORNERS)[number] | null,
    by: Point
  ): Quad {
    if (corner === null) return shifted(area, by);
    const to = { x: area[corner].x + by.x, y: area[corner].y + by.y };
    return this.#part<HTMLInputElement>("free").checked
      ? { ...area, [corner]: to }
      : scaled(area, corner, to);
  }

  /** 作品の範囲を、作品の中に留めて動かす。隅なら、向かいの隅は動かさない。 */
  #crop(
    from: Rect,
    corner: (typeof QUAD_CORNERS)[number] | null,
    by: Point
  ): void {
    const { canvas } = this.#editor.mapping;
    const clamp = (n: number, low: number, high: number) =>
      Math.round(Math.min(Math.max(n, low), high));
    if (corner === null) {
      this.#editor.changePlacement({
        source: {
          x: clamp(from.x + by.x, 0, canvas.width - from.width),
          y: clamp(from.y + by.y, 0, canvas.height - from.height),
        },
      });
      return;
    }
    const [right, bottom] = [from.x + from.width, from.y + from.height];
    const x0 = corner.endsWith("Left")
      ? clamp(from.x + by.x, 0, right - 1)
      : from.x;
    const y0 = corner.startsWith("top")
      ? clamp(from.y + by.y, 0, bottom - 1)
      : from.y;
    const x1 = corner.endsWith("Right")
      ? clamp(right + by.x, from.x + 1, canvas.width)
      : right;
    const y1 = corner.startsWith("bottom")
      ? clamp(bottom + by.y, from.y + 1, canvas.height)
      : bottom;
    this.#editor.changePlacement({
      source: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
    });
  }

  /** 受け側の絵を、`size` の大きさで映す。`view` が無ければ作品の全体。 */
  #draw(
    name: Picture,
    size: Size,
    view?: OutputView,
    beams?: readonly CastBeam[]
  ): void {
    // 最小化している間は、作品の取り込みも止める。
    if (!this.#shows(name)) this.#drop(name);
    if (this.#runOrigin === null || !this.#shows(name)) return;
    const { fit, test } = this.#editor;
    const { canvas } = this.#editor.mapping;
    const layout: OutputLayout = {
      canvas,
      fit,
      output: defaultCastOutput(size, canvas),
      ...(view && { view }),
      ...(beams && { beams }),
      // 枠線は、編集の画面が自分で重ねている。
      ...(test.pattern && { pattern: test.pattern }),
    };
    const mesh = view ? (this.#editor.venue?.mesh ?? null) : null;
    if (name === "venue") this.#pattern.hide();
    const picture = this.#pictures.get(name);
    if (picture !== undefined) picture.arrange(layout, mesh);
    else
      this.#pictures.set(
        name,
        new ReceiverFrame({
          view: window,
          container: this.#part(`${name}-picture`),
          place: "console",
          runOrigin: this.#runOrigin,
          layout,
          mesh,
        })
      );
  }

  #drop(name: Picture): void {
    if (name === "venue") this.#pattern.hide();
    this.#pictures.get(name)?.remove();
    this.#pictures.delete(name);
  }

  #clearPictures(): void {
    for (const name of PICTURES) this.#drop(name);
  }

  #part<T = HTMLElement>(name: string): T {
    return this.#find(`[data-surface="${name}"]`);
  }

  /** `MappingTools` にある、合わせ方によらない欄。 */
  #head<T = HTMLElement>(name: string): T {
    return this.#find(`[data-map="${name}"]`);
  }

  #find<T>(selector: string): T {
    const found = this.#root.querySelector(selector);
    if (found === null) throw new Error(`部品がありません: ${selector}`);
    return found as T;
  }

  #connect(): void {
    const editor = this.#editor;
    for (const button of this.#ways())
      button.addEventListener("click", () =>
        editor.useSurfaces(button.dataset.way === "surface")
      );
    this.#head("fit").addEventListener("change", () => {
      const { value } = this.#head<HTMLSelectElement>("fit");
      const fit = CAST_FIT_MODES.find((mode) => mode === value);
      if (fit !== undefined) editor.setFit(fit);
    });
    this.#head("undo").addEventListener("click", () => editor.undo());
    this.#head("redo").addEventListener("click", () => editor.redo());
    for (const [name, action] of [
      ["place", () => editor.place()],
      ["duplicate", () => editor.duplicatePlacement()],
      ["remove", () => editor.removePlacement()],
      ["fill", () => this.#fill()],
      ["ratio", () => this.#match()],
      [
        "simulate",
        () => {
          this.#simulate = !this.#simulate;
          this.render();
        },
      ],
      [
        "reset-view",
        () => {
          this.#seen = null;
          this.render();
        },
      ],
    ] as const)
      this.#part(name).addEventListener("click", action);

    for (const field of this.#numbers()) {
      watchTyping(field);
      field.addEventListener("change", () => {
        const { number, key } = field.dataset;
        const { placement } = editor;
        const value = Number(field.value);
        if (placement !== null && field.value !== "" && Number.isFinite(value))
          editor.changePlacement(
            number === "source"
              ? { source: { [key!]: Math.round(value) } }
              : number === "fade"
                ? { fade: { [key!]: value } }
                : { area: posed(placement.area, { [key!]: value }) }
          );
        // 受け付けなかった値を欄に残さない。
        this.render();
      });
    }
    this.#connectOverlap();
    this.#connectVenue();
    this.#connectSpread();
  }

  #connectOverlap(): void {
    const editor = this.#editor;
    const overlap = this.#part<HTMLSelectElement>("overlap");
    overlap.addEventListener("change", () =>
      editor.setBlend(
        overlap.value === "all"
          ? null
          : { width: overlap.value === "split" ? 0 : 1 }
      )
    );
    const width = this.#part<HTMLInputElement>("overlap-width");
    let sliding = false;
    width.addEventListener("input", () => {
      if (!sliding) editor.startGesture();
      sliding = true;
      editor.setBlend({ width: width.valueAsNumber / 100 });
    });
    width.addEventListener("change", () => {
      sliding = false;
      editor.endGesture();
    });
  }

  #fill(): void {
    const { placement, venue } = this.#editor;
    const face = placement && venue?.surfaces.get(placement.surface);
    if (!face) return;
    const { width, height } = face;
    this.#editor.changePlacement({
      area: rectQuad({ x: -width / 2, y: -height / 2, width, height }),
    });
  }

  /** 幅を保ったまま、高さを作品の範囲の縦横比に合わせる。 */
  #match(): void {
    const { placement } = this.#editor;
    if (placement === null) return;
    const { source, area } = placement;
    const height = (poseOf(area).width * source.height) / source.width;
    this.#editor.changePlacement({ area: posed(area, { height }) });
  }

  /** 視点の候補から、目を決める。 */
  #eyeAt(from: string): Optics | null {
    const { venue } = this.#editor;
    if (venue === null || this.#orbit === null) return null;
    const here = orbitOptics(this.#orbit, this.#venueSize());
    const output = venue.outputs[Number(from)];
    if (from !== "" && output?.kind === "projector") return output.optics;
    if (from !== "seat" || this.#stage === null) return here;
    const [seatX, , seatZ] = this.#stage.seat;
    const pos: Vec3 = [seatX, EYE, seatZ];
    const [x, y, z] = this.#orbit.center.map((n, i) => n - pos[i]!) as Vec3;
    const away = Math.hypot(x, z);
    return {
      ...here,
      pos,
      // 会場の真ん中に座っていたら、正面の奥を見る。
      rot:
        away < 0.5 ? [0, 0, 0] : [Math.atan2(y, away), Math.atan2(-x, -z), 0],
      throwRatio: 0.7,
    };
  }

  #startSpread(): void {
    const { venue, mapping } = this.#editor;
    const eye = this.#eyeAt("seat");
    if (venue === null || eye === null) return;
    this.#panes.open("venue");
    const from = this.#part<HTMLSelectElement>("spread-from");
    from.replaceChildren(
      new Option(t.seat, "seat"),
      ...venue.outputs.flatMap(({ kind }, index) =>
        kind === "projector"
          ? [new Option(this.#outputNames[index] ?? "", String(index))]
          : []
      ),
      new Option(t.here, "")
    );
    this.#spread = new SpreadView(
      venue,
      mapping.canvas,
      eye,
      this.#venueSize()
    );
    this.render();
    from.focus();
  }

  #endSpread(apply: boolean): void {
    const placements = this.#spread?.placements ?? [];
    this.#spread = null;
    if (!apply || !this.#editor.spread(placements)) this.render();
    this.#part("spread").focus();
  }

  #connectSpread(): void {
    this.#part("spread").addEventListener("click", () => this.#startSpread());
    const solo = this.#part<HTMLSelectElement>("solo");
    solo.addEventListener("change", () =>
      this.#editor.setSolo(SOLOS.find((name) => name === solo.value) ?? null)
    );
    this.#part("spread-apply").addEventListener("click", () =>
      this.#endSpread(true)
    );
    this.#part("spread-cancel").addEventListener("click", () =>
      this.#endSpread(false)
    );
    const from = this.#part<HTMLSelectElement>("spread-from");
    from.addEventListener("change", () => {
      const eye = this.#eyeAt(from.value);
      // プロジェクタから見るときは、映る範囲の全体に作品を当てる。
      const whole = /^\d+$/.test(from.value);
      if (eye !== null) this.#spread?.look(eye, whole);
      this.render();
    });
    const size = this.#part<HTMLInputElement>("spread-size");
    size.addEventListener("input", () => {
      if (this.#spread === null) return;
      this.#spread.percent = size.valueAsNumber;
      this.#spread.settle();
      this.render();
    });
  }

  #connectVenue(): void {
    const stage = this.#part<SVGSVGElement>("venue-lines");
    let last: { x: number; y: number; far: number } | null = null;
    /** 引いているもの。まとめて配る枠か、その隅か、会場。 */
    let held = "";
    const locate = (event: PointerEvent): Point => {
      const { left, top } = stage.getBoundingClientRect();
      return { x: event.clientX - left, y: event.clientY - top };
    };
    stage.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      last = { x: event.clientX, y: event.clientY, far: 0 };
      held = (event.target as SVGElement).dataset.kind ?? "";
      stage.setPointerCapture(event.pointerId);
    });
    stage.addEventListener("pointermove", (event) => {
      if (last === null || this.#orbit === null) return;
      const [dx, dy] = [event.clientX - last.x, event.clientY - last.y];
      const far = last.far + Math.hypot(dx, dy);
      last = { x: event.clientX, y: event.clientY, far };
      if (far <= CLICK_SLOP) return;
      const spread = this.#spread;
      if (spread !== null) {
        if (held === "corner") spread.resize(locate(event));
        else if (held === "frame") spread.move({ x: dx, y: dy });
        else spread.turn({ x: dx, y: dy });
        this.#renderVenue();
        return;
      }
      const { yaw, pitch } = this.#orbit;
      this.#orbit = {
        ...this.#orbit,
        yaw: yaw - dx * 0.006,
        pitch: Math.min(1.5, Math.max(-1.5, pitch + dy * 0.006)),
      };
      this.#renderVenue();
    });
    stage.addEventListener("pointerup", (event) => {
      const { venue } = this.#editor;
      const clicked = last !== null && last.far <= CLICK_SLOP;
      if (clicked && this.#roaming) last = null;
      else if (clicked && venue && this.#orbit) {
        const { x, y } = locate(event);
        const camera =
          this.#spread?.camera ?? orbitOptics(this.#orbit, this.#venueSize());
        const code = pick(venue, camera, [x, y]);
        if (this.#spread === null) this.#editor.selectSurface(code);
        else if (code !== null) this.#spread.toggle(code);
      } else this.#spread?.settle();
      if (this.#spread !== null) this.render();
      last = null;
    });
    stage.addEventListener("pointercancel", () => (last = null));
    stage.addEventListener(
      "wheel",
      (event) => {
        if (this.#orbit === null) return;
        event.preventDefault();
        if (this.#spread !== null) {
          this.#spread.zoom(Math.exp(-event.deltaY * 0.0015));
          this.#spread.settle();
          this.render();
          return;
        }
        const far = this.#orbit.far * Math.exp(event.deltaY * 0.0015);
        this.#orbit = {
          ...this.#orbit,
          far: Math.min(500, Math.max(0.3, far)),
        };
        this.#renderVenue();
      },
      { passive: false }
    );
  }
}
