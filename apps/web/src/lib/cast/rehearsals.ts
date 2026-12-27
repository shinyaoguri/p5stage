/**
 * コレクションの作品を映して確かめた記録 (#1113 / ADR 1113)。
 *
 * 確かめたときの版と映し方を残し、読むたびに今と比べる。変わったことを知らせるだけで、映せるかは
 * 変えない (映す直前の確認が決める)。
 */

import {
  CAST_FIT_MODES,
  parseCastMapping,
  sha256Hex,
  type CastFitMode,
  type CastMapping,
} from "@p5stage/shared";

import {
  REHEARSAL_PLACES,
  type Rehearsal,
  type RehearsalChange,
  type RehearsalInput,
  type RehearsalPlace,
} from "./collection";

/** 確かめたときの版と映し方。`studio_entries.rehearsal` に、確かめた所ごとに入る。 */
interface RehearsalRecord {
  readonly at: number;
  readonly revision: string;
  readonly stage: string;
  readonly stageVersion: number;
  readonly stageShapeVersion: number;
  readonly fit: CastFitMode | null;
  /** 保存したマッピングを開いていなければ null。 */
  readonly mapping: {
    readonly id: string;
    /** 面の割り当ての指紋。 */
    readonly assignment: string;
    /** 微調整も含めた全体の指紋。 */
    readonly whole: string;
  } | null;
}

/** 今の、コレクションの行。 */
export interface CurrentEntry {
  readonly sketchId: string;
  readonly revision: string;
  readonly mappingId: string | null;
  readonly fit: CastFitMode | null;
}

interface CurrentStage {
  readonly id: string;
  readonly version: number;
  readonly shapeVersion: number;
}

/**
 * 作品から見える割り当て (ADR 0119 決定 4・0151)。仮想キャンバスと、作品のどこを面のどこに置くか。
 * 出力の上の四隅・マスク・補正・重なりは会場で直すものなので、入れない。
 */
function assignmentOf({
  canvas,
  fit,
  outputs,
  placements,
}: CastMapping): unknown {
  return {
    canvas,
    fit,
    surfaces:
      placements?.map(({ surface, source, area, hidden }) => ({
        surface,
        source,
        area,
        hidden,
      })) ?? outputs.map(({ faces }) => faces.map(({ source }) => source)),
  };
}

const fingerprint = (value: unknown): Promise<string> =>
  sha256Hex(new TextEncoder().encode(JSON.stringify(value)));

async function marksOf(
  mapping: CastMapping
): Promise<{ assignment: string; whole: string }> {
  return {
    assignment: await fingerprint(assignmentOf(mapping)),
    whole: await fingerprint(mapping),
  };
}

async function loadStage(
  db: D1Database,
  id: string
): Promise<CurrentStage | null> {
  return db
    .prepare(
      "SELECT id, version, shape_version AS shapeVersion FROM stages WHERE id = ?"
    )
    .bind(id)
    .first<CurrentStage>();
}

/** 作品ごとの記録を、今と比べて返す。記録の無い作品は入らない。 */
export async function loadRehearsals(
  db: D1Database,
  collectionId: string,
  stageId: string,
  entries: readonly CurrentEntry[]
): Promise<ReadonlyMap<string, readonly Rehearsal[]>> {
  const { results } = await db
    .prepare(
      `SELECT sketch_id AS id, rehearsal FROM studio_entries
        WHERE collection_id = ? AND rehearsal IS NOT NULL`
    )
    .bind(collectionId)
    .all<{ id: string; rehearsal: string }>();
  const records = new Map(
    results.map(({ id, rehearsal }) => [
      id,
      JSON.parse(rehearsal) as Partial<Record<RehearsalPlace, RehearsalRecord>>,
    ])
  );
  if (records.size === 0) return new Map();
  const [stage, mappings] = await Promise.all([
    loadStage(db, stageId),
    loadMarks(
      db,
      stageId,
      [...records.values()].flatMap((places) =>
        Object.values(places).flatMap(({ mapping }) => mapping?.id ?? [])
      )
    ),
  ]);
  return new Map(
    entries.flatMap((entry) => {
      const places = records.get(entry.sketchId);
      if (places === undefined) return [];
      const compared = REHEARSAL_PLACES.flatMap((place) => {
        const record = places[place];
        return record === undefined
          ? []
          : [compare(place, record, entry, stage, mappings)];
      });
      return [[entry.sketchId, compared] as const];
    })
  );
}

