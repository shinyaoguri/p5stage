import {
  BufferGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  Triangle,
  Vector3,
} from "three";
import { describe, expect, it } from "vitest";
import { blockers, shadowSide } from "../src/components/stages/occlusion";
import { polygons } from "../src/components/stages/shapes";
import type { SolidDef, SolidKind } from "../src/lib/stages/model";
import { newRoom, roomFace } from "../src/lib/stages/room";

type Shape = Pick<SolidDef, "kind" | "params"> &
  Partial<Pick<SolidDef, "pos" | "rot">>;

/** エディタと同じく、面ごとに 1 つの Mesh にする。reversed は面の向きを裏返す。 */
function meshes(
  { kind, params, pos = [0, 0, 0], rot = [0, 0, 0] }: Shape,
  castAs: SolidKind = kind,
  reversed = false
) {
  const group = new Group();
  group.position.set(...pos);
  const [x, y, z] = rot.map((v) => (v * Math.PI) / 180);
  group.rotation.set(x!, y!, z!, "YXZ");
  const faces = polygons({ kind, params }).map(([, pts]) => {
    const tris = pts
      .slice(1, -1)
      .flatMap((p, i) =>
        reversed ? [pts[0]!, pts[i + 2]!, p] : [pts[0]!, p, pts[i + 2]!]
      );
    const mesh = new Mesh(
      new BufferGeometry().setFromPoints(tris),
      new MeshBasicMaterial({ shadowSide: shadowSide(castAs) })
    );
    group.add(mesh);
    return mesh;
  });
  group.updateMatrixWorld(true);
  return faces;
}

/** 光を向いている面の点。プロジェクタの割合と同じ向きの条件で選ぶ。 */
function litPoints(faces: Mesh[], light: Vector3) {
  return faces.flatMap((mesh) => {
    const pos = mesh.geometry.getAttribute("position");
    const points: Vector3[] = [];
    for (let i = 0; i < pos.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) =>
        new Vector3()
          .fromBufferAttribute(pos, i + k)
          .applyMatrix4(mesh.matrixWorld)
      ) as [Vector3, Vector3, Vector3];
      const normal = Triangle.getNormal(a, b, c, new Vector3());
      // 辺のすぐ内側と重心。隣の面と取り違えやすいのは辺の近く。
      for (const [s, t] of [
        [1 / 3, 1 / 3],
        [0.01, 0.01],
        [0.98, 0.01],
        [0.01, 0.98],
      ] as const) {
        const p = a
          .clone()
          .addScaledVector(b.clone().sub(a), s)
          .addScaledVector(c.clone().sub(a), t);
        if (light.clone().sub(p).normalize().dot(normal) > 0.02) points.push(p);
      }
    }
    return points;
  });
}

const directions = Array.from({ length: 200 }, (_, i) => {
  // 球面に均等に散らす (フィボナッチ格子)
  const y = 1 - (2 * i + 1) / 200;
  const r = Math.sqrt(1 - y * y);
  const a = i * 2.399963;
  return new Vector3(Math.cos(a) * r, y, Math.sin(a) * r).multiplyScalar(4);
});

const SHAPES: Shape[] = [
  { kind: "box", params: { w: 1.2, h: 0.7, d: 0.4 }, rot: [0, 24, 0] },
  { kind: "prism", params: { w: 1.4, h: 0.8, d: 1.1 }, rot: [10, 18, 0] },
  { kind: "ico", params: { r: 0.42 } },
  { kind: "plane", params: { w: 2, h: 1 }, rot: [-30, 40, 0] },
];

describe("裏から当たる光を遮る (#1201)", () => {
  it("板は表からも裏からも、その先へ光を通さない", () => {
    const blocked = blockers(
      meshes({ kind: "plane", params: { w: 2, h: 2 }, pos: [0, 0, 0] })
    );
    const [front, behind] = [new Vector3(0, 0, 2), new Vector3(0, 0, -2)];
    expect(blocked(front, behind)).toBe(true);
    expect(blocked(behind, front)).toBe(true);
    // 板を外れる光と、板の手前までの光は遮らない。
    expect(blocked(new Vector3(3, 0, -2), new Vector3(3, 0, 2))).toBe(false);
    expect(blocked(behind, new Vector3(0, 0, -1))).toBe(false);
  });

  it("部屋の外にあるプロジェクタの光は、どの面の裏でも止まる", () => {
    const { room, solids } = newRoom("部屋");
    const all = [
      ...solids,
      ...(["front", "right", "ceiling"] as const).map((side) =>
        roomFace(room, side)
      ),
    ].flatMap((s) => meshes(s));
    const blocked = blockers(all);
    const center = new Vector3(0, 1.5, 0);
    for (const d of directions) {
      const outside = center.clone().addScaledVector(d, 5);
      expect(blocked(outside, center)).toBe(true);
      // 中からの光が面に届くことは変わらない。
      for (const p of litPoints(all, center))
        expect(blocked(center, p)).toBe(false);
    }
  });

  it("底の無い箱も、下からの光を上へ通さない", () => {
    const blocked = blockers(
      meshes({ kind: "box", params: { w: 1, h: 1, d: 1 } })
    );
    expect(blocked(new Vector3(0, -3, 0), new Vector3(0, 3, 0))).toBe(true);
  });

  it.each(SHAPES)("$kind の光を向いた面に、自分の影が出ない", (shape) => {
    const faces = meshes(shape);
    const blocked = blockers(faces);
    let counted = 0;
    for (const light of directions)
      for (const p of litPoints(faces, light)) {
        counted++;
        expect(blocked(light, p)).toBe(false);
      }
    expect(counted).toBeGreaterThan(200);
  });

  it("GLB は、裏返った面が表の面を覆っていても、覆われた面に影を落とさない", () => {
    // 輪郭線のために裏返して一回り大きくした殻は、GLB でよく使われる。
    const inner: Shape = { kind: "ico", params: { r: 0.4 } };
    const shell: Shape = { kind: "ico", params: { r: 0.44 } };
    const shadowed = (castAs: SolidKind) => {
      const body = meshes(inner, castAs);
      const blocked = blockers([...body, ...meshes(shell, castAs, true)]);
      return directions.flatMap((light) =>
        litPoints(body, light).filter((p) => blocked(light, p))
      ).length;
    };
    expect(shadowed("glb")).toBe(0);
    // 両面で数えると全体が影になる。GLB だけ表で数える理由。
    expect(shadowed("ico")).toBeGreaterThan(0);
    expect(shadowSide("ico")).toBe(DoubleSide);
  });
});
