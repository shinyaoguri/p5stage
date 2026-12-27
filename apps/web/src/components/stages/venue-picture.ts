/** 並べたディスプレイの、少し斜めから見た略図 (#1449)。 */
import { project, type Optics } from "../../lib/stages/calibrate";
import {
  placesOf,
  solidsOf,
  stacked,
  type Panel,
} from "../../lib/stages/display-row";
import { projected, type Vec3 } from "../../lib/stages/model";
import { cornersOf, standing } from "../../lib/stages/venue-fit";
import { facesIn, litOutline, type Thing } from "../../lib/stages/venue-things";
import { opticsOf } from "../../lib/stages/venue-view";

const cm = (metres: number) => `${Math.round(metres * 1000) / 10} cm`;
const PERSON = 1.7;

export function venuePicture(
  panels: readonly Panel[],
  selected: number,
  view: { width: number; height: number },
  person: string,
  numberOf: (code: string) => number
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
          ? `<text class="number" style="font-size:${size.toFixed(0)}px" x="${middle[0]}" y="${middle[1]! + size / 3}">${numberOf(panels[i]!.code)}</text>`
          : "")
      );
    })
    .join("");

  // 寸法は、選んだ 1 台の分だけを出す。
  const me = panels[selected]!;
  const b = boxes[selected]!;
  const x = spots[selected]!.x;
  // 平らな面に重ねた所は、光が 2 台から当たる。
  const laps = boxes.flatMap((a, i) =>
    boxes.slice(0, i).flatMap((o, k) => {
      const [left, right] = [
        Math.max(a.left, o.left),
        Math.min(a.right, o.right),
      ];
      const [low, high] = [
        Math.max(a.bottom, o.bottom),
        Math.min(a.top, o.top),
      ];
      return projected(panels[i]!) &&
        projected(panels[k]!) &&
        left < right &&
        low < high
        ? [
            `<polygon class="lap" points="${[at(left, high), at(right, high), at(right, low), at(left, low)].join(" ")}"/>`,
          ]
        : [];
    })
  );
  let sizes = laps.join("") + text(at(x, b.top), cm(me.width), "", -8);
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
        ? text(
            at(b.right + 0.2, (from[1] + to[1]) / 2),
            cm(Math.abs(me.gap)),
            "",
            4
          )
        : text(
            at((from[0] + to[0]) / 2, y - 0.03),
            cm(Math.abs(me.gap)),
            "",
            18
          ));
  }
  return `<svg viewBox="0 0 ${view.width} ${view.height}" aria-hidden="true">${floor}${figure}${shapes}${sizes}</svg>`;
}

