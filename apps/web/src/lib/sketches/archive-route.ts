/**
 * 作品の ZIP の API (#1170 / ADR 1170) が共有する手順。
 *
 * - 事前確認 `GET /api/sketches/:id/archive`: 保存済みの最新版を決め、ZIP を作れるかを確かめて
 *   版を返す
 * - 本体 `GET /api/sketches/:id/archive/:revision`: その版を ZIP にして流す
 *
 * 2 段に分けるのは、ブラウザに `a[download]` で取らせるため (中身をページのメモリに溜めない)。
 * 失敗を JSON で返す段 (事前確認) を先に置き、ダウンロードの段で版を URL に固定するので、
 * 確かめた後に保存されても同じ版が落ちる。
 *
 * どちらも作者本人だけ。持ち主でなければ「無い」と同じ 404 を返す。ダウンロードは
 * 読むだけで、保存も Gist への同期も起こさない。
 */

import { env } from "cloudflare:workers";

import { jsonError, requireSession } from "../http/api";
import { canUseOperation } from "../release/access";
import type { ActiveSession } from "../session/store";
import { prepareArchive, type ArchivePlan } from "./archive";
import { isSketchId } from "./id";
import { licenseTextFor } from "./license-sync";
import type { Sketch } from "./sketch";
import { getOwnedSketch } from "./store";

function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

/**
 * 作者本人の作品を引く。ログインしていなければ 401、持ち主でない・環境が違う要求なら 404。
 *
 * 環境の判定はステージの退避 (#1169) と同じ `own.export`。本人の退避は機能の公開段階に
 * 関係なく許し、別の環境のホストへ来た要求だけを断る。
 */
export async function ownedForArchive(
  request: Request,
  id: string
): Promise<
  { sketch: Sketch; session: ActiveSession } | { response: Response }
> {
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth;
  if (!isSketchId(id)) return { response: notFound() };

  const sketch = await getOwnedSketch(env.DB, id, auth.session.user.id);
  if (
    sketch === null ||
    !canUseOperation(request, auth.session, {
      kind: "own.export",
      ownerId: sketch.ownerId,
    })
  ) {
    return { response: notFound() };
  }
  return { sketch, session: auth.session };
}

/** 版を ZIP にする段取りを組む。 */
export function planArchive(
  request: Request,
  sketch: Sketch,
  session: ActiveSession,
  revision: string
): Promise<ArchivePlan> {
  const origin = new URL(request.url).origin;
  return prepareArchive(
    { db: env.DB, content: env.CONTENT, blobs: env.BLOBS },
    {
      sketch,
      revision,
      license: (files) =>
        licenseTextFor(env.DB, origin, sketch, session.user.login, files),
      now: Date.now(),
    }
  );
}

/** 作れなかった理由を応答にする。 */
export function archiveFailure(
  reason: Exclude<ArchivePlan, { ok: true }>["reason"]
): Response {
  switch (reason) {
    case "not_saved":
      return jsonError(
        409,
        "not_saved",
        "まだ保存していない作品はダウンロードできません。先に保存してください"
      );
    case "unknown_revision":
      return notFound();
    case "too_large":
      return jsonError(
        413,
        "too_large",
        "作品と素材が大きすぎるため、ZIP にできません"
      );
    case "broken_manifest":
    case "missing_asset":
      return jsonError(
        503,
        "content_unavailable",
        "作品の中身か素材を読めませんでした。少し時間をおいてやり直してください"
      );
  }
}
