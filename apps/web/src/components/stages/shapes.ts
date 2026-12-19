import * as THREE from "three";
import type { SolidDef } from "../../lib/stages/model";

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

export function polygons(
  s: Pick<SolidDef, "kind" | "params">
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
  const hw = P("w") / 2,
    hh = P("h") / 2;
  return [["", [v(-hw, -hh, 0), v(hw, -hh, 0), v(hw, hh, 0), v(-hw, hh, 0)]]];
}
