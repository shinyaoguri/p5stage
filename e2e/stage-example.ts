import type {
  SolidDef,
  SolidKind,
  Vec3,
  StageScene,
} from "../apps/web/src/lib/stages/model";
export const exhibition: StageScene = {
  seat: [0.3, 0, 2.2],
  solids: [
    room("奥", "奥の壁", { w: 8, h: 3 }, [0, 1.5, -3]),
    room("左", "左の壁", { w: 6, h: 3 }, [-4, 1.5, 0], [0, 90, 0]),
    room("床", "床", { w: 8, h: 6 }, [0, 0, 0], [-90, 0, 0], true),
    solid(
      "A",
      "大きい箱",
      "box",
      { w: 1.2, h: 1.2, d: 1.2 },
      [-0.75, 0.6, -1.75]
    ),
    solid(
      "B",
      "上の箱",
      "box",
      { w: 0.7, h: 0.7, d: 0.7 },
      [-0.6, 1.55, -1.85],
      [0, 24, 0]
    ),
    solid(
      "C",
      "小さい箱",
      "box",
      { w: 0.8, h: 0.8, d: 0.8 },
      [0.75, 0.4, -1.3],
      [0, -28, 0]
    ),
    solid("D", "柱", "box", { w: 0.4, h: 2.2, d: 0.4 }, [1.8, 1.1, -2.35]),
    solid(
      "E",
      "斜面",
      "prism",
      { w: 1.4, h: 0.8, d: 1.1 },
      [-2.35, 0.4, -2.0],
      [0, 18, 0]
    ),
    solid(
      "F",
      "多面体",
      "ico",
      { r: 0.42 },
      [0.75, 0.8 + 0.42 * 0.851, -1.3],
      [0, 12, 0]
    ),
  ],
  projectors: [
    {
      pos: [-2.3, 2.85, 2.3],
      target: [-0.45, 0.95, -1.9],
      width: 1920,
      height: 1080,
      throwRatio: 1.15,
      mount: "天井・左前",
    },
    {
      pos: [2.5, 2.85, 2.1],
      target: [0.35, 0.95, -1.9],
      width: 1920,
      height: 1080,
      throwRatio: 1.15,
      mount: "天井・右前",
    },
    {
      pos: [-0.2, 2.95, 0.5],
      target: [-0.2, 0, -0.45],
      width: 1280,
      height: 800,
      throwRatio: 0.75,
      mount: "天井・真上 (床用)",
    },
  ],
};
function room(
  code: string,
  name: string,
  params: Record<string, number>,
  pos: Vec3,
  rot?: Vec3,
  floorTone = false
): SolidDef {
  return { code, name, kind: "plane", params, pos, rot, room: true, floorTone };
}

function solid(
  code: string,
  name: string,
  kind: SolidKind,
  params: Record<string, number>,
  pos: Vec3,
  rot?: Vec3
): SolidDef {
  return { code, name, kind, params, pos, rot };
}
