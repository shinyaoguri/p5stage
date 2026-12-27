/** 出力の数と種類を決め、ディスプレイの大きさと間隔から空間を作る画面 (#1449 / ADR 1449)。 */
import { stageVenueMessages } from "../../lib/i18n/stage-venue";
import {
  inchesOf,
  nextPanel,
  panelsOf,
  placesOf,
  roughProjectors,
  seatFor,
  SIDES,
  sized,
  solidsOf,
  stacked,
  type Panel,
  type Side,
} from "../../lib/stages/display-row";
import type { ProjectorDef, Stage, StageScene } from "../../lib/stages/model";
import {
  canListScreens,
  connectedScreens,
  type ConnectedScreen,
} from "../../lib/stages/screens";
import { apiMessage, pageLocale, pagePath } from "../../scripts/ui/page-locale";
import { venuePicture } from "./venue-picture";

const t = stageVenueMessages(pageLocale());
const SIZES = ["1920x1080", "3840x2160", "2560x1440", "1920x1200", "1280x720"];
/** 続けて入れている間は送らず、手が止まってから保存する (ms)。 */
const QUIET = 800;

type Pixels = Panel["pixels"];
const sizeOf = ([w, h]: readonly [number, number]) => `${w}x${h}`;
const shown = ([w, h]: readonly [number, number]) => `${w}×${h}`;
const round = (n: number, step: number) => Math.round(n / step) * step;

function el<T extends Node = HTMLElement>(
  tag: string,
  props: Partial<NoInfer<T>> & { className?: string; role?: string },
  ...children: (Node | string)[]
): T {
  const node = Object.assign(document.createElement(tag), props);
  for (const child of children)
    node.appendChild(
      typeof child === "string" ? document.createTextNode(child) : child
    );
  return node as Node as T;
}

