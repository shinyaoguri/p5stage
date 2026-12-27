/**
 * 競合で止まった Gist の、GitHub の側の内容を、作者の新しい作品として保存する (#1230 / ADR 0153 の追記)。
 *
 * - `POST { tip }` — `tip` は画面 (`/edit/sync`) が見せた Gist の先端。201 `{ id }` で保存した。
 *   同じ先端からもう作ってあれば、作らずに 200 `{ id }` でその作品を返す (二重に押したとき)。
 *   409 `sync_moved` は画面を開いた後に Gist が動いた、422 `sync_copy_unreadable`・
 *   `sync_copy_invalid` は作品として保存できない中身。断ったときは何も作っていない
 *
 * 元の作品の同期には触らない。再開は、作者が同じ画面で選んで行う (`POST …/sync`)。
 *
 * 使えるのは**作者本人だけ**。他人の作品・無い作品は同じ 404 (存在を漏らさない)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { GistError } from "../../../../../lib/github/gist";
import { fromGistError } from "../../../../../lib/github/gist-http";
import { isGitSha } from "../../../../../lib/github/git-objects";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
  requireTermsAccepted,
} from "../../../../../lib/http/api";
import { refuseUnsupported } from "../../../../../lib/release/required-feature";
import { createDerivedSketch } from "../../../../../lib/sketches/derive";
import {
  openGithubSide,
  RESOLVE_BLOCK_MESSAGES,
} from "../../../../../lib/sketches/gist-resolve-flow";
import { isSketchId } from "../../../../../lib/sketches/id";
import { TITLE_MAX_LENGTH } from "../../../../../lib/sketches/sketch";
import { findOwnCopy, getSketch } from "../../../../../lib/sketches/store";

export const prerender = false;

function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

function saved(id: string, status: 200 | 201): Response {
  return Response.json(
    { id },
    { status, headers: { "Cache-Control": "private, no-store" } }
  );
}

/** 元の作品と見分けられる名前。 */
const TITLE_MARK = " (GitHub)";
const copyTitle = (title: string) =>
  title.slice(0, TITLE_MAX_LENGTH - TITLE_MARK.length) + TITLE_MARK;

export const POST: APIRoute = async ({ request, params, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const { user, token } = auth.session;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();
  const sketch = await getSketch(env.DB, id);
  if (sketch === null || sketch.ownerId !== user.id) return notFound();
  const unsupported = refuseUnsupported(sketch.requiredFeature, "sketch");
  if (unsupported !== null) return unsupported;
  const terms = await requireTermsAccepted(auth.session);
  if ("response" in terms) return terms.response;

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;
  const { tip } = (parsed.body ?? {}) as { tip?: unknown };
  if (typeof tip !== "string" || !isGitSha(tip)) {
    return jsonError(400, "invalid_body", "本文を解釈できませんでした");
  }

  const existing = await findOwnCopy(env.DB, user.id, sketch.id, tip);
  if (existing !== null) return saved(existing, 200);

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
      "この画面を開いた後に、Gist が変わりました。何も作っていません。最新の状態を確かめてください"
    );
  if (sketch.gistId === null) return moved();

  let side;
  try {
    side = await openGithubSide(
      { id: sketch.id, ownerId: sketch.ownerId, gistId: sketch.gistId },
      token,
      tip
    );
  } catch (error) {
    if (error instanceof GistError) return fromGistError(error);
    throw error;
  }
  switch (side.kind) {
    case "moved":
      return moved();
    case "blocked":
      return jsonError(
        409,
        "sync_blocked",
        RESOLVE_BLOCK_MESSAGES[side.reason].ja
      );
    case "unreadable":
      return jsonError(
        422,
        "sync_copy_unreadable",
        `読み込めないファイル (1MB を超えるか、テキストでないもの) があるため、別の作品として保存できません: ${side.names.join("、")}`
      );
    case "invalid":
      return jsonError(
        422,
        "sync_copy_invalid",
        `GitHub の内容は、このままでは作品として保存できません。${side.message}`
      );
  }

  const made = await createDerivedSketch({
    author: user,
    token,
    origin: url.origin,
    parent: sketch,
    revision: tip,
    files: side.files,
    digests: side.digests,
    title: copyTitle(sketch.title),
    // GitHub で編集した内容は、まだ誰にも見せていない。公開するかは作者が後で選ぶ。
    visibility: "unlisted",
    once: true,
  });
  switch (made.kind) {
    case "refused":
      return made.response;
    case "exists":
      return saved(made.id, 200);
    case "created":
      return saved(made.sketch.id, 201);
  }
};
