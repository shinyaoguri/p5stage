/** 基準点から測った距離で、選んだ物の位置の候補を出す欄 (ADR 1130)。押すまで物は動かさない。 */
import * as THREE from "three";
import type { PointDef, SolidDef, Vec3 } from "../../lib/stages/model";
import { gap } from "../../lib/stages/locate";
import {
  add,
  distanceForm,
  group,
  metres,
  noDistances,
  text,
  type Distances,
  type Solved,
} from "./distances";
import { disposeTag, makeTag } from "./markers";
import { polygons } from "./shapes";
import { stageSurveyMessages } from "../../lib/i18n/stage-survey";
import { pageLocale } from "../../scripts/ui/page-locale";

const t = stageSurveyMessages(pageLocale());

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
  distances: Distances;
}

const PICKED = "picked";

/** 測りやすい下の角から並べる。左右と手前・奥は、物の正面から見た向き。 */
export function spotsOf(
  s: Pick<SolidDef, "kind" | "params" | "outline">
): Spot[] {
  if (s.kind === "glb")
    return [{ key: "origin", name: t.modelOrigin, pos: [0, 0, 0] }];
  const middle: Spot = { key: "origin", name: t.center, pos: [0, 0, 0] };
  if (s.kind === "ico") return [middle];
  if (s.outline) {
    // 輪郭の角は、左右と上下では言い分けられないので番号で呼ぶ。
    const at = (end: number): Spot[] =>
      s.outline!.map(([x, y], i) => ({
        key: `${end}:${i}`,
        name: t.vertex(i + 1, end),
        pos: s.kind === "column" ? [x, (end * s.params.h!) / 2, -y] : [x, y, 0],
      }));
    return [...(s.kind === "column" ? [...at(-1), ...at(1)] : at(0)), middle];
  }
  const found = new Map<string, Spot>();
  for (const [, points] of polygons(s))
    for (const p of points) {
      /* eslint-disable p5stage/both-languages -- 測る点を見分ける識別子。画面には name を出す */
      const key =
        (s.kind === "plane" ? "" : p.z > 0 ? "手前の" : "奥の") +
        (p.x < 0 ? "左" : "右") +
        (p.y < 0 ? "下" : "上");
      /* eslint-enable p5stage/both-languages */
      found.set(key, {
        key,
        name: t.corner(s.kind === "plane" ? null : p.z > 0, p.x < 0, p.y < 0),
        pos: p.toArray(),
      });
    }
  return [...[...found.values()].sort((a, b) => a.pos[1] - b.pos[1]), middle];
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
  let form: ReturnType<typeof distanceForm> | null = null;
  let chosen: Vec3 | null = null;

  const draftOf = (s: Subject) => {
    let draft = drafts.get(s.group);
    if (!draft) {
      draft = { spot: s.spots[0]!.key, distances: noDistances() };
      drafts.set(s.group, draft);
    }
    return draft;
  };
  const spotsIn = (s: Subject): Spot[] => {
    const { picked } = draftOf(s);
    return picked
      ? [...s.spots, { key: PICKED, name: t.picked, pos: picked }]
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

  function show(next: Subject | null) {
    subject = next;
    form = null;
    host.replaceChildren();
    if (subject) {
      const s = subject;
      const draft = draftOf(s);
      const panel = document.createElement("details");
      panel.open = open;
      add(panel, text("summary", t.fromDistances));
      const body = text("div", "", "se-ins");
      add(panel, body);
      const points = view.points();
      if (!points.length) {
        add(body, text("p", t.needPoints, "se-muted"));
      } else {
        const spots = spotsIn(s);
        if (!spots.some((x) => x.key === draft.spot))
          draft.spot = spots[0]!.key;
        if (spots.length > 1) {
          const select = document.createElement("select");
          select.className = "field field-dense";
          select.dataset.k = "spot";
          select.autocomplete = "off";
          select.setAttribute("aria-label", t.measuredAt);
          add(
            select,
            ...spots.map(
              (x) => new Option(x.name, x.key, false, x.key === draft.spot)
            )
          );
          const row = text("label", "");
          add(row, select);
          add(body, group(t.measuredAt, "", row));
        } else
          add(
            body,
            group(t.measuredAt, "", text("p", spots[0]!.name, "se-muted"))
          );
        if (s.picks && view.pick) {
          const button = text("button", t.pick, "button button-dense");
          button.type = "button";
          button.dataset.pickSpot = "";
          button.setAttribute("aria-pressed", "false");
          body.lastElementChild!.appendChild(button);
        }
        form = distanceForm(
          draft.distances,
          () => view.points(),
          "measure-candidate"
        );
        form.result.dataset.part = "measure-result";
        const apply = text("button", t.place, "button button-dense");
        apply.type = "button";
        apply.dataset.measureApply = "";
        add(body, ...form.fields, form.result, apply);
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

  function refresh() {
    clear();
    chosen = null;
    if (subject && open && form) {
      const from = spotAt(subject);
      const solved = form.render();
      chosen = solved.chosen?.pos ?? null;
      const placed = chosen && gap(from, chosen) < 0.0005;
      const apply = host.querySelector<HTMLButtonElement>(
        "[data-measure-apply]"
      )!;
      apply.disabled = !chosen || !!placed;
      apply.textContent = placed ? t.placed : t.place;
      draw(from, solved);
    }
    view.invalidate();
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
  function draw(from: Vec3, { anchors, candidates }: Solved) {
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
      tag(t.measuredAt, from, "--ink", "--paper");
    candidates.forEach((c, i) =>
      tag(t.candidate(i + 1), c.pos, "--accent", "--on-accent")
    );
  }

  host.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    if (el.dataset.k === "spot" && subject) draftOf(subject).spot = el.value;
    if (el instanceof HTMLInputElement) form?.input(el);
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
