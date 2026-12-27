/**
 * マッピングの編集画面の見本 (`cast-mapping.astro`) の絵。会場と作品と割り当てを 1 つずつ決め、
 * 作品・面・全体の 3 つの絵を同じ値から作る。色は見本の側が付ける。
 */
import { quadHomography, type Point } from "@p5stage/shared";

import { project, type Optics } from "../../lib/stages/calibrate";
import type { Vec3 } from "../../lib/stages/model";

/** 投影面。中央の位置と、右・下の向き (長さ 1)、大きさ (m)。 */
interface Surface {
  center: Vec3;
  right: Vec3;
  down: Vec3;
  size: readonly [number, number];
}
/** 割り当て。`source` は作品の画素、`area` は面の中央から数えた m。 */
export interface Assignment {
  id: string;
  name: string;
  /** 色だけに頼らずに見分ける、線の種類。 */
  line: string;
  source: readonly [x: number, y: number, width: number, height: number];
  area: readonly [Point, Point, Point, Point];
}

const ART = { width: 1920, height: 1080 };

const turn = Math.PI / 7;
const [boxRight, boxFront]: [Vec3, Vec3] = [
  [Math.cos(turn), 0, Math.sin(turn)],
  [-Math.sin(turn), 0, Math.cos(turn)],
];
const BOX: Vec3 = [1.45, 0.6, 1.1];
const from = (at: Vec3, by: Vec3, far: number): Vec3 => [
  at[0] + by[0] * far,
  at[1] + by[1] * far,
  at[2] + by[2] * far,
];

/** 奥から描く順。割り当ての無い面は、形だけを描く。 */
const SURFACES: Readonly<Record<string, Surface>> = {
  floor: {
    center: [0, 0, 1.6],
    right: [1, 0, 0],
    down: [0, 0, 1],
    size: [5.6, 3.2],
  },
  wall: {
    center: [0, 1.35, 0],
    right: [1, 0, 0],
    down: [0, -1, 0],
    size: [5.6, 2.7],
  },
  side: {
    center: from(BOX, boxRight, -0.6),
    right: boxFront,
    down: [0, -1, 0],
    size: [1.2, 1.2],
  },
  top: {
    center: from(BOX, [0, 1, 0], 0.6),
    right: boxRight,
    down: boxFront,
    size: [1.2, 1.2],
  },
  box: {
    center: from(BOX, boxFront, 0.6),
    right: boxRight,
    down: [0, -1, 0],
    size: [1.2, 1.2],
  },
};

const rect = (
  x: number,
  y: number,
  width: number,
  height: number
): [Point, Point, Point, Point] => [
  { x, y },
  { x: x + width, y },
  { x: x + width, y: y + height },
  { x, y: y + height },
];

export const ASSIGNMENTS: readonly Assignment[] = [
  {
    id: "wall",
    name: "奥の壁",
    line: "none",
    source: [0, 0, 1440, 810],
    area: rect(-2.3, -1.05, 3.2, 1.8),
  },
  {
    id: "floor",
    name: "床",
    line: "10 5",
    source: [240, 700, 1080, 380],
    area: rect(-1.9, -0.9, 2.16, 0.76),
  },
  {
    id: "box",
    name: "箱の前",
    line: "3 4",
    source: [1240, 300, 560, 560],
    area: [
      { x: -0.5, y: -0.5 },
      { x: 0.5, y: -0.42 },
      { x: 0.5, y: 0.5 },
      { x: -0.5, y: 0.5 },
    ],
  },
];

const circle = (x: number, y: number, r: number): Point[] =>
  Array.from({ length: 48 }, (_, i) => ({
    x: x + r * Math.cos((i / 24) * Math.PI),
    y: y + r * Math.sin((i / 24) * Math.PI),
  }));

/** 作品の代わりの図形。面をまたぐ円と帯で、つながり方と歪みが分かるようにする。 */
const SHAPES: readonly (readonly [className: string, points: Point[]])[] = [
  ["cm-ground", rect(0, 0, ART.width, ART.height)],
  ...[0, 1, 2, 3, 4, 5].map(
    (i) =>
      ["cm-stripe", rect(i * 320 + 120, 0, 60, ART.height)] as [string, Point[]]
  ),
  ["cm-ring", circle(960, 560, 440)],
  ["cm-gap", circle(960, 560, 330)],
  ["cm-dot", circle(960, 560, 190)],
  ["cm-small", circle(1540, 580, 170)],
  ["cm-small", circle(330, 260, 130)],
];

type Place = (point: Point) => Point | null;

function polygon(
  points: readonly Point[],
  place: Place,
  attributes: string
): string {
  const placed = points.map(place);
  if (placed.includes(null)) return "";
  const list = placed.map((p) => `${p!.x.toFixed(1)},${p!.y.toFixed(1)}`);
  return `<polygon points="${list.join(" ")}" ${attributes}/>`;
}

