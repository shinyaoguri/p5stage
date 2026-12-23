/** 基準点から測った距離で、選んだ物の位置の候補を出す欄 (ADR 1130)。押すまで物は動かさない。 */
import * as THREE from "three";
import type { PointDef, SolidDef, Vec3 } from "../../lib/stages/model";
import {
  gap,
  LIMIT,
  locate,
  offsets,
  type Anchor,
  type Candidate,
} from "../../lib/stages/locate";
import { disposeTag, makeTag } from "./markers";
import { polygons } from "./shapes";

/** 物のどこまで測ったか。pos は物の座標で、物を動かしても回しても同じ所を指す。 */
export interface Spot {
  key: string;
  name: string;
  pos: Vec3;
}
export interface Subject {
  group: THREE.Group;
  spots: Spot[];
  /** 模型を押して、一覧にない所も選べるか。 */
  picks: boolean;
}
interface Draft {
  spot: string;
  picked?: Vec3;
  distances: Map<string, string>;
  level: string;
}

const MAX = 1000;
const PICKED = "picked";

/** 測りやすい下の角から並べる。左右と手前・奥は、物の正面から見た向き。 */
export function spotsOf(s: Pick<SolidDef, "kind" | "params">): Spot[] {
  if (s.kind === "glb")
    return [{ key: "origin", name: "模型の原点", pos: [0, 0, 0] }];
  const middle: Spot = { key: "origin", name: "中心", pos: [0, 0, 0] };
  if (s.kind === "ico") return [middle];
  const found = new Map<string, Spot>();
  for (const [, points] of polygons(s))
    for (const p of points) {
      const name =
        (s.kind === "plane" ? "" : p.z > 0 ? "手前の" : "奥の") +
        (p.x < 0 ? "左" : "右") +
        (p.y < 0 ? "下" : "上");
      found.set(name, { key: name, name: name + "の角", pos: p.toArray() });
    }
  return [...[...found.values()].sort((a, b) => a.pos[1] - b.pos[1]), middle];
}

/** Element.append は Workers の型とぶつかる。 */
function add(parent: Pick<Node, "appendChild">, ...children: Node[]) {
  for (const child of children) parent.appendChild(child);
}
const metres = (n: number) => Math.abs(n).toFixed(3).replace(/0$/, "");
const mm = (n: number) => {
  const r = Math.round(n * 1000);
  return (r > 0 ? "+" : r < 0 ? "−" : "") + Math.abs(r) + " mm";
};

/** 会場で実物と見比べられるよう、測った点からの向きで言う。 */
function describe(pos: Vec3, a: PointDef, b: PointDef) {
  const height = `床から ${metres(pos[1])}\u00a0m${pos[1] < -0.0005 ? " 下" : ""}`;
  const way = offsets(a.pos, b.pos, pos);
  if (!way)
    return `X ${pos[0].toFixed(2)}、Z ${pos[2].toFixed(2)}\u00a0m、${height}`;
  const { ahead, left } = way;
  return (
    `${a.code} から ${b.code} の${ahead < -0.0005 ? "逆" : ""}向きに ${metres(ahead)}\u00a0m、` +
    `${left < 0 ? "右" : "左"}へ ${metres(left)}\u00a0m、${height}`
  );
}

