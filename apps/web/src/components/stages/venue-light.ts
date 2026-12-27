/** プロジェクタをつなぎ、光を物の角に重ねて、位置を求める手順 (#1449 / ADR 1449)。 */
import { venueLightMessages } from "../../lib/i18n/stage-venue-light";
import type { Pixel } from "../../lib/stages/calibrate";
import type { Panel } from "../../lib/stages/display-row";
import type { ProjectorDef } from "../../lib/stages/model";
import {
  canListScreens,
  connectedScreens,
  type ConnectedScreen,
} from "../../lib/stages/screens";
import { fitVenue, type Piece } from "../../lib/stages/venue-fit";
import {
  aimedAt,
  displayThings,
  edgesOf,
  guessed,
  hidden,
  layoutOf,
  litLine,
  marksFor,
  outlineOf,
  placedIn,
  solvedProjector,
  type Marks,
  type Thing,
} from "../../lib/stages/venue-things";
import { opticsOf } from "../../lib/stages/venue-view";
import { pageLocale } from "../../scripts/ui/page-locale";
import { TestOutput, type Picture } from "./test-output";
import { button, el, group, numberField, numberOf, row } from "./venue-dom";
import { thingsPicture } from "./venue-picture";

const t = venueLightMessages(pageLocale());
/** 続けて動かしている間は求めず、手が止まってから求める (ms)。 */
const QUIET = 200;
const SIZES = ["width", "height", "depth", "base"] as const;
type SizeKey = (typeof SIZES)[number];

/** 画面と共有する、作りかけの会場。 */
export interface VenueDraft {
  panels: Panel[];
  things: Thing[];
  projectors: ProjectorDef[];
  /** 並べた画面の呼び名。 */
  panelName: (at: number) => string;
}
export type LightStep = "connect" | "align" | "check";
/** 角ごとの画素。`set` は、本物に重なったと確かめたか。 */
interface Corner {
  px: Pixel;
  set: boolean;
  /** 手で動かしたか。求め直しても、見当の場所へ戻さない。 */
  held?: boolean;
}

