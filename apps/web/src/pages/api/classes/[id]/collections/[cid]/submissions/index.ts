/**
 * 作品をコレクションに出す / 出し直す (#207 / ADR 0035)。
 *
 * 本文は `{ sketch }` — 作品 ID か、このサイトの作品の URL (`parseSketchReference`)。
 * 学生は自分の作品を「提出」として、教員は誰の作品でも「例」として置く。
 * 何を許すかは `access.ts` の `canSubmit` が決め、`upsertSubmission` が SQL の条件で
 * 最後の線を守る。出し直しは提出時刻と版の上書き (締切後なら Late になる)。
 *
 * 断り方:
 * - 所属していない・学生に準備中のコレクション・URL のクラスと食い違う → 404
 *   (存在を漏らさない — ADR 0035 の決定 3)
 * - 作品が無い・保存前・他人の作品を学生が出す → 400 / 403 で理由を言う
 * - 終了したクラス・既に別の種類 (例 / 提出) で置かれている → 409
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { canSubmit, isLate } from "../../../../../../../lib/classes/access";
import { isClassId } from "../../../../../../../lib/classes/id";
import {
  ClassInputError,
  parseSketchReference,
} from "../../../../../../../lib/classes/input";
import {
  getSubmitContext,
  upsertSubmission,
} from "../../../../../../../lib/classes/store";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
  requireTermsAccepted,
} from "../../../../../../../lib/http/api";
import { getSketch } from "../../../../../../../lib/sketches/store";

export const prerender = false;

function notFound(): Response {
  return jsonError(404, "not_found", "コレクションが見つかりません");
}

export const POST: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const userId = auth.session.user.id;

  const terms = await requireTermsAccepted(auth.session);
  if ("response" in terms) return terms.response;

  const id = params.id ?? "";
  const cid = params.cid ?? "";
  if (!isClassId(id) || !isClassId(cid)) return notFound();

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;
  const reference =
    typeof parsed.body === "object" && parsed.body !== null
      ? (parsed.body as Record<string, unknown>).sketch
      : undefined;

  let sketchId: string;
  try {
    sketchId = parseSketchReference(reference, url.origin);
  } catch (error) {
    if (error instanceof ClassInputError) {
      return jsonError(400, "invalid_input", error.message);
    }
    throw error;
  }

  const context = await getSubmitContext(env.DB, cid, userId);
  if (context === null || context.classId !== id) return notFound();

  const sketch = await getSketch(env.DB, sketchId);
  if (sketch === null) {
    return jsonError(400, "sketch_not_found", "作品が見つかりません");
  }

  const decision = canSubmit(
    context.role,
    userId,
    {
      classArchivedAt: context.classArchivedAt,
      collectionDraft: context.collectionDraft,
    },
    { ownerId: sketch.ownerId, currentRevision: sketch.currentRevision }
  );
  if (!decision.allowed) {
    switch (decision.reason) {
      case "not_member":
      case "not_visible":
        return notFound();
      case "archived":
        return jsonError(409, "archived", "終了したクラスには提出できません");
      case "not_owner":
        return jsonError(403, "not_owner", "自分の作品だけを提出できます");
      case "not_saved":
        return jsonError(
          400,
          "not_saved",
          "保存していない作品は提出できません。エディタで保存してください"
        );
    }
  }

  const now = Date.now();
  // canSubmit が通した作品は保存済み (版がある)。
  const revision = sketch.currentRevision ?? "";
  const written = await upsertSubmission(
    env.DB,
    {
      collectionId: cid,
      sketchId,
      submittedBy: userId,
      revision,
      kind: decision.kind,
    },
    now
  );
  if (!written) {
    return jsonError(
      409,
      "kind_conflict",
      decision.kind === "example"
        ? "この作品は学生の提出として置かれています。例にはできません"
        : "この作品は教員が例として置いています。提出し直すには教員に外してもらってください"
    );
  }

  return Response.json(
    {
      kind: decision.kind,
      revision,
      late: decision.kind === "submission" && isLate(now, context.deadlineAt),
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
