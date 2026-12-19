import { listStagePage } from "../stages/store";
import { MIN_SHELF_CARDS } from "./tag-shelves";

/** 公開一覧の先頭から 4 件。そろうまで見出し・リンク・案内だけを残す (ADR 0155)。 */
export async function loadStageShelf(db: D1Database) {
  const { items } = await listStagePage(db, undefined, null, MIN_SHELF_CARDS);
  return items.length < MIN_SHELF_CARDS ? null : items;
}
