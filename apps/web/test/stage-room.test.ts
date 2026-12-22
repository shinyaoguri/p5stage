import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Euler, MathUtils, Vector3 } from "three";
import { polygons } from "../src/components/stages/shapes";
import { newScene } from "../src/components/stages/stage-editor-scene";
import {
  changes,
  parseStage,
  type RoomDef,
  type SolidDef,
  type StageScene,
  type Vec3,
} from "../src/lib/stages/model";
import {
  contains,
  newRoom,
  nextRoomCode,
  roomFace,
  roomSides,
  withRooms,
  type RoomSide,
} from "../src/lib/stages/room";
import { createStage, getStage, updateStage } from "../src/lib/stages/store";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const corner: Vec3 = [-4, 0, -3];
const classroom = { w: 5.4, d: 4.2, h: 2.7 };
const wall: SolidDef = {
  code: "A",
  name: "板",
  kind: "plane",
  params: { w: 6, h: 3 },
  pos: [-4, 1.5, 0],
  rot: [0, 90, 0],
};

function build(size = classroom, sides: RoomSide[] = roomSides) {
  const room: RoomDef = { code: "部屋", ...size, pos: corner, faces: {} };
  const solids = sides.map((side) => {
    const face = roomFace(room, side);
    room.faces[side] = face.code;
    return face;
  });
  return { rooms: [room], solids };
}
const stage = (scene: Partial<StageScene>) => ({
  name: "教室",
  visibility: "unlisted",
  scene: { ...newScene(), ...scene },
});
const parse = (scene: Partial<StageScene>) => parseStage(stage(scene)).scene;

/** 面の四隅をステージの座標で返す。エディタと同じ形と回転の順を使う。 */
function corners(s: SolidDef) {
  const [x, y, z] = (s.rot ?? [0, 0, 0]).map((n) => MathUtils.degToRad(n));
  return polygons(s)[0]![1].map((p) =>
    p.applyEuler(new Euler(x, y, z, "YXZ")).add(new Vector3(...s.pos))
  );
}
// 丸めの誤差で -0 と 0 を分けない。
const key = (p: Vector3) =>
  p
    .toArray()
    .map((n) => (Math.round(n * 1e6) / 1e6 + 0).toFixed(6))
    .join();

describe("部屋の寸法と面 (#1124)", () => {
  it("幅5.4 m・奥行き4.2 m・高さ2.7 m の6面が辺を共有し、すべて内側を向く", () => {
    const { solids } = build();
    const middle = new Vector3(-4 + 2.7, 1.35, -3 + 2.1);
    const edges = new Map<string, number>();
    const points = new Set<string>();
    for (const s of solids) {
      const p = corners(s);
      const normal = p[1]!.clone().sub(p[0]!).cross(p[2]!.clone().sub(p[0]!));
      expect(normal.dot(middle.clone().sub(p[0]!)), s.code).toBeGreaterThan(0);
      p.forEach((a, i) => {
        points.add(key(a));
        const edge = [key(a), key(p[(i + 1) % 4]!)].sort().join(" ");
        edges.set(edge, (edges.get(edge) ?? 0) + 1);
      });
    }
    // 直方体の8つの角と12本の辺。どの辺も2つの面が共有する。
    expect(points.size).toBe(8);
    expect([...edges.values()]).toEqual(Array(12).fill(2));
    expect(points).toContain(key(new Vector3(-4, 0, -3)));
    expect(points).toContain(key(new Vector3(1.4, 2.7, 1.2)));
  });

  it.each([
    ["w", ["左"]],
    ["d", ["奥"]],
    ["h", ["床"]],
  ] as const)(
    "%s だけを変えると、左奥の床の隅と関係のない面は動かない",
    (axis, still) => {
      const before = build().solids;
      const after = build({ ...classroom, [axis]: 9 }).solids;
      const same = before.filter(
        (s, i) => JSON.stringify(s) === JSON.stringify(after[i])
      );
      expect(same.map((s) => s.code)).toEqual(still);
      const all = after.flatMap((s) => corners(s).map(key));
      expect(all).toContain(key(new Vector3(...corner)));
    }
  );

  it("初期のステージは、これまでと同じ3面を床の中央を原点にして置く", () => {
    const { solids, rooms } = newScene();
    expect(solids.map(({ code, pos, params }) => [code, pos, params])).toEqual([
      ["奥", [0, 1.5, -3], { w: 8, h: 3 }],
      ["左", [-4, 1.5, 0], { w: 6, h: 3 }],
      ["床", [0, 0, 0], { w: 8, h: 6 }],
    ]);
    expect(rooms).toEqual([
      {
        code: "部屋",
        w: 8,
        d: 6,
        h: 3,
        pos: corner,
        faces: { back: "奥", left: "左", floor: "床" },
      },
    ]);
  });

  it("別の部屋の識別子は、あとから付ける面も含めて重ならない", () => {
    expect(nextRoomCode(new Set(["A", "B"]))).toBe("部屋");
    expect(nextRoomCode(new Set(["部屋"]))).toBe("部屋2");
    // まだ無い天井でも、ほかの立体が使っていれば避ける。
    expect(nextRoomCode(new Set(["部屋", "天井2"]))).toBe("部屋3");
    expect(newRoom("部屋2").solids.map((s) => s.code)).toEqual([
      "奥2",
      "左2",
      "床2",
    ]);
  });

  it("壁に接する物は中、1 cm でも出た物は外とみなす", () => {
    const room = { pos: corner, ...classroom };
    expect(contains(room, [corner, [1.4, 2.7, 1.2]])).toBe(true);
    expect(contains(room, [[1.41, 1, 0]])).toBe(false);
    expect(contains(room, [[0, -0.01, 0]])).toBe(false);
  });
});