export function mountMeasure(
  host: HTMLElement,
  view: {
    scene: THREE.Scene;
    token(name: string): string;
    points(): PointDef[];
    /** 測った場所を to に合わせる。 */
    place(subject: Subject, from: Vec3, to: Vec3): void;
    /** 模型で選び始める。もう一度呼ぶとやめる。模型が無い端末では null。 */
    pick: ((subject: Subject) => void) | null;
    invalidate(): void;
  }
) {
  const overlay = new THREE.Group();
  view.scene.add(overlay);
  const drafts = new WeakMap<THREE.Group, Draft>();
  let subject: Subject | null = null;
  let open = false;
  let chosen: Vec3 | null = null;
  let candidates: Candidate[] = [];

  const draftOf = (s: Subject) => {
    let draft = drafts.get(s.group);
    if (!draft) {
      draft = { spot: s.spots[0]!.key, distances: new Map(), level: "" };
      drafts.set(s.group, draft);
    }
    return draft;
  };
  const spotsIn = (s: Subject): Spot[] => {
    const { picked } = draftOf(s);
    return picked
      ? [...s.spots, { key: PICKED, name: "模型で選んだ所", pos: picked }]
      : s.spots;
  };
  function spotAt(s: Subject): Vec3 {
    const { spot } = draftOf(s);
    const { pos } = spotsIn(s).find((x) => x.key === spot) ?? s.spots[0]!;
    s.group.updateWorldMatrix(true, false);
    return new THREE.Vector3(...pos)
      .applyMatrix4(s.group.matrixWorld)
      .toArray();
  }

  const text = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    content: string,
    className = ""
  ) => {
    const el = document.createElement(tag);
    el.textContent = content;
    el.className = className;
    return el;
  };
  function field(label: string, value: string, data: Record<string, string>) {
    const el = text("label", "");
    const input = document.createElement("input");
    input.className = "field field-dense";
    input.type = "number";
    input.step = "0.001";
    input.autocomplete = "off";
    input.value = value;
    Object.assign(input.dataset, data);
    add(el, text("span", label), input);
    el.title = label;
    return el;
  }
  function group(title: string, unit: string, ...rows: HTMLElement[]) {
    const el = text("div", "", "se-grp");
    const head = text("span", title);
    if (unit) add(head, text("small", unit));
    add(el, head, ...rows);
    return el;
  }

  function show(next: Subject | null) {
    subject = next;
    chosen = null;
    host.replaceChildren();
    if (subject) {
      const s = subject;
      const draft = draftOf(s);
      const panel = document.createElement("details");
      panel.open = open;
      add(panel, text("summary", "距離から位置を求める"));
      const body = text("div", "", "se-ins");
      add(panel, body);
      const points = view.points();
      if (!points.length) {
        add(
          body,
          text(
            "p",
            "「追加」から基準点を置くと、そこから測った距離で位置を決められます。",
            "se-muted"
          )
        );
      } else {
        const spots = spotsIn(s);
        if (!spots.some((x) => x.key === draft.spot))
          draft.spot = spots[0]!.key;
        if (spots.length > 1) {
          const select = document.createElement("select");
          select.className = "field field-dense";
          select.dataset.k = "spot";
          select.autocomplete = "off";
          select.setAttribute("aria-label", "測った場所");
          add(
            select,
            ...spots.map(
              (x) => new Option(x.name, x.key, false, x.key === draft.spot)
            )
          );
          const row = text("label", "");
          add(row, select);
          add(body, group("測った場所", "", row));
        } else
          add(
            body,
            group("測った場所", "", text("p", spots[0]!.name, "se-muted"))
          );
        if (s.picks && view.pick) {
          const button = text("button", "模型から選ぶ", "button button-dense");
          button.type = "button";
          button.dataset.pickSpot = "";
          button.setAttribute("aria-pressed", "false");
          body.lastElementChild!.appendChild(button);
        }
        add(
          body,
          group(
            "基準点からの直線距離",
            "m",
            ...points.map((p) =>
              field(`${p.code} ${p.name}`, draft.distances.get(p.code) ?? "", {
                k: "distance",
                anchor: p.code,
              })
            )
          ),
          group(
            "床からの高さ",
            "m",
            field("わかるときだけ", draft.level, { k: "level" })
          )
        );
        const result = text("div", "", "se-measured");
        result.dataset.part = "measure-result";
        result.setAttribute("aria-live", "polite");
        const apply = text("button", "この位置に置く", "button button-dense");
        apply.type = "button";
        apply.dataset.measureApply = "";
        add(body, result, apply);
      }
      panel.addEventListener("toggle", () => {
        // 作り直した後に、取り外した欄からも遅れて届く。
        if (!panel.isConnected) return;
        open = panel.open;
        refresh();
      });
      add(host, panel);
    }
    refresh();
  }

  /** 入力を読み、使えない値があれば理由を返す。空欄の点は使わない。 */
  function read(s: Subject) {
    const draft = draftOf(s);
    const used: PointDef[] = [];
    const anchors: Anchor[] = [];
    let level: number | undefined;
    let error = "";
    const points = new Map(view.points().map((p) => [p.code, p]));
    for (const input of host.querySelectorAll<HTMLInputElement>(
      "input[data-k]"
    )) {
      const n = input.valueAsNumber;
      const blank = !input.value && !input.validity.badInput;
      const point = points.get(input.dataset.anchor ?? "");
      const ok = blank || (point ? n > 0 && n <= MAX : n >= -MAX && n <= MAX);
      input.setAttribute("aria-invalid", String(!ok));
      if (!ok)
        error = point
          ? `距離は 0 より大きく ${MAX} m までで入れてください（3,000 mm は 3）。`
          : `高さは −${MAX}〜${MAX} m で入れてください。`;
      if (point) draft.distances.set(point.code, input.value);
      else draft.level = input.value;
      if (blank || !ok) continue;
      if (point) {
        used.push(point);
        anchors.push({ pos: point.pos, distance: n });
      } else level = n;
    }
    return { used, anchors, level, error };
  }

  const missText = (misses: number[], used: PointDef[]) =>
    "採寸とのずれ " +
    misses.map((m, i) => `${used[i]!.code} ${mm(m)}`).join("、");

  function refresh() {
    clear();
    candidates = [];
    // 入力が変わって候補が消えたら、前に選んだ位置へも置かせない。
    const before = chosen;
    chosen = null;
    const result = host.querySelector<HTMLElement>(
      '[data-part="measure-result"]'
    );
    if (!subject || !open || !result) return view.invalidate();
    const s = subject;
    const from = spotAt(s);
    const { used, anchors, level, error } = read(s);
    const callout = (message: string, bad = false) =>
      text("p", message, "se-callout" + (bad ? " se-callout-bad" : ""));
    const lines: HTMLElement[] = [];
    if (error) lines.push(callout(error, true));
    else if (!anchors.length)
      lines.push(
        text(
          "p",
          "測った点だけ入れ、ほかは空欄にします。高さがわかれば2点、わからなければ3点から測ってください。",
          "se-muted"
        )
      );
    else {
      const located = locate(anchors, level);
      if (located.ok) {
        candidates = located.candidates;
        const kept = candidates.find(
          (c) => before && gap(c.pos, before) < 0.001
        );
        // 床より下は普通の会場では選ばないので、上が1つならそれを選んでおく。
        const above = candidates.filter((c) => c.pos[1] > -LIMIT);
        const only =
          candidates.length === 1
            ? candidates[0]
            : above.length === 1
              ? above[0]
              : undefined;
        chosen = (kept ?? only)?.pos ?? null;
        lines.push(
          ...candidateLines(
            used,
            anchors.length - (level === undefined ? 3 : 2)
          )
        );
      } else if (located.reason === "few")
        lines.push(
          callout(
            `位置を決めるには、あと${located.need}点から測ってください。` +
              (level === undefined
                ? "床からの高さを入れると1点減らせます。"
                : "") +
              (host.querySelectorAll("[data-anchor]").length <
              anchors.length + located.need
                ? "基準点は「追加」から増やせます。"
                : "")
          )
        );
      else if (located.reason === "line")
        lines.push(
          callout(
            level === undefined
              ? "測った点が一直線に並んでいるので、位置が決まりません。線から離れた点を足すか、床からの高さを入れてください。"
              : "測った点が真上から見て重なっているので、位置が決まりません。水平に離れた点を足してください。"
          )
        );
      else
        lines.push(
          callout(
            "この距離がそろう位置がありません。距離・基準点の位置・床からの高さを確かめて、測り直してください。",
            true
          ),
          text("p", missText(located.misses, used), "se-muted")
        );
    }
    result.replaceChildren(...lines);
    const placed = chosen && gap(from, chosen) < 0.0005;
    const apply = host.querySelector<HTMLButtonElement>(
      "[data-measure-apply]"
    )!;
    apply.disabled = !chosen || !!placed;
    apply.textContent = placed ? "この位置に置いてあります" : "この位置に置く";
    draw(from, anchors);
    view.invalidate();
  }

  function candidateLines(used: PointDef[], spare: number) {
    const list = document.createElement("fieldset");
    list.className = "se-candidates";
    add(list, text("legend", "位置の候補"));
    candidates.forEach((c, i) => {
      const row = text("label", "");
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "measure-candidate";
      radio.value = String(i);
      radio.checked = c.pos === chosen;
      add(
        row,
        radio,
        text("b", `候補${i + 1}`),
        text("span", describe(c.pos, used[0]!, used[1]!))
      );
      add(list, row);
    });
    const lines: HTMLElement[] = [list];
    if (candidates.length > 1)
      lines.push(
        text(
          "p",
          "当てはまる位置が2つあります。模型の候補1と候補2を見比べて、実物の側を選んでください。測った点の線や面から外れた点を足すと、1つに決まります。",
          "se-callout"
        )
      );
    const c = candidates.find((x) => x.pos === chosen) ?? candidates[0]!;
    lines.push(
      text(
        "p",
        `位置の誤差の目安 約 ${Math.round(c.spread * 1000)} mm`,
        "se-muted"
      ),
      // ちょうどの数の距離はいつでもそろう。0 mm と見せると、確かめたように読める。
      text(
        "p",
        spare > 0 || c.misses.some((m) => Math.abs(m) >= 0.0005)
          ? missText(c.misses, used)
          : "余分に測った距離がないので、測り違いは見分けられません。確かめるときは、もう1点から測ってください。",
        "se-muted"
      )
    );
    if (c.spread > LIMIT)
      lines.push(
        text(
          "p",
          "位置の誤差が大きくなります。別の方向に離れた点を足すか、距離を測り直してください。",
          "se-callout"
        )
      );
    return lines;
  }

  /* ---------- 模型に重ねる印と寸法線 ---------- */
  function clear() {
    for (const child of [...overlay.children]) {
      if (child instanceof THREE.Sprite) disposeTag(child);
      else if (child instanceof THREE.LineSegments) {
        child.removeFromParent();
        child.geometry.dispose();
        child.material.dispose();
      }
    }
  }
  function draw(from: Vec3, anchors: Anchor[]) {
    const tag = (label: string, pos: Vec3, fill: string, ink: string) => {
      const sprite = makeTag(label, view.token(fill), view.token(ink));
      sprite.position.set(...pos);
      overlay.add(sprite);
    };
    const shown = chosen ? [chosen] : candidates.map((c) => c.pos);
    if (shown.length) {
      const ends = shown.flatMap((pos) =>
        anchors.flatMap((a) => [
          new THREE.Vector3(...a.pos),
          new THREE.Vector3(...pos),
        ])
      );
      const line = new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(ends),
        new THREE.LineBasicMaterial({
          // プロジェクタの光線は台ごとの色なので、どの色とも重ならない白にする。
          color: new THREE.Color(view.token("--paper")),
          depthTest: false,
          transparent: true,
        })
      );
      line.renderOrder = 9;
      overlay.add(line);
    }
    if (chosen)
      for (const a of anchors)
        tag(
          metres(a.distance) + " m",
          a.pos.map((n, i) => (n + chosen![i]!) / 2) as Vec3,
          "--ink",
          "--paper"
        );
    if (!chosen || gap(from, chosen) >= 0.0005)
      tag("測った場所", from, "--ink", "--paper");
    candidates.forEach((c, i) =>
      tag(`候補${i + 1}`, c.pos, "--accent", "--on-accent")
    );
  }

  host.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    if (el.dataset.k === "spot" && subject) draftOf(subject).spot = el.value;
    if (el instanceof HTMLInputElement && el.type === "radio") {
      chosen = candidates[Number(el.value)]!.pos;
      const { value } = el;
      refresh();
      // 欄を描き直しても、キーで続けて選べるようにする。
      host
        .querySelector<HTMLElement>(`input[type="radio"][value="${value}"]`)
        ?.focus();
      return;
    }
    refresh();
  });
  host.addEventListener("click", (e) => {
    const button = (e.target as HTMLElement).closest("button");
    if (!button || !subject) return;
    if (button.hasAttribute("data-pick-spot")) view.pick?.(subject);
    else if (button.hasAttribute("data-measure-apply") && chosen)
      view.place(subject, spotAt(subject), chosen);
  });

  return {
    overlay,
    show,
    refresh,
    /** 模型で選んだ所 (ステージの座標) を、測った場所にする。 */
    pickSpot(at: THREE.Vector3) {
      if (!subject) return;
      const draft = draftOf(subject);
      subject.group.updateWorldMatrix(true, false);
      draft.picked = subject.group.worldToLocal(at.clone()).toArray();
      draft.spot = PICKED;
      show(subject);
      host.querySelector<HTMLElement>("[data-pick-spot]")?.focus();
    },
    /** 大きさが変わると、模型で選んだ所は同じ場所を指さなくなる。 */
    resized(target: THREE.Group) {
      const draft = drafts.get(target);
      if (draft) draft.picked = undefined;
    },
    dispose: clear,
  };
}
