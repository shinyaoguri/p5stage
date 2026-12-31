/** 面ごとに、どの出力がどこに映るか (#1629)。番号を置く所と大きさを決める。 */
import * as THREE from "three";
import type { Vec3 } from "../../lib/stages/model";
import type { Venue, VenueSurface } from "../../lib/stages/venue-view";
import { LIGHT_NEAR, lensCamera } from "./light-map";
import { blockers } from "./occlusion";

export interface LitSpot {
  surface: string;
  /** 出力の並びの番号。 */
  output: number;
  at: Vec3;
  /** 番号を収める四角の 1 辺 (m)。 */
  size: number;
}
interface Lit extends LitSpot {
  /** 面のうち、映っている割合。 */
  share: number;
}

/** 面の長い辺を割る数。面と台が多いときは粗くして、エディタで物を動かすたびの置き直しを待たせない。 */
const DIVISIONS = [8, 24] as const;
const SAMPLES = 20_000;
/** 映るのがこれより狭い出力の番号は、ほかの出力が受け持つ面には出さない。 */
const SLIGHT = 0.12;

const vec = (v: Vec3) => new THREE.Vector3(...v);

/** 模型の全部の点を収める遠さ。 */
export function reachOf({ mesh, outputs }: Venue): number {
  const box = new THREE.Box3().setFromArray([...mesh.points]);
  for (const o of outputs)
    if (o.kind === "projector") box.expandByPoint(vec(o.optics.pos));
  return Math.max(1, box.getSize(new THREE.Vector3()).length() * 1.1);
}

export function lensCameras(
  venue: Venue
): Map<number, THREE.PerspectiveCamera> {
  const far = reachOf(venue);
  return new Map(
    venue.outputs.flatMap((o, i) =>
      o.kind === "projector" ? [[i, lensCamera(o.optics, far)] as const] : []
    )
  );
}

/** 面の上に等間隔に打つ点。輪郭の外は null。左上から、行ごとに並べる。 */
interface Grid {
  at: (THREE.Vector3 | null)[];
  across: number;
  tall: number;
  step: number;
}
function gridOn(
  { points }: Venue["mesh"],
  { start, count }: { start: number; count: number },
  face: VenueSurface,
  divisions: number
): Grid {
  const [center, right, down] = [
    vec(face.center),
    vec(face.right),
    vec(face.down),
  ];
  const corners = Array.from({ length: count }, (_, i) => {
    const d = new THREE.Vector3()
      .fromArray(points, (start + i) * 3)
      .sub(center);
    return new THREE.Vector2(d.dot(right), d.dot(down));
  });
  const inside = (x: number, y: number) => {
    const side = (a: THREE.Vector2, b: THREE.Vector2) =>
      (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
    for (let i = 0; i < count; i += 3) {
      const [a, b, c] = [corners[i]!, corners[i + 1]!, corners[i + 2]!];
      const turns = [side(a, b), side(b, c), side(c, a)];
      if (turns.every((n) => n >= 0) || turns.every((n) => n <= 0)) return true;
    }
    return false;
  };
  const pitch = Math.max(face.width, face.height) / divisions;
  const across = Math.max(1, Math.round(face.width / pitch));
  const tall = Math.max(1, Math.round(face.height / pitch));
  const at = Array.from({ length: across * tall }, (_, i) => {
    const x = (((i % across) + 0.5) / across - 0.5) * face.width;
    const y = ((Math.floor(i / across) + 0.5) / tall - 0.5) * face.height;
    return inside(x, y)
      ? center.clone().addScaledVector(right, x).addScaledVector(down, y)
      : null;
  });
  const step = Math.min(face.width / across, face.height / tall);
  return { at, across, tall, step };
}

/** 点を中心に、映る所だけで取れる正方形の大きさ。1 辺は `2n - 1` 点ぶん。 */
function roomAround({ across, tall }: Grid, lit: boolean[]): number[] {
  const room = lit.map((on) => (on ? Infinity : 0));
  const get = (x: number, y: number) =>
    x < 0 || y < 0 || x >= across || y >= tall ? 0 : room[y * across + x]!;
  const pass = (x: number, y: number, by: 1 | -1) => {
    const i = y * across + x;
    if (room[i] === 0) return;
    room[i] =
      1 +
      Math.min(
        room[i]! - 1,
        get(x - by, y),
        get(x - 1, y - by),
        get(x, y - by),
        get(x + 1, y - by)
      );
  };
  for (let y = 0; y < tall; y += 1)
    for (let x = 0; x < across; x += 1) pass(x, y, 1);
  for (let y = tall - 1; y >= 0; y -= 1)
    for (let x = across - 1; x >= 0; x -= 1) pass(x, y, -1);
  return room;
}

/** 番号を置く所。映る所の真ん中に近く、影や手前の物に掛からない点を選ぶ。 */
function spotOn(
  grid: Grid,
  lit: boolean[],
  face: VenueSurface
): Pick<LitSpot, "at" | "size"> {
  const { step } = grid;
  const room = roomAround(grid, lit);
  const places = grid.at.flatMap((at, i) =>
    at && lit[i] ? [{ at, fits: (2 * room[i]! - 1) * step }] : []
  );
  const area = places.length * step * step;
  const most = Math.max(...places.map(({ fits }) => fits));
  const size = Math.min(
    most,
    Math.min(face.width, face.height, Math.sqrt(area)) / 2
  );
  const middle = places
    .reduce((sum, { at }) => sum.add(at), new THREE.Vector3())
    .divideScalar(places.length);
  const [first, ...rest] = places.filter(({ fits }) => fits >= size);
  const { at } = rest.reduce(
    (a, b) =>
      b.at.distanceTo(middle) < a.at.distanceTo(middle) - step / 100 ? b : a,
    first!
  );
  // 点の間隔より細かくは探していないので、真ん中がすぐ隣なら、そこに置く。
  const near = at.distanceTo(middle) < step;
  return { at: (near ? middle : at).toArray(), size };
}

/** 近すぎて重なる番号を、大きさをそろえて右へ並べる。 */
function spread(found: Lit[], face: VenueSurface): void {
  const right = vec(face.right);
  const groups: Lit[][] = [];
  for (const one of found) {
    const near = groups.find((group) =>
      group.some(
        (o) => vec(o.at).distanceTo(vec(one.at)) < (o.size + one.size) / 2
      )
    );
    if (near) near.push(one);
    else groups.push([one]);
  }
  for (const group of groups) {
    if (group.length < 2) continue;
    const size = Math.min(
      ...group.map((one) => one.size),
      (face.width / group.length) * 0.9
    );
    const middle = group
      .reduce((sum, { at }) => sum.add(vec(at)), new THREE.Vector3())
      .divideScalar(group.length);
    group.forEach((one, i) => {
      one.size = size;
      one.at = middle
        .clone()
        .addScaledVector(right, (i - (group.length - 1) / 2) * size * 1.05)
        .toArray();
    });
  }
}

/** 面の表 `front` にある点 `p` に、レンズ `camera` の光が届くかを調べる計算を作る。 */
export function lightTest({ mesh }: Venue) {
  const blocked = blockers(
    mesh.parts.map(({ start, count, oneSided }) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        "position",
        new THREE.BufferAttribute(
          mesh.points.slice(start * 3, (start + count) * 3),
          3
        )
      );
      return new THREE.Mesh(
        geometry,
        new THREE.MeshBasicMaterial({
          shadowSide: oneSided ? THREE.FrontSide : THREE.DoubleSide,
        })
      );
    })
  );
  return (
    camera: THREE.PerspectiveCamera,
    p: THREE.Vector3,
    front: THREE.Vector3
  ): boolean => {
    const to = camera.position.clone().sub(p);
    if (front.dot(to) <= 0.02 * to.length()) return false;
    const seen = p.clone().applyMatrix4(camera.matrixWorldInverse);
    if (seen.z >= -LIGHT_NEAR) return false;
    const start = camera.position.clone().lerp(p, LIGHT_NEAR / -seen.z);
    seen.applyMatrix4(camera.projectionMatrix);
    return Math.abs(seen.x) <= 1 && Math.abs(seen.y) <= 1 && !blocked(start, p);
  };
}