/** 物とプロジェクタの略図を見る向き (ラジアン)。初めは、右の手前の上から。 */
export const FIRST_LOOK = { yaw: 0.46, pitch: 0.38 };
/** 物とプロジェクタの略図。 */
export function thingsPicture(
  things: readonly { name: string; thing: Thing; on: boolean }[],
  lamps: readonly { label: string; optics: Optics }[],
  view: { width: number; height: number },
  look: typeof FIRST_LOOK
): string {
  const all = things.map(({ thing }) => thing);
  const drawn = things.map((x) => ({ ...x, faces: facesIn(x.thing, all) }));
  const points = [
    ...drawn.flatMap(({ faces }) => faces.flat()),
    ...lamps.map(({ optics }) => optics.pos),
  ];
  const ends = ([0, 1, 2] as const).map((k) => {
    const list = points.map((p) => p[k]);
    return [Math.min(...list), Math.max(...list)] as const;
  });
  const target = ends.map(([a, b]) => (a + b) / 2) as Vec3;
  const size = Math.max(1, Math.hypot(...ends.map(([a, b]) => b - a)));
  const eye = (far: number): Optics =>
    opticsOf({
      pos: [
        target[0] + far * Math.sin(look.yaw) * Math.cos(look.pitch),
        target[1] + far * Math.sin(look.pitch),
        target[2] + far * Math.cos(look.yaw) * Math.cos(look.pitch),
      ],
      target,
      throwRatio: 1.4,
      mount: "",
      ...view,
    });
  const edge = 28;
  const fits = (camera: Optics) =>
    points.every((p) => {
      const px = project(camera, p);
      return (
        px &&
        px[0] > edge &&
        px[1] > edge &&
        px[0] < view.width - edge &&
        px[1] < view.height - edge
      );
    });
  // 全部が収まるまで、少しずつ下がる。
  let far = size * 0.35;
  while (!fits(eye(far)) && far < size * 20) far *= 1.08;
  const camera = eye(far);
  const at = (p: Vec3) =>
    project(camera, p)?.map((n) => Math.round(n * 10) / 10);
  const line = (a: Vec3, b: Vec3, name: string) => {
    const [from, to] = [at(a), at(b)];
    return from && to
      ? `<line class="${name}" x1="${from[0]}" y1="${from[1]}" x2="${to[0]}" y2="${to[1]}"/>`
      : "";
  };
  // 名前は、プロジェクタの印とほかの名前に重ならなくなるまで、物の上端から上へ逃がす。
  const taken = lamps.flatMap(({ optics }) => {
    const px = at(optics.pos);
    return px ? [{ x: px[0]!, y: px[1]!, w: 24, h: 24 }] : [];
  });
  const text = (corners: readonly Vec3[], words: string) => {
    const seen = corners.flatMap((p) => {
      const px = at(p);
      return px ? [px] : [];
    });
    if (!seen.length) return "";
    const [left, right] = [Math.min, Math.max].map((pick) =>
      pick(...seen.map((px) => px[0]!))
    );
    const top = Math.min(...seen.map((px) => px[1]!));
    const w = [...words].reduce(
      (sum, c) => sum + (c.charCodeAt(0) > 255 ? 12 : 7.5),
      4
    );
    const box = { x: (left! + right!) / 2, y: top - 12, w, h: 15 };
    const hit = () =>
      taken.some(
        (o) =>
          Math.abs(o.x - box.x) < (o.w + box.w) / 2 &&
          Math.abs(o.y - box.y) < (o.h + box.h) / 2
      );
    while (hit() && box.y > 8) box.y -= 4;
    taken.push(box);
    return `<text x="${box.x}" y="${box.y + 4}">${escaped(words)}</text>`;
  };
  const [west, east] = [
    Math.floor(ends[0]![0]) - 1,
    Math.ceil(ends[0]![1]) + 1,
  ];
  const [back, front] = [Math.floor(ends[2]![0]) - 1, Math.ceil(ends[2]![1])];
  let floor = "";
  // 遠い物があっても、線の数は増やしすぎない。
  const step = Math.max(1, Math.ceil(Math.max(east - west, front - back) / 24));
  for (let x = west; x <= east; x += step)
    floor += line([x, 0, back], [x, 0, front], "floor");
  for (let z = back; z <= front; z += step)
    floor += line([west, 0, z], [east, 0, z], "floor");
  const fills = drawn.flatMap(({ thing, faces }) =>
    faces.map((face, i) => {
      const px = face.map(at);
      if (px.some((p) => !p)) return "";
      // 机の面は、床までの脚を添えて高さを見せる。
      const desk = thing.piece.kind === "corner" && i === faces.length - 1;
      return (
        `<polygon class="${desk ? "face desk" : "face"}" points="${px.join(" ")}"/>` +
        (desk && thing.piece.base > 0.02
          ? face.map((p) => line(p, [p[0], 0, p[2]], "leg")).join("")
          : "")
      );
    })
  );
  const shapes =
    fills.join("") +
    drawn
      .map(({ thing, on }) =>
        litOutline(camera.pos, thing, all)
          .map(([a, b]) => line(a, b, on ? "edge on" : "edge"))
          .join("")
      )
      .join("") +
    drawn
      .map(({ thing, name }) =>
        text(
          cornersOf(thing.piece).map((c) => standing(thing.spot!, c)),
          name
        )
      )
      .join("");
  const lights = lamps
    .map(({ label, optics }) => {
      const px = at(optics.pos);
      if (!px) return "";
      const [pitch, yaw] = optics.rot;
      const way: Vec3 = [
        -Math.sin(yaw) * Math.cos(pitch),
        Math.sin(pitch),
        -Math.cos(yaw) * Math.cos(pitch),
      ];
      const ahead = optics.pos.map((n, i) => n + way[i]! * 0.8) as Vec3;
      const foot: Vec3 = [optics.pos[0], 0, optics.pos[2]];
      return (
        line(optics.pos, foot, "floor") +
        line(optics.pos, ahead, "size") +
        `<circle class="lamp" cx="${px[0]}" cy="${px[1]}" r="10"/>` +
        `<text class="number" x="${px[0]}" y="${px[1]! + 4.5}">${label}</text>`
      );
    })
    .join("");
  return `<svg viewBox="0 0 ${view.width} ${view.height}" aria-hidden="true">${floor}${shapes}${lights}</svg>`;
}
const escaped = (words: string) =>
  words.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