export function startVenueSetup(root: HTMLElement) {
  const find = <T extends HTMLElement>(selector: string) =>
    root.querySelector<T>(selector)!;
  const max = Number(root.dataset.max);
  const name = find<HTMLInputElement>("[data-name]");
  const status = find("[data-status]");
  const retry = find<HTMLButtonElement>("[data-retry]");
  const list = find("[data-panels]");
  const space = find("[data-space]");
  const note = find("[data-read-note]");

  let stage: Stage | null = JSON.parse(root.dataset.initial!);
  const panels = stage ? panelsOf(stage.scene) : [];
  let projectors: ProjectorDef[] = stage?.scene.projectors ?? [];
  let screens: ConnectedScreen[] = [];
  /** 解像度を数字で入れると選んだディスプレイ。 */
  const typed = new Set<string>();
  let selected = 0;
  let placing = false;

  /* ---------- 自動保存 ---------- */
  let dirty = false;
  let timer = 0;
  let running: Promise<boolean> | null = null;

  function say(
    state: "" | "saving" | "saved" | "unsaved" | "failed",
    why = ""
  ) {
    status.dataset.state = state;
    status.textContent = state && (why ? `${t[state]}: ${why}` : t[state]);
    retry.hidden = state !== "failed";
  }
  const scene = (): StageScene => {
    const solids = solidsOf(panels);
    return {
      solids,
      rooms: [],
      projectors,
      seat: seatFor(solids),
    };
  };
  async function send(): Promise<boolean> {
    while (dirty) {
      dirty = false;
      say("saving");
      try {
        const response = await fetch(
          stage ? `/api/stages/${stage.id}` : "/api/stages",
          {
            method: stage ? "PUT" : "POST",
            redirect: "error",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: name.value.trim() || t.newStage,
              visibility: stage?.visibility ?? "unlisted",
              scene: scene(),
              revision: stage?.revision,
            }),
          }
        );
        const body: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          dirty = true;
          say("failed", apiMessage(body) ?? "");
          return false;
        }
        stage = body as Stage;
        // 開き直しても、この画面の続きから直せる。
        history.replaceState(
          null,
          "",
          pagePath(`/stages/${stage.id}/edit`) + "?start=venue"
        );
      } catch {
        dirty = true;
        say("failed");
        return false;
      }
    }
    say("saved");
    return true;
  }
  /** 保存していないものを、すぐに送り切る。 */
  async function flush(): Promise<boolean> {
    clearTimeout(timer);
    while (running) await running;
    if (!dirty) return stage !== null;
    running = send();
    const done = await running;
    running = null;
    return done;
  }
  function changed() {
    // 映す面がまだ無い間は、保存できる形にならない。
    if (!placing || !panels.length) return;
    dirty = true;
    if (!running) say("unsaved");
    clearTimeout(timer);
    timer = window.setTimeout(() => void flush(), QUIET);
  }
  window.addEventListener("beforeunload", (e) => {
    if (dirty || running) e.preventDefault();
  });
  retry.addEventListener("click", () => void flush());
  name.addEventListener("input", changed);

  /* ---------- 1. 出力を決める ---------- */
  const counts = () => ({
    projector: projectors.length,
    display: panels.length,
  });
  function renderCounts() {
    const now = counts();
    const total = now.projector + now.display;
    for (const kind of ["projector", "display"] as const) {
      const box = find(`[data-kind="${kind}"]`);
      box.querySelector("[data-count]")!.textContent = String(now[kind]);
      box.querySelector<HTMLButtonElement>('[data-by="-1"]')!.disabled =
        !now[kind];
      box.querySelector<HTMLButtonElement>('[data-by="1"]')!.disabled =
        total >= max;
      find(`[data-after="${kind}"]`).hidden = !now[kind];
    }
    find<HTMLButtonElement>("[data-next]").disabled = !total;
  }
  root.addEventListener("click", (e) => {
    const button = (e.target as Element).closest<HTMLElement>("[data-by]");
    if (!button) return;
    const kind = button.closest<HTMLElement>("[data-kind]")!.dataset.kind;
    const more = button.dataset.by === "1";
    if (kind === "display") {
      if (more) {
        const used = new Set(panels.map((p) => p.code));
        let n = 1;
        while (used.has(`DP${n}`)) n++;
        panels.push(nextPanel(panels, `DP${n}`));
      } else panels.pop();
      selected = Math.min(selected, Math.max(0, panels.length - 1));
    } else
      projectors = more
        ? [
            ...projectors,
            roughProjectors(max).find(
              ({ code }) => !projectors.some((p) => p.code === code)
            )!,
          ]
        : projectors.slice(0, -1);
    renderCounts();
  });

  /* ---------- 2. 大きさと並び ---------- */
  function number(
    key: string,
    label: string,
    value: number,
    { min, max: most, step }: { min: number; max: number; step: number },
    disabled = false
  ) {
    const input = el<HTMLInputElement>("input", {
      type: "number",
      className: "field field-dense",
      min: String(min),
      max: String(most),
      step: String(step),
      value: String(Number(round(value, step).toFixed(1))),
      disabled,
      autocomplete: "off",
    });
    input.dataset.k = key;
    return el("label", {}, label, input);
  }
  function choices(
    key: string,
    label: string,
    value: string,
    options: [value: string, label: string][]
  ) {
    const select = el<HTMLSelectElement>(
      "select",
      { className: "field field-dense", autocomplete: "off" },
      ...options.map(([v, words]) =>
        el<HTMLOptionElement>("option", { value: v, textContent: words })
      )
    );
    select.dataset.k = key;
    select.value = value;
    if (label) return el("label", {}, label, select);
    select.ariaLabel = t.resolution;
    return select;
  }
  function group(title: string, ...rows: Node[]) {
    return el("fieldset", {}, el("legend", {}, title), ...rows);
  }
  const row = (...cells: Node[]) => el("div", { className: "row" }, ...cells);
  function button(label: string, key: string) {
    const node = el<HTMLButtonElement>("button", {
      type: "button",
      className: "button button-dense",
      textContent: label,
    });
    node.dataset.do = key;
    return node;
  }

  /** 値で変わる所の印。{@link sync} が中身と出し入れを直す。 */
  function live(node: HTMLElement, show = true) {
    node.dataset.live = "";
    node.hidden = !show;
    return node;
  }

  function form(p: Panel, i: number) {
    const size = sizeOf(p.pixels);
    const place = placesOf(panels)[i]!;
    const cm = { min: 0, max: 10000, step: 0.1 };
    const px = { min: 1, max: 8192, step: 1 };
    const known = [...SIZES, ...screens.map((s) => sizeOf(s.pixels))];
    const custom = typed.has(p.code) || !known.includes(size);
    const exact = live(
      row(
        number("px", `${t.width} px`, p.pixels[0], px),
        number("py", `${t.height} px`, p.pixels[1], px)
      ),
      custom
    );
    const parts: Node[] = [
      group(
        t.size,
        row(
          number("inches", t.inches, inchesOf(p), {
            min: 1,
            max: 1000,
            step: 0.1,
          }),
          number("width", `${t.width} cm`, p.width * 100, { ...cm, min: 1 }),
          number("height", `${t.height} cm`, p.height * 100, { ...cm, min: 1 })
        )
      ),
      group(
        t.resolution,
        choices("pixels", "", custom ? "" : size, [
          ...screens.map(({ label, pixels }): [string, string] => [
            sizeOf(pixels),
            t.connected(label, shown(pixels)),
          ]),
          ...SIZES.filter(
            (v) => !screens.some((s) => sizeOf(s.pixels) === v)
          ).map((v): [string, string] => [v, v.replace("x", "×")]),
          ["", t.typed],
        ]),
        exact,
        button(t.turn, "turn")
      ),
    ];
    if (!i)
      parts.push(
        group(t.position, number("base", `${t.base} cm`, p.base * 100, cm))
      );
    else
      parts.push(
        group(
          t.position,
          row(
            choices(
              "to",
              t.beside,
              String(p.to),
              panels.slice(0, i).map((_, n) => [String(n), t.panel(n + 1)])
            ),
            choices(
              "side",
              t.side,
              p.side,
              SIDES.map((side) => [side, t[side]])
            )
          ),
          row(
            number("gap", `${t.gap} cm`, p.gap * 100, cm),
            number(
              "base",
              `${t.base} cm`,
              place.y * 100,
              { ...cm, min: stacked(p) ? -10000 : 0 },
              // 上下に並べたときの高さは、間隔から決まる。
              stacked(p)
            )
          )
        )
      );
    parts.push(
      live(
        el("p", { className: "warn", role: "status" }, t.underFloor),
        place.y < -1e-6
      )
    );
    if (panels.length > 1) parts.push(button(t.sameForAll, "same"));
    return el("div", { className: "form" }, ...parts);
  }
  function draw() {
    const { width, height } = space.getBoundingClientRect();
    if (!panels.length || !width || !height) return;
    space.innerHTML = venuePicture(
      panels,
      selected,
      { width: Math.round(width), height: Math.round(height) },
      t.person
    );
  }
  const items = () =>
    panels.map((p, i) => {
      const open = el<HTMLButtonElement>(
        "button",
        {
          type: "button",
          className: "head",
          ariaExpanded: String(i === selected),
        },
        t.panel(i + 1),
        live(
          el(
            "small",
            {},
            `${Number(inchesOf(p).toFixed(1))}″ ${shown(p.pixels)}`
          )
        )
      );
      open.dataset.open = String(i);
      const item = el("li", {}, open);
      if (i === selected) {
        item.dataset.on = "";
        item.appendChild(form(p, i));
      }
      return item;
    });
  /** 欄を作り直す。押したボタンには、同じボタンでフォーカスを戻す。 */
  function render() {
    const active = document.activeElement as HTMLElement | null;
    const inside = active && list.contains(active) ? active.dataset : null;
    list.replaceChildren(...items());
    if (inside)
      list
        .querySelector<HTMLElement>(
          inside.do
            ? `[data-do="${inside.do}"]`
            : `[data-open="${inside.open ?? selected}"]`
        )
        ?.focus();
    draw();
  }
  /**
   * 入れた値で変わる所だけを直す。欄を作り直すと、次に押そうとしている欄やボタンが
   * 押している途中で消える。
   */
  function sync() {
    const parts = (from: Pick<HTMLElement, "querySelectorAll">) => [
      ...from.querySelectorAll<HTMLElement>("[data-k], [data-live]"),
    ];
    const fresh = items().flatMap((item) => parts(item));
    parts(list).forEach((node, i) => {
      const next = fresh[i]!;
      node.hidden = next.hidden;
      if (
        node instanceof HTMLInputElement ||
        node instanceof HTMLSelectElement
      ) {
        const { value, disabled } = next as HTMLInputElement;
        node.disabled = disabled;
        if (node instanceof HTMLInputElement) {
          node.min = (next as HTMLInputElement).min;
          if (node === document.activeElement) return;
          node.setCustomValidity("");
        }
        node.value = value;
      } else if (!node.querySelector("[data-k]"))
        node.textContent = next.textContent;
    });
    draw();
  }
  function select(i: number) {
    selected = i;
    render();
  }

  /** 送る映像の縦横比が変わったら、対角を保って実寸を直す。 */
  function setPixels(p: Panel, pixels: Pixels) {
    Object.assign(p, sized(inchesOf(p), pixels), { pixels });
  }
  /** 範囲の中の値なら模型に入れて true。 */
  function apply(input: HTMLInputElement | HTMLSelectElement): boolean {
    const p = panels[selected]!;
    const { k } = input.dataset;
    if (input instanceof HTMLSelectElement) {
      if (k === "pixels") {
        if (!input.value) {
          typed.add(p.code);
          return false;
        }
        typed.delete(p.code);
        setPixels(p, input.value.split("x").map(Number) as Pixels);
      } else if (k === "to") p.to = Number(input.value);
      else {
        // 上下から左右へ戻したときは、今の高さから始める。
        if (stacked(p)) p.base = Math.max(0, placesOf(panels)[selected]!.y);
        p.side = input.value as Side;
      }
      return true;
    }
    const n = input.valueAsNumber;
    if (
      !Number.isFinite(n) ||
      n < Number(input.min) ||
      n > Number(input.max) ||
      ((k === "px" || k === "py") && !Number.isInteger(n))
    )
      return false;
    if (k === "inches") Object.assign(p, sized(n, p.pixels));
    else if (k === "px") setPixels(p, [n, p.pixels[1]]);
    else if (k === "py") setPixels(p, [p.pixels[0], n]);
    else p[k as "width" | "height" | "base" | "gap"] = n / 100;
    return true;
  }
  list.addEventListener("input", (e) => {
    const input = e.target as HTMLInputElement | HTMLSelectElement;
    if (!input.dataset.k) return;
    const ok = apply(input);
    if (input instanceof HTMLInputElement)
      input.setCustomValidity(ok ? "" : t.badValue);
    if (!ok) return;
    changed();
    draw();
  });
  // 次の欄へ移ってから直し、入れ終えた欄の表記もそろえる。
  list.addEventListener("change", () => setTimeout(sync));
  list.addEventListener("click", (e) => {
    const target = e.target as Element;
    const open = target.closest<HTMLElement>("[data-open]");
    if (open) return select(Number(open.dataset.open));
    const action = target.closest<HTMLElement>("[data-do]")?.dataset.do;
    if (!action) return;
    const p = panels[selected]!;
    if (action === "turn") {
      const [w, h] = p.pixels;
      Object.assign(p, { width: p.height, height: p.width, pixels: [h, w] });
    } else
      for (const other of panels)
        Object.assign(other, {
          width: p.width,
          height: p.height,
          pixels: [...p.pixels],
        });
    changed();
    render();
  });
  space.addEventListener("click", (e) => {
    const shape = (e.target as Element).closest<SVGElement>("[data-pick]");
    if (shape) select(Number(shape.dataset.pick));
  });
  new ResizeObserver(() => draw()).observe(space);

  find("[data-read-box]").hidden = !canListScreens();
  find("[data-read]").addEventListener("click", async () => {
    const found = await connectedScreens();
    if (!found) note.textContent = t.readDenied;
    else if (!found.length) note.textContent = t.readNone;
    else {
      screens = found;
      const count = Math.min(found.length, panels.length);
      for (let i = 0; i < count; i++) setPixels(panels[i]!, found[i]!.pixels);
      note.textContent = t.readDone(count);
      changed();
      render();
    }
  });

  /* ---------- 手順の行き来 ---------- */
  function show() {
    for (const view of root.querySelectorAll<HTMLElement>("[data-view]"))
      view.hidden = (view.dataset.view === "place") !== placing;
    const steps = [...root.querySelectorAll<HTMLElement>("[data-step]")];
    steps.forEach((step, i) => {
      const now = i === Number(placing);
      if (now) step.setAttribute("aria-current", "step");
      else step.removeAttribute("aria-current");
      step.toggleAttribute("data-done", i < Number(placing));
    });
    steps[1]!.hidden = !panels.length && projectors.length > 0;
    steps[2]!.hidden = !projectors.length;
    find('[data-go="match"]').hidden = !projectors.length;
    find("[data-go-cast]").hidden = projectors.length > 0 || !root.dataset.cast;
    find("[data-go-editor]").hidden = projectors.length > 0;
    renderCounts();
    if (placing) render();
  }
  find("[data-next]").addEventListener("click", () => {
    if (!panels.length) {
      location.assign(
        pagePath("/stages/new") + `?start=venue&projectors=${projectors.length}`
      );
      return;
    }
    placing = true;
    show();
    changed();
  });
  root.addEventListener("click", (e) => {
    if ((e.target as Element).closest("[data-by]")) show();
  });
  find("[data-back]").addEventListener("click", () => {
    // 台数を変え始める前の形を送っておく。
    if (dirty) void flush();
    placing = false;
    show();
  });
  for (const go of root.querySelectorAll<HTMLButtonElement>("[data-go]"))
    go.addEventListener("click", async () => {
      root.inert = true;
      const done = await flush();
      root.inert = false;
      if (!done || !stage) return;
      if (go.dataset.go === "cast") {
        const target = new URL(pagePath("/"), root.dataset.cast);
        target.searchParams.set("stage", stage.id);
        location.assign(target);
      } else location.assign(pagePath(`/stages/${stage.id}/edit`));
    });

  placing = panels.length > 0;
  show();
  if (stage) say("saved");
  root.dataset.ready = "true";
}