/** `least` より小さくなる番号は出さない (m)。 */
export function litSpots(
  venue: Venue,
  cameras: ReadonlyMap<number, THREE.PerspectiveCamera>,
  least: number
): LitSpot[] {
  const { mesh, surfaces, outputs } = venue;
  const reaches = lightTest(venue);
  // ディスプレイの画面と、平らな面のプロジェクタが映す面には、ほかの機器からは映さない。
  const screens = new Set(
    outputs.flatMap((o) => (o.kind === "projector" ? [] : [o.surface]))
  );
  const shown = [...surfaces].filter(
    ([, { width, height }]) => Math.min(width, height) / 2 >= least
  );
  const divisions = Math.min(
    DIVISIONS[1],
    Math.max(
      DIVISIONS[0],
      Math.sqrt(SAMPLES / Math.max(1, shown.length * cameras.size))
    )
  );

  return shown.flatMap(([surface, face]) => {
    const found: Lit[] = [];
    if (screens.has(surface))
      outputs.forEach((o, output) => {
        if (o.kind === "projector" || o.surface !== surface) return;
        const { center, width, height } = o.kind === "flat" ? o.lit : face;
        const size = Math.min(width, height) / 2;
        found.push({ surface, output, at: center, size, share: 1 });
      });
    else if (cameras.size > 0) {
      const part = mesh.parts[face.part]!;
      const grid = gridOn(mesh, part, face, divisions);
      const inside = grid.at.filter((p) => p !== null).length;
      const front = vec(face.down).cross(vec(face.right));
      for (const [output, camera] of cameras) {
        const lit = grid.at.map((p) => p !== null && reaches(camera, p, front));
        const count = lit.filter(Boolean).length;
        if (count === 0) continue;
        found.push({
          surface,
          output,
          ...spotOn(grid, lit, face),
          share: count / inside,
        });
      }
    }
    const most = Math.max(...found.map(({ share }) => share));
    const kept = found.filter(({ share }) => share >= SLIGHT || share === most);
    spread(kept, face);
    return kept
      .filter(({ size }) => size >= least)
      .map(({ surface, output, at, size }) => ({ surface, output, at, size }));
  });
}
