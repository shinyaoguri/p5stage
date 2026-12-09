/**
 * ライブ中の公開作品の ID (#428 / ADR 0037 の追記)。
 *
 * 開いたままの一覧が、終わったライブの「ライブ」の印を外すために時々引く
 * (`scripts/ui/live-marks.ts`)。ログインは要らない — 載るのは一覧・トップの棚に
 * 既に出ている公開作品だけ (`listLiveSketchIds` は棚と同じ条件)。
 *
 * **共有キャッシュに載せる** (`s-maxage=30`)。誰が引いても同じ応答なので、一覧を
 * 開いている人の数によらず、Worker と D1 まで来るのはエッジごとに 30 秒に 1 回程度。
 * D1 は部分インデックス `sketches_live` の、ライブ中の行だけを読む。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  LIVE_SKETCH_IDS_LIMIT,
  liveSketchIdsBody,
} from "../../../lib/live/live-marks";
import { listLiveSketchIds } from "../../../lib/sketches/store";

export const prerender = false;

export const GET: APIRoute = async () => {
  // 上限より 1 件多く引いて、載り切ったかを見分ける。
  const ids = await listLiveSketchIds(env.DB, LIVE_SKETCH_IDS_LIMIT + 1);
  return Response.json(liveSketchIdsBody(ids), {
    headers: { "Cache-Control": "public, max-age=0, s-maxage=30" },
  });
};
