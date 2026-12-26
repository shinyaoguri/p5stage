import {
  CREATION_COUNTS,
  CREATION_LIMITS,
  CreationLimitError,
} from "../limits/creation";
import { changes, StageError, type Stage, type StageInput } from "./model";

const META = `s.id, s.name, s.visibility, u.login AS owner, s.owner_id AS ownerId,
 s.revision, s.version, s.shape_version AS shapeVersion, s.updated_at AS updatedAt,
 s.required_feature AS requiredFeature`;
const JOIN = "FROM stages s JOIN users u ON u.id=s.owner_id";

export async function publicStages(db: D1Database, owner?: string) {
  const query = db.prepare(`SELECT ${META} ${JOIN} WHERE s.visibility='public'
 ${owner === undefined ? "" : "AND u.login=? COLLATE NOCASE"} ORDER BY s.updated_at DESC, s.id LIMIT 100`);
  const rows = await (owner === undefined ? query : query.bind(owner)).all<
    Omit<Stage, "scene">
  >();
  return rows.results;
}
// 一覧には略図用の模型も返す。時刻が同じ行は ID の昇順で続ける。
export async function listStagePage(
  db: D1Database,
  owner?: string,
  after: string | null = null,
  limit = 12
) {
  const filters = ["s.visibility='public'"];
  const args: (string | number)[] = [];
  if (owner !== undefined) {
    filters.push("u.login=? COLLATE NOCASE");
    args.push(owner);
  }
  const cursor = after?.match(/^(\d{1,15})\.([0-9a-f-]{36})$/);
  if (cursor) {
    const time = Number(cursor[1]);
    filters.push("(s.updated_at<? OR (s.updated_at=? AND s.id>?))");
    args.push(time, time, cursor[2]!);
  }
  const { results } = await db
    .prepare(
      `SELECT ${META}, s.scene ${JOIN} WHERE ${filters.join(" AND ")}
 ORDER BY s.updated_at DESC,s.id LIMIT ?`
    )
    .bind(...args, limit + 1)
    .all<Omit<Stage, "scene"> & { scene: string; updatedAt: number }>();
  const items = results
    .slice(0, limit)
    .map((row) => ({ ...row, scene: JSON.parse(row.scene) as Stage["scene"] }));
  const last = items.at(-1);
  return {
    items,
    after:
      results.length > limit && last ? last.updatedAt + "." + last.id : null,
  };
}

export async function getStage(
  db: D1Database,
  id: string
): Promise<Stage | null> {
  const row = await db
    .prepare(`SELECT ${META}, s.scene ${JOIN} WHERE s.id=?`)
    .bind(id)
    .first<Omit<Stage, "scene"> & { scene: string }>();
  return row === null ? null : { ...row, scene: JSON.parse(row.scene) };
}
async function checkModels(db: D1Database, user: number, input: StageInput) {
  const keys = [
    ...new Set(input.scene.solids.flatMap((s) => (s.hash ? [s.hash] : []))),
  ];
  if (!keys.length) return;
  const missing = await db
    .prepare(
      `SELECT 1 FROM json_each(?) AS m WHERE NOT EXISTS
 (SELECT 1 FROM stage_models WHERE owner_id=? AND sha256=m.value AND ready=1) LIMIT 1`
    )
    .bind(JSON.stringify(keys), user)
    .first();
  if (missing)
    throw new StageError({
      ja: "保存する GLB を読み込み直してください",
      en: "Import the GLB again before saving",
    });
}
export async function createStage(
  db: D1Database,
  user: number,
  input: StageInput,
  requiredFeature: string | null = null
) {
  await checkModels(db, user, input);
  const id = crypto.randomUUID();
  const now = Date.now();
  const created = await db
    .prepare(
      `INSERT INTO stages(id,owner_id,name,visibility,scene,created_at,updated_at,required_feature)
 SELECT ?,?,?,?,?,?,?,? WHERE ${CREATION_COUNTS.stage} < ?`
    )
    .bind(
      id,
      user,
      input.name,
      input.visibility,
      JSON.stringify(input.scene),
      now,
      now,
      requiredFeature,
      user,
      CREATION_LIMITS.stage
    )
    .run();
  if (!created.meta.changes) throw new CreationLimitError("stage");
  return (await getStage(db, id))!;
}
export async function updateStage(
  db: D1Database,
  user: number,
  id: string,
  revision: number,
  input: StageInput
) {
  const old = await getStage(db, id);
  if (!old) return "missing";
  if (old.ownerId !== user) return "forbidden";
  if (old.revision !== revision) return "conflict";
  await checkModels(db, user, input);
  const delta = changes(old.scene, input.scene);
  const version = old.version + Number(delta.projection);
  const shapeVersion = old.shapeVersion + Number(delta.shape);
  const updatedAt = Date.now();
  const result = await db
    .prepare(
      `UPDATE stages SET name=?,visibility=?,scene=?,revision=revision+1,version=?,shape_version=?,updated_at=?
 WHERE id=? AND owner_id=? AND revision=?`
    )
    .bind(
      input.name,
      input.visibility,
      JSON.stringify(input.scene),
      version,
      shapeVersion,
      updatedAt,
      id,
      user,
      revision
    )
    .run();
  if (!result.meta.changes) return "conflict";
  return {
    ...old,
    ...input,
    revision: revision + 1,
    version,
    shapeVersion,
    updatedAt,
  };
}

export const modelKey = (hash: string) => `stage-models/${hash}`;

// 同じ模型は持ち主ごとに一度だけ数える。残量の検査と登録を一文にする。
export async function registerModel(
  db: D1Database,
  user: number,
  hash: string,
  size: number
) {
  const result = await db
    .prepare(
      `INSERT OR IGNORE INTO stage_models(owner_id,sha256,size)
 SELECT id,?,? FROM users u WHERE id=? AND asset_quota_bytes >= ? +
 COALESCE((SELECT SUM(size) FROM stage_models WHERE owner_id=u.id),0) +
 COALESCE((SELECT SUM(b.size) FROM user_blobs ub JOIN blobs b ON ub.sha256=b.sha256 WHERE ub.user_id=u.id),0)`
    )
    .bind(hash, size, user, size)
    .run();
  if (result.meta.changes) return true;
  return !!(await db
    .prepare(
      "SELECT 1 FROM stage_models WHERE owner_id=? AND sha256=? AND size=?"
    )
    .bind(user, hash, size)
    .first());
}

// 容量を確保しても R2 への書き込みが成功するまでは参照させない。
export async function finishModel(db: D1Database, user: number, hash: string) {
  const result = await db
    .prepare("UPDATE stage_models SET ready=1 WHERE owner_id=? AND sha256=?")
    .bind(user, hash)
    .run();
  if (!result.meta.changes)
    throw new StageError({
      ja: "GLB をもう一度保存してください",
      en: "Save the GLB again",
    });
}
