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
 * **スタジオの所属者には、所属者にだけ見せるライブを見せる** (#858 / ADR 0131)。限定公開で
 * スタジオに結び付いた作品なら、ここでセッションと結び付き (`isStudioTiedFor`) を確かめ、
 * 宛先に印を書く。URL を知るだけの人も繋げるが、DO はその人に編集中の版もライブ中であることも
 * 流さない。
 *
 * 資格情報は preview オリジンへ渡らない (ADR 0007 / 0008)。購読するのは**本体側**で、
 * ランナーはこのエンドポイントを知らない。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { jsonError, rejectForeignOrigin } from "../../../../lib/http/api";
import {
  canBroadcast,
  canStudioBroadcast,
} from "../../../../lib/live/presence";
import {
  reactionSenderFor,
  viewerChannelUrl,
  type ReactionSender,
} from "../../../../lib/live/reactions";
import { currentSession } from "../../../../lib/session/context";
import { isSketchId } from "../../../../lib/sketches/id";
import type { Sketch } from "../../../../lib/sketches/sketch";
import { getSketch } from "../../../../lib/sketches/store";
import { isStudioTiedFor } from "../../../../lib/studios/live-tie";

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

/**
 * この閲覧者に、スタジオの所属者にだけ見せるライブ (#858 / ADR 0131) を見せてよいか。
 *
 * 確かめるのは**スタジオのライブにできる作品 (限定公開・書き出し済み・凍結していない) のとき
 * だけ**。今ライブ中かは問わない — 繋いだ後にライブが始まっても、DO がこの印を見て配る。
 * 作者本人は作者用の接続で受けるので、ここでは印を付けない。セッションや D1 を引けなかった
 * ときは所属者として扱わない (見せない側に倒す)。
 */
async function memberFor(request: Request, sketch: Sketch): Promise<boolean> {
  if (!canStudioBroadcast(sketch)) return false;
  try {
    const session = await currentSession(request, Date.now());
    const viewerId = session?.user.id ?? null;
    if (viewerId === null || viewerId === sketch.ownerId) return false;
    return await isStudioTiedFor(env.DB, sketch, viewerId);
  } catch (error) {
    console.error("live: スタジオの所属を確かめられませんでした", error);
    return false;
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
  const [sender, member] = await Promise.all([
    senderFor(request, sketch),
    memberFor(request, sketch),
  ]);
  const channel = env.SKETCH_CHANNEL;
  return channel
    .get(channel.idFromName(id))
    .fetch(new Request(viewerChannelUrl(sender, member), request));
};
