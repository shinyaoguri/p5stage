/**
 * 作品の閲覧数 (#201 / ADR 0033 の決定 3・4・6)。
 *
 * - `POST` — 「作品が数秒動いた」の知らせ (beacon)。作品ページが `sendBeacon` で送る
 * - `GET`  — 作者から見た閲覧数 `{ views }`。**作者にしか答えない**
 *
 * どちらもキャッシュさせない。beacon は毎回 Worker に届かないと数えられず、閲覧数は
 * 作者にしか見せない値なので共有キャッシュに載せられない。
 *
 * **beacon は D1 に書かない** (ADR 0025 の決定 3)。Analytics Engine に 1 点書くだけで、
 * 数は日次の Cron が D1 へ集計する (`lib/sketches/view-fold.ts`)。読むのは作品 1 行と、
 * cookie を持つ人のセッション (作者本人を数えないため) だけ。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
} from "../../../../lib/http/api";
import {
  AuthConfigError,
  currentSession,
} from "../../../../lib/session/context";
import { liveSeenBy } from "../../../../lib/live/release";
import { isSketchId } from "../../../../lib/sketches/id";
import { getSketch } from "../../../../lib/sketches/store";
import { visitorHash } from "../../../../lib/sketches/view-visitor";
import {
  isLikelyBot,
  planView,
  viewDayKey,
} from "../../../../lib/sketches/views";
import { getViewCountForOwner } from "../../../../lib/sketches/views-store";

export const prerender = false;

function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

/** beacon の応答。数えたかどうかは返さない (送り手は応答を読まない)。 */
function accepted(): Response {
  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "no-store" },
  });
}

/** ログインしている人の数値 ID。していなければ (確かめられなければ) `null`。 */
async function viewerId(request: Request, now: number): Promise<number | null> {
  try {
    // cookie が無ければ D1 を引かずに返る。閲覧の大半はここで終わる。
    const session = await currentSession(request, now);
    return session === null ? null : session.user.id;
  } catch (error) {
    // 設定が足りない環境では誰がログインしているかを確かめられない。未ログインとして扱う。
    if (error instanceof AuthConfigError) return null;
    throw error;
  }
}

/**
 * Analytics Engine に 1 点書く。
 *
 * - index は作品 ID。AE が正確に数えられるのは index の列だけで、間引きも index ごとに
 *   掛かる (閲覧の多い作品が、少ない作品の点を押し出さない)
 * - blob は重複を見分けるハッシュ (`view-visitor.ts`)。生の IP は残さない
 *
 * **失敗しても閲覧を壊さない。** ハッシュの鍵が無い・バインディングが無いときは
 * 書かずに返す (数えられないだけ)。`writeDataPoint` は応答を待たない。
 */
async function record(
  request: Request,
  sketchId: string,
  now: number
): Promise<void> {
  const values = env as unknown as Record<string, string | undefined>;
  const secret = values.GITHUB_CLIENT_SECRET;
  // Beta は本番と同じ secret を持つが、集計先は持たない (ADR 1214)。
  if (!secret || values.SKETCH_VIEWS === undefined) return;

  const visitor = await visitorHash(secret, {
    day: viewDayKey(now),
    sketchId,
    ip: request.headers.get("CF-Connecting-IP") ?? "",
    userAgent: request.headers.get("User-Agent") ?? "",
  });
  try {
    env.SKETCH_VIEWS.writeDataPoint({ indexes: [sketchId], blobs: [visitor] });
  } catch (error) {
    console.error("閲覧を Analytics Engine に書けませんでした", error);
  }
}

export const POST: APIRoute = async ({ params, request, url }) => {
  // 実行環境 (same-site の別オリジン) で動く他者のコードから数を足せないようにする。
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  // 名乗っているクローラは D1 を引く前に返す。
  const userAgent = request.headers.get("User-Agent");
  if (isLikelyBot(userAgent)) return accepted();

  const now = Date.now();
  // tombstone は「無い」扱い (getSketch が引かない)。
  const sketch = await getSketch(env.DB, id);
  const plan = planView(
    sketch && (await liveSeenBy(request, sketch)),
    await viewerId(request, now),
    userAgent
  );
  if (plan.kind === "not_found") return notFound();
  if (plan.kind === "count") await record(request, id, now);

  return accepted();
};

export const GET: APIRoute = async ({ params, request }) => {
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  // 無い作品も、他人の作品も同じ 404 (数があることも、作品があることも漏らさない)。
  const views = await getViewCountForOwner(env.DB, id, auth.session.user.id);
  if (views === null) return notFound();

  return Response.json(
    { views },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
