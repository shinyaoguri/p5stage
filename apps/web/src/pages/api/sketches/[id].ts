/**
 * 作品 1 件の取得と更新、凍結した作品の削除。
 *
 * 取得はログイン不要 (閲覧に会員登録は要らない — 要件 3.4)。`unlisted` も ID を
 * 知っていれば読める。**「URL を知る人は誰でも見られる」がその公開範囲の定義**であって、
 * 隠されているのは ID だけ。
 *
 * ただし **Gist の ID と URL は作者本人にだけ返す** (#445 — `gist-exposure.ts`)。
 * 作品ページは共有キャッシュに載るので Gist へのリンクを書かず、作者だと分かった後に
 * ここから引いて差し込む。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../lib/http/api";
import { liveSeenBy } from "../../../lib/live/release";
import { userPath } from "../../../lib/sketches/content";
import { planSketchDeletion } from "../../../lib/sketches/deletion";
import { sketchForViewer } from "../../../lib/sketches/gist-exposure";
import { isSketchId } from "../../../lib/sketches/id";
import { purgeSketchContent } from "../../../lib/sketches/purge";
import {
  parseSketchPatch,
  SketchInputError,
} from "../../../lib/sketches/sketch";
import {
  deleteSketch,
  getDeletionSubject,
  getSketch,
  listTagsForSketch,
  replaceTags,
  updateSketch,
} from "../../../lib/sketches/store";
import { parseTags } from "../../../lib/sketches/tags";
import { currentSession } from "../../../lib/session/context";

export const prerender = false;

/** 見つからない。**他人のものだった場合もこれを返す** (存在を漏らさない)。 */
function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

/** `sketches` の列にあたる項目。タグはここに入らない (別の表 — Phase 5)。 */
const COLUMN_FIELDS = [
  "title",
  "description",
  "visibility",
  "aiInvolvement",
  "remixNote",
] as const;

function hasKey(body: unknown, key: string): boolean {
  return typeof body === "object" && body !== null && key in body;
}

export const GET: APIRoute = async ({ params, request }) => {
  const id = params.id ?? "";
  // 形が違う値を D1 まで持って行かない。存在の確認ではなく足切り。
  if (!isSketchId(id)) return notFound();

  const sketch = await getSketch(env.DB, id);
  if (sketch === null) return notFound();

  // タグは別の表なので作品と一緒には出てこない (Phase 5)。エディタが開いた作品に
  // 今どのタグが付いているかを知るエンドポイントはここ。
  const tags = await listTagsForSketch(env.DB, id);

  // 作者かどうかで形が変わる。セッションを確かめられなければ作者ではない側に倒す
  // (Gist の場所を出さない側)。
  let viewer = null;
  try {
    viewer = (await currentSession(request, Date.now()))?.user ?? null;
  } catch (error) {
    console.error("sketch: セッションを確かめられませんでした", error);
  }
  // ライブを提供していない相手には、ライブでない作品として返す (#1182)。
  const view = sketchForViewer(await liveSeenBy(request, sketch), viewer);

  return Response.json(
    { sketch: view.sketch, gistUrl: view.gistUrl, tags },
    {
      // 限定公開の URL が共有キャッシュに載ると、ID を知らない相手にも届きうる。
      // このエンドポイントは公開範囲を見ずに答え、作者かどうかで形も変わるので、
      // まとめて載せない。エッジに
      // 載せるのは公開範囲を分かって描く作品ページの方 (ADR 0011)。
      headers: { "Cache-Control": "private, no-store" },
    }
  );
};

