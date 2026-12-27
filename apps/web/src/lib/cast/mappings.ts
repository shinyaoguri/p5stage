/**
 * 保存したマッピング (#1349 / ADR 0118 決定 5・6、0151 の追記)。
 *
 * 設定した人が持ち、1 つのステージに紐づく。作品は指さない。公開範囲は持たず、ステージを見られて
 * ID を知っている人なら読める (ADR 0119 決定 3)。ステージの行には触れない。
 */

import { parseCastMapping, type CastMapping } from "@p5stage/shared";

import {
  CREATION_COUNTS,
  CREATION_LIMITS,
  CreationLimitError,
} from "../limits/creation";
import type { Stage } from "../stages/model";

export const MAPPING_NAME_MAX_LENGTH = 100;

/** 合わせたときのステージの版。 */
interface FittedStage {
  readonly stageVersion: number;
  /** 投影面の形や並びの版 (ADR 0151 決定 7)。 */
  readonly stageShapeVersion: number;
}

export interface MappingInput extends FittedStage {
  readonly name: string;
  readonly mapping: CastMapping;
}

/** 一覧に出す分。 */
export interface MappingSummary extends FittedStage {
  readonly id: string;
  readonly stageId: string;
  readonly ownerId: number;
  readonly owner: string;
  readonly name: string;
  /** 保存の競合を見る番号。 */
  readonly revision: number;
  readonly updatedAt: number;
}

/** `mapping` は、この版が読めない形で保存されていれば null。 */
export interface StoredMapping extends MappingSummary {
  readonly mapping: CastMapping | null;
}

const COLUMNS = `m.id, m.stage_id AS stageId, m.owner_id AS ownerId, u.login AS owner, m.name,
 m.revision, m.stage_version AS stageVersion, m.stage_shape_version AS stageShapeVersion,
 m.updated_at AS updatedAt`;
const FROM = "FROM cast_mappings m JOIN users u ON u.id = m.owner_id";

/** 送られてきた設定を検証して読む。だめなら null。版は、今のステージより先にはならない。 */
export function parseMappingInput(
  value: unknown,
  stage: Pick<Stage, "version" | "shapeVersion">
): MappingInput | null {
  if (typeof value !== "object" || value === null) return null;
  const input = value as Partial<Record<keyof MappingInput, unknown>>;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name === "" || name.length > MAPPING_NAME_MAX_LENGTH) return null;
  const { stageVersion, stageShapeVersion } = input;
  const reached = (version: unknown, current: number): version is number =>
    Number.isInteger(version) &&
    (version as number) >= 1 &&
    (version as number) <= current;
  if (
    !reached(stageVersion, stage.version) ||
    !reached(stageShapeVersion, stage.shapeVersion)
  )
    return null;
  const mapping = parseCastMapping(input.mapping);
  return mapping === null
    ? null
    : { name, stageVersion, stageShapeVersion, mapping };
}

/** そのステージに自分が保存したもの。新しい順。 */
export async function listMappings(
  db: D1Database,
  userId: number,
  stageId: string
): Promise<MappingSummary[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} ${FROM} WHERE m.owner_id = ? AND m.stage_id = ?
 ORDER BY m.updated_at DESC, m.id`
    )
    .bind(userId, stageId)
    .all<MappingSummary>();
  return results;
}

/** `ids` のうち、そのステージで使えるもの。 */
export async function findMappings(
  db: D1Database,
  stageId: string,
  ids: readonly string[]
): Promise<ReadonlyMap<string, MappingSummary>> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} ${FROM}
 WHERE m.stage_id = ? AND m.id IN (SELECT value FROM json_each(?))`
    )
    .bind(stageId, JSON.stringify(ids))
    .all<MappingSummary>();
  return new Map(results.map((mapping) => [mapping.id, mapping]));
}

export async function getMapping(
  db: D1Database,
  id: string
): Promise<StoredMapping | null> {
  const row = await db
    .prepare(`SELECT ${COLUMNS}, m.mapping ${FROM} WHERE m.id = ?`)
    .bind(id)
    .first<MappingSummary & { mapping: string }>();
  return row === null
    ? null
    : { ...row, mapping: parseCastMapping(JSON.parse(row.mapping)) };
}

export async function createMapping(
  db: D1Database,
  userId: number,
  stageId: string,
  input: MappingInput
): Promise<StoredMapping> {
  const id = crypto.randomUUID();
  const now = Date.now();
  const created = await db
    .prepare(
      `INSERT INTO cast_mappings (id, owner_id, stage_id, stage_version, stage_shape_version,
 name, mapping, created_at, updated_at)
 SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${CREATION_COUNTS.mapping} < ?`
    )
    .bind(
      id,
      userId,
      stageId,
      input.stageVersion,
      input.stageShapeVersion,
      input.name,
      JSON.stringify(input.mapping),
      now,
      now,
      userId,
      CREATION_LIMITS.mapping
    )
    .run();
  if (!created.meta.changes) throw new CreationLimitError("mapping");
  return (await getMapping(db, id))!;
}

/** 持ち主が、読んだときの番号のまま書き換える。先に別の保存があれば null。 */
export async function updateMapping(
  db: D1Database,
  userId: number,
  id: string,
  revision: number,
  input: MappingInput
): Promise<StoredMapping | null> {
  const updated = await db
    .prepare(
      `UPDATE cast_mappings SET name = ?, mapping = ?, stage_version = ?, stage_shape_version = ?,
 revision = revision + 1, updated_at = ?
 WHERE id = ? AND owner_id = ? AND revision = ?`
    )
    .bind(
      input.name,
      JSON.stringify(input.mapping),
      input.stageVersion,
      input.stageShapeVersion,
      Date.now(),
      id,
      userId,
      revision
    )
    .run();
  return updated.meta.changes ? getMapping(db, id) : null;
}
