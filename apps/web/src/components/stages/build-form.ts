/** 測った角を順に入れて、壁・箱・傾いた板を作る欄 (ADR 1364)。押すまでステージは変わらない。 */
import * as THREE from "three";
import {
  MAX_SOLIDS,
  type PointDef,
  type SolidDef,
  type Vec3,
} from "../../lib/stages/model";
import { gap, LIMIT } from "../../lib/stages/locate";
import {
  build,
  CORNERS,
  type Built,
  type Form,
  type Sizes,
} from "../../lib/stages/build";
import {
  add,
  callout,
  distanceForm,
  field,
  group,
  kept,
  MAX,
  metres,
  read,
  text,
  typed,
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
import { polygons } from "./shapes";
import { stageSurveyMessages } from "../../lib/i18n/stage-survey";
import { pageLocale } from "../../scripts/ui/page-locale";

const t = stageSurveyMessages(pageLocale());

type Length = "bottom" | "height" | "depth" | "before" | "after";
interface Draft {
  form: Form;
  corners: Place[];
  current: number;
  /** 入れたままの文字。 */
  lengths: Record<Length, string>;
  closed: boolean;
  flip: boolean;
}
/** 欄に出す寸法と、使える最小の値。null は 0 より大きいこと。 */
const LENGTHS: Record<Length, [label: string, min: number | null]> = {
  bottom: [t.bottom, -MAX],
  height: [t.tall, null],
  depth: [t.depth, null],
  before: [t.before, 0],
  after: [t.after, 0],
};
const FORMS: Record<Form, [label: string, note: string, name: string]> = {
  /* eslint-disable p5stage/both-languages -- 保存する既定の名前。見せるときに stage-names.ts で訳す */
  wall: [t.formWall, t.wallNote, "壁"],
  box: [t.formBox, t.boxNote, "箱"],
  plate: [t.formPlate, t.plateNote, "板"],
  outline: [t.formOutline, t.outlineNote, "面"],
  column: [t.formColumn, t.columnNote, "台"],
  /* eslint-enable p5stage/both-languages */
};
const mm = (n: number) => `${Math.round(n * 1000)} mm`;

export function mountBuild(
  host: HTMLElement,
  view: {
    scene: THREE.Scene;
    token(name: string): string;
    points(): PointDef[];
    /** あと何個の立体を足せるか。 */
    room(): number;
    create(solids: Omit<SolidDef, "code">[]): void;
    close(): void;
    /** 模型で選び始める。もう一度呼ぶとやめる。模型が無い端末では null。 */
    pick: (() => void) | null;
    /** 選びかけをやめる。 */
    stop(): void;
    invalidate(): void;
  }
) {
  const overlay = new THREE.Group();
  view.scene.add(overlay);
  // 別の物を選んで閉じても、入れた値は残す。作るか、やめると空にする。
  let draft: Draft | null = null;
  let open = false;
  let form: ReturnType<typeof distanceForm> | null = null;
  let built: Extract<Built, { ok: true }> | null = null;

  /** まだ使っていない基準点があれば、順に割り当てる。 */
  function blank(corners: Place[]): Place {
    const free = view
      .points()
      .find(
        (p) => !corners.some((c) => c.way === "point" && c.base === p.code)
      );
    return free ? { ...noPlace(), way: "point", base: free.code } : noPlace();
  }
  function fill(d: Draft) {
    while (d.corners.length < CORNERS[d.form][0])
      d.corners.push(blank(d.corners));
    d.current = Math.min(d.current, used(d).length - 1);
  }
  function draftNow() {
    if (!draft) {
      draft = {
        form: "wall",
        corners: [],
        current: 0,
        lengths: { bottom: "0", height: "", depth: "", before: "", after: "" },
        closed: false,
        flip: false,
      };
      fill(draft);
    }
    return draft;
  }
  /** 今の形で使う角。形を選び直しても、余った角は消さない。 */
  const used = (d: Draft) => d.corners.slice(0, CORNERS[d.form][1]);
  const loop = (d: Draft) =>
    d.form === "wall" && d.closed && d.corners.length > 2;
  function lengthsOf(d: Draft): Length[] {
    if (d.form === "plate" || d.form === "outline") return [];
    if (d.form === "column") return ["height"];
    if (d.form === "box")
      return used(d).length > 2 ? ["height"] : ["height", "depth"];
    return loop(d)
      ? ["height", "bottom"]
      : ["height", "bottom", "before", "after"];
  }
  function lengthOf(d: Draft, key: Length) {
    const [, min] = LENGTHS[key];
    const n = read(d.lengths[key], min ?? 0);
    return min === null && n === 0 ? null : n;
  }

  /** 組み立て直す。focus は、組み立て直した後に戻す欄。 */
  function render(focus = "") {
    view.stop();
    form = null;
    host.replaceChildren();
    if (open) {
      const body = text("div", "", "se-ins");
      compose(draftNow(), body);
      add(host, body);
      if (focus) host.querySelector<HTMLElement>(focus)?.focus();
    }
    refresh();
  }

  function check(label: string, key: string, checked: boolean) {
    const row = text("label", "", "se-check");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.autocomplete = "off";
    input.checked = checked;
    input.dataset.build = key;
    add(row, input, text("span", label));
    return row;
  }

  function compose(d: Draft, body: HTMLElement) {
    const corners = used(d);
    const [, most] = CORNERS[d.form];
    const list = text("ul", "", "se-marks");
    corners.forEach((_, i) => {
      const item = text("li", "");
      const row = button("", "corner");
      row.className = "se-mark";
      row.dataset.corner = String(i);
      row.setAttribute("aria-pressed", String(i === d.current));
      add(
        row,
        text("code", String(i + 1)),
        text("span", "", "se-nm"),
        text("small", "")
      );
      add(item, row);
      add(list, item);
    });
    const more = button(t.addCorner, "cornerAdd");
    more.disabled = corners.length >= most;
    add(
      body,
      group(
        t.form,
        "",
        choices(
          t.form,
          "build-form",
          (Object.keys(FORMS) as Form[]).map((key) => [
            key,
            t.formNeeds(FORMS[key][0], CORNERS[key][0]),
          ]),
          d.form
        ),
        text("p", FORMS[d.form][1], "se-muted")
      ),
      group(t.corners, "", list, more)
    );
    const real = placeFields(
      corners[d.current]!,
      () => view.points(),
      t.realCorner(d.current + 1),
      "build-candidate",
      true
    );
    form = real.form;
    add(body, ...real.fields);
    if (view.pick) {
      const pick = button(t.pick, "pickCorner");
      pick.setAttribute("aria-pressed", "false");
      add(real.fields[0]!, pick);
    }
    if (d.current > 0) add(body, button(t.earlier, "cornerEarlier"));
    if (corners.length > CORNERS[d.form][0])
      add(body, button(t.removeCorner, "cornerRemove"));

    const lengths = lengthsOf(d);
    if (lengths.length)
      add(
        body,
        group(
          t.size,
          "m",
          ...lengths.map((key) => {
            d.lengths[key] = kept(d.lengths[key]);
            return field(LENGTHS[key][0], d.lengths[key], {
              k: "build-length",
              length: key,
            });
          })
        )
      );
    if (d.form === "wall" && corners.length > 2)
      add(body, check(t.closeLoop, "closed", d.closed));
    if (d.form === "wall" || d.form === "plate" || d.form === "outline")
      add(body, check(t.flipFace, "flip", d.flip));
    if (d.form === "box" && corners.length < 3)
      add(body, check(t.flipSide, "flip", d.flip));

    const result = text("div", "", "se-measured");
    result.dataset.part = "build-result";
    result.setAttribute("aria-live", "polite");
    add(
      body,
      result,
      button(t.create(1), "buildCreate"),
      button(t.cancel, "buildCancel")
    );
  }

  function refresh() {
    clear();
    built = null;
    if (!open || !host.firstChild) return view.invalidate();
    const d = draftNow();
    form?.render();
    const points = view.points();
    const places = used(d).map((c) => readPlace(c, points));
    const lengths = lengthsOf(d);
    const sizes: Sizes = { closed: loop(d), flip: d.flip };
    let badLength = false;
    for (const key of lengths) {
      const n = lengthOf(d, key);
      if (n === null) badLength = true;
      else sizes[key] = n;
      host
        .querySelector(`[data-length="${key}"]`)!
        .setAttribute("aria-invalid", String(n === null));
    }
    for (const [i, row] of host
      .querySelectorAll<HTMLElement>("[data-corner]")
      .entries()) {
      const { at, note, bad } = places[i]!;
      row.querySelector(".se-nm")!.textContent = at
        ? at.map((n) => (n < -0.0005 ? "−" : "") + metres(n)).join(", ")
        : t.unset;
      const small = row.querySelector("small")!;
      small.textContent = note;
      small.className = bad ? "se-chip-none" : "";
    }
    markInvalid(host, "mark-place", used(d)[d.current]!.place);

    const numbers = (list: boolean[]) =>
      list.flatMap((x, i) => (x ? [i + 1] : []));
    const wrong = numbers(places.map((p) => p.bad));
    const missing = numbers(places.map((p) => !p.at));
    const lines: HTMLElement[] = [];
    if (wrong.length) lines.push(callout(t.badCorners(wrong), true));
    else if (badLength) lines.push(callout(t.badSize(MAX), true));
    else if (missing.length) lines.push(callout(t.noPlaceYet(missing)));
    else {
      const result = build(
        d.form,
        places.map((p) => p.at!),
        sizes
      );
      if (result.ok && result.solids.length <= view.room()) built = result;
      lines.push(
        ...(result.ok && !built
          ? [callout(t.tooMany(MAX_SOLIDS), true)]
          : linesOf(result, d.form))
      );
    }
    host.querySelector('[data-part="build-result"]')!.replaceChildren(...lines);
    const create = host.querySelector<HTMLButtonElement>(
      "[data-build-create]"
    )!;
    create.disabled = !built;
    create.textContent = t.create(built?.solids.length ?? 1);
    draw(places.map((p) => p.at));
    view.invalidate();
  }

  function linesOf(result: Built, shape: Form) {
    if (result.ok) {
      const { edges, misses } = result;
      const lines: HTMLElement[] = [
        text(
          "p",
          t.widths(edges.map(([a, b]) => metres(gap(a, b)))),
          "se-muted"
        ),
      ];
      const worst = Math.max(...misses);
      if (worst >= 0.0005) {
        const moved = misses.flatMap((m, i) => (m >= 0.0005 ? [i + 1] : []));
        lines.push(
          callout(
            shape === "outline" || shape === "column"
              ? t.flattened(mm(worst))
              : moved.length === 1
                ? t.squared(moved[0]!, mm(worst))
                : t.levelled(mm(worst))
          )
        );
      }
      if (worst > LIMIT) lines.push(callout(t.notSquare, true));
      return lines;
    }
    switch (result.reason) {
      case "few":
        return [callout(t.needCorners(result.need))];
      case "size":
        return [
          callout(result.missing === "height" ? t.needHeight : t.needDepth),
        ];
      case "same": {
        const [a, b] = result.ends.map((n) => n + 1) as [number, number];
        return [
          callout(
            shape === "plate" || shape === "outline"
              ? t.samePlace(a, b)
              : t.sameAbove(a, b),
            true
          ),
        ];
      }
      case "line":
        return [callout(t.cornersInLine, true)];
      case "cross":
        return [
          callout(
            (shape === "wall" ? t.crossing : t.outlineCrossing)(
              result.edges[0] + 1,
              result.edges[1] + 1
            ),
            true
          ),
        ];
    }
  }

  /* ---------- 模型に重ねる輪郭と印 ---------- */
  function clear() {
    for (const child of [...overlay.children]) {
      if (child instanceof THREE.Sprite) disposeTag(child);
      else {
        child.removeFromParent();
        if (!(child instanceof THREE.LineSegments)) continue;
        child.material.dispose();
        child.geometry.dispose();
      }
    }
  }
  function draw(corners: (Vec3 | null)[]) {
    const tag = (label: string, pos: Vec3, fill: string, ink: string) => {
      const sprite = makeTag(label, view.token(fill), view.token(ink));
      sprite.position.set(...pos);
      overlay.add(sprite);
    };
    const line = (ends: THREE.Vector3[], color: string) => {
      const el = new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(ends),
        new THREE.LineBasicMaterial({
          color: new THREE.Color(view.token(color)),
          depthTest: false,
          transparent: true,
        })
      );
      el.renderOrder = 9;
      overlay.add(el);
    };
    const around = (list: THREE.Vector3[]) =>
      list.flatMap((p, i) => [p, list[(i + 1) % list.length]!]);
    if (built) {
      const outline: THREE.Vector3[] = [];
      for (const s of built.solids) {
        const pose = new THREE.Object3D();
        pose.position.set(...s.pos);
        const [x, y, z] = s.rot.map(THREE.MathUtils.degToRad) as Vec3;
        pose.rotation.set(x, y, z, "YXZ");
        pose.updateMatrixWorld();
        for (const [, list] of polygons(s))
          outline.push(
            ...around(list).map((p) => p.clone().applyMatrix4(pose.matrixWorld))
          );
      }
      line(outline, "--accent");
      const arrows: THREE.Vector3[] = [];
      built.fronts.forEach(([at, way], i) => {
        const from = new THREE.Vector3(...at);
        const to = new THREE.Vector3(...way);
        const [a, b] = built!.edges[i]!;
        const size = Math.min(0.6, gap(a, b) / 2);
        const tip = from.clone().addScaledVector(to, size);
        const wing = new THREE.Vector3(...b)
          .sub(new THREE.Vector3(...a))
          .setLength(size / 5);
        const neck = tip.clone().addScaledVector(to, -size / 4);
        arrows.push(from, tip, tip, neck.clone().add(wing));
        arrows.push(tip, neck.clone().sub(wing));
      });
      if (arrows.length) line(arrows, "--paper");
      for (const [a, b] of built.edges)
        tag(
          `${metres(gap(a, b))} m`,
          a.map((n, i) => (n + b[i]!) / 2) as Vec3,
          "--ink",
          "--paper"
        );
    } else {
      // 形にならない間も、どの順につながるかを見せる。
      const path = corners.flatMap((p) => (p ? [new THREE.Vector3(...p)] : []));
      if (path.length > 1)
        line(
          path.slice(1).flatMap((p, i) => [path[i]!, p]),
          "--danger"
        );
    }
    corners.forEach((p, i) => {
      if (p) tag(String(i + 1), p, "--accent", "--on-accent");
    });
  }

  host.addEventListener("input", (e) => {
    const d = draft;
    if (!d) return;
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    const m = d.corners[d.current]!;
    const { k = "", length, build: option } = el.dataset;
    if (option) {
      const { checked } = el as HTMLInputElement;
      if (option === "flip") {
        d.flip = checked;
        return refresh();
      }
      d.closed = checked;
      return render('[data-build="closed"]');
    }
    if (el instanceof HTMLInputElement) {
      if (length) d.lengths[length as Length] = typed(el);
      else if (!changePlace(m, el)) form?.input(el);
      return refresh();
    }
    if (k === "build-form") {
      d.form = el.value as Form;
      fill(d);
    } else changePlace(m, el);
    render(`[data-k="${k}"]`);
  });
  host.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest("button");
    const d = draft;
    if (!el || !d) return;
    const row = () => `[data-corner="${d.current}"]`;
    if (el.dataset.corner) {
      d.current = Number(el.dataset.corner);
      render(row());
    } else if ("cornerAdd" in el.dataset) {
      d.corners.push(blank(d.corners));
      d.current = d.corners.length - 1;
      render('[data-k="mark-way"]');
    } else if ("cornerRemove" in el.dataset) {
      d.corners.splice(d.current, 1);
      d.current = Math.min(d.current, used(d).length - 1);
      render(row());
    } else if ("cornerEarlier" in el.dataset) {
      const [moved] = d.corners.splice(d.current, 1);
      d.current--;
      d.corners.splice(d.current, 0, moved!);
      render(row());
    } else if ("pickCorner" in el.dataset) view.pick?.();
    else if ("buildCancel" in el.dataset) {
      draft = null;
      view.close();
    } else if ("buildCreate" in el.dataset && built) {
      const { solids } = built;
      const name = FORMS[d.form][2];
      draft = null;
      // 足した立体の計算が欄を描き直すので、先に閉じる。
      open = false;
      view.create(solids.map((s) => ({ ...s, name })));
    }
  });

  return {
    overlay,
    show(next: boolean) {
      const opened = next && !open;
      open = next;
      render(opened ? '[data-k="build-form"]' : "");
    },
    refresh,
    /** 模型で選んだ所 (ステージの座標) を、編集中の角の位置にする。 */
    pickCorner(at: THREE.Vector3) {
      const m = draft?.corners[draft.current];
      if (!m) return;
      m.way = "place";
      m.base = "";
      m.place = at.toArray().map((n) => String(Number(n.toFixed(4))));
      render("[data-pick-corner]");
    },
    dispose: clear,
  };
}
