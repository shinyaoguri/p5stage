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
  ["fixed", "向きを固定"],
  ["level", "水平に回す"],
  ["free", "自由に回す"],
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
    if (!spot) return state("模型の点を選ぶ");
    const shift = m.shift.map((value) => read(value, -MAX));
    if (shift.includes(null)) return state("ずれを確かめる", true);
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
      if (error) return state("距離を確かめる", true, pos);
      return state(
        candidates.length
          ? "候補を選ぶ"
          : anchors.length
            ? "位置が未定"
            : "実測なし",
        false,
        pos
      );
    }
    const place = m.place.map((value) => read(value, -MAX));
    if (place.includes(null)) return state("座標を確かめる", true, pos);
    if (place.includes(undefined))
      return state(
        place.every((n) => n === undefined) ? "実測なし" : "入力の途中",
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
      add(panel, text("summary", "採寸点から位置と向きを求める"));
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
    const more = button("採寸点を足す", "markAdd");
    more.disabled = draft.marks.length >= MARKS;
    add(
      body,
      group(
        "回し方",
        "",
        choices(
          "回し方",
          "turn",
          TURNS.map(([turn, name]) => [turn, `${name}（${NEED[turn]}点から）`]),
          draft.turn
        )
      ),
      group("採寸点", "", list, more)
    );

    const spots: [string, string][] = s.spots.map((x) => [x.key, x.name]);
    if (m.picked) spots.push([PICKED, m.picked.name]);
    if (!spotOf(s, m)) {
      m.spot = "";
      spots.unshift(["", "選んでください"]);
    }
    const spot = group(
      `採寸点${draft.current + 1} 模型の点`,
      "",
      choices("模型の点", "mark-spot", spots, m.spot)
    );
    if (view.pick) {
      const pick = button("模型から選ぶ", "pickMark");
      pick.setAttribute("aria-pressed", "false");
      add(spot, pick);
    }
    const shift = group(
      "そこからのずれ",
      "m",
      triple("mark-shift", ["右", "上", "前"], m.shift)
    );
    const at = group(
      `採寸点${draft.current + 1} 実物の位置`,
      m.way === "place" ? "m" : "",
      choices(
        "実物の位置の入れ方",
        "mark-way",
        [
          ["place", "座標を入れる"],
          ["distance", "基準点からの距離で求める"],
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
            "測った基準",
            "mark-base",
            [
              ["", "ステージの原点"],
              ...points.map((p): [string, string] => [
                p.code,
                `${p.code} ${p.name}`,
              ]),
            ],
            m.base,
            "基準"
          )
        );
      add(at, triple("mark-place", ["X", "Y", "Z"], m.place));
    } else if (points.length) {
      form = distanceForm(m.distances, () => view.points(), "align-candidate");
      form.result.dataset.part = "mark-result";
      add(body, ...form.fields, form.result);
    } else
      add(
        at,
        text(
          "p",
          "「追加」から基準点を置くと、そこから測った距離で位置を決められます。",
          "se-muted"
        )
      );
    if (draft.marks.length > 1)
      add(body, button("この採寸点を削除", "markRemove"));

    const result = text("div", "", "se-measured");
    result.dataset.part = "align-result";
    result.setAttribute("aria-live", "polite");
    add(body, result, button("配置を適用", "alignApply"));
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
      row.querySelector(".se-nm")!.textContent =
        (spotOf(s, m)?.name ?? "未指定") + (moved ? "＋ずれ" : "");
      const small = row.querySelector("small")!;
      small.textContent =
        note || (misses ? "ずれ " + mm(misses[at]!) : "実測あり");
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
          ? [
              callout(
                `採寸点${wrong.join("・")}に使えない値があります。長さは m で入れてください（3,000 mm は 3）。`,
                true
              ),
            ]
          : linesOf(solved, draft.turn, used))
      );
    const apply = host.querySelector<HTMLButtonElement>("[data-align-apply]")!;
    apply.disabled = !fit || here;
    apply.textContent = here ? "この配置に置いてあります" : "配置を適用";
    draw(s, now, states, here);
    view.invalidate();
  }

  function linesOf(solved: Aligned, turn: Turn, used: number[]) {
    const name = (i: number) => `採寸点${used[i]! + 1}`;
    if (solved.ok) {
      const { pos, rot, rms, spread, tipped } = solved.fit;
      const tilt = Math.abs(rot[0]) > 1e-6 || Math.abs(rot[2]) > 1e-6;
      const found: HTMLElement[] = [
        text(
          "p",
          "向き " +
            [
              ...(tilt ? [`X\u00a0${degrees(rot[0])}`] : []),
              `Y\u00a0${degrees(rot[1])}`,
              ...(tilt ? [`Z\u00a0${degrees(rot[2])}`] : []),
            ].join("、")
        ),
        text(
          "p",
          "位置 " +
            pos.map((n, i) => `${"XYZ"[i]}\u00a0${signed(n)}`).join("、") +
            "\u00a0m"
        ),
        // 1 点だけならいつでも重なる。0 mm と見せると、確かめたように読める。
        text(
          "p",
          used.length === 1
            ? "採寸点が1つなので、測り違いは見分けられません。確かめるときは、もう1点測ってください。"
            : `ずれの RMS ${mm(rms)}、誤差の目安 約 ${mm(spread)}`,
          "se-muted"
        ),
      ];
      if (tipped)
        found.push(
          callout(
            "上下が逆さまになる配置です。採寸点の左右や前後を取り違えていないか、模型の輪郭で確かめてください。"
          )
        );
      if (spread > LIMIT)
        found.push(
          callout(
            "採寸の小さな誤差で、物の端が大きく動きます。今の採寸点から離れた所を足すか、測り直してください。"
          )
        );
      return found;
    }
    if (solved.reason === "few")
      return [
        used.length
          ? callout(
              `位置と向きを決めるには、あと${solved.need}点の実測が要ります。`
            )
          : text(
              "p",
              "模型の点と、実物の同じ点を測った位置を組にして入れます。実測のない採寸点は使いません。",
              "se-muted"
            ),
      ];
    if (solved.reason === "line")
      return [
        callout(
          turn === "free"
            ? "採寸点が一直線に並んでいるので、向きが決まりません。線から離れた点を足してください。"
            : "採寸点が真上から見て重なっているので、向きが決まりません。水平に離れた点を足してください。"
        ),
      ];
    if (solved.reason === "turn")
      return [
        callout(
          solved.turn === "level"
            ? "今の向きのままでは合いません。「水平に回す」を選ぶか、採寸点の取り違えがないか確かめてください。"
            : "上下を保ったままでは合いません。実物が傾いているなら「自由に回す」を選び、傾いていなければ、高さと採寸点の取り違えを確かめてください。",
          true
        ),
      ];
    if (solved.reason === "mirror")
      return [
        callout(
          "採寸点の並びが、模型を鏡に映した形になっています。左右や前後を取り違えていないか確かめてください。",
          true
        ),
      ];
    const [a, b] = solved.ends;
    return [
      callout(
        `採寸点どうしの距離が模型と合いません。最も違うのは${name(a)}と${name(b)}で、` +
          `模型では ${metres(solved.model)}\u00a0m、実測では ${metres(solved.measured)}\u00a0m です。` +
          "測り直すか、模型の大きさを確かめてください。",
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
      tag(`実測${label}`, pair.at, "--accent", "--on-accent");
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
