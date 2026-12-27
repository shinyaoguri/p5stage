import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { newScene } from "../src/components/stages/stage-editor-scene";
import {
  changes,
  MAX_POINTS,
  nextPointCode,
  parseStage,
  type PointDef,
  type StageScene,
} from "../src/lib/stages/model";
import { createStage, getStage, updateStage } from "../src/lib/stages/store";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const points: PointDef[] = [
  { code: "点1", name: "床のテープ", pos: [0, 0, 0] },
  { code: "点2", name: "柱の角", pos: [5, 0, 0] },
  { code: "点3", name: "壁の印", pos: [1.234, 2.1, -3] },
];
const stage = (scene: Partial<StageScene>) => ({
  name: "体育館",
  visibility: "unlisted",
  scene: { ...newScene(), ...scene },
});
const parse = (scene: Partial<StageScene>) => parseStage(stage(scene)).scene;

describe("基準点の保存 (#1130)", () => {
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

  it("名前と位置が往復し、基準点の無い前の形はそのまま受け取る", async () => {
    const { id } = await createStage(db, 1, parseStage(stage({ points })));
    expect((await getStage(db, id))!.scene.points).toEqual(points);
    expect(parse({})).not.toHaveProperty("points");
    expect(parse({ points: [] }).points).toEqual([]);
  });

  it("足す・動かす・名前を変える・消すのどれでも、投影の版も面の版も進まない", async () => {
    const { id } = await createStage(db, 1, parseStage(stage({})));
    const [first, ...rest] = points;
    let revision = 1;
    for (const next of [
      points,
      [{ ...first!, pos: [9, 1, 9] }, ...rest],
      [{ ...first!, name: "柱の跡" }, ...rest],
      rest,
      [],
    ] as PointDef[][]) {
      const saved = await updateStage(
        db,
        1,
        id,
        revision++,
        parseStage(stage({ points: next }))
      );
      expect(saved).toMatchObject({ version: 1, shapeVersion: 1 });
      expect((await getStage(db, id))!.scene.points).toEqual(next);
    }
    // 同じ保存で物も動かしたときは、物の分だけ進む。
    const moved = newScene();
    moved.projectors[0]!.pos[0] = 1;
    expect(changes(newScene(), { ...moved, points })).toEqual({
      shape: false,
      projection: true,
    });
  });

  it("合わせる前の印は保存で残り、外しても投影の版は進まない (#1144)", () => {
    const rough = newScene();
    rough.projectors[0]!.rough = true;
    const kept = parseStage(stage(rough)).scene;
    expect(kept.projectors[0]!.rough).toBe(true);
    const plain = parseStage(stage(newScene())).scene;
    expect(plain.projectors[0]).not.toHaveProperty("rough");
    expect(changes(kept, plain).projection).toBe(false);
  });

  it("使えない名前・座標・重なった識別子と、上限を超えた数を断る", () => {
    const [p] = points as [PointDef];
    const bad = (value: unknown) => () =>
      parse({ points: value as PointDef[] });
    expect(bad([{ ...p, name: " " }])).toThrow(/名前/);
    expect(bad([{ ...p, name: "あ".repeat(101) }])).toThrow(/名前/);
    expect(bad([{ ...p, pos: [0, NaN, 0] }])).toThrow(/値が不正/);
    expect(bad([{ ...p, pos: [0, 0] }])).toThrow(/値が不正/);
    expect(bad([p, { ...p, name: "別の印" }])).toThrow(/識別子/);
    expect(bad({})).toThrow(/値が不正/);
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...p, code: "点" + (i + 1) }));
    expect(parse({ points: many(MAX_POINTS) }).points).toHaveLength(MAX_POINTS);
    expect(bad(many(MAX_POINTS + 1))).toThrow(/128個まで/);
  });

  it("新しい識別子は、空いている最も小さい番号にする", () => {
    expect(nextPointCode(new Set())).toBe("点1");
    expect(nextPointCode(new Set(["点1", "点3"]))).toBe("点2");
  });
});
