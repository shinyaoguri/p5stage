/**
 * 上演中の自分の作品の保存を受け取る WebSocket (#1422 / ADR 0119 決定 7「手元の同期」)。
 *
 * 作者本人だけがつなげる。編集の途中の版も届くので、他人の作品なら公開中でも断る (他人には
 * `/api/sketches/<id>/live` があり、作者がライブ中のときだけ途中の版が流れる)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { requirePerformableWork } from "../../../../../lib/cast/work-access";
import { jsonError, rejectForeignOrigin } from "../../../../../lib/http/api";
import {
  LIVE_BUSY_CODE,
  LIVE_UNAVAILABLE_REASON,
} from "../../../../../lib/live/message";
import {
  OWN_WINDOW_CHANNEL_URL,
  knowsOwnWindows,
} from "../../../../../lib/live/own-window";
import { refuse } from "../../../../../lib/live/refuse";

export const prerender = false;

export const GET: APIRoute = async ({ params, request, url }) => {
  if (request.headers.get("Upgrade") !== "websocket") {
    return jsonError(
      426,
      "upgrade_required",
      "このエンドポイントは WebSocket でのみ使えます"
    );
  }
  // WebSocket に CORS は無い。よそのページから途中の版を読まれないよう、出どころを確かめる。
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const found = await requirePerformableWork(request, params.id ?? "");
  if ("response" in found) return found.response;
  if (found.session === null) {
    return jsonError(401, "unauthorized", "ログインが必要です");
  }
  if (!found.work.own) {
    return jsonError(
      403,
      "own_work_only",
      "書き換えを受け取れるのは自分の作品だけです"
    );
  }

  const namespace = env.SKETCH_CHANNEL;
  const channel = namespace.get(namespace.idFromName(found.work.id));
  if (!(await knowsOwnWindows(channel))) {
    return refuse(LIVE_BUSY_CODE, LIVE_UNAVAILABLE_REASON);
  }
  return channel.fetch(new Request(OWN_WINDOW_CHANNEL_URL, request));
};
