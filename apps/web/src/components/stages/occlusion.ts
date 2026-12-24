import {
  Box3,
  DoubleSide,
  FrontSide,
  Ray,
  Vector3,
  type Material,
  type Mesh,
} from "three";
import type { SolidKind } from "../../lib/stages/model";

/**
 * 光を遮るときに数える面の向き (#1201)。面の割合・3D の影・光の線・出力プレビューは、
 * どれも材質の `shadowSide` に入れたこの値を見る。
 *
 * 壁・板・部屋の面と、面がすべて外を向く組み込みの立体は、裏からの光も遮る。GLB は裏返った面が
 * 表の面を覆っていることがあり、両面で数えると模型の全体が自分の影に入るので、表だけで数える。
 */
export const shadowSide = (kind: SolidKind) =>
  kind === "glb" ? FrontSide : DoubleSide;

type Triangle = { points: [Vector3, Vector3, Vector3]; cull: boolean };
type Node = { box: Box3 } & (
  { triangles: Triangle[] } | { left: Node; right: Node }
);

// 面の標本ごとに模型の全三角形を調べると GLB の細かさの二乗で重くなる。
// 長い軸の中央で分け、光線が通る箱の中だけ調べる。
function tree(triangles: Triangle[]): Node {
  const box = new Box3();
  for (const { points } of triangles)
    for (const v of points) box.expandByPoint(v);
  if (triangles.length <= 12) return { box, triangles };
  const { x, y, z } = box.getSize(new Vector3());
  const axis = x > y && x > z ? "x" : y > z ? "y" : "z";
  const center = ({ points: [a, b, c] }: Triangle) =>
    a[axis] + b[axis] + c[axis];
  triangles.sort((a, b) => center(a) - center(b));
  const mid = triangles.length >> 1;
  return {
    box,
    left: tree(triangles.slice(0, mid)),
    right: tree(triangles.slice(mid)),
  };
}

export function blockers(meshes: Mesh[]) {
  const triangles: Triangle[] = [];
  for (const mesh of meshes) {
    const cull = (mesh.material as Material).shadowSide !== DoubleSide;
    const pos = mesh.geometry.getAttribute("position");
    const index = mesh.geometry.index;
    const point = (i: number) =>
      new Vector3()
        .fromBufferAttribute(pos, index?.getX(i) ?? i)
        .applyMatrix4(mesh.matrixWorld);
    for (let i = 0; i < (index?.count ?? pos.count); i += 3)
      triangles.push({
        points: [point(i), point(i + 1), point(i + 2)],
        cull,
      });
  }
  const root = tree(triangles);
  const ray = new Ray(),
    hit = new Vector3();
  function intersects(node: Node, limit: number): boolean {
    if (!ray.intersectsBox(node.box)) return false;
    if ("left" in node)
      return intersects(node.left, limit) || intersects(node.right, limit);
    for (const { points: t, cull } of node.triangles) {
      if (
        ray.intersectTriangle(t[0], t[1], t[2], cull, hit) &&
        hit.distanceToSquared(ray.origin) < limit
      )
        return true;
    }
    return false;
  }
  return (from: Vector3, to: Vector3) => {
    ray.origin.copy(from);
    ray.direction.subVectors(to, from);
    const limit = ray.direction.length() - 0.0001;
    ray.direction.normalize();
    return limit > 0 && intersects(root, limit * limit);
  };
}
