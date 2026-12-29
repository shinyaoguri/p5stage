import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { assetUsage } from "../src/lib/assets/store";
import {
  outputsOf,
  parseStage,
  type StageInput,
} from "../src/lib/stages/model";
import {
  createStage,
  updateStage,
  getStage,
  publicStages,
  registerModel,
  finishModel,
} from "../src/lib/stages/store";
import { migratedSqlite, asD1 } from "./helpers/sqlite-d1";

vi.mock("cloudflare:workers", () => ({ env: {} }));

const box = {
  code: "A",
  kind: "box",
  name: "箱",
  pos: [0, 1, 0],
  params: { w: 2, h: 2, d: 2 },
};
const projector = {
  pos: [0, 1, 5],
  target: [0, 1, 0],
  width: 1920,
  height: 1080,
  throwRatio: 1,
  mount: "天井",
};
const data = {
  name: "展示室",
  visibility: "unlisted",
  scene: { solids: [box], projectors: [projector], seat: [0, 0, 3] },
};
let db: D1Database;
let sql: ReturnType<typeof migratedSqlite>;
let input: StageInput;
beforeEach(() => {
  sql = migratedSqlite();
  sql.exec(
    "INSERT INTO users (id,login,created_at,updated_at) VALUES (1,'alice',1,1),(2,'bob',1,1)"
  );
  db = asD1(sql);
  input = parseStage(data);
});
afterEach(() => sql.close());

