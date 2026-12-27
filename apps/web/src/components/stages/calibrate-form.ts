/** 模型の点と実物を照らした十字を組にして、プロジェクタの設定を求める欄 (ADR 1122)。押すまで設定は変わらない。 */
import * as THREE from "three";
import type { PointDef, Vec3 } from "../../lib/stages/model";
import {
  calibrate,
  project,
  type Calibrated,
  type Calibration,
  type Optics,
  type Pixel,
} from "../../lib/stages/calibrate";
import { gap } from "../../lib/stages/locate";
import {
  add,
  callout,
  distanceForm,
  field,
  group,
  metres,
  text,
} from "./distances";
import { disposeTag, makeTag } from "./markers";
import {
  button,
  changePlace,
  choices,
  markInvalid,
  noPlace,
  placeFields,
  readPlace,
  type Place,
} from "./place-fields";
import { TestOutput, type Pattern } from "./test-output";
import { stageCalibrateMessages } from "../../lib/i18n/stage-calibrate";
import { pageLocale } from "../../scripts/ui/page-locale";

const t = stageCalibrateMessages(pageLocale());

interface Mark extends Place {
  px: Pixel;
  /** 実物に重なったと確かめたか。まだなら計算に使わない。 */
  set: boolean;
  /** 確かめたときの模型の点。後で測り直して動いたかを見る。 */
  was?: { at: Vec3; corner: boolean };
}
interface Draft {
  marks: Mark[];
  current: number;
  known: boolean;
  /** 合わせる前の設定。適用した後に戻せるようにする。 */
  before: (Optics & Settings) | null;
}
export type Settings = Pick<Optics, "pos" | "rot" | "throwRatio" | "shiftV"> & {
  rough?: boolean;
};
/** 今のプロジェクタ。key は、選び直しても同じ物を指す。 */
export interface Target {
  key: object;
  number: number;
  optics(): Optics & Settings;
}

const MOST = 32;
/** 合わせた点から離れた所のずれの目安が、画面の高さのこの割合を超えたら知らせる。 */
const WEAK = 0.01;
const PATTERNS: [Pattern, string][] = [
  ["cross", t.cross],
  ["outline", t.outline],
  ["grid", t.grid],
  ["black", t.black],
];
const signed = (n: number) => (n < -0.0005 ? "−" : "") + metres(n);
const degrees = (n: number) =>
  `${THREE.MathUtils.radToDeg(n).toFixed(2)}°`.replace("-", "−");
const one = (n: number) => (n > 9999 ? "9999" : n.toFixed(1));

