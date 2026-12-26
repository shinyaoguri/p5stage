/**
 * Gist へ後から送る作品の、同期の様子 (#1041 / ADR 0153)。
 *
 * - `GET ?revision=<SHA>` — `{ sync, delivered }`。`sync` は保存の応答と同じ形
 *   (`SyncView`: 未同期の版の数・止めた理由・トークンを断られて送れずにいるか)。同期していない
 *   作品 (PATCH の経路・まだ Gist が無い・凍結した) は null。`delivered` は `revision` の版が
 *   もう Gist に届いたか (控えに無いか)。`revision` を渡さない・形の違う値なら返さない
 *
 * **エディタが、未同期の版が残る間に間を空けて引くだけのエンドポイント。** 保存の応答にも
 * 同じ `sync` が載るが、応答は送り手が送る前に返る。最後の保存の後に同期が止まった・トークンを
 * 断られたことを、次の保存を待たずに作者へ知らせるために要る。
 *
 * 今のエディタは `revision` を渡さない (届いたことは作者に言わない — #1188)。`delivered` は
 * 更新の前から開いたままのエディタのために残す (ADR 0158。外すのは後の PR)。
 *
 * - `POST { tip, revision, choices }` — 止まった同期を、作者が選んだ側で再開する (#1219)。`tip`・
 *   `revision` は画面 (`/edit/sync`) が見せた Gist の先端と最後の版、`choices` は
 *   `{ ファイル名: "p5stage" | "github" }`。選ぶものが無いとき (もう一度送るだけ) は null・null・{}。
 *   204 で再開、409 `sync_moved` は画面を開いた後に Gist か控えが動いた (何も書いていない)、
 *   400 `sync_unchosen`・`sync_invalid` は選び残し・作品として成り立たない組み合わせ、
 *   409 `sync_blocked` はここでは解消できない
 *
 * 読み書きできるのは**作者本人だけ**。他人の作品・無い作品は同じ 404 (存在を漏らさない)。
 */

import { refuseUnsupported } from "../../../../lib/release/required-feature";
import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { GistError } from "../../../../lib/github/gist";
import { fromGistError } from "../../../../lib/github/gist-http";
import { isGitSha } from "../../../../lib/github/git-objects";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
  requireTermsAccepted,
} from "../../../../lib/http/api";
import { isPendingRevision } from "../../../../lib/sketches/gist-outbox";
import type { Resolution, Side } from "../../../../lib/sketches/gist-resolve";
import {
  RESOLVE_BLOCK_MESSAGES,
  resumeStoppedSync,
} from "../../../../lib/sketches/gist-resolve-flow";
import { findReplacement } from "../../../../lib/sketches/revision-aliases";
import { isSketchId } from "../../../../lib/sketches/id";
import { readSyncView } from "../../../../lib/sketches/push-save-flow";
import { getSketch } from "../../../../lib/sketches/store";

export const prerender = false;

/** 見つからない。**他人のものだった場合もこれを返す** (存在を漏らさない)。 */
function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

function noStore(body: unknown): Response {
  return Response.json(body, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export const GET: APIRoute = async ({ request, params, url }) => {
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  const sketch = await getSketch(env.DB, id);
  if (sketch === null || sketch.ownerId !== auth.session.user.id) {
    return notFound();
  }
  if (sketch.gistId === null || sketch.gistDeletedAt !== null) {
    return noStore({ sync: null });
  }

  const sync = await readSyncView(sketch.ownerId, sketch.gistId);
  const revision = url.searchParams.get("revision") ?? "";
  if (sync === null || !isGitSha(revision)) return noStore({ sync });
  // 控えに無ければ届いている。控えの版が消えるのは、届いたとき (`completeSync`) と、外部編集の
  // 上へ付け直したとき (#1183)。付け直した版は、付け直した後の版が届いたかを見る。
  const latest =
    (await findReplacement(env.DB, sketch.gistId, revision)) ?? revision;
  return noStore({
    sync,
    delivered: !(await isPendingRevision(env.DB, sketch.gistId, latest)),
  });
};

const isSide = (value: unknown): value is Side =>
  value === "p5stage" || value === "github";

const isShaOrNull = (value: unknown): value is string | null =>
  value === null || (typeof value === "string" && isGitSha(value));

/** 要求の本文を読む。形が違えば null。 */
function readResolution(body: unknown): Resolution | null {
  if (typeof body !== "object" || body === null) return null;
  const { tip, revision, choices } = body as Record<string, unknown>;
  if (!isShaOrNull(tip) || !isShaOrNull(revision)) return null;
  // 片方だけでは、画面が見せたものと比べられない。
  if ((tip === null) !== (revision === null)) return null;
  if (typeof choices !== "object" || choices === null) return null;
  const sides = Object.entries(choices);
  if (!sides.every((entry): entry is [string, Side] => isSide(entry[1]))) {
    return null;
  }
  return { tip, revision, choices: Object.fromEntries(sides) };
}

export const POST: APIRoute = async ({ request, params, url }) => {
  // 状態を変えるので、書き込み系のエンドポイントと同じ守りを通す (ADR 0008)。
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
  const unsupported = refuseUnsupported(sketch.requiredFeature, "sketch");
  if (unsupported !== null) return unsupported;
  // 版を足して Gist へ送るので、保存と同じ同意が要る。
  const terms = await requireTermsAccepted(auth.session);
  if ("response" in terms) return terms.response;

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;
  const resolution = readResolution(parsed.body);
  if (resolution === null) {
    return jsonError(400, "invalid_body", "本文を解釈できませんでした");
  }

  if (sketch.gistDeletedAt !== null) {
    return jsonError(
      409,
      "gist_deleted",
      "この作品の Gist は GitHub から消えています"
    );
  }
  const moved = () =>
    jsonError(
      409,
      "sync_moved",
      "この画面を開いた後に、Gist か保存した版が変わりました。何も書き換えていません。最新の状態で選び直してください"
    );
  if (sketch.gistId === null) return moved();

  let result;
  try {
    result = await resumeStoppedSync(
      { id: sketch.id, ownerId: sketch.ownerId, gistId: sketch.gistId },
      auth.session.token,
      resolution
    );
  } catch (error) {
    if (error instanceof GistError) return fromGistError(error);
    throw error;
  }
  switch (result.kind) {
    case "moved":
      return moved();
    case "unchosen":
      return jsonError(
        400,
        "sync_unchosen",
        `どちらを使うか選んでいないファイルがあります: ${result.names.join("、")}`
      );
    case "invalid":
      return jsonError(
        400,
        "sync_invalid",
        `この組み合わせでは作品として保存できません。${result.message}`
      );
    case "blocked":
      return jsonError(
        409,
        "sync_blocked",
        RESOLVE_BLOCK_MESSAGES[result.reason].ja
      );
    default:
      return new Response(null, {
        status: 204,
        headers: { "Cache-Control": "no-store" },
      });
  }
};