describe("寸法を持たない前の形を読む (#1124)", () => {
  const { solids, rooms } = newScene();

  it("最初の3面を部屋とみなし、面と独立した壁には触らない", () => {
    const old = { ...newScene(), solids: [...solids, wall], rooms: undefined };
    const read = withRooms(old);
    expect(read.rooms).toEqual(rooms);
    expect(read.solids).toBe(old.solids);
    expect(changes(old, read)).toEqual({ shape: false, projection: false });
  });

  it("3面がそろわないか寸法が合わなければ、部屋にせず立体のまま残す", () => {
    const read = (list: SolidDef[]) =>
      withRooms({ ...newScene(), solids: list, rooms: undefined }).rooms;
    expect(read(solids.slice(1))).toEqual([]);
    expect(read([wall])).toEqual([]);
    // 部屋の印がない壁は、識別子が同じでも取り込まない。
    expect(read(solids.map((s) => ({ ...s, room: false })))).toEqual([]);
    const [back, ...rest] = solids;
    expect(read([{ ...back!, params: { w: 7, h: 3 } }, ...rest])).toEqual([]);
  });

  it("部屋を消した後の空の一覧からは、部屋を作り直さない", () => {
    expect(withRooms({ ...newScene(), rooms: [] }).rooms).toEqual([]);
  });
});

describe("部屋の保存 (#1124)", () => {
  let sql: ReturnType<typeof migratedSqlite>;
  let db: D1Database;
  beforeEach(() => {
    sql = migratedSqlite();
    sql.exec(
      "INSERT INTO users (id,login,created_at,updated_at) VALUES (1,'alice',1,1)"
    );
    db = asD1(sql);
  });
  afterEach(() => sql.close());

  it("寸法と面の構成が往復し、部屋の無い前の形もそのまま受け取る", async () => {
    const input = parseStage(stage(build()));
    const { id } = await createStage(db, 1, input);
    const saved = (await getStage(db, id))!.scene;
    expect(saved.rooms).toEqual(build().rooms);
    expect(parse(saved)).toEqual(input.scene);
    const old = parse({ rooms: undefined });
    expect(old).not.toHaveProperty("rooms");
  });

  it("面が変わったときだけ、面の版と投影の版を進める", async () => {
    const old = parseStage(stage({ rooms: undefined }));
    const { id } = await createStage(db, 1, old);
    let revision = 1;
    const save = async (scene: Partial<StageScene>) => {
      const result = await updateStage(
        db,
        1,
        id,
        revision++,
        parseStage(stage(scene))
      );
      if (typeof result === "string") throw new Error(result);
      return [result.version, result.shapeVersion];
    };
    expect(await save(withRooms(old.scene))).toEqual([1, 1]);
    expect(await save(build(classroom, ["back", "left", "floor"]))).toEqual([
      2, 2,
    ]);
    expect(await save(build())).toEqual([3, 3]);
    expect(await save(build(classroom, ["floor"]))).toEqual([4, 4]);
    // 床しかない部屋の高さは、どの面にも影響しない。
    expect(await save(build({ ...classroom, h: 5 }, ["floor"]))).toEqual([
      4, 4,
    ]);
    expect((await getStage(db, id))!.scene.rooms![0]!.h).toBe(5);
    expect(await save({ solids: [wall], rooms: [] })).toEqual([5, 5]);
  });

  it("使えない寸法と、面と食い違う部屋を断る", () => {
    const [room] = build().rooms;
    const { solids } = build();
    // 面も同じ寸法で作り、食い違いでなく寸法そのもので断ることを見る。
    for (const w of [0.04, 1001])
      expect(() => parse(build({ ...classroom, w }))).toThrow(/値が不正/);
    for (const w of [0, -5.4, NaN, "5.4"])
      expect(() =>
        parse({ solids, rooms: [{ ...room!, w: w as number }] })
      ).toThrow(/値が不正/);
    expect(parse(build({ ...classroom, w: 0.05 })).rooms![0]!.w).toBe(0.05);
    // 面を動かさずに寸法だけを書き換えた形。
    expect(() => parse({ solids, rooms: [{ ...room!, w: 6 }] })).toThrow(
      /寸法と面/
    );
    expect(() =>
      parse({ solids, rooms: [{ ...room!, faces: { back: "無い" } }] })
    ).toThrow(/寸法と面/);
    expect(() =>
      parse({ solids, rooms: [room!, { ...room!, code: "部屋2" }] })
    ).toThrow(/寸法と面/);
    expect(() => parse({ solids, rooms: [{ ...room!, faces: {} }] })).toThrow(
      /面のない部屋/
    );
    expect(() =>
      parse({
        solids: build().solids,
        rooms: [
          { ...room!, faces: { back: "奥" } },
          { ...room!, faces: { left: "左" } },
        ],
      })
    ).toThrow(/識別子/);
  });

  it("映す面が1つもないステージは、足す物を示して断る", () => {
    expect(() => parse({ solids: [], rooms: [] })).toThrow(/部屋か立体を追加/);
  });
});
