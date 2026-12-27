/**
 * 作品をコレクションに出す / 出し直す (POST — #207 / #282、ADR 0035・0043) と、出された作品の
 * 並べ替え (PUT — #1417。主催だけ)。
 *
 * PUT の本文は `{ order: string[] }` (作品 ID の並び)。含まれない作品は後ろに付き、空なら元の並びに
 * 戻る。主催でない・コレクションが無い・作品が 1 つも無い、はどれも同じ 404。
 *
 * POST の本文は `{ sketch, hideCode? }` — 作品 ID か、このサイトの作品の URL (`parseSketchReference`)。
 * `hideCode` は主催のピックでコードを隠すフラグ (#273 / ADR 0055 の決定 3)。限定公開の作品の
 * ピックにだけ付けられ、それ以外は 400 で理由を言う。
 * メンバーは自分の作品を entry として、主催は誰の作品でも「主催のピック」(pick) として置く。
 * 何を許すかは `access.ts` の `canAddEntry` が決め、`upsertEntry` が SQL の条件で
 * 最後の線を守る。出し直しは出した時刻と版の上書き (締切を過ぎていれば締切後のフラグが付く)。
 *
 * **受け付けた時点で提出済み** (#1188)。時刻は受付の時刻、版は p5stage に保存済みの最後の版で固定し、
 * 作者の Gist に届くのを待たない。届くのが締切の後でも遅刻にはしない。
 *
 * 断り方:
 * - 所属していない・メンバーに準備中のコレクション・URL のスタジオと食い違う → 404
 *   (存在を漏らさない — ADR 0035 の決定 3)
 * - 作品が無い・保存前・他人の作品をメンバーが出す → 400 / 403 で理由を言う
 * - 受付を閉じたスタジオ・既に別の種類 (ピック / 出した作品) で置かれている → 409
 * - メンバーが受付の開始より前 (`not_open`)・締切で受付を止めたコレクションの締切後
 *   (`closed`) に出す・出し直す → 409 (#530 / ADR 0089)
 * - メンバーが 1 人が出せる作品の数の上限に達していて、新しい作品を出す → 409
 *   (`limit_reached`。出し直しは数えない — #531 / ADR 0091)
 * - メンバーが公開作品だけのコレクションに限定公開の作品を出す・出し直す → 409
 *   (`not_public` — #532 / ADR 0092)
 * - 主催が Gist をまとめて取得できるスタジオに、告知を見せていない画面から出す → 409
 *   (`gistCloneNotice` — #446 / ADR 0087)
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
  requireTermsAccepted,
} from "../../../../../../../lib/http/api";
import { isSketchId } from "../../../../../../../lib/sketches/id";
import { latestSavedRevision } from "../../../../../../../lib/sketches/archive";
import type { Sketch } from "../../../../../../../lib/sketches/sketch";
import { hurryRevision } from "../../../../../../../lib/sketches/push-save-flow";
import { getSketch } from "../../../../../../../lib/sketches/store";
import {
  canAddEntry,
  canHideCode,
  type EntryDecision,
  entryExposure,
  isAfterDeadline,
  receivingState,
} from "../../../../../../../lib/studios/access";
import { isStudioId } from "../../../../../../../lib/studios/id";
import {
  StudioInputError,
  parseGistCloneNotice,
  parseHideCode,
  parseSketchReference,
} from "../../../../../../../lib/studios/input";
import { studioUnavailable } from "../../../../../../../lib/studios/release";
import {
  getEntryContext,
  reorderEntries,
  upsertEntry,
  type EntryContext,
} from "../../../../../../../lib/studios/store";

export const prerender = false;

function notFound(): Response {
  return jsonError(404, "not_found", "コレクションが見つかりません");
}

/** 出せるか (`canAddEntry`) を、引いた出し先と作品から決める。 */
function decide(
  context: EntryContext,
  userId: number,
  sketch: Pick<Sketch, "ownerId" | "currentRevision" | "visibility">,
  now: number
): EntryDecision {
  return canAddEntry(
    context.role,
    userId,
    {
      studioArchivedAt: context.studioArchivedAt,
      collectionDraft: context.collectionDraft,
      receiving: receivingState(context, now),
      entryLimit: context.entryLimit,
      ownEntries: context.ownEntries,
      publicOnly: context.publicOnly,
    },
    {
      ownerId: sketch.ownerId,
      currentRevision: sketch.currentRevision,
      entered: context.entered,
      visibility: sketch.visibility,
    }
  );
}

type Refusal = Extract<EntryDecision, { allowed: false }>["reason"];

/** 出せない理由を応答にする。 */
function refusal(reason: Refusal, context: EntryContext): Response {
  switch (reason) {
    case "not_member":
    case "not_visible":
      return notFound();
    case "archived":
      return jsonError(
        409,
        "archived",
        "受付を閉じたスタジオには作品を出せません"
      );
    case "not_open":
      return jsonError(
        409,
        "not_open",
        "このコレクションはまだ受付を始めていません"
      );
    case "closed":
      return jsonError(
        409,
        "closed",
        "このコレクションは締切で受付を終えました"
      );
    case "limit_reached":
      return jsonError(
        409,
        "limit_reached",
        `このコレクションに出せるのは 1 人 ${String(context.entryLimit)} 作品までです。出した作品を取り下げてから出してください`
      );
    case "not_public":
      return jsonError(
        409,
        "not_public",
        "このコレクションは公開作品だけを受け付けます。作品を公開に切り替えてから出してください"
      );
    case "not_owner":
      return jsonError(403, "not_owner", "自分の作品だけを出せます");
    case "not_saved":
      return jsonError(
        400,
        "not_saved",
        "保存していない作品は出せません。エディタで保存してください"
      );
  }
}

