/**
 * スタジオの編集と、招待 URL の作り直し (#207 / #282 / #283 / #291 / #272、ADR 0035・0043)。主催だけ。
 *
 * 本文に `regenerateInvite: true` があれば招待の鍵を作り直す (古い URL はその場で
 * 効かなくなる)。タイトルなどの項目があれば書き換える。`visibility` / `joinPolicy`
 * があれば見える範囲と参加の仕方を変える (2 つは組で送る — `parseStudioAccessInput`)。
 * `archived` があれば受付を閉じる (true) / 開け直す (false) (#272)。
 * `nameHint` があれば名乗る名前の入力例を変える (null は示さない — #538 / ADR 0082)。
 * `gistClone` があれば、主催がメンバーの作品の Gist をまとめて取得できるかを切り替える
 * (#446 / ADR 0087)。
 * どれを 1 度に送ってもよい。
 *
 * 主催でなければ「無い」と同じ 404 を返す。区別すると、非所属者がスタジオの存在を
 * ID から確かめられてしまう (ADR 0035 の決定 3)。
 *
 * `DELETE` はスタジオを削除する (#364 / ADR 0072)。作成者だけで、ほかは同じ 404。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { isStudioId } from "../../../lib/studios/id";
import {
  StudioInputError,
  parseStudioAccessInput,
  parseStudioArchived,
  parseNameHint,
  parseStudioGistClone,
  parseStudioInput,
} from "../../../lib/studios/input";
import { onlyCloses, studioUnavailable } from "../../../lib/studios/release";
import {
  deleteStudio,
  regenerateInviteToken,
  setStudioArchived,
  updateStudio,
  updateStudioAccess,
  updateStudioNameHint,
  updateStudioGistClone,
} from "../../../lib/studios/store";
import type {
  StudioAccessInput,
  StudioInput,
} from "../../../lib/studios/studio";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../lib/http/api";

export const prerender = false;

/** スタジオの列にあたる項目。どれかがあれば編集とみなし、2 つをまとめて読む。 */
const STUDIO_FIELDS = ["title", "description"] as const;

/** 見える範囲と参加の仕方。どちらかがあれば、2 つを組で読む。 */
const ACCESS_FIELDS = ["visibility", "joinPolicy"] as const;

function notFound(): Response {
  return jsonError(404, "not_found", "スタジオが見つかりません");
}

export const PATCH: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.close");
  if (closed !== null) return closed;

  const id = params.id ?? "";
  // 形が違う値を D1 まで持って行かない。存在の確認ではなく足切り。
  if (!isStudioId(id)) return notFound();

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;
  const body = parsed.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return jsonError(
      400,
      "invalid_input",
      "本文はオブジェクトで指定してください"
    );
  }
  const record = body as Record<string, unknown>;

  const regenerate = record.regenerateInvite === true;
  const edits = STUDIO_FIELDS.some((field) => field in record);
  const accessEdits = ACCESS_FIELDS.some((field) => field in record);
  const archiveEdit = "archived" in record;
  const nameHintEdit = "nameHint" in record;
  const gistCloneEdit = "gistClone" in record;
  if (
    !regenerate &&
    !edits &&
    !accessEdits &&
    !archiveEdit &&
    !nameHintEdit &&
    !gistCloneEdit
  ) {
    return jsonError(400, "invalid_input", "変更する項目がありません");
  }

  // 書き始める前にすべて読み切る。一部だけ書いてから断ると、半端な状態が残る。
  let input: StudioInput | null = null;
  let access: StudioAccessInput | null = null;
  let archived: boolean | null = null;
  let nameHint: string | null = null;
  let gistClone: boolean | null = null;
  try {
    if (nameHintEdit) nameHint = parseNameHint(record.nameHint);
    if (edits) input = parseStudioInput(record);
    if (accessEdits) access = parseStudioAccessInput(record);
    if (archiveEdit) archived = parseStudioArchived(record);
    if (gistCloneEdit) gistClone = parseStudioGistClone(record);
  } catch (error) {
    if (error instanceof StudioInputError) {
      return jsonError(400, "invalid_input", error.message);
    }
    throw error;
  }

  // 1 つの要求に広げる項目と狭める項目が混ざりうる。書く前に、全体が狭めるだけかを見る。
  if (
    !onlyCloses({
      access,
      archived,
      gistClone,
      other: regenerate || edits || nameHintEdit,
    })
  ) {
    const hosting = studioUnavailable(request, auth.session, "studio.host");
    if (hosting !== null) return hosting;
  }

  // 主催かどうかはどちらも SQL の条件で確かめる (`store.ts`)。
  const now = Date.now();
  if (input !== null) {
    const updated = await updateStudio(
      env.DB,
      id,
      auth.session.user.id,
      input,
      now
    );
    if (!updated) return notFound();
  }

  if (access !== null) {
    const updated = await updateStudioAccess(
      env.DB,
      id,
      auth.session.user.id,
      access,
      now
    );
    if (!updated) return notFound();
  }

  if (nameHintEdit) {
    const updated = await updateStudioNameHint(
      env.DB,
      id,
      auth.session.user.id,
      nameHint,
      now
    );
    if (!updated) return notFound();
  }

  if (archived !== null) {
    const updated = await setStudioArchived(
      env.DB,
      id,
      auth.session.user.id,
      archived,
      now
    );
    if (!updated) return notFound();
  }

  if (gistClone !== null) {
    const updated = await updateStudioGistClone(
      env.DB,
      id,
      auth.session.user.id,
      gistClone,
      now
    );
    if (!updated) return notFound();
  }

  let inviteToken: string | null = null;
  if (regenerate) {
    inviteToken = await regenerateInviteToken(
      env.DB,
      id,
      auth.session.user.id,
      now
    );
    if (inviteToken === null) return notFound();
  }

  return Response.json(
    inviteToken === null ? { updated: true } : { updated: true, inviteToken },
    // 鍵は主催にだけ返す値。共有キャッシュに載せない。
    { headers: { "Cache-Control": "private, no-store" } }
  );
};

export const DELETE: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.close");
  if (closed !== null) return closed;

  const id = params.id ?? "";
  if (!isStudioId(id)) return notFound();

  // 作成者かどうかは SQL の条件で確かめる (`deleteStudio` — `canDeleteStudio` と同じ規則)。
  const deleted = await deleteStudio(
    env.DB,
    id,
    auth.session.user.id,
    Date.now()
  );
  if (!deleted) return notFound();

  return Response.json(
    { deleted: true },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
