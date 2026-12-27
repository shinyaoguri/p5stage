/**
 * コレクションに指定したステージ (#1432 / ADR 1432)。
 *
 * ステージの持ち主と公開範囲は、指定しても変わらない。限定公開のステージの名前とリンクは、
 * 雛形 (ADR 0058) と同じく所属者にだけ出す。
 */

import type { StudioRole } from "./studio";

/** コレクションのページに出す、指定されたステージ。 */
export type CollectionStage =
  | {
      readonly kind: "stage";
      readonly id: string;
      readonly name: string;
      readonly owner: string;
    }
  /** 指定した後にステージが消えた。 */
  | { readonly kind: "gone"; readonly id: string };

interface StageRow {
  readonly id: string;
  readonly name: string;
  readonly visibility: string;
  readonly owner: string;
}

/**
 * 指定されたステージを、見る人に出してよい形で引く。出さないときは null。
 *
 * 消えたことも、限定公開だったかもしれないステージの話なので所属者にしか言わない。
 */
export async function loadCollectionStage(
  db: D1Database,
  stageId: string | null,
  role: StudioRole | null
): Promise<CollectionStage | null> {
  if (stageId === null) return null;
  const row = await db
    .prepare(
      `SELECT s.id, s.name, s.visibility, u.login AS owner
         FROM stages s JOIN users u ON u.id = s.owner_id
        WHERE s.id = ?`
    )
    .bind(stageId)
    .first<StageRow>();
  if (row === null) return role === null ? null : { kind: "gone", id: stageId };
  if (row.visibility !== "public" && role === null) return null;
  return { kind: "stage", id: row.id, name: row.name, owner: row.owner };
}

/**
 * 主催が入れたステージを確かめる。指定できなければ false。
 *
 * 指定できるのは、ページを開けるステージ (公開・URL を知っている限定公開)。ID を知っていれば
 * 開けるので、行があるかだけを見る。`keep` は今の指定で、保つだけなら確かめ直さない
 * (ステージが消えた後も、締切などを直せるように)。
 */
export async function stageAssignable(
  db: D1Database,
  stageId: string | null,
  keep: string | null
): Promise<boolean> {
  if (stageId === null || stageId === keep) return true;
  const row = await db
    .prepare("SELECT 1 AS found FROM stages WHERE id = ?")
    .bind(stageId)
    .first();
  return row !== null;
}

/** コレクションに今指定されているステージ。無ければ null。 */
export async function getCollectionStageId(
  db: D1Database,
  studioId: string,
  collectionId: string
): Promise<string | null> {
  const row = await db
    .prepare(
      "SELECT stage_id FROM studio_collections WHERE id = ? AND studio_id = ?"
    )
    .bind(collectionId, studioId)
    .first<{ stage_id: string | null }>();
  return row?.stage_id ?? null;
}