it("公開だけを一覧に出し、URLで読める限定公開は別の人も自分に複製できる", async () => {
  const stage = await createStage(db, 1, input);
  expect(await publicStages(db)).toEqual([]);
  expect((await getStage(db, stage.id))?.name).toBe("展示室");
  const copy = await createStage(db, 2, { ...input, visibility: "public" });
  expect(copy.id).not.toBe(stage.id);
  expect(await publicStages(db)).toMatchObject([{ id: copy.id, owner: "bob" }]);
  expect(await publicStages(db, "alice")).toEqual([]);
  expect(await updateStage(db, 2, stage.id, 1, input)).toBe("forbidden");
  expect(await updateStage(db, 1, copy.id, 1, input)).toBe("forbidden");
  expect(await getStage(db, "missing")).toBeNull();
});
it("保存同士の衝突と、見た目・合わせ込み・形の変更を区別する", async () => {
  const { id } = await createStage(db, 1, input);
  input.scene.seat[0] = 1;
  expect(await updateStage(db, 1, id, 1, input)).toMatchObject({
    revision: 2,
    version: 1,
    shapeVersion: 1,
  });
  expect(await updateStage(db, 1, id, 1, { ...input, name: "古い" })).toBe(
    "conflict"
  );
  input.scene.projectors[0]!.width = 1280;
  expect(await updateStage(db, 1, id, 2, input)).toMatchObject({
    version: 2,
    shapeVersion: 1,
  });
  input.scene.solids[0]!.pos[0] = 2;
  expect(await updateStage(db, 1, id, 3, input)).toMatchObject({
    version: 3,
    shapeVersion: 2,
    name: "展示室",
  });
});
it("プロジェクタは1〜16台、一辺は1〜8192px、有限の立体のみ", () => {
  const parse = (projectors: unknown[], solids: unknown[] = [box]) =>
    parseStage({ ...data, scene: { ...data.scene, projectors, solids } });
  expect(
    parse(Array(16).fill({ ...projector, width: 8192 })).scene.projectors
  ).toHaveLength(16);
  for (const list of [
    [],
    Array(17).fill(projector),
    [0, 8193, NaN, 1.5].map((width) => ({ ...projector, width })),
  ])
    expect(() => parse(list)).toThrow();
  expect(() => parse([projector], [box, box])).toThrow();
  expect(() =>
    parse([projector], [{ ...box, pos: [0, 0, Infinity] }])
  ).toThrow();
  expect(() => parseStage({ ...data, visibility: "secret" })).toThrow();
});
it("ディスプレイだけのステージも保存でき、出力はプロジェクタの後に続けて数える", async () => {
  const display = {
    code: "DP1",
    name: "左の画面",
    kind: "display",
    params: { w: 0.7, h: 1.2 },
    pos: [0, 1, 0],
    pixels: [1080, 1920],
  };
  const parse = (projectors: unknown[], solids: unknown[]) =>
    parseStage({ ...data, scene: { ...data.scene, projectors, solids } });
  const alone = parse([], [display]);
  expect(outputsOf(alone.scene)).toEqual([
    { code: "DP1", name: "左の画面", width: 1080, height: 1920 },
  ]);
  const { id } = await createStage(db, 1, alone);
  expect((await getStage(db, id))!.scene).toEqual(alone.scene);
  // 送る映像の大きさは合わせ込みの版だけを、置き場所は形の版も進める。
  alone.scene.solids[0]!.pixels = [2160, 3840];
  expect(await updateStage(db, 1, id, 1, alone)).toMatchObject({
    version: 2,
    shapeVersion: 1,
  });
  alone.scene.solids[0]!.name = "右の画面";
  expect(await updateStage(db, 1, id, 2, alone)).toMatchObject({ version: 2 });
  alone.scene.solids[0]!.pos[0] = 1;
  expect(await updateStage(db, 1, id, 3, alone)).toMatchObject({
    version: 3,
    shapeVersion: 2,
  });

  // 識別子の無いプロジェクタは、並び順で呼ぶ。
  const mixed = parse([projector, projector], [box, display]);
  expect(outputsOf(mixed.scene).map(({ code }) => code)).toEqual([
    "PJ1",
    "PJ2",
    "DP1",
  ]);
  // 平らな面に映す台は立体として持つが、番号でプロジェクタの並びに入る (#1514)。
  const flat = (code: string) => ({ ...display, code });
  const order = (codes: string[], solids: string[]) =>
    outputsOf(
      parse(
        codes.map((code) => ({ ...projector, code })),
        solids.map(flat)
      ).scene
    ).map(({ code }) => code);
  expect(order(["PJ2"], ["DP1", "PS3", "PS1"])).toEqual([
    "PS1",
    "PJ2",
    "PS3",
    "DP1",
  ]);
  // 番号の重なる前の形は、今までの並びのまま。
  expect(order(["PJ1"], ["PS1", "DP1"])).toEqual(["PJ1", "PS1", "DP1"]);
  const many = Array.from({ length: 16 }, (_, i) => ({
    ...display,
    code: "DP" + i,
  }));
  expect(outputsOf(parse([], many).scene)).toHaveLength(16);
  expect(() => parse([projector], many)).toThrow("合わせて1〜16台");
  expect(() => parse([], [box])).toThrow("合わせて1〜16台");
  expect(() => parse([], [{ ...display, pixels: [1920] }])).toThrow();
  expect(() => parse([], [{ ...display, pixels: [0, 1080] }])).toThrow();
  expect(() => parse([{ ...projector, code: "DP1" }], [display])).toThrow(
    "出力の識別子が重複しています"
  );
});
it("GLB の存在と所有者を調べ、同じ模型の容量は一度だけ数える", async () => {
  const hash = "a".repeat(64);
  const model = parseStage({
    ...data,
    scene: {
      ...data.scene,
      solids: [{ ...box, kind: "glb", params: { scale: 1 }, hash }],
    },
  });
  sql.exec("UPDATE users SET asset_quota_bytes=100 WHERE id=1");
  expect(await registerModel(db, 1, hash, 90)).toBe(true);
  expect(await registerModel(db, 1, hash, 90)).toBe(true);
  expect(await registerModel(db, 1, "b".repeat(64), 11)).toBe(false);
  expect((await assetUsage(db, 1)).bytes).toBe(90);
  await expect(createStage(db, 2, model)).rejects.toThrow(/GLB/);
  await expect(createStage(db, 1, model)).rejects.toThrow(/GLB/);
  await finishModel(db, 1, hash);
  expect((await createStage(db, 1, model)).scene.solids[0]?.hash).toBe(hash);
});
it("一覧を同時刻で区切っても抜けず、持ち主の絞り込みを引き継げる", async () => {
  const { listStagePage } = await import("../src/lib/stages/store");
  const a = await createStage(db, 1, { ...input, visibility: "public" });
  const b = await createStage(db, 1, { ...input, visibility: "public" });
  await createStage(db, 1, input);
  await createStage(db, 2, { ...input, visibility: "public" });
  sql.exec("UPDATE stages SET updated_at=5000");
  const first = await listStagePage(db, "ALICE", null, 1);
  expect(first.items).toHaveLength(1);
  expect(first.after).toBeTruthy();
  const second = await listStagePage(db, "alice", first.after, 1);
  expect(second.after).toBeNull();
  expect([...first.items, ...second.items].map((stage) => stage.id)).toEqual(
    [a.id, b.id].sort()
  );
});

it("トップには公開が4件に達したら新しい4件だけを並べる", async () => {
  const { loadStageShelf } = await import("../src/lib/home/stage-shelf");
  expect(await loadStageShelf(db)).toBeNull();
  await createStage(db, 1, input);
  for (let i = 1; i <= 5; i++) {
    const stage = await createStage(db, 2, {
      ...input,
      visibility: "public",
      name: "模型" + i,
    });
    sql.prepare("UPDATE stages SET updated_at=? WHERE id=?").run(i, stage.id);
    const shelf = await loadStageShelf(db);
    if (i < 4) expect(shelf).toBeNull();
    else
      expect(shelf?.map((s) => s.name)).toEqual(
        [i, i - 1, i - 2, i - 3].map((n) => "模型" + n)
      );
  }
});
