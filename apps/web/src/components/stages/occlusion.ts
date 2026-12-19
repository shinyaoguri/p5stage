import { Box3, Ray, Vector3, type Mesh } from "three";

type Node = { box: Box3 } & (
  { triangles: Vector3[][] } | { left: Node; right: Node }
);

// 面の標本ごとに模型の全三角形を調べると GLB の細かさの二乗で重くなる。
// 長い軸の中央で分け、光線が通る箱の中だけ調べる。
function tree(triangles: Vector3[][]): Node {
  const box = new Box3();
  for (const triangle of triangles)
    for (const v of triangle) box.expandByPoint(v);
  if (triangles.length <= 12) return { box, triangles };
  const { x, y, z } = box.getSize(new Vector3());
  const axis = x > y && x > z ? "x" : y > z ? "y" : "z";
  const center = (t: Vector3[]) => t[0]![axis] + t[1]![axis] + t[2]![axis];
  triangles.sort((a, b) => center(a) - center(b));
  const mid = triangles.length >> 1;
  return {
    box,
    left: tree(triangles.slice(0, mid)),
    right: tree(triangles.slice(mid)),
  };
}

export function blockers(meshes: Mesh[]) {
  const triangles: Vector3[][] = [];
  for (const mesh of meshes) {
    const pos = mesh.geometry.getAttribute("position");
    const index = mesh.geometry.index;
    const point = (i: number) =>
      new Vector3()
        .fromBufferAttribute(pos, index?.getX(i) ?? i)
        .applyMatrix4(mesh.matrixWorld);
    for (let i = 0; i < (index?.count ?? pos.count); i += 3)
      triangles.push([point(i), point(i + 1), point(i + 2)]);
  }
  const root = tree(triangles);
  const ray = new Ray(),
    hit = new Vector3();
  function intersects(node: Node, limit: number): boolean {
    if (!ray.intersectsBox(node.box)) return false;
    if ("left" in node)
      return intersects(node.left, limit) || intersects(node.right, limit);
    for (const t of node.triangles) {
      if (
        ray.intersectTriangle(t[0]!, t[1]!, t[2]!, true, hit) &&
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
