import * as THREE from "three";
import { validateGlb } from "../../lib/stages/glb";
import { StageError } from "../../lib/stages/model";

export interface Surface {
  points: THREE.Vector3[];
  uv: number[];
  color: THREE.Color;
  texture: THREE.Texture | null;
  indices: number[];
}
export interface ModelMesh {
  bytes: Uint8Array<ArrayBuffer>;
  faces: Surface[];
}

export async function readModel(
  bytes: Uint8Array<ArrayBuffer>
): Promise<ModelMesh> {
  validateGlb(bytes);
  const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    if (!url.startsWith("blob:"))
      throw new StageError({
        ja: "外部ファイルは読み込めません",
        en: "The model can't use external files",
      });
    return url;
  });
  const gltf = await new GLTFLoader(manager).parseAsync(bytes.buffer, "");
  return { bytes, faces: extractSurfaces(gltf.scene) };
}

// 辺を共有し、向きがそろう三角形を連結成分に分ける。UV の継ぎ目でも座標で照合する。
export function extractSurfaces(root: THREE.Group) {
  root.updateMatrixWorld(true);
  const result: Surface[] = [];
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geo: THREE.BufferGeometry = obj.geometry;
    const material: THREE.MeshStandardMaterial = obj.material;
    const pos = geo.getAttribute("position");
    const uv = geo.getAttribute("uv");
    const ids = new Map<string, number>();
    const edges = new Map<string, number>();
    const normals: THREE.Vector3[] = [];
    const parents: number[] = [];
    function find(i: number) {
      while (parents[i] !== i) {
        parents[i] = parents[parents[i]!]!;
        i = parents[i]!;
      }
      return i;
    }
    const at = (i: number) => geo.index?.getX(i) ?? i;
    const point = (i: number) =>
      new THREE.Vector3()
        .fromBufferAttribute(pos, at(i))
        .applyMatrix4(obj.matrixWorld);
    const count = geo.index?.count ?? pos.count;
    const reverse = obj.matrixWorld.determinant() < 0;
    for (let i = 0; i < count; i += 3) {
      const a = point(i),
        b = point(i + 1),
        c = point(i + 2);
      const n = THREE.Triangle.getNormal(a, b, c, new THREE.Vector3());
      normals.push(n);
      parents.push(i / 3);
      if (!n.lengthSq()) continue;
      const vs = [a, b, c].map((v) => {
        if (
          !v.toArray().every((x) => Number.isFinite(x) && Math.abs(x) <= 10000)
        )
          throw new StageError({
            ja: "模型の座標を確認してください",
            en: "Check the model's coordinates",
          });
        const key = v
          .toArray()
          .map((x) => Math.round(x * 1e6))
          .join(",");
        if (!ids.has(key)) ids.set(key, ids.size);
        return ids.get(key)!;
      });
      vs.forEach((a, k) => {
        const b = vs[(k + 1) % 3]!;
        const key = a < b ? a + ":" + b : b + ":" + a;
        const other = edges.get(key);
        if (other !== undefined && n.dot(normals[other]!) > 0.999999)
          parents[find(i / 3)] = find(other);
        edges.set(key, i / 3);
      });
    }
    const groups = new Map<number, Surface>();
    for (let i = 0; i < count; i += 3) {
      if (!normals[i / 3]!.lengthSq()) continue;
      const key = find(i / 3);
      let face = groups.get(key);
      if (!face) {
        face = {
          points: [],
          uv: [],
          indices: [result.length],
          color: material.color.clone(),
          texture: material.map,
        };
        groups.set(key, face);
        result.push(face);
      }
      for (const j of reverse ? [i, i + 2, i + 1] : [i, i + 1, i + 2]) {
        face.points.push(point(j));
        if (uv) face.uv.push(uv.getX(at(j)), uv.getY(at(j)));
      }
    }
  });
  if (!result.length)
    throw new StageError({
      ja: "投影できる面がありません",
      en: "The model has no surface to project on",
    });
  return result;
}
export function groupFaces(faces: Surface[], groups: number[][] = []) {
  const joined = new Map<number, Surface>();
  const hidden = new Set<number>();
  for (const indices of groups) {
    const parts = indices.map((i) => {
      const f = faces[i];
      if (!f)
        throw new StageError({
          ja: "模型にない面が指定されました",
          en: "The surface isn't in the model",
        });
      hidden.add(i);
      return f;
    });
    const first = parts[0]!;
    joined.set(indices[0]!, {
      ...first,
      indices,
      points: parts.flatMap((f) => f.points),
      uv: parts.flatMap((f) => f.uv),
      texture: parts.every((f) => f.texture === first.texture)
        ? first.texture
        : null,
    });
  }
  return faces.flatMap((f, i) => joined.get(i) ?? (hidden.has(i) ? [] : [f]));
}
