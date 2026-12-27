import * as THREE from "three";
import type { SolidDef } from "../../lib/stages/model";

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

export function polygons(
  s: Pick<SolidDef, "kind" | "params" | "outline">
): [string, THREE.Vector3[]][] {
  const p = s.params;
  const P = (k: string) => p[k] ?? 0;
  if (s.kind === "box" || s.kind === "prism") {
    const hx = P("w") / 2,
      hy = P("h") / 2,
      hz = P("d") / 2;
    const back: [string, THREE.Vector3[]] = [
      "後",
      [v(hx, -hy, -hz), v(-hx, -hy, -hz), v(-hx, hy, -hz), v(hx, hy, -hz)],
    ];
    if (s.kind === "box") {
      return [
        [
          "前",
          [v(-hx, -hy, hz), v(hx, -hy, hz), v(hx, hy, hz), v(-hx, hy, hz)],
        ],
        [
          "上",
          [v(-hx, hy, hz), v(hx, hy, hz), v(hx, hy, -hz), v(-hx, hy, -hz)],
        ],
        [
          "左",
          [v(-hx, -hy, -hz), v(-hx, -hy, hz), v(-hx, hy, hz), v(-hx, hy, -hz)],
        ],
        [
          "右",
          [v(hx, -hy, hz), v(hx, -hy, -hz), v(hx, hy, -hz), v(hx, hy, hz)],
        ],
        back,
      ];
    }
    return [
      [
        "斜",
        [v(-hx, -hy, hz), v(hx, -hy, hz), v(hx, hy, -hz), v(-hx, hy, -hz)],
      ],
      ["左", [v(-hx, -hy, -hz), v(-hx, -hy, hz), v(-hx, hy, -hz)]],
      ["右", [v(hx, -hy, hz), v(hx, -hy, -hz), v(hx, hy, -hz)]],
      back,
    ];
  }
  if (s.kind === "ico") {
    const g = new THREE.IcosahedronGeometry(P("r"), 0);
    const a = g.getAttribute("position");
    const out: [string, THREE.Vector3[]][] = [];
    for (let i = 0; i < a.count; i += 3) {
      out.push([
        String(i / 3 + 1),
        [0, 1, 2].map((k) => v(a.getX(i + k), a.getY(i + k), a.getZ(i + k))),
      ]);
    }
    g.dispose();
    return out;
  }
  if (s.kind === "outline")
    return [["", s.outline!.map(([x, y]) => v(x, y, 0))]];
  if (s.kind === "column") {
    const h = P("h") / 2;
    const ring = s.outline!;
    return [
      ["上", ring.map(([x, y]) => v(x, h, -y))],
      ...ring.map(([x, y], i): [string, THREE.Vector3[]] => {
        const [a, b] = ring[(i + 1) % ring.length]!;
        return [
          String(i + 1),
          [v(x, -h, -y), v(a, -h, -b), v(a, h, -b), v(x, h, -y)],
        ];
      }),
    ];
  }
  const hw = P("w") / 2,
    hh = P("h") / 2;
  return [["", [v(-hw, -hh, 0), v(hw, -hh, 0), v(hw, hh, 0), v(-hw, hh, 0)]]];
}

/** 面の向き。へこんだ角や、一直線に続く角から始まる輪郭でも決まる。 */
export function normalOf(points: THREE.Vector3[]) {
  const n = new THREE.Vector3();
  const [first] = points;
  points.forEach((p, i) => {
    const next = points[(i + 1) % points.length]!;
    n.add(p.clone().sub(first!).cross(next.clone().sub(first!)));
  });
  return n.normalize();
}
/** 面を三角形に分ける。へこんだ輪郭の外へは広げない。 */
export function triangles(points: THREE.Vector3[]) {
  const n = normalOf(points);
  const convex = points.every((p, i) => {
    const next = points[(i + 1) % points.length]!;
    const after = points[(i + 2) % points.length]!;
    return next.clone().sub(p).cross(after.clone().sub(next)).dot(n) > 0;
  });
  if (points.length <= 4 && convex)
    return points
      .slice(1, -1)
      .flatMap((p, i) => [points[0]!, p, points[i + 2]!]);
  const x = points[1]!.clone().sub(points[0]!).normalize();
  const y = n.clone().cross(x);
  const flat = points.map((p) => new THREE.Vector2(p.dot(x), p.dot(y)));
  return THREE.ShapeUtils.triangulateShape(flat, []).flatMap((tri) =>
    tri.map((i) => points[i]!)
  );
}
