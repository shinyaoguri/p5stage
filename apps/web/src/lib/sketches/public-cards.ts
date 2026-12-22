import { cachedData } from "../http/read-cache";
import { toSketchCards } from "./card";
import type { PageCursor } from "./page-cursor";
import { listPublicSketches, listPublicSketchesByTag } from "./store";

// 一覧の先頭だけを共有する。クエリ・Cookie や任意のページ送りをキーに含めない。
// ライブを見せるか (#1182) は環境と人で変わるので、キーに含めて分ける。
// 公開カードと次の位置だけを残し、作品の内部状態・編集途中の版は保存しない。
export function publicCards(
  db: D1Database,
  origin: string | null,
  showLive: boolean,
  limit: number,
  before: PageCursor | null = null,
  tag: string | null = null
) {
  const load = async () => {
    const page =
      tag === null
        ? await listPublicSketches(db, limit, before)
        : await listPublicSketchesByTag(db, tag, limit, before);
    return {
      cards: toSketchCards(page.items, origin, showLive),
      next: page.next,
    };
  };
  if (before !== null) return load();
  const key = encodeURIComponent(
    JSON.stringify([origin, showLive, limit, tag])
  );
  return cachedData("cards/" + key, load);
}
