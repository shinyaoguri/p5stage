/**
 * エディタから作品を出すときの出し先の候補 (#277 / ADR 0059)。
 *
 * `GET /api/studios/submit-targets?sketch=<作品 ID>`。自分が所属していて受付を閉じていない
 * スタジオの、出せるコレクションを、スタジオごとにまとめて返す (準備中のコレクションは主催に
 * だけ)。`sketch` を渡すと、その作品をそこへ出しているか・出した版より新しい保存があるかを
 * 添える (`submitTargetState`)。保存前の作品は `sketch` を省く。
 *
 * エディタから出せるのは自分の作品だけ (#277 の決定 3)。`sketch` が自分の作品でなければ
 * (削除した作品も) 404 — 存在を漏らさない。人ごとの値なので `private, no-store`。
 * 読むだけなので利用規約への同意は求めない (出すエンドポイントの POST が求める)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { jsonError, requireSession } from "../../../lib/http/api";
import { canUseOperation } from "../../../lib/release/access";
import { latestSavedRevision } from "../../../lib/sketches/archive";
import { isSketchId } from "../../../lib/sketches/id";
import { getSketch } from "../../../lib/sketches/store";
import { studioUnavailable } from "../../../lib/studios/release";
import { listSubmitTargets } from "../../../lib/studios/store";
import { groupSubmitTargets } from "../../../lib/studios/submit-target";

export const prerender = false;

export const GET: APIRoute = async ({ request, url }) => {
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.participate");
  if (closed !== null) return closed;
  const userId = auth.session.user.id;

  const requested = url.searchParams.get("sketch");
  let currentRevision: string | null = null;
  if (requested !== null) {
    if (!isSketchId(requested)) {
      return jsonError(404, "not_found", "作品が見つかりません");
    }
    const sketch = await getSketch(env.DB, requested);
    if (sketch === null || sketch.ownerId !== userId) {
      return jsonError(404, "not_found", "作品が見つかりません");
    }
    // 出すときに固定する版と同じもの (`entries/index.ts`) と比べる (#1188)。
    currentRevision = await latestSavedRevision(env.DB, sketch);
  }

  // ステージを提供していない環境では、ステージに映す回だと言わない (#1111)。
  const stages = canUseOperation(request, auth.session, { kind: "stage.view" });
  const rows = (await listSubmitTargets(env.DB, userId, requested)).map(
    (row) => ({ ...row, stageName: stages ? row.stageName : null })
  );
  const targets = groupSubmitTargets(rows, currentRevision, Date.now());
  // 主催の出し先はピックで、主催の操作を提供していない環境では置けない (#1172)。
  const hosting =
    studioUnavailable(request, auth.session, "studio.host") === null;
  return Response.json(
    { studios: targets.filter(({ kind }) => hosting || kind === "entry") },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
