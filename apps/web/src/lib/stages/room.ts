// 部屋は、左奥の床の隅と寸法から求めた長方形の面を束ねたもの (ADR 1124)。
// 面そのものは scene.solids に置き、光の計算・略図・版の判定はほかの立体と同じに扱う。
import type { RoomDef, SolidDef, StageScene, Vec3 } from "./model";

export type RoomSide =
  "back" | "left" | "floor" | "front" | "right" | "ceiling";
export type RoomSize = "w" | "d" | "h";
export const ROOM_SIDES: Record<RoomSide, { code: string; name: string }> = {
  back: { code: "奥", name: "奥の壁" },
  left: { code: "左", name: "左の壁" },
  floor: { code: "床", name: "床" },
  front: { code: "手前", name: "手前の壁" },
  right: { code: "右", name: "右の壁" },
  ceiling: { code: "天井", name: "天井" },
};
export const roomSides = Object.keys(ROOM_SIDES) as RoomSide[];
export const ROOM_MIN = 0.05;
export const ROOM_MAX = 1000;
export const validSize = (n: number) => n >= ROOM_MIN && n <= ROOM_MAX;

type Space = Pick<RoomDef, "pos" | "w" | "d" | "h">;
type Plane = Pick<SolidDef, "params" | "pos"> & { rot: Vec3 };

/** 面の大きさと置き方。どの面も部屋の内側を向く。 */
export function planeOf({ pos, w, d, h }: Space, side: RoomSide): Plane {
  const [x, y, z] = pos;
  const mid: Vec3 = [x + w / 2, y + h / 2, z + d / 2];
  switch (side) {
    case "back":
      return { params: { w, h }, pos: [mid[0], mid[1], z], rot: [0, 0, 0] };
    case "front":
      return {
        params: { w, h },
        pos: [mid[0], mid[1], z + d],
        rot: [0, 180, 0],
      };
    case "left":
      return { params: { w: d, h }, pos: [x, mid[1], mid[2]], rot: [0, 90, 0] };
    case "right":
      return {
        params: { w: d, h },
        pos: [x + w, mid[1], mid[2]],
        rot: [0, -90, 0],
      };
    case "floor":
      return {
        params: { w, h: d },
        pos: [mid[0], y, mid[2]],
        rot: [-90, 0, 0],
      };
    case "ceiling":
      return {
        params: { w, h: d },
        pos: [mid[0], y + h, mid[2]],
        rot: [90, 0, 0],
      };
  }
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
/** 保存した面が、部屋の寸法から求めた面と同じか。 */
export function fits(room: Space, side: RoomSide, s: SolidDef) {
  const want = planeOf(room, side);
  const rot = s.rot ?? [0, 0, 0];
  return (
    s.kind === "plane" &&
    s.room === true &&
    near(s.params.w ?? 0, want.params.w!) &&
    near(s.params.h ?? 0, want.params.h!) &&
    want.pos.every((n, i) => near(n, s.pos[i]!)) &&
    want.rot.every((n, i) => near(n, rot[i]!))
  );
}

/** 「部屋2」の「2」。面の識別子にも付け、別の部屋の面と取り違えないようにする。 */
const suffix = (room: string) => room.replace(/^部屋/, "");
export const faceCode = (room: string, side: RoomSide) =>
  ROOM_SIDES[side].code + suffix(room);

export function roomFace(
  room: Space & { code: string },
  side: RoomSide
): SolidDef {
  return {
    code: faceCode(room.code, side),
    name: ROOM_SIDES[side].name,
    kind: "plane",
    ...planeOf(room, side),
    room: true,
    floorTone: side === "floor",
  };
}

/** used は立体と部屋の識別子。6 面のどれも、後から付けたときに重ならない番号を選ぶ。 */
export function nextRoomCode(used: ReadonlySet<string>) {
  for (let i = 1; ; i++) {
    const code = "部屋" + (i === 1 ? "" : i);
    if (
      !used.has(code) &&
      roomSides.every((side) => !used.has(faceCode(code, side)))
    )
      return code;
  }
}

/** 奥・左・床の 3 面の部屋。隅を省くと、床の中央がステージの原点になる。 */
export function newRoom(code: string, pos: Vec3 = [-4, 0, -3]) {
  const room: RoomDef = { code, w: 8, d: 6, h: 3, pos, faces: {} };
  const solids = (["back", "left", "floor"] as const).map((side) => {
    const face = roomFace(room, side);
    room.faces[side] = face.code;
    return face;
  });
  return { room, solids };
}

/**
 * 部屋の寸法を持たない前の形を読む。最初から置いていた奥・左・床が 1 つの直方体になるときだけ
 * 部屋とみなし、合わない面は立体のまま残す。面には触らないので、版は進まない。
 */
export function withRooms(
  scene: StageScene
): StageScene & { rooms: RoomDef[] } {
  if (scene.rooms) return { ...scene, rooms: scene.rooms };
  const code = "部屋";
  const find = (side: RoomSide) =>
    scene.solids.find((s) => s.code === faceCode(code, side));
  const back = find("back"),
    left = find("left"),
    floor = find("floor");
  if (!back || !left || !floor) return { ...scene, rooms: [] };
  const room: RoomDef = {
    code,
    w: back.params.w ?? 0,
    d: left.params.w ?? 0,
    h: back.params.h ?? 0,
    pos: [left.pos[0], floor.pos[1], back.pos[2]],
    faces: {},
  };
  for (const side of roomSides) {
    const s = find(side);
    if (s && fits(room, side, s)) room.faces[side] = s.code;
  }
  const { faces } = room;
  const whole =
    faces.back &&
    faces.left &&
    faces.floor &&
    [room.w, room.d, room.h].every(validSize);
  return { ...scene, rooms: whole ? [room] : [] };
}

/** 点がすべて部屋の中か (壁に接する物は中とみなす)。 */
export function contains({ pos, w, d, h }: Space, points: Iterable<Vec3>) {
  const size = [w, h, d];
  for (const p of points)
    for (let i = 0; i < 3; i++) {
      const n = p[i]! - pos[i]!;
      if (n < -0.001 || n > size[i]! + 0.001) return false;
    }
  return true;
}