export const PATCH: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;

  try {
    // タグは別の表なので `SketchPatch` には混ぜず、ここで分けて読む (Phase 5)。
    // **タグだけを送る PATCH も通す** — エディタのタグ編集はそれしか送らない。
    const tags = hasKey(parsed.body, "tags")
      ? parseTags((parsed.body as Record<string, unknown>).tags, "ja")
      : null;
    const patch = COLUMN_FIELDS.some((field) => hasKey(parsed.body, field))
      ? parseSketchPatch(parsed.body)
      : null;
    if (patch === null && tags === null) {
      throw new SketchInputError("変更する項目がありません");
    }

    // 凍結した作品 (ADR 0026) は名前もタグも変えさせない。**中身と同じく最後の姿で
    // 止める**。公開範囲だけは別で、作者が作品を引っ込める手段として残す。
    const editsContent =
      tags !== null ||
      patch?.title !== undefined ||
      patch?.description !== undefined ||
      // AI の関与の申告も Gist のタイトルファイルへ写すものなので、凍結後は止める (ADR 0071)。
      patch?.aiInvolvement !== undefined ||
      patch?.remixNote !== undefined;
    if (editsContent) {
      const current = await getSketch(env.DB, id);
      const own = current?.ownerId === auth.session.user.id ? current : null;
      if (own !== null && own.gistDeletedAt !== null) {
        return jsonError(
          409,
          "gist_deleted",
          "GitHub 上で Gist が削除されたため、この作品はもう編集できません"
        );
      }
      if (own !== null && own.forkedFromSketchId === null && patch?.remixNote) {
        throw new SketchInputError(
          "何を変えたかは、派生した作品にだけ書けます"
        );
      }
    }

    // 公開範囲はいつでも変えられる (#165)。Gist は常に secret で作るので、変えるのは
    // D1 だけで済む。以前の公開の Gist に付いた作品 (`gistPublic`) を限定公開にしても
    // GitHub 上は公開のままだが、それは画面が変更の前に伝える (ADR 0010 の補足)。

    // 持ち主でなければどちらも空振りする。「無い」と同じ応答にして、存在を
    // 確かめる手掛かりを与えない。
    const now = Date.now();
    if (patch !== null) {
      const updated = await updateSketch(
        env.DB,
        id,
        auth.session.user.id,
        patch,
        now
      );
      if (updated === null) return notFound();
    }
    if (tags !== null) {
      const owned = await replaceTags(
        env.DB,
        id,
        auth.session.user.id,
        tags,
        now
      );
      if (!owned) return notFound();
    }

    // 書いた後の姿を引き直す。タグの付け替えも `updated_at` を進めるので、
    // 更新の戻り値をそのまま返すと 1 手前の作品を返してしまう。
    const sketch = await getSketch(env.DB, id);
    if (sketch === null) return notFound();

    return Response.json(
      { sketch, tags: tags ?? (await listTagsForSketch(env.DB, id)) },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    if (error instanceof SketchInputError) {
      return jsonError(400, "invalid_input", error.message);
    }
    throw error;
  }
};

/**
 * 作品を消す (#165 / ADR 0026、#387 / ADR 0060)。取り消せない。
 *
 * 作者は凍結しているかに関わらず消せる (`planSketchDeletion`)。凍結していない作品の
 * Gist は GitHub に残し、触らない (ADR 0060)。
 * D1 に tombstone (削除済みを示す行) を立ててから R2 を消す。tombstone が立った
 * 時点で誰にも配られないので、R2 の掃除が途中で落ちても成功として返し、消し残しは
 * Cron が回収する (`sweepDeletedSketches`)。
 *
 * 応答には作者のページの URL を載せる。消した後に居場所が無くなるエディタと作品ページが
 * 行き先に使う。
 */
export const DELETE: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  const viewer = auth.session.user;
  const plan = planSketchDeletion(
    await getDeletionSubject(env.DB, id),
    viewer.id
  );
  if (plan.kind === "reject") {
    return jsonError(plan.status, plan.code, plan.message);
  }

  const respond = () =>
    Response.json(
      { deleted: true, next: userPath(viewer.login) },
      { headers: { "Cache-Control": "no-store" } }
    );
  if (plan.kind === "already") return respond();

  const gistId = await deleteSketch(env.DB, id, viewer.id, Date.now());
  // 判断と書き込みの間に別のタブが消していた。結果は同じなので成功として返す。
  if (gistId === null) return respond();

  try {
    await purgeSketchContent(id, gistId);
  } catch {
    // tombstone は立っている。R2 の消し残しは Cron が回収する。
  }
  return respond();
};
