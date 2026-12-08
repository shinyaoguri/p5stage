/**
 * 開いたままの一覧から、終わったライブの印を外す判断 (#428 / ADR 0037 の追記)。
 *
 * 一覧のカードの「ライブ」は HTML を描いた時点の値なので、ページを開いたままだと作者が
 * エディタを閉じても残り続ける。一覧のスクリプト (`scripts/ui/live-marks.ts`) が
 * ライブ中の作品 ID (`/api/sketches/live`) を時々引き、**もう無い作品の印を外す**。
 *
 * ここには D1 にも DOM にも触らない純ロジックだけを置く。応答を作る側 (API) と
 * 読む側 (一覧のスクリプト) が同じ形をここから使う。
 *
 * **外すだけで、付けはしない。** 付けるにはライブでないカードにも作品 ID と印の置き場が
 * 要り、再読み込みすれば出るものを増やす意味が薄い。
 */

/** ライブ中の作品 ID を返すエンドポイント。 */
export const LIVE_SKETCH_IDS_PATH = "/api/sketches/live";

/**
 * 1 回の応答に載せる ID の上限。
 *
 * 超えたら応答は `complete: false` になり、一覧は何も外さない — 載っていない ID が
 * 「終わった」のか「載り切らなかった」のか区別できないため。同時にこれだけ配信される
 * 頃には、ID の一覧で返す形そのものを考え直す。
 */
export const LIVE_SKETCH_IDS_LIMIT = 500;

/** `/api/sketches/live` の応答。 */
export interface LiveSketchIds {
  /** ライブ中の公開作品の ID。 */
  readonly ids: readonly string[];
  /** ライブ中の作品をすべて載せたか。false なら、載っていない ID から何も言えない。 */
  readonly complete: boolean;
}

/**
 * 応答を作る。`ids` は上限より 1 件多く引いた結果を渡す (超えたかを見分けるため)。
 */
export function liveSketchIdsBody(
  ids: readonly string[],
  limit: number = LIVE_SKETCH_IDS_LIMIT
): LiveSketchIds {
  return { ids: ids.slice(0, limit), complete: ids.length <= limit };
}

/** 応答の形を確かめる。形が違えば null (何も外さない方に倒す)。 */
function parseLiveSketchIds(body: unknown): LiveSketchIds | null {
  if (typeof body !== "object" || body === null) return null;
  const { ids, complete } = body as Record<string, unknown>;
  if (typeof complete !== "boolean") return null;
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
    return null;
  }
  return { ids, complete };
}

/**
 * 印の付いた作品 ID のうち、外すものを返す。
 *
 * 迷ったら外さない。印が残るのは再読み込みまでの間の古さで済むが、配信中の作品から
 * 印を外すと「ライブ」が嘘になる。
 *
 * - 応答の形が違う → 外さない
 * - 応答が載り切っていない (`complete: false`) → 外さない
 * - それ以外 → 応答に無い ID を外す
 */
export function marksToClear(
  markedIds: Iterable<string>,
  body: unknown
): Set<string> {
  const response = parseLiveSketchIds(body);
  if (response === null || !response.complete) return new Set();
  const live = new Set(response.ids);
  const clear = new Set<string>();
  for (const id of markedIds) {
    if (!live.has(id)) clear.add(id);
  }
  return clear;
}
