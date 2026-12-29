/** 出力の数と種類を決め、ディスプレイの大きさと間隔から空間を作る画面 (#1449 / ADR 1449)。 */
import { stageVenueMessages } from "../../lib/i18n/stage-venue";
import {
  freeCode,
  inchesOf,
  lapMax,
  nextPanel,
  placesOf,
  roughProjector,
  SIDES,
  sized,
  stacked,
  without,
  type Panel,
  type Side,
} from "../../lib/stages/display-row";
import {
  lampNumber,
  outputsOf,
  projected,
  type ProjectorDef,
  type Stage,
  type StageScene,
} from "../../lib/stages/model";
import {
  canListScreens,
  connectedScreens,
  type ConnectedScreen,
} from "../../lib/stages/screens";
import { readVenue, seatOf, solidsWith } from "../../lib/stages/venue-things";
import { saveRequest } from "../../scripts/autosave/save-request";
import { startAutoSave } from "../../scripts/autosave/save-state";
import { pageLocale, pagePath } from "../../scripts/ui/page-locale";
import { button, el, group, numberField, row } from "./venue-dom";
import { TARGET_ICONS } from "./venue-icons";
import { startVenueLight, type VenueDraft } from "./venue-light";
import { venuePicture } from "./venue-picture";

const t = stageVenueMessages(pageLocale());
const STEPS = ["outputs", "place", "connect", "align", "check"] as const;
type Step = (typeof STEPS)[number];
const SIZES = ["1920x1080", "3840x2160", "2560x1440", "1920x1200", "1280x720"];

type Pixels = Panel["pixels"];
const sizeOf = ([w, h]: readonly [number, number]) => `${w}x${h}`;
const shown = ([w, h]: readonly [number, number]) => `${w}×${h}`;