export function mountCalibrate(
  host: HTMLElement,
  view: {
    scene: THREE.Scene;
    token(name: string): string;
    points(): PointDef[];
    /** 模型の辺 (ステージの座標)。 */
    edges(): [Vec3, Vec3][];
    apply(target: Target, settings: Settings): void;
    pick: (() => void) | null;
    stop(): void;
    invalidate(): void;
  }
) {
  const overlay = new THREE.Group();
  view.scene.add(overlay);
  const drafts = new WeakMap<object, Draft>();
  let target: Target | null = null;
  let open = false;
  let pattern: Pattern = "cross";
  /** 暗くする前に映していた図形。 */
  let lit: Pattern = "cross";
  let blocked = false;
  let form: ReturnType<typeof distanceForm> | null = null;
  let result: Calibrated | null = null;
  const output = new TestOutput({
    onChange: () => showOutput(),
    onMove: (px) => move(px),
    onKeydown: (e) => keydown(e),
  });

  // 編集画面を離れると、窓だけが残って動かせなくなる。
  const leave = () => output.close();
  window.addEventListener("pagehide", leave);

  const fitOf = () => (result?.ok ? result.fit : null);
  function draftOf(of: Target) {
    let draft = drafts.get(of.key);
    if (!draft) {
      draft = { marks: [], current: 0, known: false, before: null };
      drafts.set(of.key, draft);
      draft.marks.push(blank(draft));
    }
    return draft;
  }
  /** まだ使っていない基準点があれば、それを次の点にする。 */
  function blank(draft: Draft): Mark {
    const free = view
      .points()
      .find(
        (p) => !draft.marks.some((m) => m.way === "point" && m.base === p.code)
      );
    const place: Place = free
      ? { ...noPlace(), way: "point", base: free.code }
      : noPlace();
    return { ...place, px: [0, 0], set: false };
  }
  /** 点を選ぶ前に置いた基準点も、最初の点の候補にする。 */
  function seed(draft: Draft) {
    const [m] = draft.marks;
    if (draft.marks.length > 1 || !m || m.set || m.base) return;
    if (!m.place.some(Boolean)) draft.marks = [blank({ ...draft, marks: [] })];
  }
  /** まだ合わせていない十字を、今分かっている設定で映るはずの所へ置く。 */
  function guess(m: Mark) {
    if (m.set || !target) return;
    const now = target.optics();
    const { at } = readPlace(m, view.points());
    const px = at && project({ ...now, ...fitOf() }, at);
    m.px = clamp(px ?? [now.width / 2, now.height / 2], now);
  }
  const clamp = ([x, y]: Pixel, { width, height }: Optics): Pixel => [
    Math.round(Math.min(width - 1, Math.max(0, x))),
    Math.round(Math.min(height - 1, Math.max(0, y))),
  ];

  const isCorner = (at: Vec3, corners: Vec3[]) =>
    corners.some((c) => gap(c, at) < 1e-3);
  /** 確かめた後で、基準点が動いたか、使った角が模型から無くなったか。 */
  const drifted = (m: Mark, at: Vec3 | null, corners: Vec3[]) =>
    !!at &&
    m.set &&
    !!m.was &&
    (gap(at, m.was.at) > 1e-4 || (m.was.corner && !isCorner(at, corners)));

  const currentMark = () => {
    const draft = target && draftOf(target);
    return draft?.marks[draft.current] ?? null;
  };
  function move(px: Pixel) {
    const m = currentMark();
    if (!m || !target || pattern !== "cross") return;
    m.px = clamp(px, target.optics());
    refresh();
  }
  /** 今の点を合わせたことにして、次のまだの点へ進む。 */
  function confirm() {
    const m = currentMark();
    if (!m || !target) return;
    const { at } = readPlace(m, view.points());
    if (!at) return;
    m.set = true;
    m.was = { at, corner: isCorner(at, view.edges().flat()) };
    const draft = draftOf(target);
    const next = draft.marks.findIndex((x) => !x.set);
    if (next >= 0) draft.current = next;
    refresh();
    guess(draft.marks[draft.current]!);
    render("[data-nudge]");
  }
  function keydown(e: KeyboardEvent): void {
    const m = currentMark();
    // Cast の出力窓と同じキーで、いつでも暗くできる。
    if (e.code === "KeyB" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (e.repeat) return;
      if (pattern === "black") pattern = lit;
      else [lit, pattern] = [pattern, "black"];
      const list = host.querySelector('[data-k="pattern"]');
      if (list instanceof HTMLSelectElement) list.value = pattern;
      e.preventDefault();
      return showOutput();
    }
    if (!m || pattern !== "cross") return;
    const step = e.shiftKey ? 10 : 1;
    const by: Record<string, Pixel> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const d = by[e.key];
    if (d) move([m.px[0] + d[0], m.px[1] + d[1]]);
    else if (e.key === "Enter") {
      if (e.repeat) return;
      confirm();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  /** 組み立て直す。focus は、組み立て直した後に戻す欄。 */
  function render(focus = "") {
    view.stop();
    form = null;
    open = host.querySelector("details")?.open ?? open;
    host.replaceChildren();
    if (target) {
      const panel = document.createElement("details");
      panel.open = open;
      add(panel, text("summary", t.title));
      const body = text("div", "", "se-ins");
      add(panel, body);
      compose(target, body);
      panel.addEventListener("toggle", () => {
        // 開いた形で組み立てた直後にも遅れて届く。その間に入れた十字を見当で上書きしない。
        if (!panel.isConnected || panel.open === open) return;
        open = panel.open;
        if (!open) view.stop();
        const m = currentMark();
        if (open && m) guess(m);
        refresh();
      });
      add(host, panel);
      if (focus) host.querySelector<HTMLElement>(focus)?.focus();
    }
    refresh();
  }

  function compose(of: Target, body: HTMLElement) {
    const draft = draftOf(of);
    const m = draft.marks[draft.current]!;
    const state = text("div", "", "se-measured");
    state.dataset.part = "output-state";
    state.setAttribute("aria-live", "polite");
    add(
      body,
      text("p", t.prepare, "se-muted"),
      button(t.open, "output"),
      state,
      group(t.pattern, "", choices(t.pattern, "pattern", PATTERNS, pattern)),
      group(
        t.lens,
        "",
        choices(
          t.lens,
          "lens",
          [
            ["find", t.lensFind],
            ["keep", t.lensKeep],
          ],
          draft.known ? "keep" : "find"
        )
      )
    );
    const list = text("ul", "", "se-marks");
    draft.marks.forEach((_, i) => {
      const item = text("li", "");
      const row = button("", "match");
      row.className = "se-mark";
      row.dataset.match = String(i);
      row.setAttribute("aria-pressed", String(i === draft.current));
      add(
        row,
        text("code", String(i + 1)),
        text("span", "", "se-nm"),
        text("small", "")
      );
      add(item, row);
      add(list, item);
    });
    const more = button(t.add, "matchAdd");
    more.disabled = draft.marks.length >= MOST;
    add(body, group(t.points, "", list, more));

    const real = placeFields(
      m,
      () => view.points(),
      t.point(draft.current + 1),
      "match-candidate",
      true
    );
    form = real.form;
    add(body, ...real.fields);
    if (view.pick) {
      const pick = button(t.pick, "pickMatch");
      pick.setAttribute("aria-pressed", "false");
      add(real.fields[0]!, pick);
    }
    const row = text("div", "", "se-r3");
    for (const [i, name] of ["X", "Y"].entries()) {
      const label = field(name, String(m.px[i]), {
        k: "match-px",
        axis: String(i),
      });
      label.querySelector("input")!.step = "1";
      add(row, label);
    }
    const nudge = button(t.nudge, "nudge");
    add(
      body,
      group(
        t.screen(draft.current + 1),
        "px",
        row,
        text("p", t.screenNote, "se-muted"),
        nudge,
        button(t.set, "matchSet")
      )
    );
    if (draft.marks.length > 1) add(body, button(t.remove, "matchRemove"));
    const answer = text("div", "", "se-measured");
    answer.dataset.part = "calibrate-result";
    answer.setAttribute("aria-live", "polite");
    add(body, answer, button(t.apply, "calibrateApply"));
    if (draft.before) add(body, button(t.undo, "calibrateUndo"));
  }

  function refresh() {
    clear();
    result = null;
    if (target && open) {
      const draft = draftOf(target);
      form?.render();
      const points = view.points();
      const now = target.optics();
      const places = draft.marks.map((m) => readPlace(m, points));
      const used = draft.marks.flatMap((m, i) =>
        m.set && places[i]!.at ? [i] : []
      );
      const matches = used.map((i) => ({
        at: places[i]!.at!,
        px: draft.marks[i]!.px,
      }));
      const corners = view.edges().flat();
      const stale = draft.marks.map((m, i) =>
        drifted(m, places[i]!.at, corners)
      );
      result = calibrate(matches, now, draft.known, corners);
      const misses = result.ok
        ? result.fit.misses
        : result.reason === "mismatch"
          ? result.misses
          : null;
      for (const [i, row] of host
        .querySelectorAll<HTMLElement>("[data-match]")
        .entries()) {
        const { at, note, bad } = places[i]!;
        row.querySelector(".se-nm")!.textContent = at
          ? at.map(signed).join(", ")
          : t.noPlace;
        const small = row.querySelector("small")!;
        const n = used.indexOf(i);
        small.textContent = !at
          ? note
          : n < 0
            ? t.unset
            : stale[i]
              ? t.stale
              : misses
                ? t.off(one(misses[n]!))
                : t.matched;
        small.className = bad || stale[i] ? "se-chip-none" : "";
      }
      const m = draft.marks[draft.current]!;
      markInvalid(host, "mark-place", m.place);
      for (const input of host.querySelectorAll<HTMLInputElement>(
        '[data-k="match-px"]'
      )) {
        const value = String(m.px[Number(input.dataset.axis)]);
        if (document.activeElement !== input) input.value = value;
      }
      host.querySelector<HTMLButtonElement>("[data-match-set]")!.disabled =
        !places[draft.current]!.at;
      host
        .querySelector('[data-part="calibrate-result"]')!
        .replaceChildren(
          ...(stale.includes(true) ? [callout(t.recheck)] : []),
          ...linesOf(result, used, now)
        );
      const apply = host.querySelector<HTMLButtonElement>(
        "[data-calibrate-apply]"
      )!;
      const fit = fitOf();
      const same = !!fit && !now.rough && close(now, fit);
      apply.disabled = !fit || same;
      apply.textContent = same ? t.applied : t.apply;
      const ink = (i: number): [string, string] =>
        i === draft.current
          ? ["--accent", "--on-accent"]
          : ["--ink", "--paper"];
      places.forEach(({ at }, i) => {
        if (!at) return;
        const tag = makeTag(
          String(i + 1),
          ...(ink(i).map(view.token) as [string, string])
        );
        tag.position.set(...at);
        overlay.add(tag);
      });
    }
    showOutput();
    view.invalidate();
  }
  const close = (now: Optics, fit: Calibration) =>
    gap(now.pos, fit.pos) < 5e-4 &&
    gap(now.rot, fit.rot) < 1e-4 &&
    Math.abs(now.throwRatio - fit.throwRatio) < 5e-4 &&
    Math.abs(now.shiftV - fit.shiftV) < 5e-4;

  function linesOf(found: Calibrated, used: number[], now: Optics) {
    if (!found.ok) {
      const lines = [
        callout(
          found.reason === "few" ? t.few(found.need) : t[found.reason],
          found.reason === "mismatch"
        ),
      ];
      if (found.reason === "mismatch" && found.suspect !== null)
        lines.push(callout(t.suspect(used[found.suspect]! + 1), true));
      return lines;
    }
    const { pos, rot, throwRatio, shiftV, rms, spread, suspect } = found.fit;
    const axes = (list: string[]) =>
      list.map((n, i) => `${"XYZ"[i]}\u00a0${n}`);
    const lines: HTMLElement[] = [
      text("p", t.position(axes(pos.map(signed)))),
      text("p", t.rotation(axes(rot.map(degrees)))),
      text("p", t.optics(throwRatio.toFixed(3), shiftV.toFixed(3))),
      text("p", t.result(one(rms), one(spread)), "se-muted"),
    ];
    if (suspect !== null)
      lines.push(callout(t.suspect(used[suspect]! + 1), true));
    if (spread > now.height * WEAK) lines.push(callout(t.weak));
    lines.push(text("p", t.outlineNote, "se-muted"));
    return lines;
  }

  /** 窓に今の図形を描き、窓の大きさの知らせを直す。 */
  function showOutput(): void {
    const state = host.querySelector('[data-part="output-state"]');
    const now = target?.optics();
    if (state && now) {
      const { size } = output;
      const want = `${now.width}×${now.height}`;
      const shown = size?.join("×");
      const line = blocked
        ? callout(t.blocked, true)
        : !shown
          ? text("p", t.closed, "se-muted")
          : shown === want
            ? text("p", t.fits(want), "se-muted")
            : callout(t.differs(shown, want));
      if (state.textContent !== line.textContent) state.replaceChildren(line);
      host.querySelector("[data-output]")!.textContent = output.isOpen
        ? t.close
        : t.open;
    }
    if (!output.isOpen) return;
    // 別の物を選んでいる間は、前のプロジェクタの図形を残さない。
    if (!target || !now || !open) return output.draw(null);
    const draft = draftOf(target);
    const m = draft.marks[draft.current]!;
    const lens = { ...now, ...fitOf() };
    output.draw({
      title: t.windowTitle(target.number),
      width: now.width,
      height: now.height,
      pattern,
      cross: pattern === "cross" ? m.px : null,
      label: String(draft.current + 1),
      lines:
        pattern === "outline"
          ? view.edges().flatMap(([a, b]) => seen(lens, a, b))
          : [],
    });
  }
  /** レンズの後ろへ続く辺は、見えている側だけにする。 */
  function seen(o: Optics, a: Vec3, b: Vec3): [Pixel, Pixel][] {
    const way = new THREE.Vector3(0, 0, -1).applyEuler(
      new THREE.Euler(...o.rot, "YXZ")
    );
    const from = new THREE.Vector3(...o.pos);
    const [p, q] = [a, b].map((v) => new THREE.Vector3(...v)) as [
      THREE.Vector3,
      THREE.Vector3,
    ];
    const depth = (v: THREE.Vector3) => v.clone().sub(from).dot(way) - 0.05;
    const [c, d] = [depth(p), depth(q)];
    if (c <= 0 && d <= 0) return [];
    if (c <= 0) p.lerp(q, -c / (d - c) + 1e-9);
    else if (d <= 0) q.lerp(p, -d / (c - d) + 1e-9);
    const ends = [p, q].map((v) => project(o, v.toArray()));
    return ends[0] && ends[1] ? [[ends[0], ends[1]]] : [];
  }

  function clear() {
    for (const child of [...overlay.children])
      disposeTag(child as THREE.Sprite);
  }

  host.addEventListener("input", (e) => {
    const m = currentMark();
    if (!m || !target) return;
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    const { k = "", axis } = el.dataset;
    if (el instanceof HTMLInputElement) {
      if (k === "match-px") {
        const n = Number(el.value);
        if (!el.value || !Number.isFinite(n)) return;
        const px: Pixel = [...m.px];
        px[Number(axis)] = n;
        m.px = clamp(px, target.optics());
      } else {
        // 模型の点を変えたら、前に合わせた十字は別の所を指す。
        m.set = false;
        if (!changePlace(m, el)) form?.input(el);
        guess(m);
      }
      return refresh();
    }
    if (k === "pattern") {
      pattern = el.value as Pattern;
      return refresh();
    }
    if (k === "lens") {
      draftOf(target).known = el.value === "keep";
      return refresh();
    }
    m.set = false;
    changePlace(m, el);
    guess(m);
    render(`[data-k="${k}"]`);
  });
  host.addEventListener("keydown", (e) => {
    if ((e.target as HTMLElement).closest("[data-nudge]")) keydown(e);
  });
  host.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest("button");
    if (!el || !target) return;
    const draft = draftOf(target);
    const show = (n: number, focus: string) => {
      draft.current = n;
      guess(draft.marks[n]!);
      render(focus);
    };
    if ("output" in el.dataset) {
      if (output.isOpen) output.close();
      else blocked = !output.open();
      refresh();
    } else if (el.dataset.match) {
      const n = Number(el.dataset.match);
      show(n, `[data-match="${n}"]`);
    } else if ("matchAdd" in el.dataset) {
      draft.marks.push(blank(draft));
      show(draft.marks.length - 1, '[data-k="mark-way"]');
    } else if ("matchRemove" in el.dataset) {
      draft.marks.splice(draft.current, 1);
      const n = Math.min(draft.current, draft.marks.length - 1);
      show(n, `[data-match="${n}"]`);
    } else if ("pickMatch" in el.dataset) view.pick?.();
    else if ("matchSet" in el.dataset) confirm();
    else if ("calibrateApply" in el.dataset) {
      const fit = fitOf();
      if (!fit) return;
      draft.before ??= target.optics();
      view.apply(target, fit);
      render("[data-calibrate-undo]");
    } else if ("calibrateUndo" in el.dataset && draft.before) {
      const { before } = draft;
      draft.before = null;
      view.apply(target, before);
      render("[data-calibrate-apply]");
    }
  });

  return {
    overlay,
    show(next: Target | null) {
      if (next?.key === target?.key && next) {
        target = next;
        return refresh();
      }
      target = next;
      render();
    },
    refresh,
    /** 欄を開き、映す図形を選んだ所から始める。 */
    start(next: Pattern) {
      pattern = next;
      open = true;
      host.replaceChildren();
      if (target) seed(draftOf(target));
      const m = currentMark();
      if (m) guess(m);
      render("summary");
      host.scrollIntoView({ block: "start" });
    },
    /** 模型で選んだ所 (ステージの座標) を、今の点にする。 */
    pickMatch(at: THREE.Vector3) {
      const m = currentMark();
      if (!m) return;
      m.way = "place";
      m.base = "";
      m.place = at.toArray().map((n) => String(Number(n.toFixed(4))));
      m.set = false;
      guess(m);
      render("[data-nudge]");
    },
    dispose() {
      window.removeEventListener("pagehide", leave);
      output.close();
      clear();
    },
  };
}
