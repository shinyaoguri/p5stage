/** 基準点から測った距離を入れ、位置の候補を選ぶ欄。物を置く画面と採寸点の画面で使う。 */
import type { PointDef, Vec3 } from "../../lib/stages/model";
import {
  gap,
  LIMIT,
  locate,
  offsets,
  type Anchor,
  type Candidate,
  type Located,
} from "../../lib/stages/locate";

/** 入れたままの文字と、選んだ候補。欄を作り直しても失わない。 */
export interface Distances {
  by: Map<string, string>;
  level: string;
  chosen: Vec3 | null;
}
export const noDistances = (): Distances => ({
  by: new Map(),
  level: "",
  chosen: null,
});
export interface Solved {
  used: PointDef[];
  anchors: Anchor[];
  level?: number;
  error: string;
  located: Located | null;
  candidates: Candidate[];
  /** 選んだ候補。1 つに決まるときは、選ばなくても入る。 */
  chosen: Candidate | null;
}

export const MAX = 1000;
/** 数値欄の文字を読む。空欄は undefined、範囲の外と数でない物は null。 */
export function read(value: string, min: number) {
  if (!value.trim()) return undefined;
  const n = Number(value);
  return n >= min && n <= MAX ? n : null;
}
const distance = (value: string) => {
  const n = read(value, 0);
  return n === 0 ? null : n;
};

/** Element.append は Workers の型とぶつかる。 */
export function add(parent: Pick<Node, "appendChild">, ...children: Node[]) {
  for (const child of children) parent.appendChild(child);
}
export const metres = (n: number) => Math.abs(n).toFixed(3).replace(/0$/, "");
const mm = (n: number) => {
  const r = Math.round(n * 1000);
  return (r > 0 ? "+" : r < 0 ? "−" : "") + Math.abs(r) + " mm";
};
export const text = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  content: string,
  className = ""
) => {
  const el = document.createElement(tag);
  el.textContent = content;
  el.className = className;
  return el;
};
export const callout = (message: string, bad = false) =>
  text("p", message, "se-callout" + (bad ? " se-callout-bad" : ""));
export function field(
  label: string,
  value: string,
  data: Record<string, string>
) {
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
export function group(title: string, unit: string, ...rows: HTMLElement[]) {
  const el = text("div", "", "se-grp");
  const head = text("span", title);
  if (unit) add(head, text("small", unit));
  add(el, head, ...rows);
  return el;
}
const UNREADABLE = "?";
/** 読めない文字を入れた数値欄は value が空になるので、空欄と取り違えない文字にする。 */
export const typed = (input: HTMLInputElement) =>
  input.validity.badInput ? UNREADABLE : input.value;
/** 欄を作り直すと読めない文字は消えるので、見えている空欄にそろえる。 */
export const kept = (value: string) => (value === UNREADABLE ? "" : value);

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

/** 空欄の点は使わない。使えない値があれば、解かずに理由を返す。 */
export function solve(draft: Distances, points: PointDef[]): Solved {
  const used: PointDef[] = [];
  const anchors: Anchor[] = [];
  let error = "";
  for (const point of points) {
    const n = distance(draft.by.get(point.code) ?? "");
    if (n === null)
      error = `距離は 0 より大きく ${MAX} m までで入れてください（3,000 mm は 3）。`;
    if (!n) continue;
    used.push(point);
    anchors.push({ pos: point.pos, distance: n });
  }
  const level = read(draft.level, -MAX) ?? undefined;
  if (read(draft.level, -MAX) === null)
    error = `高さは −${MAX}〜${MAX} m で入れてください。`;
  const located = error || !anchors.length ? null : locate(anchors, level);
  const candidates = located?.ok ? located.candidates : [];
  // 入力が変わって候補が消えたら、前に選んだ位置は使わない。
  const { chosen: before } = draft;
  const same = candidates.find((c) => before && gap(c.pos, before) < 0.001);
  // 床より下は普通の会場では選ばないので、上が1つならそれを選んでおく。
  const above = candidates.filter((c) => c.pos[1] > -LIMIT);
  const only =
    candidates.length === 1
      ? candidates[0]
      : above.length === 1
        ? above[0]
        : undefined;
  const chosen = same ?? only ?? null;
  draft.chosen = chosen?.pos ?? null;
  return { used, anchors, level, error, located, candidates, chosen };
}

const missText = (misses: number[], used: PointDef[]) =>
  "採寸とのずれ " +
  misses.map((m, i) => `${used[i]!.code} ${mm(m)}`).join("、");

function candidateLines(solved: Solved, radio: string) {
  const { candidates, chosen, used, anchors, level } = solved;
  const spare = anchors.length - (level === undefined ? 3 : 2);
  const list = document.createElement("fieldset");
  list.className = "se-candidates";
  add(list, text("legend", "位置の候補"));
  candidates.forEach((c, i) => {
    const row = text("label", "");
    const input = document.createElement("input");
    input.type = "radio";
    input.name = radio;
    input.value = String(i);
    input.checked = c === chosen;
    add(
      row,
      input,
      text("b", `候補${i + 1}`),
      text("span", describe(c.pos, used[0]!, used[1]!))
    );
    add(list, row);
  });
  const lines: HTMLElement[] = [list];
  if (candidates.length > 1)
    lines.push(
      callout(
        "当てはまる位置が2つあります。模型の候補1と候補2を見比べて、実物の側を選んでください。測った点の線や面から外れた点を足すと、1つに決まります。"
      )
    );
  const c = chosen ?? candidates[0]!;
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
      callout(
        "位置の誤差が大きくなります。別の方向に離れた点を足すか、距離を測り直してください。"
      )
    );
  return lines;
}

