/**
 * ライブのリアクションの受け付けを切り替える (#206 / ADR 0039)。
 *
 * - `PUT` `{ "enabled": boolean }` — 作品ごとの設定を書き、同期チャネルに知らせる
 *
 * 書けるのは**作者本人だけ**。他人の作品・無い作品・削除した作品は同じ 404 (存在を
 * 漏らさない)。応答は人ごとの操作の結果なので `no-store`。
 *
 * 設定は D1 (`sketches.live_reactions`) が持ち、Durable Object は突き合わせのたびに
 * 読み直す。ここは書いた後に DO へ「読み直して」と頼むだけで、値は渡さない
 * (`SketchChannel.refreshReactions`)。ライブにできない作品 (限定公開・未保存・凍結) は
 * 誰も繋いでいないので DO を起こさない — 次にライブが始まるとき、作者が繋いだ時点の
 * 突き合わせで読まれる。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../../../lib/http/api";
import { setLiveReactions } from "../../../../../lib/live/presence-store";
import { readReactionsToggle } from "../../../../../lib/live/reactions";
import { liveAccess, liveUnavailable } from "../../../../../lib/live/release";
import { isSketchId } from "../../../../../lib/sketches/id";

export const prerender = false;

/** 見つからない。**他人のものだった場合もこれを返す** (存在を漏らさない)。 */
function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

export const PUT: APIRoute = async ({ request, url, params }) => {
  // 状態を変えるので、書き込み系のエンドポイントと同じ守りを通す (ADR 0008)。
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;
  const enabled = readReactionsToggle(parsed.body);
  if (enabled === null) {
    return jsonError(400, "invalid_input", "enabled は true か false です");
  }

  // 受け付けを切るのは狭める操作なので、配信の段階が戻っていても通す (#1182)。
  if (enabled && !liveAccess(request, auth.session).broadcast) {
    return liveUnavailable();
  }

  const written = await setLiveReactions(
    env.DB,
    id,
    auth.session.user.id,
    enabled
  );
  if (written === null) return notFound();

  if (written.broadcastable) {
    // 待つ。応答が返った時点で、開いている作品ページのボタンも出入りしている
    // ようにする (作者が切り替えた手応えと揃う)。届かなくても失敗にはしない —
    // D1 には書けていて、DO は次の突き合わせ (alarm の起床・作者の繋ぎ直し) で読み直す。
    try {
      const channel = env.SKETCH_CHANNEL;
      await channel.get(channel.idFromName(id)).refreshReactions();
    } catch (error) {
      console.error("live: 受け付けの切り替えを知らせられませんでした", error);
    }
  }

  return Response.json(
    { liveReactions: enabled },
    { headers: { "Cache-Control": "no-store" } }
  );
};
