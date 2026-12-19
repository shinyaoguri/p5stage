import {
  BoxGeometry,
  Mesh,
  MeshBasicMaterial,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
} from "three";
import { expect, it } from "vitest";
import { extractSurfaces, groupFaces } from "../src/components/stages/mesh";
it("箱の接する三角形を6面にし、手でまとめても元の面に戻せる", () => {
  const root = new Group();
  const cube = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  root.add(cube);
  const faces = extractSurfaces(root);
  expect(faces).toHaveLength(6);
  expect(faces.every((f) => f.points.length === 6)).toBe(true);
  expect(groupFaces(faces, [[0, 2, 4]])).toHaveLength(4);
  expect(groupFaces(faces, [])).toHaveLength(6);
  expect(() => groupFaces(faces, [[0, 99]])).toThrow();
});
it("離れた三角形と裏向きは同じ平面でもまとめない", () => {
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    "position",
    new Float32BufferAttribute(
      [
        0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0,
        2, 1, 0,
      ],
      3
    )
  );
  const root = new Group();
  root.add(new Mesh(geometry, new MeshBasicMaterial()));
  expect(extractSurfaces(root)).toHaveLength(3);
});

it("光線が面に届く前の遮蔽物だけを検出する", async () => {
  const { Vector3, PlaneGeometry } = await import("three");
  const { blockers } = await import("../src/components/stages/occlusion");
  const objects = Array.from({ length: 24 }, (_, i) => {
    const m = new Mesh(new PlaneGeometry(1, 1));
    m.position.set(i, 0, -1);
    m.updateMatrixWorld();
    return m;
  });
  const blocked = blockers(objects);
  const origin = new Vector3(3, 0, 0);
  expect(blocked(origin, new Vector3(3, 0, -1))).toBe(false);
  expect(blocked(origin, new Vector3(3, 0, -2))).toBe(true);
  expect(blocked(origin, new Vector3(3, 4, -2))).toBe(false);
});
