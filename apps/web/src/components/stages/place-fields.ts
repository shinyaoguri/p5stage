/** 実物の点の位置を、座標・基準点からの距離・基準点そのもので入れる欄。採寸点と、採寸から作る画面で使う。 */
import type { PointDef, Vec3 } from "../../lib/stages/model";
import {
  add,
  distanceForm,
  field,
  group,
  kept,
  MAX,
  noDistances,
  read,
  solve,
  text,
  typed,
  type Distances,
} from "./distances";
import { stageNames } from "../../lib/i18n/stage-names";
import { stageSurveyMessages } from "../../lib/i18n/stage-survey";
import { pageLocale } from "../../scripts/ui/page-locale";

const t = stageSurveyMessages(pageLocale());
const names = stageNames(pageLocale());

/** 入れたままの文字。 */
export interface Place {
  way: "point" | "place" | "distance";
  /** way が point なら使う基準点。place なら座標を測った基準点で、空はステージの原点。 */
  base: string;
  place: string[];
  distances: Distances;
}
export const noPlace = (): Place => ({
  way: "place",
  base: "",
  place: ["", "", ""],
  distances: noDistances(),
});
export interface Where {
  at: Vec3 | null;
  spread?: number;
  /** at が無い理由。 */
  note: string;
  bad: boolean;
}

export function readPlace(m: Place, points: PointDef[]): Where {
  const none = (note: string, bad = false): Where => ({ at: null, note, bad });
  const base = points.find((p) => p.code === m.base)?.pos;
  if (m.way === "point")
    return base ? { at: base, note: "", bad: false } : none(t.pointNeeded);
  if (m.way === "distance") {
    const { error, candidates, chosen, anchors } = solve(m.distances, points);
    if (chosen)
      return { at: chosen.pos, spread: chosen.spread, note: "", bad: false };
    if (error) return none(t.checkDistance, true);
    return none(
      candidates.length
        ? t.chooseCandidate
        : anchors.length
          ? t.undecided
          : t.notMeasured
    );
  }
  const place = m.place.map((value) => read(value, -MAX));
  if (place.includes(null)) return none(t.checkPlace, true);
  if (place.includes(undefined))
    return none(
      place.every((n) => n === undefined) ? t.notMeasured : t.partial
    );
  const at = place.map((n, i) => n! + (base?.[i] ?? 0)) as Vec3;
  return { at, note: "", bad: false };
}

export const button = (label: string, key: string) => {
  const el = text("button", label, "button button-dense");
  el.type = "button";
  el.dataset[key] = "";
  return el;
};
export function choices(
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
export function triple(key: string, labels: string[], values: string[]) {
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
export function markInvalid(host: HTMLElement, key: string, values: string[]) {
  for (const input of host.querySelectorAll<HTMLInputElement>(
    `[data-k="${key}"]`
  ))
    input.setAttribute(
      "aria-invalid",
      String(read(values[Number(input.dataset.axis)]!, -MAX) === null)
    );
}

/** usePoint を渡すと、基準点をそのまま角にする選択も出す。 */
export function placeFields(
  m: Place,
  points: () => PointDef[],
  title: string,
  radio: string,
  usePoint = false
) {
  const list = points();
  // 測った基準を消したら、別の所からの値として読まない。
  if (m.base && !list.some((p) => p.code === m.base)) {
    m.base = "";
    m.place = ["", "", ""];
  }
  const options = list.map((p): [string, string] => [
    p.code,
    `${names.code(p.code)} ${names.name(p.name)}`,
  ]);
  const at = group(
    title,
    m.way === "place" ? "m" : "",
    choices(
      t.realPoint,
      "mark-way",
      [
        ...(usePoint ? [["point", t.usePoint] as [string, string]] : []),
        ["place", t.enterPlace],
        ["distance", t.enterDistance],
      ],
      m.way
    )
  );
  const fields: HTMLElement[] = [at];
  let form: ReturnType<typeof distanceForm> | null = null;
  if (m.way === "place") {
    if (options.length)
      add(
        at,
        choices(
          t.measuredFrom,
          "mark-base",
          [["", t.origin], ...options],
          m.base,
          t.from
        )
      );
    add(at, triple("mark-place", ["X", "Y", "Z"], m.place));
  } else if (!options.length) add(at, text("p", t.needPoints, "se-muted"));
  else if (m.way === "point")
    add(
      at,
      choices(
        t.usePoint,
        "mark-base",
        m.base ? options : [["", t.choose], ...options],
        m.base
      )
    );
  else {
    form = distanceForm(m.distances, points, radio);
    form.result.dataset.part = "mark-result";
    fields.push(...form.fields, form.result);
  }
  return { fields, form };
}

/** 位置の欄の入力を覚える。ほかの欄なら false。 */
export function changePlace(
  m: Place,
  el: HTMLInputElement | HTMLSelectElement
) {
  const { k, axis } = el.dataset;
  if (k === "mark-place" && el instanceof HTMLInputElement)
    m.place[Number(axis)] = typed(el);
  else if (k === "mark-way") {
    // 角にしていた基準点を、座標を測った基準として引き継がない。
    if (m.way === "point") m.base = "";
    m.way = el.value as Place["way"];
  } else if (k === "mark-base") m.base = el.value;
  else return false;
  return true;
}