async function loadMarks(
  db: D1Database,
  stageId: string,
  ids: readonly string[]
): Promise<ReadonlyMap<string, { assignment: string; whole: string }>> {
  if (ids.length === 0) return new Map();
  const { results } = await db
    .prepare(
      `SELECT id, mapping FROM cast_mappings
        WHERE stage_id = ? AND id IN (SELECT value FROM json_each(?))`
    )
    .bind(stageId, JSON.stringify(ids))
    .all<{ id: string; mapping: string }>();
  const marks = await Promise.all(
    results.map(async (row) => {
      const mapping = parseCastMapping(JSON.parse(row.mapping));
      return mapping === null
        ? []
        : [[row.id, await marksOf(mapping)] as const];
    })
  );
  return new Map(marks.flat());
}

function compare(
  place: RehearsalPlace,
  record: RehearsalRecord,
  entry: CurrentEntry,
  stage: CurrentStage | null,
  mappings: ReadonlyMap<string, { assignment: string; whole: string }>
): Rehearsal {
  const { mapping } = record;
  const now = mapping === null ? undefined : mappings.get(mapping.id);
  const changed: RehearsalChange[] = [];
  if (record.revision !== entry.revision) changed.push("work");
  if (stage === null || record.stage !== stage.id) changed.push("stage");
  else if (record.stageShapeVersion !== stage.shapeVersion)
    changed.push("surface");
  // 決めていない作品は、操作する人が開いているもので映る。それと比べるのは画面。
  if (entry.mappingId !== null && entry.mappingId !== (mapping?.id ?? null))
    changed.push("mapping");
  else if (mapping !== null && now === undefined) changed.push("mapping");
  else if (now !== undefined && now.assignment !== mapping?.assignment)
    changed.push("assignment");
  if (record.fit !== entry.fit) changed.push("fit");
  return {
    place,
    at: record.at,
    mapping: mapping?.id ?? null,
    changed,
    adjusted:
      changed.length === 0 &&
      (record.stageVersion !== stage?.version || now?.whole !== mapping?.whole),
  };
}

/** 記録する要求を読む。だめなら null。 */
export function parseRehearsal(body: unknown): RehearsalInput | null {
  const input = (body ?? {}) as Partial<Record<keyof RehearsalInput, unknown>>;
  const mapping = input.mapping as { id?: unknown; revision?: unknown } | null;
  const valid =
    typeof input.work === "string" &&
    typeof input.revision === "string" &&
    REHEARSAL_PLACES.some((place) => place === input.place) &&
    Number.isInteger(input.stageVersion) &&
    (input.fit === null || CAST_FIT_MODES.some((mode) => mode === input.fit)) &&
    (mapping === null ||
      (typeof mapping?.id === "string" && Number.isInteger(mapping.revision)));
  return valid ? (input as RehearsalInput) : null;
}

/**
 * 映して確かめたことを残す。`input` は画面が映していたもので、どれか 1 つでも今と違えば残さずに
 * false。確かめていない版や映し方に、確かめた印を付けない。
 */
export async function recordRehearsal(
  db: D1Database,
  collectionId: string,
  stageId: string,
  entry: CurrentEntry,
  input: RehearsalInput
): Promise<boolean> {
  const stage = await loadStage(db, stageId);
  if (
    stage === null ||
    stage.version !== input.stageVersion ||
    entry.revision !== input.revision ||
    entry.fit !== input.fit ||
    (entry.mappingId !== null && entry.mappingId !== input.mapping?.id)
  )
    return false;
  let marks: RehearsalRecord["mapping"] = null;
  if (input.mapping !== null) {
    const { id, revision } = input.mapping;
    const row = await db
      .prepare(
        `SELECT mapping FROM cast_mappings
          WHERE id = ? AND stage_id = ? AND revision = ?`
      )
      .bind(id, stageId, revision)
      .first<{ mapping: string }>();
    const mapping =
      row === null ? null : parseCastMapping(JSON.parse(row.mapping));
    if (mapping === null) return false;
    marks = { id, ...(await marksOf(mapping)) };
  }
  const record: RehearsalRecord = {
    at: Date.now(),
    revision: entry.revision,
    stage: stage.id,
    stageVersion: stage.version,
    stageShapeVersion: stage.shapeVersion,
    fit: entry.fit,
    mapping: marks,
  };
  // 読んでから書くまでの間の出し直しは、版の違いとして次に読んだときに出る。
  const { meta } = await db
    .prepare(
      `UPDATE studio_entries
          SET rehearsal = json_set(coalesce(rehearsal, '{}'), '$.' || ?, json(?))
        WHERE collection_id = ? AND sketch_id = ?`
    )
    .bind(input.place, JSON.stringify(record), collectionId, entry.sketchId)
    .run();
  return meta.changes > 0;
}
