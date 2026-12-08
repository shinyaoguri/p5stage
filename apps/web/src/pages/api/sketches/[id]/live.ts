/**
 * 同期配信の購読エンドポイント (Phase 4-2 / ADR 0017)。
 *
 * 作品を開いている閲覧者が、作者の保存で版が進んだことを受け取るための WebSocket。
 * ここがやるのは「誰に開くか」を決めることだけで、配るのは Durable Object。
 *
 * **ログインは要らない。** 引くキーは sketchId で、これは作品ページを開ける条件と
 * 同じ (要件 3.4)。`unlisted` は「URL を知る人は見られる」という約束なので、
 * 購読の入口にだけ別の強度を要求しても守るものが増えない。
 *
 * **ログインしていれば、リアクションの送り主として名乗らせる** (#206 / ADR 0039)。
 * ライブにできる作品 (公開) で cookie が付いていれば、ここでセッションを確かめ、利用者 ID・
 * login・アバターを Durable Object へ渡す (`viewerChannelUrl`)。DO はその接続から来た
 * リアクションにこの名前を付けて配る。**閲覧者から送り主を名乗らせない** — 宛先は
 * ここで作り直し、外から来た URL (クエリを含む) は DO へ渡さない。
 *
 * 資格情報は preview オリジンへ渡らない (ADR 0007 / 0008)。購読するのは**本体側**で、
 * ランナーはこのエンドポイントを知らない。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { jsonError, rejectForeignOrigin } from "../../../../lib/http/api";
import { canBroadcast } from "../../../../lib/live/presence";
import {
  reactionSenderFor,
  viewerChannelUrl,
  type ReactionSender,
} from "../../../../lib/live/reactions";
import { currentSession } from "../../../../lib/session/context";
import { isSketchId } from "../../../../lib/sketches/id";
import type { Sketch } from "../../../../lib/sketches/sketch";
import { getSketch } from "../../../../lib/sketches/store";

export const prerender = false;

/** 見つからない。**他人のものだった場合もこれを返す** (存在を漏らさない)。 */
function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

/**
 * この接続の送り主 (#206)。送れない接続なら null。
 *
 * セッションを引くのは**ライブにできる作品のときだけ** (限定公開の作品はライブにならないので
 * リアクションも無い)。引けなかったとき (設定の不備・D1 の失敗) は送り主なしで繋ぐ —
 * 見ることまで止める理由は無い。
 */
async function senderFor(
  request: Request,
  sketch: Sketch
): Promise<ReactionSender | null> {
  if (!canBroadcast(sketch)) return null;
  try {
    const session = await currentSession(request, Date.now());
    return reactionSenderFor(sketch, session?.user ?? null);
  } catch (error) {
    console.error("live: セッションを確かめられませんでした", error);
    return null;
  }
}

export const GET: APIRoute = async ({ request, url, params }) => {
  if (request.headers.get("Upgrade") !== "websocket") {
    return jsonError(
      426,
      "upgrade_required",
      "このエンドポイントは WebSocket でのみ使えます"
    );
  }

  // 読み取りしかしないエンドポイントだが、出どころは確かめる。**他サイトに埋め込まれた
  // 作品ページから購読されると、こちらの Durable Object が起こされる** —
  // 状態は変わらなくても費用は動くので、書き込み系と同じ守りを通す (ADR 0008)。
  // リアクションを送れるようになった今は、他サイトから利用者の名前で送らせない
  // 守りでもある (#206)。
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  // 存在しない作品にチャネルを開かない。開くと、当てずっぽうの ID を並べるだけで
  // Durable Object をいくつでも作れてしまう。
  const sketch = await getSketch(env.DB, id);
  if (sketch === null) return notFound();

  // 宛先だけを作り直して渡す。ヘッダ (Upgrade など) は元の要求のまま。
  const sender = await senderFor(request, sketch);
  const channel = env.SKETCH_CHANNEL;
  return channel
    .get(channel.idFromName(id))
    .fetch(new Request(viewerChannelUrl(sender), request));
};