const svg = (width: number, height: number, label: string, body: string) =>
  `<svg class="cm-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${label}">${body}</svg>`;

/** 四隅のつまみ。選んでいる割り当てのものだけを、見本の側が出す。 */
const handles = (points: readonly Point[], place: Place, size: number) =>
  points
    .map(place)
    .map((p) =>
      p
        ? `<rect class="cm-handle" x="${p.x - size / 2}" y="${p.y - size / 2}" width="${size}" height="${size}"/>`
        : ""
    )
    .join("");

const group = (id: string, body: string) =>
  `<g data-assign="${id}">${body}</g>`;

const mark = (line: string) => `class="cm-mark" stroke-dasharray="${line}"`;

/** 作品の絵を、割り当ての置き場所へ写す。`id` は 1 ページの中で重ならない名前。 */
function pasted(
  { source, area }: Assignment,
  place: Place,
  id: string
): string {
  const [x, y, width, height] = source;
  const [topLeft, topRight, bottomRight, bottomLeft] = area;
  const m = quadHomography({ topLeft, topRight, bottomRight, bottomLeft })!;
  const onSurface: Place = (p) => {
    const [u, v] = [(p.x - x) / width, (p.y - y) / height];
    const w = m[6] * u + m[7] * v + m[8];
    return place({
      x: (m[0] * u + m[1] * v + m[2]) / w,
      y: (m[3] * u + m[4] * v + m[5]) / w,
    });
  };
  // 円の端が遠くの点で裏返らないよう、範囲へ寄せてから写す。
  const near = (points: readonly Point[]) =>
    points.map((p) => ({
      x: Math.min(Math.max(p.x, x), x + width),
      y: Math.min(Math.max(p.y, y), y + height),
    }));
  return `<clipPath id="${id}">${polygon(area, place, "")}</clipPath><g clip-path="url(#${id})">${SHAPES.map(
    ([name, points]) => polygon(near(points), onSurface, `class="${name}"`)
  ).join("")}</g>`;
}

/** 作品の全体と、切り出している枠。 */
export function artView(): string {
  const same: Place = (p) => p;
  return svg(
    ART.width,
    ART.height,
    "作品と切り出しの枠",
    SHAPES.map(([name, points]) =>
      polygon(points, same, `class="${name}"`)
    ).join("") +
      ASSIGNMENTS.map(({ id, source, line }) => {
        const points = rect(...source);
        return group(
          id,
          polygon(points, same, mark(line)) + handles(points, same, 44)
        );
      }).join("")
  );
}

/** 面を正面から見た絵。 */
export function surfaceView(assignment: Assignment, key: string): string {
  const [width, height] = SURFACES[assignment.id]!.size;
  const scale = 1000 / width;
  const place: Place = ({ x, y }) => ({
    x: (x + width / 2) * scale,
    y: (y + height / 2) * scale,
  });
  return svg(
    1000,
    Math.round(height * scale),
    `${assignment.name}を正面から見た図`,
    polygon(
      rect(-width / 2, -height / 2, width, height),
      place,
      'class="cm-face"'
    ) +
      pasted(assignment, place, `${key}-front-${assignment.id}`) +
      group(
        assignment.id,
        polygon(assignment.area, place, mark(assignment.line)) +
          handles(assignment.area, place, 24)
      )
  );
}

/** 会場を見回す絵。`output` ならプロジェクタから見た、出力の絵。 */
export function stageView(key: string, output = false): string {
  const camera: Optics = output
    ? {
        pos: [-2.4, 2.6, 5],
        rot: [-0.27, -0.42, 0],
        width: 1600,
        height: 900,
        throwRatio: 1.05,
        shiftV: 0,
      }
    : {
        pos: [0.5, 2, 7.2],
        rot: [-0.12, 0.05, 0],
        width: 1600,
        height: 900,
        throwRatio: 1.1,
        shiftV: 0,
      };
  const body = Object.entries(SURFACES).map(([id, surface]) => {
    const { center, right, down, size } = surface;
    const place: Place = ({ x, y }) => {
      const at = project(camera, from(from(center, right, x), down, y));
      return at && { x: at[0], y: at[1] };
    };
    const [width, height] = size;
    const face = polygon(
      rect(-width / 2, -height / 2, width, height),
      place,
      `class="${output ? "cm-dark" : "cm-face"}"`
    );
    const assignment = ASSIGNMENTS.find((one) => one.id === id);
    if (!assignment) return face;
    return (
      face +
      pasted(assignment, place, `${key}-${output ? "output" : "stage"}-${id}`) +
      group(id, polygon(assignment.area, place, mark(assignment.line)))
    );
  });
  return svg(1600, 900, output ? "出力の絵" : "会場の全体", body.join(""));
}