export function startVenueSetup(root: HTMLElement) {
  const find = <T extends HTMLElement>(selector: string) =>
    root.querySelector<T>(selector)!;
  const max = Number(root.dataset.max);
  const name = find<HTMLInputElement>("[data-name]");
  const status = find("[data-status]");
  const waiting = find("[data-waiting]");
  const list = find("[data-panels]");
  const space = find("[data-space]");
  const note = find("[data-read-note]");

  let stage: Stage | null = JSON.parse(root.dataset.initial!);
  const venue: VenueDraft = {
    projectors: [...(stage?.scene.projectors ?? [])],
    ...(stage ? readVenue(stage.scene) : { panels: [], things: [] }),
    // 番号は、どの手順でも Cast の出力の番号にそろえる (#1514)。
    numberOf: (code) =>
      outputsOf({ projectors: venue.projectors, solids: panels }).findIndex(
        (output) => output.code === code
      ) + 1,
    panelName: (at) => {
      const p = panels[at]!;
      return (projected(p) ? t.projected : t.panel)(venue.numberOf(p.code));
    },
  };
  const { panels } = venue;
  let screens: ConnectedScreen[] = [];
  /** 解像度を数字で入れると選んだディスプレイ。 */
  const typed = new Set<string>();
  let selected = 0;
  let step: Step = "outputs";

  /* ---------- 自動保存 (ADR 1461) ---------- */
  const scene = (): StageScene => {
    const solids = solidsWith(panels, light.ready());
    return {
      solids,
      rooms: [],
      projectors: venue.projectors,
      seat: seatOf(solids),
    };
  };
  const content = () => ({
    name: name.value.trim() || t.newStage,
    scene: scene(),
  });
  /** 映す面がまだ無い間は、保存できる形にならない。 */
  const empty = () => !panels.length && !light.ready().length;
  let saved = "";
  const saver = startAutoSave(status, () => {
    if (step === "outputs" || empty()) return { kind: "clean" };
    const now = content();
    const text = JSON.stringify(now);
    if (text === saved) return { kind: "clean" };
    return {
      kind: "ready",
      send: () =>
        saveRequest(
          stage ? `/api/stages/${stage.id}` : "/api/stages",
          stage ? "PUT" : "POST",
          {
            ...now,
            visibility: stage?.visibility ?? "unlisted",
            revision: stage?.revision,
          },
          async (response) => {
            stage = (await response.json()) as Stage;
            // 開き直しても、この画面の続きから直せる。
            history.replaceState(
              null,
              "",
              pagePath(`/stages/${stage.id}/edit`) + "?start=venue"
            );
          }
        ),
      settled: () => {
        saved = text;
      },
    };
  });
  function changed() {
    if (step === "outputs") return;
    waiting.hidden = !empty();
    status.hidden = empty();
    saver.touch();
  }
  // 選んだとき・欄を離れたときは、手が止まるのを待たない。
  root.addEventListener("change", () => setTimeout(() => saver.commit()));
  name.addEventListener("input", changed);

  /* ---------- 1. 出力を決める ---------- */
  /**
   * プロジェクタごとの答え (#1477)。平らな面なら `panels` に画面を、立体なら `projectors` に
   * プロジェクタを置き、その識別子を持つ。まだ答えていなければ、どちらにも無い。
   * 番号は答えを変えても同じで、識別子に入れるので、開き直しても並びが変わらない。
   */
  const lamps: {
    target: "flat" | "solid" | null;
    code: string;
    n: number;
  }[] = outputsOf({ projectors: venue.projectors, solids: panels })
    .filter(({ code }) => !panels.some((p) => p.code === code && !projected(p)))
    .map(({ code }, i) => ({
      target: projected({ code }) ? "flat" : "solid",
      code,
      n: Number.isFinite(lampNumber(code)) ? lampNumber(code) : i + 1,
    }));
  const drop = (at: number) =>
    panels.splice(0, Infinity, ...without(panels, at));
  function aim(lamp: (typeof lamps)[number], target: "flat" | "solid" | null) {
    if (lamp.target === "flat")
      drop(panels.findIndex((p) => p.code === lamp.code));
    else if (lamp.target)
      venue.projectors = venue.projectors.filter((p) => p.code !== lamp.code);
    lamp.target = target;
    if (target === "flat") {
      const panel = nextPanel(panels, true, lamp.n);
      lamp.code = panel.code;
      panels.push(panel);
    } else if (target) {
      lamp.code = freeCode("PJ", venue.projectors, lamp.n);
      const order = (p: ProjectorDef) =>
        lamps.findIndex(({ code }) => code === p.code);
      venue.projectors = [...venue.projectors, roughProjector(lamp.code)].sort(
        (a, b) => order(a) - order(b)
      );
    }
    if (target) lamp.n = lampNumber(lamp.code);
  }
  const targets = find("[data-targets]");
  const icon = (target: keyof typeof TARGET_ICONS) => {
    const box = el("template", {}) as HTMLTemplateElement;
    box.innerHTML = TARGET_ICONS[target];
    return box.content.firstElementChild!;
  };
  /** 台数が変わった分だけを足し引きする。 */
  function renderTargets() {
    while (targets.children.length > lamps.length) targets.lastChild!.remove();
    for (let i = targets.children.length; i < lamps.length; i++) {
      const item = group(
        t.lamp(i + 1),
        ...(["flat", "solid"] as const).map((target) =>
          el(
            "label",
            {},
            el<HTMLInputElement>("input", {
              type: "radio",
              name: `venue-target-${i}`,
              value: target,
              autocomplete: "off",
              checked: lamps[i]!.target === target,
            }),
            icon(target),
            t[target]
          )
        )
      );
      item.ariaLabel = t.targetOf(i + 1);
      targets.appendChild(item);
    }
  }
  targets.addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    const at = [...targets.children].findIndex((node) => node.contains(input));
    aim(lamps[at]!, input.value as "flat" | "solid");
    show();
  });
  const counts = () => ({
    projector: lamps.length,
    display: panels.filter((p) => !projected(p)).length,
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
    }
    renderTargets();
    find("[data-target-box]").hidden = !lamps.length;
    find('[data-after="display"]').hidden = !now.display;
    for (const target of ["flat", "solid"] as const)
      find(`[data-after="${target}"]`).hidden = !lamps.some(
        (lamp) => lamp.target === target
      );
    find<HTMLButtonElement>("[data-next]").disabled =
      !total || lamps.some((lamp) => !lamp.target);
  }
  root.addEventListener("click", (e) => {
    const button = (e.target as Element).closest<HTMLElement>("[data-by]");
    if (!button) return;
    const kind = button.closest<HTMLElement>("[data-kind]")!.dataset.kind;
    const more = button.dataset.by === "1";
    if (kind === "display") {
      if (more) panels.push(nextPanel(panels));
      else drop(panels.findLastIndex((p) => !projected(p)));
    } else if (more) {
      // 続けて足す分は、同じ使い方のことが多い。
      const same = lamps.at(-1)?.target ?? null;
      const n = Math.max(0, ...lamps.map((lamp) => lamp.n)) + 1;
      lamps.push({ target: null, code: "", n });
      aim(lamps.at(-1)!, same);
    } else {
      aim(lamps.at(-1)!, null);
      lamps.pop();
    }
    show();
  });

  /* ---------- 2. 大きさと並び ---------- */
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
  /** 値で変わる所の印。{@link sync} が中身と出し入れを直す。 */
  function live(node: HTMLElement, show = true) {
    node.dataset.live = "";
    node.hidden = !show;
    return node;
  }

  /** 同じ種類の台。 */
  const alike = (p: Panel) =>
    panels.filter((other) => projected(other) === projected(p));
  function form(p: Panel, i: number) {
    const size = sizeOf(p.pixels);
    const place = placesOf(panels)[i]!;
    const cm = { min: 0, max: 10000, step: 0.1 };
    const px = { min: 1, max: 8192, step: 1 };
    const known = [...SIZES, ...screens.map((s) => sizeOf(s.pixels))];
    const custom = typed.has(p.code) || !known.includes(size);
    const exact = live(
      row(
        numberField("px", `${t.width} px`, p.pixels[0], px),
        numberField("py", `${t.height} px`, p.pixels[1], px)
      ),
      custom
    );
    const parts: Node[] = [
      ...(projected(p)
        ? [el("p", { className: "vs-note" }, t.projectedNote)]
        : []),
      group(
        t.size,
        row(
          numberField("inches", t.inches, inchesOf(p), {
            min: 1,
            max: 1000,
            step: 0.1,
          }),
          numberField("width", `${t.width} cm`, p.width * 100, {
            ...cm,
            min: 1,
          }),
          numberField("height", `${t.height} cm`, p.height * 100, {
            ...cm,
            min: 1,
          })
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
    const gap = numberField(
      "gap",
      `${t.gap} cm`,
      (projected(p) ? Math.max(p.gap, 0) : p.gap) * 100,
      cm
    );
    const base = numberField(
      "base",
      `${t.base} cm`,
      place.y * 100,
      { ...cm, min: stacked(p) ? -10000 : 0 },
      // 上下に並べたときの高さは、間隔から決まる。
      stacked(p)
    );
    const laps = projected(p) && panels.slice(0, i).some(projected);
    if (!i)
      parts.push(
        group(t.position, numberField("base", `${t.base} cm`, p.base * 100, cm))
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
              panels.slice(0, i).map((_, n) => [String(n), venue.panelName(n)])
            ),
            choices(
              "side",
              t.side,
              p.side,
              SIDES.map((side) => [side, t[side]])
            )
          ),
          // 並べて重ねられる台では、間隔と重なりを隣り合わせ、高さは次の行へ送る。
          ...(laps
            ? [
                row(
                  gap,
                  numberField(
                    "lap",
                    `${t.lap} cm`,
                    Math.max(-p.gap, 0) * 100,
                    { ...cm, max: lapMax(panels, i) * 100 },
                    !lapMax(panels, i)
                  )
                ),
                base,
              ]
            : [row(gap, base)])
        )
      );
    parts.push(
      live(
        el("p", { className: "warn", role: "status" }, t.underFloor),
        place.y < -1e-6
      )
    );
    if (alike(p).length > 1) parts.push(button(t.sameForAll, "same"));
    return el("div", { className: "form" }, ...parts);
  }
  function draw() {
    const { width, height } = space.getBoundingClientRect();
    if (!panels.length || !width || !height) return;
    space.innerHTML = venuePicture(
      panels,
      selected,
      { width: Math.round(width), height: Math.round(height) },
      t.person,
      venue.numberOf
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
        venue.panelName(i),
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
          node.max = (next as HTMLInputElement).max;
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
      if (k === "to" || k === "side")
        p.gap = Math.max(p.gap, -lapMax(panels, selected));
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
    else if (k === "lap") p.gap = n ? -n / 100 : Math.max(p.gap, 0);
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
      for (const other of alike(p))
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
  const light = startVenueLight(root, venue, changed);
  /** 答えた出力に要る手順。 */
  const plan = () =>
    STEPS.filter(
      (name) =>
        name === "outputs" ||
        (name === "place" ? panels.length : venue.projectors.length)
    );
  function show() {
    selected = Math.min(selected, Math.max(0, panels.length - 1));
    const names = plan();
    const at = names.indexOf(step);
    root.dataset.stepNow = step;
    const view = step === "align" || step === "check" ? "light" : step;
    for (const node of root.querySelectorAll<HTMLElement>("[data-view]"))
      node.hidden = node.dataset.view !== view;
    for (const node of root.querySelectorAll<HTMLElement>("[data-only]"))
      node.hidden = node.dataset.only !== step;
    for (const node of root.querySelectorAll<HTMLElement>("[data-step]")) {
      const mine = names.indexOf(node.dataset.step as Step);
      node.hidden = mine < 0;
      if (mine === at) node.setAttribute("aria-current", "step");
      else node.removeAttribute("aria-current");
      node.toggleAttribute("data-done", mine < at);
    }
    // ディスプレイだけなら、並べたところで終わる。
    const last = !venue.projectors.length;
    const place = find('[data-view="place"]');
    place.querySelector<HTMLElement>("[data-forward]")!.hidden = last;
    place.querySelector<HTMLElement>("[data-go-editor]")!.hidden = !last;
    for (const node of root.querySelectorAll<HTMLElement>("[data-go-cast]"))
      node.hidden = !root.dataset.cast || (place.contains(node) && !last);
    renderCounts();
    if (step === "place") render();
    light.show(step === "outputs" || step === "place" ? null : step);
  }
  function go(by: 1 | -1) {
    const names = plan();
    // 台数を変え始める前の形を送っておく。
    saver.commit();
    const from = step;
    step = names[names.indexOf(step) + by]!;
    show();
    // 台数を決めたところで作る。ほかの手順は、進むだけでは何も変わらない。
    if (from === "outputs") changed();
  }
  find("[data-next]").addEventListener("click", () => go(1));
  for (const node of root.querySelectorAll("[data-forward]"))
    node.addEventListener("click", () => go(1));
  for (const node of root.querySelectorAll("[data-back]"))
    node.addEventListener("click", () => go(-1));
  for (const node of root.querySelectorAll<HTMLButtonElement>("[data-go]"))
    node.addEventListener("click", async () => {
      const to = node.dataset.go;
      root.inert = true;
      await light.idle();
      // できなかった保存は、進む前にもう一度送る。
      if (saver.state.status === "failed") saver.retry();
      await saver.flush();
      const done = saver.state.status === "saved";
      root.inert = false;
      // まだ何も置いていなければ、台数だけを持ってエディタで始める。
      if (!stage && to === "shapes" && !panels.length)
        return location.assign(
          pagePath("/stages/new") +
            `?start=venue&projectors=${venue.projectors.length}`
        );
      if (!done || !stage) return;
      if (to === "cast") {
        const target = new URL(pagePath("/"), root.dataset.cast);
        target.searchParams.set("stage", stage.id);
        location.assign(target);
      } else location.assign(pagePath(`/stages/${stage.id}/edit`));
    });

  // 続きから開いたときは、大きさを直せる所から始める。
  if (stage) step = panels.length ? "place" : "align";
  show();
  if (stage) saved = JSON.stringify(content());
  status.hidden = !stage;
  root.dataset.ready = "true";
}