export const POST: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.participate");
  if (closed !== null) return closed;
  const userId = auth.session.user.id;

  const terms = await requireTermsAccepted(auth.session);
  if ("response" in terms) return terms.response;

  const id = params.id ?? "";
  const cid = params.cid ?? "";
  if (!isStudioId(id) || !isStudioId(cid)) return notFound();

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;
  const reference =
    typeof parsed.body === "object" && parsed.body !== null
      ? (parsed.body as Record<string, unknown>).sketch
      : undefined;

  let sketchId: string;
  let hideCode: boolean;
  let gistCloneNotice: boolean;
  try {
    sketchId = parseSketchReference(reference, url.origin);
    hideCode = parseHideCode(parsed.body);
    gistCloneNotice = parseGistCloneNotice(parsed.body);
  } catch (error) {
    if (error instanceof StudioInputError) {
      return jsonError(400, "invalid_input", error.message);
    }
    throw error;
  }

  const context = await getEntryContext(env.DB, cid, userId, sketchId);
  if (context === null || context.studioId !== id) return notFound();

  const sketch = await getSketch(env.DB, sketchId);
  if (sketch === null) {
    return jsonError(400, "sketch_not_found", "作品が見つかりません");
  }

  const now = Date.now();
  const decision = decide(context, userId, sketch, now);
  if (!decision.allowed) return refusal(decision.reason, context);
  // 主催が置くピックは主催の操作。メンバーの提出と段階を分ける (#1172)。
  if (decision.kind === "pick") {
    const hosting = studioUnavailable(request, auth.session, "studio.host");
    if (hosting !== null) return hosting;
  }

  // コードを隠せるのは、限定公開の作品の主催のピックだけ (#273 / ADR 0055 の決定 3)。
  if (hideCode && !canHideCode(decision.kind, sketch.visibility)) {
    return jsonError(
      400,
      "cannot_hide_code",
      decision.kind === "pick"
        ? "コードを隠せるのは限定公開の作品だけです。公開の作品はフィードからコードが見えます"
        : "コードを隠せるのは主催のピックだけです"
    );
  }

  // 主催が Gist をまとめて取得できるスタジオに、告知を見せていない画面から出させない
  // (#446 / ADR 0087)。画面を開いた後に主催が設定をオンにした場合で、読み込み直せば告知が出る。
  if (decision.kind === "entry" && context.gistClone && !gistCloneNotice) {
    return jsonError(
      409,
      "gist_clone_notice_required",
      "このスタジオの設定が変わり、主催が出された作品の Gist (保存した全部の版) をまとめて取得できるようになりました。ページを読み込み直して、知らせを確かめてから出してください"
    );
  }

  // canAddEntry が通した作品は保存済み (版がある)。自分の作品は、保存した最後の版で固定する。
  // 配信の版 (`current_revision`) は、版を受け取った後に進め損ねると 1 つ前を指す (#1188)。
  // 他人の作品を置くピックは、配信に載った版だけを扱う。
  const latest =
    sketch.ownerId === userId
      ? await latestSavedRevision(env.DB, sketch)
      : sketch.currentRevision;
  const revision = latest ?? "";
  const written = await upsertEntry(
    env.DB,
    {
      collectionId: cid,
      sketchId,
      addedBy: userId,
      revision,
      kind: decision.kind,
      hideCode,
      gistCloneNotice,
    },
    now
  );
  if (!written) {
    // 判定から書くまでの間に、主催が設定を変えた・同じ人の別の出す操作が先に通った
    // (上限 — #531) なら、書き込みの側 (SQL の条件) が断っている。引き直して理由を言う。
    const fresh = await getEntryContext(env.DB, cid, userId, sketchId);
    if (fresh === null || fresh.studioId !== id) return notFound();
    const again = decide(fresh, userId, sketch, now);
    if (!again.allowed) return refusal(again.reason, fresh);
    return jsonError(
      409,
      "kind_conflict",
      decision.kind === "pick"
        ? "この作品はメンバーが出した作品として置かれています。ピックにはできません"
        : "この作品は主催のピックとして置かれています。出し直すには主催に外してもらってください"
    );
  }

  // 出した版がまだ作者の Gist に届いていなければ、間隔を待たずに送る (#908 の決定 3 / #1017)。
  await hurryRevision(sketch, revision);

  return Response.json(
    {
      kind: decision.kind,
      revision,
      afterDeadline:
        decision.kind === "entry" && isAfterDeadline(now, context.deadlineAt),
      // 書いた文と同じ規則 (`upsertEntry`)。引いた後に主催が範囲を変えていれば食い違い
      // うるが、画面の案内にだけ使う値で、見せるかどうかは表の値が決める。
      exposed: entryExposure(context.visibility),
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};

/** 1 つのコレクションの作品の数として十分に大きい上限。並べ替えの本文の足切り。 */
const MAX_ENTRIES = 2000;

export const PUT: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.host");
  if (closed !== null) return closed;

  const id = params.id ?? "";
  const cid = params.cid ?? "";
  if (!isStudioId(id) || !isStudioId(cid)) return notFound();

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;
  const order =
    typeof parsed.body === "object" && parsed.body !== null
      ? (parsed.body as Record<string, unknown>).order
      : undefined;
  if (
    !Array.isArray(order) ||
    order.length > MAX_ENTRIES ||
    !order.every((item) => typeof item === "string" && isSketchId(item)) ||
    new Set(order).size !== order.length
  ) {
    return jsonError(
      400,
      "invalid_input",
      "並び順は作品の ID の重ならない配列で指定してください"
    );
  }

  const reordered = await reorderEntries(
    env.DB,
    id,
    cid,
    auth.session.user.id,
    order as string[]
  );
  if (!reordered) return notFound();
  return Response.json(
    { reordered: true },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
