/** 物の上の採寸点と実測した位置を組にして、置く位置と向きを求める欄 (ADR 1132)。押すまで物は動かさない。 */
import * as THREE from "three";
import type { PointDef, Vec3 } from "../../lib/stages/model";
import { gap, LIMIT } from "../../lib/stages/locate";
import {
  align,
  NEED,
  placed,
  type Aligned,
  type Fit,
  type Pair,
  type Pose,
  type Turn,
} from "../../lib/stages/align";
import {
  add,
  callout,
  distanceForm,
  field,
  group,
  kept,
  MAX,
  metres,
  noDistances,
  read,
  solve,
  text,
  typed,
  type Distances,
} from "./distances";
import { disposeTag, makeTag } from "./markers";
import type { Spot, Subject } from "./measure";
import { stageNames } from "../../lib/i18n/stage-names";
import { stageSurveyMessages } from "../../lib/i18n/stage-survey";
import { pageLocale } from "../../scripts/ui/page-locale";

const t = stageSurveyMessages(pageLocale());
const names = stageNames(pageLocale());

interface Mark {
  /** spots の key。PICKED は模型を押して選んだ所、空は未指定。 */
  spot: string;
  picked?: { pos: Vec3; name: string };
  /** 選んだ所から、物の右・上・手前 (正面) へのずれ。 */
  shift: string[];
  way: "place" | "distance";
  /** 座標を測った基準点の識別子。空はステージの原点。 */
  base: string;
  place: string[];
  distances: Distances;
}
interface Draft {
  turn: Turn;
  marks: Mark[];
  current: number;
}
/** 採寸点 1 つの今の状態。pair があれば計算に使う。 */
interface State {
  pos: Vec3 | null;
  pair: Pair | null;
  note: string;
  bad: boolean;
}

const PICKED = "picked";
const MARKS = 16;
const TURNS: [Turn, string][] = [
  ["fixed", t.turnFixed],
  ["level", t.turnLevel],
  ["free", t.turnFree],
];
const degrees = (n: number) => {
  const value = THREE.MathUtils.radToDeg(n).toFixed(2);
  return (Number(value) < 0 ? "−" : "") + value.replace("-", "") + "°";
};
const signed = (n: number) => (n < -0.0005 ? "−" : "") + metres(n);
const mm = (n: number) => `${Math.round(n * 1000)} mm`;

