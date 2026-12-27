/** ステージの模型から、出力の絵の計算に使う三角形と投影面を作る (ADR 1393)。 */
import { Euler, MathUtils, Quaternion, Triangle, Vector3 } from "three";
import {
  single,
  type SolidDef,
  type StageScene,
  type Vec3,
} from "../../lib/stages/model";
import {
  opticsOf,
  type Venue,
  type VenueOutput,
  type VenueSurface,
} from "../../lib/stages/venue-view";
import { projected } from "../../lib/stages/display-row";
import { groupFaces, readModel, type Surface } from "./mesh";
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

/** 立体の向き。 */
const turnOf = ({ rot = [0, 0, 0] }: SolidDef) =>
  new Euler(...(rot.map(MathUtils.degToRad) as Vec3), "YXZ");
/**
 * 平らな面に重ねて並べたプロジェクタの絵を、つながったものごとに 1 枚の面にまとめる (#1493)。
 * 重ならないものは、1 台ずつの面のままにする。
 */
function wallsOf(solids: readonly SolidDef[]) {
  const walls = new Map<string, SolidDef>();
  const groups: SolidDef[][] = [];
  const pictures = solids.filter((s) => s.kind === "display" && projected(s));
  /** `a` の向きで見た `b` の範囲。同じ平面に無ければ null。 */
  const boxOn = (a: SolidDef, b: SolidDef) => {
    const back = new Quaternion().setFromEuler(turnOf(a)).invert();
    const { x, y, z } = new Vector3(...b.pos)
      .sub(new Vector3(...a.pos))
      .applyQuaternion(back);
    const turned = back.angleTo(
      new Quaternion().setFromEuler(turnOf(b)).invert()
    );
    const [w, h] = [b.params.w! / 2, b.params.h! / 2];
    return Math.abs(z) < 1e-6 && turned < 1e-6
      ? { left: x - w, right: x + w, low: y - h, high: y + h }
      : null;
  };
  const lapped = (a: SolidDef, b: SolidDef) => {
    const [me, it] = [boxOn(a, a), boxOn(a, b)];
    return (
      !!me &&
      !!it &&
      Math.min(me.right, it.right) - Math.max(me.left, it.left) > 1e-6 &&
      Math.min(me.high, it.high) - Math.max(me.low, it.low) > 1e-6
    );
  };
  for (const s of pictures) {
    const near = groups.filter((group) => group.some((o) => lapped(o, s)));
    for (const group of near) groups.splice(groups.indexOf(group), 1);
    groups.push([...near.flat(), s]);
  }
  for (const group of groups) {
    if (group.length < 2) continue;
    // 面の識別子は、先に置いた台のもの。1 台だけで置いた作品が、重ねた後も残る。
    const first = pictures.find((s) => group.includes(s))!;
    const boxes = group.map((s) => boxOn(first, s)!);
    const [left, right, low, high] = [
      Math.min(...boxes.map((b) => b.left)),
      Math.max(...boxes.map((b) => b.right)),
      Math.min(...boxes.map((b) => b.low)),
      Math.max(...boxes.map((b) => b.high)),
    ];
    const wall: SolidDef = {
      ...first,
      params: { w: right - left, h: high - low },
      pos: new Vector3((left + right) / 2, (low + high) / 2, 0)
        .applyEuler(turnOf(first))
        .add(new Vector3(...first.pos))
        .toArray(),
    };
    for (const s of group) walls.set(s.code, wall);
  }
  return walls;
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
    const offset = new Vector3(...s.pos);
    surfaces.set(code, {
      part: parts.length,
      solid: { code: s.code, name: s.name },
      key,
      center: center.applyEuler(turn).add(offset).toArray(),
      right: right.applyEuler(turn).toArray(),
      down: down.applyEuler(turn).toArray(),
      width: end - left,
      height: bottom - top,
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
    outputs: [
      ...scene.projectors.map((p) => ({
        kind: "projector" as const,
        optics: opticsOf(p),
      })),
      ...scene.solids
        .filter((s) => s.pixels)
        .map((s): VenueOutput => {
          const wall = walls.get(s.code);
          if (!wall) return { kind: "display", surface: s.code };
          const { w: width, h: height } = s.params as { w: number; h: number };
          const lit = {
            ...surfaces.get(wall.code)!,
            center: s.pos,
            width,
            height,
          };
          return { kind: "flat", surface: wall.code, lit };
        }),
    ],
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
