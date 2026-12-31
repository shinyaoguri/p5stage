/** ステージの模型から、出力の絵の計算に使う三角形と投影面を作る (ADR 1393)。 */
import { Euler, MathUtils, Triangle, Vector3 } from "three";
import {
  outputsOf,
  projectorCode,
  single,
  type SolidDef,
  type StageScene,
} from "../../lib/stages/model";
import {
  opticsOf,
  type Venue,
  type VenueOutput,
  type VenueSurface,
} from "../../lib/stages/venue-view";
import { groupFaces, readModel, type Surface } from "./mesh";
import { wallsOf } from "./projected-walls";
import { polygons, triangles } from "./shapes";

/** 面の向きと、表から見た右と下。立体の座標で決めるので、置き方を変えても面と一緒に動く。 */
function axesOf(vertices: Vector3[]) {
  const normal = new Vector3();
  const one = new Vector3();
  for (let i = 0; i < vertices.length; i += 3) {
    const t = new Triangle(vertices[i], vertices[i + 1], vertices[i + 2]);
    normal.addScaledVector(t.getNormal(one), t.getArea());
  }
  normal.normalize();
  const right = new Vector3(0, 1, 0).cross(normal);
  // 真上か真下を向いた面では、立体の右を使う。
  if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
  right.normalize();
  return { right, down: right.clone().cross(normal).normalize() };
}

/** 面を収める長方形。中央・右・下は、どれも立体の座標。 */
export function frameOf(vertices: Vector3[]) {
  const { right, down } = axesOf(vertices);
  const span = (axis: Vector3) => {
    const at = vertices.map((p) => p.dot(axis));
    // 引数の数に上限があるので、広げて渡さない。
    return [
      at.reduce((a, b) => Math.min(a, b)),
      at.reduce((a, b) => Math.max(a, b)),
    ] as const;
  };
  const [left, end] = span(right);
  const [top, bottom] = span(down);
  const normal = down.clone().cross(right);
  const center = right
    .clone()
    .multiplyScalar((left + end) / 2)
    .addScaledVector(down, (top + bottom) / 2)
    .addScaledVector(normal, vertices[0]!.dot(normal));
  return { center, right, down, width: end - left, height: bottom - top };
}

export function buildVenue(
  scene: StageScene,
  models: ReadonlyMap<string, readonly Surface[]>
): Venue {
  const numbers: number[] = [];
  const parts: { start: number; count: number; oneSided: boolean }[] = [];
  const surfaces = new Map<string, VenueSurface>();

  function add(s: SolidDef, key: string, vertices: Vector3[]) {
    const code = s.code + key;
    const [x, y, z] = (s.rot ?? [0, 0, 0]).map(MathUtils.degToRad) as [
      number,
      number,
      number,
    ];
    const turn = new Euler(x, y, z, "YXZ");
    const { center, right, down, width, height } = frameOf(vertices);
    const offset = new Vector3(...s.pos);
    surfaces.set(code, {
      part: parts.length,
      solid: { code: s.code, name: s.name },
      key,
      center: center.applyEuler(turn).add(offset).toArray(),
      right: right.applyEuler(turn).toArray(),
      down: down.applyEuler(turn).toArray(),
      width,
      height,
    });
    parts.push({
      start: numbers.length / 3,
      count: vertices.length,
      oneSided: s.kind === "glb",
    });
    for (const p of vertices) {
      const at = p.clone().applyEuler(turn).add(offset);
      numbers.push(at.x, at.y, at.z);
    }
  }

  const walls = wallsOf(scene.solids);
  for (const solid of scene.solids) {
    const s = walls.get(solid.code) ?? solid;
    // まとめた面は、1 度だけ足す。
    if (s.code !== solid.code) continue;
    const model = s.hash && models.get(s.hash);
    if (model)
      groupFaces([...model], s.groups).forEach(({ points }, i) =>
        add(
          s,
          String(i + 1),
          points.map((p) => p.clone().multiplyScalar(s.params.scale ?? 1))
        )
      );
    else if (!s.hash)
      for (const [key, points] of polygons(s))
        add(s, single(s.kind) ? "" : key, triangles(points));
  }
  return {
    mesh: { points: new Float32Array(numbers), parts },
    surfaces,
    outputs: outputsOf(scene).map(({ code }): VenueOutput => {
      const lamp = scene.projectors.find(
        (p, i) => projectorCode(p, i) === code
      );
      if (lamp) return { kind: "projector", optics: opticsOf(lamp) };
      const wall = walls.get(code);
      if (!wall) return { kind: "display", surface: code };
      const s = scene.solids.find((solid) => solid.code === code)!;
      const { w: width, h: height } = s.params as { w: number; h: number };
      const lit = {
        ...surfaces.get(wall.code)!,
        center: s.pos,
        width,
        height,
      };
      return { kind: "flat", surface: wall.code, lit };
    }),
  };
}

/** GLB を読んでから作る。`read` は、模型の本体を返すか投げる。 */
export async function loadVenue(
  scene: StageScene,
  read: (hash: string) => Promise<Uint8Array<ArrayBuffer>>
): Promise<Venue> {
  const hashes = new Set(scene.solids.flatMap((s) => s.hash ?? []));
  const models = await Promise.all(
    [...hashes].map(
      async (hash) => [hash, (await readModel(await read(hash))).faces] as const
    )
  );
  return buildVenue(scene, new Map(models));
}