/** 解いた結果か、何を足せば決まるかを言う。 */
function linesOf(solved: Solved, radio: string, count: number) {
  const { error, located, anchors, level, used } = solved;
  if (error) return [callout(error, true)];
  if (!located)
    return [
      text(
        "p",
        "測った点だけ入れ、ほかは空欄にします。高さがわかれば2点、わからなければ3点から測ってください。",
        "se-muted"
      ),
    ];
  if (located.ok) return candidateLines(solved, radio);
  if (located.reason === "few")
    return [
      callout(
        `位置を決めるには、あと${located.need}点から測ってください。` +
          (level === undefined ? "床からの高さを入れると1点減らせます。" : "") +
          (count < anchors.length + located.need
            ? "基準点は「追加」から増やせます。"
            : "")
      ),
    ];
  if (located.reason === "line")
    return [
      callout(
        level === undefined
          ? "測った点が一直線に並んでいるので、位置が決まりません。線から離れた点を足すか、床からの高さを入れてください。"
          : "測った点が真上から見て重なっているので、位置が決まりません。水平に離れた点を足してください。"
      ),
    ];
  return [
    callout(
      "この距離がそろう位置がありません。距離・基準点の位置・床からの高さを確かめて、測り直してください。",
      true
    ),
    text("p", missText(located.misses, used), "se-muted"),
  ];
}

/** radio は候補を選ぶボタンの組の名前。同じ画面に 2 つ並べても混ざらないようにする。 */
export function distanceForm(
  draft: Distances,
  points: () => PointDef[],
  radio: string
) {
  const list = points();
  for (const [code, value] of draft.by) draft.by.set(code, kept(value));
  draft.level = kept(draft.level);
  const fields = [
    group(
      "基準点からの直線距離",
      "m",
      ...list.map((p) =>
        field(`${p.code} ${p.name}`, draft.by.get(p.code) ?? "", {
          k: "distance",
          anchor: p.code,
        })
      )
    ),
    group(
      "床からの高さ",
      "m",
      field("わかるときだけ", draft.level, { k: "level" })
    ),
  ];
  const inputs = fields.flatMap((el) => [
    ...el.querySelectorAll<HTMLInputElement>("input"),
  ]);
  const result = text("div", "", "se-measured");
  result.setAttribute("aria-live", "polite");
  let solved: Solved | null = null;
  return {
    fields,
    result,
    /** 欄の値を覚える。この欄の入力でなければ何もしない。 */
    input(el: HTMLInputElement) {
      if (el.type === "radio" && result.contains(el))
        draft.chosen = solved!.candidates[Number(el.value)]!.pos;
      else if (el.dataset.anchor) draft.by.set(el.dataset.anchor, typed(el));
      else if (el.dataset.k === "level") draft.level = typed(el);
    },
    render() {
      for (const el of inputs) {
        const { anchor } = el.dataset;
        const n = anchor
          ? distance(draft.by.get(anchor) ?? "")
          : read(draft.level, -MAX);
        el.setAttribute("aria-invalid", String(n === null));
      }
      solved = solve(draft, points());
      const held = document.activeElement;
      const focused =
        held instanceof HTMLInputElement && result.contains(held)
          ? held.value
          : null;
      result.replaceChildren(...linesOf(solved, radio, list.length));
      // 候補を描き直しても、キーで続けて選べるようにする。
      if (focused !== null)
        result.querySelector<HTMLElement>(`input[value="${focused}"]`)?.focus();
      return solved;
    },
  };
}
