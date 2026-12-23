/**
 * 作者として同期チャネルに繋ぐエンドポイント (#205 / ADR 0037)。
 *
 * エディタが自分の作品を開いている間 (公開範囲を問わない)、ここへ WebSocket を
 * 繋ぎっぱなしにする (在席)。**ライブはその上で作者が「ライブを始める」を選んでいる間**
 * (#691 / ADR 0108)。選択は繋いだ後にこの接続で送られ、Durable Object がライブの
 * 始まりと終わりを D1 (`sketches.live_since`) へ書き戻す。
 *
 * 閲覧者のエンドポイント (`../live.ts`) と分けてある。あちらはログイン不要で、
 * セッションを引かない。同じエンドポイントでセッションから作者を見分ける形にすると、
 * **作者が自分の作品ページを眺めているだけでライブ中になる** — ライブ中は
 * 「エディタで開いている間」であって、作者がどこかで見ている間ではない。
 *
 * ここがやるのは「誰を作者として通すか」を決めることだけ。DO は Worker からしか
 * 届かないので、**所有者の確認はここ 1 か所**で済ませ、DO へは宛先を書き換えて渡す
 * (`AUTHOR_CHANNEL_URL`)。確かめるのは繋ぐときの 1 回で、繋いだ後にログアウト
 * しても接続は切れない (ページを離れれば切れる)。
 *
 * **配信の段階 (#1182) では接続を断らない。** 在席は編集の回の区切りにも使うので、始めてよいか
 * だけを宛先に載せ、Durable Object がライブを選んでも始めない側に倒す。
 *
 * 応答はどれもキャッシュに載らない (101 は載らず、断りは `no-store`)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
} from "../../../../../lib/http/api";
import { LIVE_ENDED_CODE } from "../../../../../lib/live/message";
import {
  authorChannelUrl,
  readLiveFrameOffFrom,
  readStudioShareOffFrom,
  canAttend,
} from "../../../../../lib/live/presence";
import { refuse } from "../../../../../lib/live/refuse";
import {
  judgingEnvironment,
  liveAccess,
} from "../../../../../lib/live/release";
import { isSketchId } from "../../../../../lib/sketches/id";
import { getSketch } from "../../../../../lib/sketches/store";

export const prerender = false;

/** 見つからない。**他人のものだった場合もこれを返す** (存在を漏らさない)。 */
function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

export const GET: APIRoute = async ({ request, url, params }) => {
  if (request.headers.get("Upgrade") !== "websocket") {
    return jsonError(
      426,
      "upgrade_required",
      "このエンドポイントは WebSocket でのみ使えます"
    );
  }

  // 状態を変える (ライブのフラグを立てる・在席を知らせる) ので、書き込み系のエンドポイントと同じ守りを
  // 通す (ADR 0008)。実行オリジンで動く他者のコードから、作者をライブ中にさせない。
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  const sketch = await getSketch(env.DB, id);
  if (sketch === null || sketch.ownerId !== auth.session.user.id) {
    return notFound();
  }

  // 未保存・凍結した作品には在席しない。公開範囲は問わない — 在席は作者がエディタで
  // 開いている間を知るためのもので、ライブ (公開作品だけ) はその上で作者が選ぶ
  // (#691 / ADR 0108)。エディタは繋ぎにこないはずだが (`presenceTarget`)、別のタブで
  // 凍結した後などには来うる。ここは DO を起こさないための足切り。
  if (!canAttend(sketch)) {
    return refuse(LIVE_ENDED_CODE, "not attendable");
  }

  // 宛先だけを書き換えて渡す。ヘッダ (Upgrade など) は元の要求のまま。作者がこのタブで
  // 「この回はスタジオに見せない」(#859)・「作業中の画像を撮らない」(#919) を選んでいれば、
  // それだけを宛先に載せ直す。ここで確かめた利用者と、ライブを始めてよいか (#1182) も載せる。
  const access = liveAccess(request, auth.session);
  const channel = env.SKETCH_CHANNEL;
  return channel.get(channel.idFromName(id)).fetch(
    new Request(
      authorChannelUrl(
        readStudioShareOffFrom(request.url),
        readLiveFrameOffFrom(request.url),
        {
          userId: auth.session.user.id,
          mayLive: access.broadcast,
          mayStudioLive: access.studioBroadcast,
          environment: judgingEnvironment(),
        }
      ),
      request
    )
  );
};