export function mountAlign(
  host: HTMLElement,
  view: {
    scene: THREE.Scene;
    token(name: string): string;
    points(): PointDef[];
    place(subject: Subject, pose: Pose): void;
    /** 模型で選び始める。もう一度呼ぶとやめる。模型が無い端末では null。 */
    pick: (() => void) | null;
    /** 選びかけをやめる。 */
    stop(): void;
    invalidate(): void;
  }
) {
  const overlay = new THREE.Group();
  view.scene.add(overlay);
  const drafts = new WeakMap<THREE.Group, Draft>();
  let subject: Subject | null = null;
  let open = false;
  let form: ReturnType<typeof distanceForm> | null = null;
  let fit: Fit | null = null;

  /** まだ使っていない角を、測りやすい順に割り当てる。 */
  function blank(s: Subject, marks: Mark[]): Mark {
    const free = s.spots.find((x) => !marks.some((m) => m.spot === x.key));
    return {
      spot: free?.key ?? "",
      shift: ["", "", ""],
      way: "place",
      base: "",
      place: ["", "", ""],
      distances: noDistances(),
    };
  }
  /** 向きを決めるのに要る数までは、最初から並べておく。 */
  function fill(s: Subject, draft: Draft) {
    while (draft.marks.length < NEED[draft.turn])
      draft.marks.push(blank(s, draft.marks));
  }
  function draftOf(s: Subject) {
    let draft = drafts.get(s.group);
    if (!draft) {
      draft = { turn: "level", marks: [], current: 0 };
      fill(s, draft);
      drafts.set(s.group, draft);
    }
    return draft;
  }
  const spotOf = (s: Subject, m: Mark): Omit<Spot, "key"> | undefined =>
    m.spot === PICKED ? m.picked : s.spots.find((x) => x.key === m.spot);

  function stateOf(s: Subject, m: Mark, points: PointDef[]): State {
    const spot = spotOf(s, m);
    const state = (
      note: string,
      bad = false,
      pos: Vec3 | null = null
    ): State => ({ pos, pair: null, note, bad });
    if (!spot) return state(t.choosePoint);
    const shift = m.shift.map((value) => read(value, -MAX));
    if (shift.includes(null)) return state(t.checkOffset, true);
    const pos = spot.pos.map((n, i) => n + (shift[i] ?? 0)) as Vec3;
    if (m.way === "distance") {
      const { error, candidates, chosen, anchors } = solve(m.distances, points);
      if (chosen)
        return {
          pos,
          pair: { pos, at: chosen.pos, spread: chosen.spread },
          note: "",
          bad: false,
        };
      if (error) return state(t.checkDistance, true, pos);
      return state(
        candidates.length
          ? t.chooseCandidate
          : anchors.length
            ? t.undecided
            : t.notMeasured,
        false,
        pos
      );
    }
    const place = m.place.map((value) => read(value, -MAX));
    if (place.includes(null)) return state(t.checkPlace, true, pos);
    if (place.includes(undefined))
      return state(
        place.every((n) => n === undefined) ? t.notMeasured : t.partial,
        false,
        pos
      );
    const from = points.find((p) => p.code === m.base)?.pos ?? [0, 0, 0];
    const at = place.map((n, i) => n! + from[i]!) as Vec3;
    return { pos, pair: { pos, at }, note: "", bad: false };
  }

  const button = (label: string, key: string) => {
    const el = text("button", label, "button button-dense");
    el.type = "button";
    el.dataset[key] = "";
    return el;
  };
  function choices(
    label: string,
    key: string,
    options: [string, string][],
    value: string,
    caption = ""
  ) {
    const el = document.createElement("select");
    el.className = "field field-dense";
    el.dataset.k = key;
    el.autocomplete = "off";
    if (!caption) el.setAttribute("aria-label", label);
    add(
      el,
      ...options.map(([v, name]) => new Option(name, v, false, v === value))
    );
    const row = text("label", "");
    if (caption) add(row, text("span", caption));
    add(row, el);
    return row;
  }
  function triple(key: string, labels: string[], values: string[]) {
    const row = text("div", "", "se-r3");
    add(
      row,
      ...labels.map((label, i) => {
        values[i] = kept(values[i]!);
        return field(label, values[i]!, { k: key, axis: String(i) });
      })
    );
    return row;
  }

  /** 組み立て直す。focus は、組み立て直した後に戻す欄。 */
  function render(focus = "") {
    view.stop();
    form = null;
    // 開いた知らせは遅れて届くので、組み立て直す前に今の状態を見る。
    open = host.querySelector("details")?.open ?? open;
    host.replaceChildren();
    if (subject) {
      const panel = document.createElement("details");
      panel.open = open;
      add(panel, text("summary", t.fromMarks));
      const body = text("div", "", "se-ins");
      add(panel, body);
      compose(subject, body);
      panel.addEventListener("toggle", () => {
        // 作り直した後に、取り外した欄からも遅れて届く。
        if (!panel.isConnected) return;
        open = panel.open;
        if (!open) view.stop();
        refresh();
      });
      add(host, panel);
      if (focus) host.querySelector<HTMLElement>(focus)?.focus();
    }
    refresh();
  }

  function compose(s: Subject, body: HTMLElement) {
    const draft = draftOf(s);
    const m = draft.marks[draft.current]!;
    const points = view.points();
    const list = text("ul", "", "se-marks");
    draft.marks.forEach((_, i) => {
      const item = text("li", "");
      const row = button("", "mark");
      row.className = "se-mark";
      row.dataset.mark = String(i);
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
    const more = button(t.addMark, "markAdd");
    more.disabled = draft.marks.length >= MARKS;
    add(
      body,
      group(
        t.turn,
        "",
        choices(
          t.turn,
          "turn",
          TURNS.map(([turn, name]) => [turn, t.turnNeeds(name, NEED[turn])]),
          draft.turn
        )
      ),
      group(t.marks, "", list, more)
    );

    const spots: [string, string][] = s.spots.map((x) => [x.key, x.name]);
    if (m.picked) spots.push([PICKED, m.picked.name]);
    if (!spotOf(s, m)) {
      m.spot = "";
      spots.unshift(["", t.choose]);
    }
    const spot = group(
      t.modelPointOf(draft.current + 1),
      "",
      choices(t.modelPoint, "mark-spot", spots, m.spot)
    );
    if (view.pick) {
      const pick = button(t.pick, "pickMark");
      pick.setAttribute("aria-pressed", "false");
      add(spot, pick);
    }
    const shift = group(
      t.offset,
      "m",
      triple("mark-shift", [t.right, t.up, t.forward], m.shift)
    );
    const at = group(
      t.realPointOf(draft.current + 1),
      m.way === "place" ? "m" : "",
      choices(
        t.realPoint,
        "mark-way",
        [
          ["place", t.enterPlace],
          ["distance", t.enterDistance],
        ],
        m.way
      )
    );
    add(body, spot, shift, at);
    if (m.way === "place") {
      // 測った基準を消したら、別の所からの値として読まない。
      if (m.base && !points.some((p) => p.code === m.base)) {
        m.base = "";
        m.place = ["", "", ""];
      }
      if (points.length)
        add(
          at,
          choices(
            t.measuredFrom,
            "mark-base",
            [
              ["", t.origin],
              ...points.map((p): [string, string] => [
                p.code,
                `${names.code(p.code)} ${names.name(p.name)}`,
              ]),
            ],
            m.base,
            t.from
          )
        );
      add(at, triple("mark-place", ["X", "Y", "Z"], m.place));
    } else if (points.length) {
      form = distanceForm(m.distances, () => view.points(), "align-candidate");
      form.result.dataset.part = "mark-result";
      add(body, ...form.fields, form.result);
    } else add(at, text("p", t.needPoints, "se-muted"));
    if (draft.marks.length > 1) add(body, button(t.removeMark, "markRemove"));

    const result = text("div", "", "se-measured");
    result.dataset.part = "align-result";
    result.setAttribute("aria-live", "polite");
    add(body, result, button(t.apply, "alignApply"));
  }

  const poseOf = ({ group: g }: Subject): Pose => ({
    pos: g.position.toArray(),
    rot: [g.rotation.x, g.rotation.y, g.rotation.z],
  });
  const lines = (s: Subject) =>
    s.group.children.filter((x) => x instanceof THREE.LineSegments);
  /** 物の外形を囲む箱の角。 */
  function cornersOf(s: Subject): Vec3[] {
    const box = new THREE.Box3();
    for (const child of s.group.children) {
      if (!(child instanceof THREE.Mesh)) continue;
      const geometry: THREE.BufferGeometry = child.geometry;
      geometry.computeBoundingBox();
      box.union(geometry.boundingBox!);
    }
    const { min, max } = box;
    return [min.x, max.x].flatMap((x) =>
      [min.y, max.y].flatMap((y) => [min.z, max.z].map((z): Vec3 => [x, y, z]))
    );
  }

  function refresh() {
    clear();
    fit = null;
    if (!subject || !open) return view.invalidate();
    const s = subject;
    const draft = draftOf(s);
    form?.render();
    const points = view.points();
    const states = draft.marks.map((m) => stateOf(s, m, points));
    const used = states.flatMap((x, i) => (x.pair ? [i] : []));
    const pairs = used.map((i) => states[i]!.pair!);
    const now = poseOf(s);
    const corners = cornersOf(s);
    const solved = align(pairs, now, draft.turn, corners);
    // 使えない値を入れた採寸点を、黙って外したまま置かせない。
    const wrong = states.flatMap((x, i) => (x.bad ? [i + 1] : []));
    if (solved.ok && !wrong.length) fit = solved.fit;
    const misses = solved.ok
      ? solved.fit.misses
      : "misses" in solved
        ? solved.misses
        : null;

    for (const [i, row] of host
      .querySelectorAll<HTMLElement>("[data-mark]")
      .entries()) {
      const { note, bad } = states[i]!;
      const at = used.indexOf(i);
      const m = draft.marks[i]!;
      const moved = m.shift.some((value) => read(value, -MAX));
      const place = spotOf(s, m)?.name ?? t.unset;
      row.querySelector(".se-nm")!.textContent = moved
        ? t.withOffset(place)
        : place;
      const small = row.querySelector("small")!;
      small.textContent =
        note || (misses ? t.off(mm(misses[at]!)) : t.measured);
      small.className = bad ? "se-chip-none" : "";
    }
    for (const input of host.querySelectorAll<HTMLInputElement>(
      '[data-k="mark-shift"], [data-k="mark-place"]'
    )) {
      const m = draft.marks[draft.current]!;
      const values = input.dataset.k === "mark-shift" ? m.shift : m.place;
      input.setAttribute(
        "aria-invalid",
        String(read(values[Number(input.dataset.axis)]!, -MAX) === null)
      );
    }

    // 向きの表し方は 1 通りでないので、物の端が動くかどうかで比べる。
    const here =
      !!fit &&
      corners.every((p) => gap(placed(now, p), placed(fit!, p)) < 0.0005);
    host
      .querySelector('[data-part="align-result"]')!
      .replaceChildren(
        ...(wrong.length
          ? [callout(t.badMarks(wrong), true)]
          : linesOf(solved, draft.turn, used))
      );
    const apply = host.querySelector<HTMLButtonElement>("[data-align-apply]")!;
    apply.disabled = !fit || here;
    apply.textContent = here ? t.applied : t.apply;
    draw(s, now, states, here);
    view.invalidate();
  }

  function linesOf(solved: Aligned, turn: Turn, used: number[]) {
    if (solved.ok) {
      const { pos, rot, rms, spread, tipped } = solved.fit;
      const tilt = Math.abs(rot[0]) > 1e-6 || Math.abs(rot[2]) > 1e-6;
      const found: HTMLElement[] = [
        text(
          "p",
          t.foundTurn([
            ...(tilt ? [`X\u00a0${degrees(rot[0])}`] : []),
            `Y\u00a0${degrees(rot[1])}`,
            ...(tilt ? [`Z\u00a0${degrees(rot[2])}`] : []),
          ])
        ),
        text(
          "p",
          t.foundPlace(pos.map((n, i) => `${"XYZ"[i]}\u00a0${signed(n)}`))
        ),
        // 1 点だけならいつでも重なる。0 mm と見せると、確かめたように読める。
        text(
          "p",
          used.length === 1 ? t.oneMark : t.fitError(mm(rms), mm(spread)),
          "se-muted"
        ),
      ];
      if (tipped) found.push(callout(t.upsideDown));
      if (spread > LIMIT) found.push(callout(t.sensitive));
      return found;
    }
    if (solved.reason === "few")
      return [
        used.length
          ? callout(t.fewMarks(solved.need))
          : text("p", t.marksHowTo, "se-muted"),
      ];
    if (solved.reason === "line")
      return [callout(turn === "free" ? t.marksInLine : t.marksAbove)];
    if (solved.reason === "turn")
      return [
        callout(solved.turn === "level" ? t.needLevel : t.needFree, true),
      ];
    if (solved.reason === "mirror") return [callout(t.mirrored, true)];
    const [a, b] = solved.ends;
    return [
      callout(
        t.sizeConflict(
          used[a]! + 1,
          used[b]! + 1,
          metres(solved.model),
          metres(solved.measured)
        ),
        true
      ),
    ];
  }

  /* ---------- 模型に重ねる輪郭と印 ---------- */
  function clear() {
    for (const child of [...overlay.children]) {
      if (child instanceof THREE.Sprite) disposeTag(child);
      else {
        child.removeFromParent();
        if (!(child instanceof THREE.LineSegments)) continue;
        child.material.dispose();
        // 輪郭は、置いてある物と同じ形を借りている。
        if (!child.userData.borrowed) child.geometry.dispose();
      }
    }
  }
  function draw(s: Subject, now: Pose, states: State[], here: boolean) {
    const tag = (label: string, pos: Vec3, fill: string, ink: string) => {
      const sprite = makeTag(label, view.token(fill), view.token(ink));
      sprite.position.set(...pos);
      overlay.add(sprite);
    };
    const line = (geometry: THREE.BufferGeometry, color: string) => {
      const el = new THREE.LineSegments(
        geometry,
        new THREE.LineBasicMaterial({
          color: new THREE.Color(view.token(color)),
          depthTest: false,
          transparent: true,
        })
      );
      el.renderOrder = 9;
      overlay.add(el);
      return el;
    };
    if (fit && !here)
      for (const { geometry } of lines(s)) {
        const el = line(geometry, "--accent");
        el.userData.borrowed = true;
        el.position.set(...fit.pos);
        el.rotation.set(...fit.rot, "YXZ");
      }
    const ends: THREE.Vector3[] = [];
    states.forEach(({ pos, pair }, i) => {
      const at = pos && placed(now, pos);
      const label = String(i + 1);
      if (at && !(pair && gap(at, pair.at) < 0.0005))
        tag(label, at, "--ink", "--paper");
      if (!pair) return;
      tag(t.markTag(label), pair.at, "--accent", "--on-accent");
      if (fit)
        ends.push(
          new THREE.Vector3(...placed(fit, pair.pos)),
          new THREE.Vector3(...pair.at)
        );
    });
    if (ends.length)
      line(new THREE.BufferGeometry().setFromPoints(ends), "--danger");
  }

  host.addEventListener("input", (e) => {
    if (!subject) return;
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    const draft = draftOf(subject);
    const m = draft.marks[draft.current]!;
    const { k = "", axis } = el.dataset;
    if (el instanceof HTMLInputElement) {
      if (k === "mark-shift") m.shift[Number(axis)] = typed(el);
      else if (k === "mark-place") m.place[Number(axis)] = typed(el);
      else form?.input(el);
      return refresh();
    }
    if (k === "turn") {
      draft.turn = el.value as Turn;
      fill(subject, draft);
    }
    if (k === "mark-spot") m.spot = el.value;
    if (k === "mark-way") m.way = el.value as Mark["way"];
    if (k === "mark-base") m.base = el.value;
    render(`[data-k="${k}"]`);
  });
  host.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest("button");
    if (!el || !subject) return;
    const draft = draftOf(subject);
    if (el.dataset.mark) {
      draft.current = Number(el.dataset.mark);
      render(`[data-mark="${draft.current}"]`);
    } else if ("markAdd" in el.dataset) {
      draft.marks.push(blank(subject, draft.marks));
      draft.current = draft.marks.length - 1;
      render('[data-k="mark-spot"]');
    } else if ("markRemove" in el.dataset) {
      draft.marks.splice(draft.current, 1);
      draft.current = Math.min(draft.current, draft.marks.length - 1);
      render(`[data-mark="${draft.current}"]`);
    } else if ("pickMark" in el.dataset) view.pick?.();
    else if ("alignApply" in el.dataset && fit) view.place(subject, fit);
  });

  return {
    overlay,
    show(next: Subject | null) {
      subject = next;
      render();
    },
    refresh,
    /** 模型で選んだ所 (ステージの座標) を、編集中の採寸点にする。 */
    pickMark(at: THREE.Vector3, name: string) {
      if (!subject) return;
      const draft = draftOf(subject);
      const m = draft.marks[draft.current]!;
      subject.group.updateWorldMatrix(true, false);
      m.picked = {
        pos: subject.group.worldToLocal(at.clone()).toArray(),
        name,
      };
      m.spot = PICKED;
      m.shift = ["", "", ""];
      render("[data-pick-mark]");
    },
    /** 大きさが変わると、模型で選んだ所は同じ場所を指さなくなる。 */
    resized(target: THREE.Group) {
      for (const m of drafts.get(target)?.marks ?? []) m.picked = undefined;
    },
    dispose: clear,
  };
}
