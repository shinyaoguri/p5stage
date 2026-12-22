/**
 * プロフィールの見出しに置く作品を、本人が見る・選ぶ・外す (#493 / ADR 0073 決定 4)。
 *
 * - `GET` … いまの選択 (`sketchId`)・いま出せているか (`shown`)・選べる候補 (`candidates`)。
 *   選ぶダイアログ (`scripts/ui/profile-headline.ts`) が開くときに引く
 * - `PUT` … 本文は `{ sketchId }`。null なら外す。選べるのは本人の、誰でも開ける公開作品だけで、
 *   そうでなければ 404 (他人の作品・限定公開・無い ID を区別しない — ADR 0035 の決定 3)。
 *   応答の `headline` は新しい帯の値 (`HeadlineView`。外したら null) で、ダイアログはこれで
 *   プロフィールの帯をその場で差し替える
 *
 * プロフィールのページは共有キャッシュ (`s-maxage=60`) に載るので、ほかの人に変わって見える
 * までは最大 60 秒かかる。応答はどれも本人のものなので共有キャッシュに載せない。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { assetsOrigin } from "../../../../lib/assets/delivery-origin";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../../lib/http/api";
import { liveAccess } from "../../../../lib/live/release";
import {
  getHeadlineChoice,
  HeadlineInputError,
  listHeadlineCandidates,
  loadHeadlineView,
  parseHeadlineBody,
  setProfileHeadline,
} from "../../../../lib/users/headline";

export const prerender = false;

const PRIVATE = { "Cache-Control": "private, no-store" };

export const GET: APIRoute = async ({ request }) => {
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const userId = auth.session.user.id;

  const [choice, candidates] = await Promise.all([
    getHeadlineChoice(env.DB, userId),
    listHeadlineCandidates(env.DB, userId),
  ]);
  return Response.json(
    { sketchId: choice.sketchId, shown: choice.shown, candidates },
    { headers: PRIVATE }
  );
};

export const PUT: APIRoute = async ({ request, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const userId = auth.session.user.id;

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;

  let sketchId: string | null;
  try {
    sketchId = parseHeadlineBody(parsed.body);
  } catch (error) {
    if (error instanceof HeadlineInputError) {
      return jsonError(400, "invalid_input", error.message);
    }
    throw error;
  }

  const updated = await setProfileHeadline(env.DB, userId, sketchId);
  if (sketchId !== null && !updated) {
    return jsonError(404, "not_found", "選べる作品が見つかりません");
  }

  const headline = await loadHeadlineView(
    env.DB,
    userId,
    assetsOrigin(),
    liveAccess(request, auth.session).view
  );
  return Response.json({ sketchId, headline }, { headers: PRIVATE });
};
