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
 * スタジオに結び付いた作品なら、ここでセッションと結び付き (`studioTieFor`) を確かめ、
 * 宛先に印を書く。コレクションの「作業中を見せ合う」(#859) で自動の回が立っている公開作品も
 * 同じ。見せ合うコレクションで結び付いているかも印にする (自動の回はその人にだけ配る)。
 * URL を知るだけの人も繋げるが、DO はその人に編集中の版もライブ中であることも流さない。
 *
 * 資格情報は preview オリジンへ渡らない (ADR 0007 / 0008)。購読するのは**本体側**で、
 * ランナーはこのエンドポイントを知らない。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { jsonError, rejectForeignOrigin } from "../../../../lib/http/api";
import {
  LIVE_BUSY_CODE,
  LIVE_UNAVAILABLE_REASON,
} from "../../../../lib/live/message";
import {
  canBroadcast,
  canStudioBroadcast,
  canStudioShare,
} from "../../../../lib/live/presence";
import {
  reactionSenderFor,
  viewerChannelUrl,
  type ReactionSender,
} from "../../../../lib/live/reactions";
import { refuse } from "../../../../lib/live/refuse";
import {
  judgingEnvironment,
  liveViewerAccess,
  type LiveAccess,
} from "../../../../lib/live/release";
import { currentSession } from "../../../../lib/session/context";
import type { ActiveSession } from "../../../../lib/session/store";
import { isSketchId } from "../../../../lib/sketches/id";
import type { Sketch } from "../../../../lib/sketches/sketch";
import { getSketch } from "../../../../lib/sketches/store";
import {
  NO_STUDIO_TIE,
  studioTieFor,
  type StudioTie,
} from "../../../../lib/studios/live-tie";

export const prerender = false;

/** 見つからない。**他人のものだった場合もこれを返す** (存在を漏らさない)。 */
function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

/**
 * この閲覧者の結び付きを確かめるか (#858 / #859 / ADR 0131)。
 *
 * - **限定公開の作品** (スタジオのライブにできる — `canStudioBroadcast`) は、今ライブ中かを問わず
 *   確かめる。繋いだ後にライブが始まっても、DO がこの印を見て配る (段階 1 のまま)
 * - **公開作品**は、コレクションの「作業中を見せ合う」で自動の回が立ちうる (`canStudioShare`) が、
 *   **旗が立っているときだけ**確かめる。公開作品の閲覧者は多いので、ログインした閲覧者の全員に
 *   スタジオの表を引かせない。旗が立つ前から開いていた所属者には、開き直すまで届かない
 */
function needsTie(sketch: Sketch): boolean {
  return (
    canStudioBroadcast(sketch) ||
    (canStudioShare(sketch) && sketch.studioLiveSince !== null)
  );
}

/**
 * この接続の送り主 (#206) と、スタジオのライブの結び付き (#858 / #859)。
 *
 * セッションを引くのは、送り主か結び付きが要る作品のときだけで、1 回にまとめる。送り主は
 * **ライブにできる作品 (公開) のときだけ** (限定公開の作品の外へのライブは無いのでリアクションも
 * 無い)。結び付きは `needsTie` のときだけ。作者本人は作者用の接続で受けるので結び付きの印を
 * 付けない。スタジオの閲覧を提供していなければ、所属を理由に見せるものが無いので確かめない
 * (#1182)。引けなかったとき (設定の不備・D1 の失敗) は送り主も結び付きも無しで繋ぐ —
 * 見ることまで止める理由は無く、見せない側に倒れる。
 */
async function viewerOf(
  request: Request,
  sketch: Sketch,
  access: LiveAccess
): Promise<{
  readonly sender: ReactionSender | null;
  readonly tie: StudioTie;
}> {
  const wantsSender = canBroadcast(sketch);
  const wantsTie = access.studioView && needsTie(sketch);
  if (!wantsSender && !wantsTie) return { sender: null, tie: NO_STUDIO_TIE };
  let user: ActiveSession["user"] | null;
  try {
    user = (await currentSession(request, Date.now()))?.user ?? null;
  } catch (error) {
    console.error("live: セッションを確かめられませんでした", error);
    return { sender: null, tie: NO_STUDIO_TIE };
  }
  const sender = wantsSender ? reactionSenderFor(sketch, user) : null;
  if (!wantsTie || user === null || user.id === sketch.ownerId) {
    return { sender, tie: NO_STUDIO_TIE };
  }
  try {
    return { sender, tie: await studioTieFor(env.DB, sketch, user.id) };
  } catch (error) {
    console.error("live: スタジオの所属を確かめられませんでした", error);
    return { sender, tie: NO_STUDIO_TIE };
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

  // 視聴を提供していなければ、作品を引く前に断る (#1182)。4xx でなく close code で断るのは、
  // 開いたままの画面に繋ぎ直しをやめさせるため (`refuse`)。
  const access = await liveViewerAccess(request);
  if (!access.view) return refuse(LIVE_BUSY_CODE, LIVE_UNAVAILABLE_REASON);

  // 存在しない作品にチャネルを開かない。開くと、当てずっぽうの ID を並べるだけで
  // Durable Object をいくつでも作れてしまう。
  const sketch = await getSketch(env.DB, id);
  if (sketch === null) return notFound();

  // 宛先だけを作り直して渡す。ヘッダ (Upgrade など) は元の要求のまま。
  const { sender: viewer, tie } = await viewerOf(request, sketch, access);
  const sender =
    viewer === null ? null : { ...viewer, environment: judgingEnvironment() };
  const channel = env.SKETCH_CHANNEL;
  return channel
    .get(channel.idFromName(id))
    .fetch(new Request(viewerChannelUrl(sender, tie), request));
};
