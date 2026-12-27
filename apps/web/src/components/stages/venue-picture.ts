/** 並べたディスプレイの、少し斜めから見た略図 (#1449)。 */
import { project, type Optics } from "../../lib/stages/calibrate";
import {
  placesOf,
  solidsOf,
  stacked,
  type Panel,
} from "../../lib/stages/display-row";
import type { Vec3 } from "../../lib/stages/model";
import { opticsOf } from "../../lib/stages/venue-view";

const cm = (metres: number) => `${Math.round(metres * 1000) / 10} cm`;
const PERSON = 1.7;

export function venuePicture(
  panels: readonly Panel[],
  selected: number,
  view: { width: number; height: number },
  person: string
): string {
  const solids = solidsOf(panels);
  const shift = solids[0]!.pos[0];
  const spots = placesOf(panels).map(({ x, y }) => ({ x: x + shift, y }));
  const boxes = panels.map((p, i) => ({
    left: spots[i]!.x - p.width / 2,
    right: spots[i]!.x + p.width / 2,
    bottom: spots[i]!.y,
    top: spots[i]!.y + p.height,
  }));
  const edge = (pick: "left" | "right" | "top", most: typeof Math.max) =>
    most(...boxes.map((b) => b[pick]));
  // 大きさの見当がつくよう、左に人を立てる。
  const stand = edge("left", Math.min) - 0.7;
  const low: Vec3 = [stand - 0.4, 0, 0];
  const high: Vec3 = [
    edge("right", Math.max) + 0.3,
    Math.max(PERSON, edge("top", Math.max)) + 0.1,
    0,
  ];
  const target: Vec3 = [(low[0] + high[0]) / 2, high[1] / 2 - 0.1, 0];
  // 図の縦横のどちらでも、全体が収まるまで下がる。
  const far =
    1.35 * Math.max(high[0] - low[0], (high[1] * view.width) / view.height);
  const camera: Optics = opticsOf({
    pos: [target[0] - far * 0.28, target[1] + far * 0.2, far * 1.1],
    target,
    throwRatio: 1.15,
    mount: "",
    ...view,
  });
  const at = (x: number, y: number, z = 0) =>
    project(camera, [x, y, z])?.map((n) => Math.round(n * 10) / 10);
  const line = (a: Vec3, b: Vec3, name: string) => {
    const [from, to] = [at(...a), at(...b)];
    return from && to
      ? `<line class="${name}" x1="${from[0]}" y1="${from[1]}" x2="${to[0]}" y2="${to[1]}"/>`
      : "";
  };
  const text = (p: number[] | undefined, words: string, name = "", dy = 0) =>
    p
      ? `<text class="${name}" x="${p[0]}" y="${p[1]! + dy}">${words}</text>`
      : "";

  const [west, east] = [Math.floor(low[0]) - 1, Math.ceil(high[0]) + 1];
  const deep = 2;
  let floor = "";
  for (let x = west; x <= east; x++)
    floor += line([x, 0, -1], [x, 0, deep], "floor");
  for (let z = -1; z <= deep; z++)
    floor += line([west, 0, z], [east, 0, z], "floor");

  const head = at(stand, PERSON - 0.12)!;
  const neck = at(stand, PERSON - 0.24)!;
  const figure =
    `<circle class="person" cx="${head[0]}" cy="${head[1]}" r="${(neck[1]! - head[1]!).toFixed(1)}"/>` +
    [
      [0, PERSON - 0.24, 0, 0.8],
      [-0.25, 1.05, 0, 1.36],
      [0.25, 1.05, 0, 1.36],
      [-0.16, 0, 0, 0.8],
      [0.16, 0, 0, 0.8],
    ]
      .map(([a, b, c, d]) =>
        line([stand + a!, b!, 0], [stand + c!, d!, 0], "person")
      )
      .join("") +
    text(at(stand, 0), person, "quiet", 20);

  const shapes = boxes
    .map((b, i) => {
      const points = [
        at(b.left, b.top),
        at(b.right, b.top),
        at(b.right, b.bottom),
        at(b.left, b.bottom),
      ].join(" ");
      const middle = at(spots[i]!.x, (b.top + b.bottom) / 2);
      const wide = at(b.right, b.top)![0]! - at(b.left, b.top)![0]!;
      const size = Math.max(12, Math.min(48, wide / 4));
      return (
        `<polygon class="shape" data-pick="${i}"${i === selected ? " data-on" : ""} points="${points}"/>` +
        (middle
          ? `<text class="number" style="font-size:${size.toFixed(0)}px" x="${middle[0]}" y="${middle[1]! + size / 3}">${i + 1}</text>`
          : "")
      );
    })
    .join("");

  // 寸法は、選んだ 1 台の分だけを出す。
  const me = panels[selected]!;
  const b = boxes[selected]!;
  const x = spots[selected]!.x;
  let sizes = text(at(x, b.top), cm(me.width), "", -8);
  if (b.bottom > 0 && !(selected && me.side === "above"))
    sizes +=
      line([x, 0, 0], [x, b.bottom, 0], "size") +
      text(at(x, b.bottom / 2), cm(b.bottom), "", 4);
  const near = boxes[me.to];
  if (selected && near) {
    const y = Math.max(b.bottom, near.bottom) + 0.03;
    const [from, to]: [Vec3, Vec3] = stacked(me)
      ? [
          [x, me.side === "above" ? near.top : b.top, 0],
          [x, me.side === "above" ? b.bottom : near.bottom, 0],
        ]
      : [
          [me.side === "right" ? near.right : b.right, y, 0],
          [me.side === "right" ? b.left : near.left, y, 0],
        ];
    sizes +=
      line(from, to, "size") +
      (stacked(me)
        ? text(at(b.right + 0.2, (from[1] + to[1]) / 2), cm(me.gap), "", 4)
        : text(at((from[0] + to[0]) / 2, y - 0.03), cm(me.gap), "", 18));
  }
  return `<svg viewBox="0 0 ${view.width} ${view.height}" aria-hidden="true">${floor}${figure}${shapes}${sizes}</svg>`;
}