export function startVenueLight(
  root: HTMLElement,
  venue: VenueDraft,
  changed: () => void
) {
  const find = <T extends HTMLElement>(selector: string) =>
    root.querySelector<T>(selector)!;
  const rows = find("[data-outputs]");
  const tabs = find("[data-lamps]");
  const picture = find("[data-picture]");
  const pictureState = find("[data-picture-state]");
  const model = find("[data-model]");
  const list = find("[data-things]");
  const result = find("[data-result]");
  const lens = find<HTMLInputElement>("[data-lens]");
  const readNote = find("[data-screens-note]");

  let step: LightStep | null = null;
  let screens: ConnectedScreen[] = [];
  const outputs = new Map<string, TestOutput>();
  const chosen = new Map<string, number>();
  const blocked = new Set<string>();
  const ratios = new Map<string, number>();
  /** 大きさを入れ終えた物。保存した物は、入れ終えている。 */
  const measured = new Map<string, Set<SizeKey>>(
    venue.things.map(({ code }) => [code, new Set(SIZES)])
  );
  const drafts = new Map<string, Map<string, Corner[]>>();
  let lamp = 0;
  let selected = "";
  let current = 0;
  let black = false;
  let timer = 0;

  /* ---------- 作りかけの読み取り ---------- */
  const all = () => [...displayThings(venue.panels), ...venue.things];
  const isDisplay = (code: string) => venue.panels.some((p) => p.code === code);
  const keysOf = (piece: Piece) =>
    SIZES.filter((k) => k !== "depth" || piece.kind === "box");
  const sized = ({ code, piece }: Thing) =>
    isDisplay(code) || keysOf(piece).every((k) => measured.get(code)?.has(k));
  const nameOf = (thing: Thing) => {
    const at = venue.panels.findIndex((p) => p.code === thing.code);
    return at < 0 ? thing.name : venue.panelName(at);
  };
  const now = () => all().find((thing) => thing.code === selected);
  const projector = () => venue.projectors[lamp];

  function cornersFor(p: ProjectorDef, thing: Thing): Corner[] {
    const mine = drafts.get(p.code!) ?? new Map<string, Corner[]>();
    drafts.set(p.code!, mine);
    let corners = mine.get(thing.code);
    if (!corners) {
      // 前に合わせた設定があれば、その映る所から始める。
      const known = p.rough ? [] : aimedAt(p, thing);
      corners = guessed(thing.piece, known, p).map((px, i) => ({
        px: known[i] ?? px,
        set: false,
      }));
      mine.set(thing.code, corners);
    }
    return corners;
  }
  /** 合わせた角を手がかりに、残りの角の始める所を直す。 */
  function reguess(p: ProjectorDef, thing: Thing) {
    const corners = cornersFor(p, thing);
    const known = p.rough ? [] : aimedAt(p, thing);
    const next = guessed(
      thing.piece,
      corners.map((c) => (c.set ? c.px : null)),
      p
    );
    corners.forEach((c, i) => {
      if (!c.set && !c.held) c.px = known[i] ?? next[i]!;
    });
  }
  const setCount = (code: string) =>
    venue.projectors.reduce(
      (sum, p) =>
        sum +
        (drafts.get(p.code!)?.get(code) ?? []).filter((c) => c.set).length,
      0
    );
  function marks(): Marks {
    const ready = new Set(all().flatMap((x) => (sized(x) ? [x.code] : [])));
    return new Map(
      [...drafts].map(([p, things]) => [
        p,
        new Map(
          [...things]
            .filter(([code]) => ready.has(code))
            .map(([code, corners]) => [
              code,
              corners.map((c) => (c.set ? c.px : null)),
            ])
        ),
      ])
    );
  }

  /* ---------- 映す ---------- */
  function outputOf(p: ProjectorDef): TestOutput {
    const code = p.code!;
    const have = outputs.get(code);
    if (have) return have;
    const at = () => venue.projectors.findIndex((x) => x.code === code);
    const made = new TestOutput({
      onChange: () => {
        const { size, full } = made;
        if (size && full) resize(at(), size);
        refresh();
      },
      onMove: (px) => {
        if (step !== "align") return;
        if (at() !== lamp) pickLamp(at());
        move(px);
      },
      onKeydown: (e) => {
        if (step === "align" && at() !== lamp) pickLamp(at());
        keydown(e);
      },
    });
    outputs.set(code, made);
    return made;
  }
  /** 出している画面の大きさに直す。合わせた角は、同じ所を照らし続ける。 */
  function resize(at: number, [width, height]: Pixel) {
    const p = venue.projectors[at];
    if (!p || (p.width === width && p.height === height)) return;
    for (const corners of drafts.get(p.code!)?.values() ?? [])
      for (const c of corners)
        c.px = [(c.px[0] / p.width) * width, (c.px[1] / p.height) * height];
    venue.projectors[at] = { ...p, width, height };
    changed();
    later();
  }
  function toggle(p: ProjectorDef) {
    const output = outputOf(p);
    if (output.isOpen) output.close();
    else {
      const screen = screens[chosen.get(p.code!) ?? -1];
      if (output.open(screen?.place)) {
        blocked.delete(p.code!);
        if (screen) resize(venue.projectors.indexOf(p), screen.pixels);
      } else blocked.add(p.code!);
    }
    refresh();
  }
  const stateOf = (p: ProjectorDef): [string, string] => {
    const output = outputs.get(p.code!);
    if (blocked.has(p.code!)) return ["blocked", t.blocked];
    if (!output?.isOpen) return ["dark", t.dark];
    return output.full
      ? ["lit", t.lit(output.size!.join("×"))]
      : ["small", t.small];
  };

  /** 映す絵。編集画面の図も、同じものから描く。 */
  function pictureOf(p: ProjectorDef, n: number): Picture {
    const base: Picture = {
      title: t.windowTitle(n + 1),
      width: p.width,
      height: p.height,
      pattern: black ? "black" : "number",
      cross: null,
      label: String(n + 1),
      lines: [],
    };
    if (black || step === "connect") return base;
    if (step === "check") {
      const optics = opticsOf(p);
      return {
        ...base,
        pattern: "outline",
        lines: p.rough
          ? []
          : all().flatMap((thing) =>
              outlineOf(thing).flatMap(([a, b]) => {
                const line = litLine(optics, a, b);
                return line ? [line] : [];
              })
            ),
      };
    }
    const thing = now();
    if (!thing || n !== lamp) return { ...base, pattern: "number" };
    const corners = cornersFor(p, thing);
    const shown = (i: number) =>
      corners[i]!.set || i === current || !hidden(thing.piece, i);
    return {
      ...base,
      pattern: "cross",
      cross: corners[current]!.px,
      label: String(current + 1),
      lines: edgesOf(thing.piece).flatMap(([a, b]) =>
        shown(a) && shown(b)
          ? [[corners[a]!.px, corners[b]!.px] as [Pixel, Pixel]]
          : []
      ),
      marks: corners.flatMap(({ px, set }, i) =>
        set && i !== current ? [{ px, label: String(i + 1) }] : []
      ),
    };
  }
  /** 編集画面の図。中心が数字に隠れないよう、番号は脇に置く。 */
  function preview(p: ProjectorDef, view: Picture): string {
    const { width, height } = p;
    const u = height / 540;
    const line = ([a, b]: [Pixel, Pixel], name: string) =>
      `<line class="${name}" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/>`;
    const cross = ([x, y]: Pixel, label: string, name: string, arm: number) =>
      `<g class="${name}">` +
      line(
        [
          [x - arm, y],
          [x + arm, y],
        ],
        ""
      ) +
      line(
        [
          [x, y - arm],
          [x, y + arm],
        ],
        ""
      ) +
      `<circle cx="${x}" cy="${y}" r="${arm / 2}"/>` +
      `<text style="font-size:${22 * u}px" x="${x + (x > width * 0.9 ? -20 : 20) * u}" y="${y + (y < height * 0.1 ? 34 : -14) * u}">${label}</text></g>`;
    const inside =
      view.pattern === "number"
        ? `<text class="big" style="font-size:${240 * u}px" x="${width / 2}" y="${height / 2 + 85 * u}">${view.label}</text>`
        : view.lines.map((x) => line(x, "edge")).join("") +
          (view.marks ?? [])
            .map((m) => cross(m.px, m.label, "mark", 14 * u))
            .join("") +
          (view.cross ? cross(view.cross, view.label, "mark now", 34 * u) : "");
    return `<svg viewBox="0 0 ${width} ${height}" aria-hidden="true"><rect width="${width}" height="${height}"/>${view.pattern === "black" ? "" : inside}</svg>`;
  }

  /* ---------- 角を動かす ---------- */
  function mark(): Corner | null {
    const [p, thing] = [projector(), now()];
    return p && thing ? cornersFor(p, thing)[current]! : null;
  }
  function move([x, y]: Pixel) {
    const [p, m] = [projector(), mark()];
    if (!p || !m || black) return;
    m.px = [
      Math.min(Math.max(x, 0), p.width),
      Math.min(Math.max(y, 0), p.height),
    ];
    m.held = true;
    if (m.set) later();
    draw();
  }
  function confirm() {
    const [p, thing, m] = [projector(), now(), mark()];
    if (!p || !thing || !m) return;
    m.set = true;
    reguess(p, thing);
    const corners = cornersFor(p, thing);
    const order = corners.map((_, i) => (current + 1 + i) % corners.length);
    current =
      order.find((i) => !corners[i]!.set && !hidden(thing.piece, i)) ?? current;
    later();
    render();
  }
  function keydown(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.code === "KeyB") {
      if (!e.repeat) black = !black;
      e.preventDefault();
      return refresh();
    }
    const m = mark();
    if (step !== "align" || !m) return;
    const by = e.shiftKey ? 10 : 1;
    const ways: Record<string, Pixel> = {
      ArrowLeft: [-by, 0],
      ArrowRight: [by, 0],
      ArrowUp: [0, -by],
      ArrowDown: [0, by],
    };
    const way = ways[e.key];
    if (way) move([m.px[0] + way[0], m.px[1] + way[1]]);
    else if (e.key !== "Enter" || e.repeat) return;
    else if (!black) confirm();
    e.preventDefault();
  }
  document.addEventListener("keydown", (e) => {
    // 欄の中では、矢印も文字も欄のもの。
    const busy = (e.target as Element).closest?.(
      "input, select, textarea, summary, a"
    );
    if (!step || busy) return;
    // ボタンの上の Enter は、そのボタンを押す。角の番号だけは、次の角へ進める。
    if (
      e.key === "Enter" &&
      (e.target as Element).closest("button:not([data-corner])")
    )
      return;
    keydown(e);
  });
  const drag = (e: PointerEvent) => {
    const p = projector();
    const box = picture.querySelector("svg")?.getBoundingClientRect();
    if (step !== "align" || !p || !box || !(e.buttons & 1)) return;
    move([
      ((e.clientX - box.left) / box.width) * p.width,
      ((e.clientY - box.top) / box.height) * p.height,
    ]);
  };
  picture.addEventListener("pointerdown", (e) => {
    const [p, thing] = [projector(), now()];
    const box = picture.querySelector("svg")?.getBoundingClientRect();
    if (step !== "align" || !p || !thing || !box) return;
    // 番号の近くを押したら、その角を選ぶ。
    const reach = 18;
    const near = cornersFor(p, thing)
      .map(({ px }, i) => ({
        i,
        far: Math.hypot(
          box.left + (px[0] / p.width) * box.width - e.clientX,
          box.top + (px[1] / p.height) * box.height - e.clientY
        ),
      }))
      .filter(({ i, far }) => far < reach && !hidden(thing.piece, i))
      .sort((a, b) => a.far - b.far)[0];
    picture.setPointerCapture(e.pointerId);
    if (near && near.i !== current) {
      current = near.i;
      return render();
    }
    drag(e);
  });
  picture.addEventListener("pointermove", drag);

  /* ---------- 位置を求める ---------- */
  function later() {
    clearTimeout(timer);
    timer = window.setTimeout(settle, QUIET);
  }
  function say(state: string, ...lines: string[]) {
    result.dataset.state = state;
    result.replaceChildren(
      ...lines.map((words) => el("p", { textContent: words }))
    );
  }
  function settle() {
    clearTimeout(timer);
    const things = all();
    const waiting = things.find((x) => setCount(x.code) && !sized(x));
    const found = marksFor(marks(), venue.projectors, things);
    if (!things.length) return say("", t.addFirst);
    if (waiting) return say("", t.needSize(nameOf(waiting)));
    if (!found.length) {
      const blank = things.find((x) => !sized(x));
      return say(
        "",
        t.matchFirst,
        ...(blank ? [t.needSize(nameOf(blank))] : [])
      );
    }
    const fitted = fitVenue(
      things.map((x) => x.piece),
      venue.projectors.map((p) => ({
        width: p.width,
        height: p.height,
        throwRatio: ratios.get(p.code!) ?? p.throwRatio,
        shiftV: p.shiftV ?? 0,
        known: ratios.has(p.code!),
      })),
      found
    );
    if (!fitted.ok) {
      if (fitted.reason === "few") return say("", t.few(fitted.need));
      if (fitted.reason === "apart") return say("", t.apart(fitted.lamp + 1));
      return say("bad", t[fitted.reason]);
    }
    const { misses, vague } = fitted.fit;
    const { lamps, spots } = placedIn(fitted.fit, things);
    const first = venue.panels.length;
    spots.slice(first).forEach((spot, i) => {
      if (spot) venue.things[i]!.spot = spot;
    });
    lamps.forEach((optics, i) => {
      if (optics)
        venue.projectors[i] = solvedProjector(venue.projectors[i]!, optics);
    });
    // 角をまだ合わせていない物は、残りの見当も新しい位置から付け直す。
    for (const p of venue.projectors)
      for (const thing of all())
        if (drafts.get(p.code!)?.has(thing.code)) reguess(p, thing);
    const left = things.filter((x) => !isDisplay(x.code) && !x.spot);
    const mean = misses.reduce((sum, n) => sum + n, 0) / misses.length;
    say(
      "ok",
      t.solved(mean.toFixed(1)),
      ...vague.flatMap((v, i) => (v ? [t.vague(i + 1)] : [])),
      ...(left.length ? [t.waiting(left.map(nameOf).join(", "))] : [])
    );
    changed();
    draw();
  }

  /* ---------- 画面 ---------- */
  function pickLamp(at: number) {
    lamp = at;
    const p = projector();
    const thing = now();
    if (p && thing) current = firstOpen(p, thing);
    render();
  }
  function firstOpen(p: ProjectorDef, thing: Thing) {
    const at = cornersFor(p, thing).findIndex((c) => !c.set);
    return Math.max(0, at);
  }
  function pickThing(code: string) {
    selected = code;
    const [p, thing] = [projector(), now()];
    if (p && thing) current = firstOpen(p, thing);
    render();
  }

  function drawRows() {
    rows.replaceChildren(
      ...venue.projectors.map((p, i) => {
        const [state, words] = stateOf(p);
        const view = el("div", { className: "vs-monitor" });
        view.innerHTML = preview(p, pictureOf(p, i));
        const go = button(
          state === "dark" || state === "blocked" ? t.project : t.stop,
          "project"
        );
        go.dataset.lamp = String(i);
        const cells: Node[] = [
          view,
          el(
            "div",
            {},
            el("strong", {}, t.output(i + 1)),
            el("p", { className: "vs-state", textContent: words })
          ),
        ];
        if (screens.length) {
          const pick = el<HTMLSelectElement>(
            "select",
            { className: "field field-dense", ariaLabel: t.screen },
            el<HTMLOptionElement>("option", {
              value: "-1",
              textContent: t.moveYourself,
            }),
            ...screens.map(({ label, pixels }, n) =>
              el<HTMLOptionElement>("option", {
                value: String(n),
                textContent: `${label} (${pixels.join("×")})`,
              })
            )
          );
          pick.dataset.lamp = String(i);
          pick.value = String(chosen.get(p.code!) ?? -1);
          cells.push(pick);
        }
        const item = el("li", {}, ...cells, go);
        item.dataset.state = state;
        return item;
      })
    );
  }
  function drawTabs() {
    tabs.replaceChildren(
      ...venue.projectors.map((_, i) => {
        const tab = el<HTMLButtonElement>("button", {
          type: "button",
          className: "button button-dense",
          textContent: t.output(i + 1),
          ariaPressed: String(i === lamp),
        });
        tab.dataset.lampTab = String(i);
        return tab;
      })
    );
  }
  /** 絵と図だけを描き直す。 */
  function draw() {
    if (!step) return;
    venue.projectors.forEach((p, i) => {
      const output = outputs.get(p.code!);
      if (output?.isOpen) output.draw(pictureOf(p, i));
    });
    const p = projector();
    if (step === "connect" || !p) return;
    picture.innerHTML = preview(p, pictureOf(p, lamp));
    const [state, words] = stateOf(p);
    pictureState.textContent = words;
    pictureState.dataset.state = state;
    find("[data-project]").textContent =
      state === "dark" || state === "blocked" ? t.project : t.stop;
    const placed = all().filter(
      (x) => x.spot && (sized(x) || step === "check")
    );
    const { width, height } = model.getBoundingClientRect();
    find("[data-model-box]").hidden = !placed.length;
    if (placed.length)
      model.innerHTML = thingsPicture(
        placed.map((x) => ({
          name: nameOf(x),
          lines: outlineOf(x),
          on: x.code === selected,
        })),
        venue.projectors.flatMap((x, i) =>
          x.rough ? [] : [{ label: String(i + 1), optics: opticsOf(x) }]
        ),
        { width: Math.round(width) || 480, height: Math.round(height) || 220 }
      );
  }
  function form(thing: Thing) {
    const p = projector()!;
    const corners = cornersFor(p, thing);
    const at = layoutOf(thing.piece);
    const show = (n: number) => (8 + n * 84).toFixed(1);
    const sketch = el("div", { className: "sketch" });
    sketch.innerHTML =
      `<svg viewBox="0 0 100 100" aria-hidden="true">` +
      edgesOf(thing.piece)
        .map(
          ([a, b]) =>
            `<line${hidden(thing.piece, a) || hidden(thing.piece, b) ? ' class="back"' : ""} x1="${show(at[a]![0])}" y1="${show(at[a]![1])}" x2="${show(at[b]![0])}" y2="${show(at[b]![1])}"/>`
        )
        .join("") +
      "</svg>";
    corners.forEach(({ set }, i) => {
      const dot = el<HTMLButtonElement>("button", {
        type: "button",
        textContent: String(i + 1),
        ariaPressed: String(i === current),
        ariaLabel: set ? t.cornerSet(i + 1) : t.corner(i + 1),
      });
      dot.dataset.corner = String(i);
      if (set) dot.dataset.set = "";
      dot.style.left = `${show(at[i]![0])}%`;
      dot.style.top = `${show(at[i]![1])}%`;
      sketch.appendChild(dot);
    });
    const fits = button(t.fits, "fits");
    fits.classList.add("button-primary");
    const parts: Node[] = [
      group(
        t.corners(lamp + 1),
        sketch,
        fits,
        ...(corners[current]!.set ? [button(t.clear, "clear")] : []),
        el("p", {
          className: "vs-note",
          textContent: isDisplay(thing.code) ? t.displayNote : t.skip,
        })
      ),
    ];
    if (isDisplay(thing.code))
      return el("div", { className: "form" }, ...parts);
    const sizes = keysOf(thing.piece).map((k) =>
      numberField(
        k,
        t[k],
        measured.get(thing.code)?.has(k)
          ? (thing.piece as unknown as Record<SizeKey, number>)[k] * 100
          : null,
        { min: k === "base" ? 0 : 1, max: 10000, step: 0.1 }
      )
    );
    const name = el<HTMLInputElement>("input", {
      className: "field field-dense",
      value: thing.name,
      maxLength: 40,
      autocomplete: "off",
    });
    name.dataset.k = "name";
    parts.push(
      group(t.size, row(...sizes.slice(0, -1)), sizes.at(-1)!),
      el("label", {}, t.name, name),
      button(t.remove, "remove")
    );
    return el("div", { className: "form" }, ...parts);
  }
  function drawList() {
    const active = document.activeElement as HTMLElement | null;
    const inside = active && list.contains(active) ? active.dataset : null;
    list.replaceChildren(
      ...all().map((thing) => {
        const open = thing.code === selected;
        const count = setCount(thing.code);
        const head = el<HTMLButtonElement>(
          "button",
          { type: "button", className: "head", ariaExpanded: String(open) },
          nameOf(thing),
          el("small", {}, count ? t.matched(count) : t.unmatched)
        );
        head.dataset.thing = thing.code;
        const item = el("li", {}, head);
        if (open) {
          item.dataset.on = "";
          item.appendChild(form(thing));
        }
        return item;
      })
    );
    if (!inside) return;
    // 押したボタンが無くなっても、続けて矢印と Enter で合わせられるようにする。
    const again = inside.do
      ? `[data-do="${inside.do}"]`
      : inside.thing
        ? `[data-thing="${inside.thing}"]`
        : `[data-corner="${current}"]`;
    (
      list.querySelector<HTMLElement>(again) ??
      list.querySelector<HTMLElement>("[data-corner][aria-pressed=true]")
    )?.focus();
  }
  function render() {
    drawTabs();
    drawList();
    const p = projector();
    const ratio = p && ratios.get(p.code!);
    if (lens !== document.activeElement)
      lens.value = ratio ? String(ratio) : "";
    draw();
  }
  function refresh() {
    if (step === "connect") drawRows();
    draw();
  }

  rows.addEventListener("click", (e) => {
    const go = (e.target as Element).closest<HTMLElement>(
      '[data-do="project"]'
    );
    if (!go) return;
    const at = go.dataset.lamp;
    toggle(venue.projectors[Number(at)]!);
    rows
      .querySelector<HTMLElement>(`[data-do="project"][data-lamp="${at}"]`)
      ?.focus();
  });
  rows.addEventListener("change", (e) => {
    const pick = e.target as HTMLSelectElement;
    chosen.set(
      venue.projectors[Number(pick.dataset.lamp)]!.code!,
      Number(pick.value)
    );
  });
  find("[data-screens]").hidden = !canListScreens();
  find("[data-screens] button").addEventListener("click", async () => {
    const found = await connectedScreens();
    if (!found?.length) {
      readNote.textContent = found ? t.readNone : t.readDenied;
      return;
    }
    screens = found;
    // 台数が同じだけつないであれば、左から順に当てておく。違っていたら番号で分かる。
    venue.projectors.forEach((p, i) => {
      if (!chosen.has(p.code!) && screens[i]) chosen.set(p.code!, i);
    });
    readNote.textContent = "";
    refresh();
  });
  tabs.addEventListener("click", (e) => {
    const tab = (e.target as Element).closest<HTMLElement>("[data-lamp-tab]");
    if (!tab) return;
    pickLamp(Number(tab.dataset.lampTab));
    tabs.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
  });
  find("[data-project]").addEventListener("click", () => {
    const p = projector();
    if (p) toggle(p);
  });
  find("[data-add]").addEventListener("click", (e) => {
    const add = (e.target as Element).closest<HTMLElement>("[data-add-kind]");
    if (!add) return;
    const box = add.dataset.addKind === "box";
    const label = box ? t.box : t.wall;
    const used = new Set(all().map((x) => x.code));
    const names = new Set(all().map(nameOf));
    const mark = box ? "BX" : "WL";
    let n = 1;
    while (used.has(`${mark}${n}`) || names.has(label(n))) n++;
    const size = { height: 1, base: 0 };
    venue.things.push({
      code: `${mark}${n}`,
      name: label(n),
      piece: box
        ? { kind: "box", ...size, width: 1, depth: 1 }
        : { kind: "wall", ...size, width: 1.6 },
      spot: null,
    });
    // 床に付いている物が多いので、床からの高さは 0 で始める。
    measured.set(`${mark}${n}`, new Set(["base"]));
    pickThing(`${mark}${n}`);
    settle();
    list.querySelector<HTMLElement>('[data-corner="0"]')?.focus();
  });
  list.addEventListener("click", (e) => {
    const on = (e.target as Element).closest<HTMLElement>("button")?.dataset;
    if (!on) return;
    if (on.thing) return pickThing(on.thing);
    if (on.corner) {
      current = Number(on.corner);
      return render();
    }
    const m = mark();
    if (on.do === "fits") confirm();
    else if (on.do === "clear" && m) {
      m.set = false;
      m.held = false;
      later();
      render();
    } else if (on.do === "remove") {
      venue.things = venue.things.filter((x) => x.code !== selected);
      for (const mine of drafts.values()) mine.delete(selected);
      measured.delete(selected);
      selected = "";
      changed();
      pickThing(all().at(-1)?.code ?? "");
      settle();
    }
  });
  list.addEventListener("input", (e) => {
    const input = e.target as HTMLInputElement;
    const thing = venue.things.find((x) => x.code === selected);
    const key = input.dataset.k as SizeKey | "name" | undefined;
    if (!thing || !key) return;
    if (key === "name") {
      const name = input.value.trim();
      if (!name) return;
      thing.name = name;
      list.querySelector(
        `[data-thing="${selected}"]`
      )!.firstChild!.textContent = name;
    } else {
      const n = numberOf(input);
      input.toggleAttribute("aria-invalid", n === null);
      const done = measured.get(thing.code)!;
      if (n === null) done.delete(key);
      else {
        done.add(key);
        thing.piece = { ...thing.piece, [key]: n / 100 };
      }
      later();
    }
    changed();
    draw();
  });
  lens.addEventListener("input", () => {
    const p = projector();
    if (!p) return;
    const n = numberOf(lens);
    if (n === null) ratios.delete(p.code!);
    else ratios.set(p.code!, n);
    later();
  });
  new ResizeObserver(() => draw()).observe(model);
  window.addEventListener("pagehide", () => {
    for (const output of outputs.values()) output.close();
  });

  return {
    /** 大きさを入れ終えて、保存できる物。 */
    ready: () => venue.things.filter(sized),
    show(next: LightStep | null) {
      step = next;
      black = false;
      const codes = new Set(venue.projectors.map((p) => p.code!));
      for (const [code, output] of outputs)
        if (!codes.has(code)) {
          output.close();
          outputs.delete(code);
          drafts.delete(code);
        }
      lamp = Math.min(lamp, Math.max(0, venue.projectors.length - 1));
      if (!now()) selected = venue.things[0]?.code ?? all()[0]?.code ?? "";
      if (step === "align") settle();
      if (step === "connect") drawRows();
      find("[data-check-none]").hidden = venue.projectors.some((p) => !p.rough);
      if (step) render();
      else for (const output of outputs.values()) output.draw(null);
    },
  };
}
