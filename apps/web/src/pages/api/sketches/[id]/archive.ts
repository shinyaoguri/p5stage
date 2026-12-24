/**
 * 作品の ZIP の事前確認 (#1170 / ADR 1170)。作者本人だけ。
 *
 * p5stage に保存済みの最新版を決め、ZIP を作れるか (版のコピーと素材があるか) を確かめて、
 * その版を固定したダウンロードの URL を返す。エディタはこの URL を `a[download]` で開く。
 * 作れないときはここで JSON の失敗を返す (ダウンロードの段で失敗すると、ブラウザは失敗の
 * 本文をファイルとして保存してしまう)。
 */

import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

import { archiveFolderName } from "../../../../lib/archive/folder-name";
import { latestSavedRevision } from "../../../../lib/sketches/archive";
import {
  archiveFailure,
  ownedForArchive,
  planArchive,
} from "../../../../lib/sketches/archive-route";

export const prerender = false;

export const GET: APIRoute = async ({ request, params }) => {
  const owned = await ownedForArchive(request, params.id ?? "");
  if ("response" in owned) return owned.response;
  const { sketch, session } = owned;

  const revision = await latestSavedRevision(env.DB, sketch);
  if (revision === null) return archiveFailure("not_saved");

  const plan = await planArchive(request, sketch, session, revision);
  if (!plan.ok) {
    // 最新版のコピーが無いのは R2 の不調。「無い作品」の 404 にはしない。
    return archiveFailure(
      plan.reason === "unknown_revision" ? "missing_asset" : plan.reason
    );
  }

  return Response.json(
    {
      revision,
      fileName: `${archiveFolderName(sketch.title, sketch.id)}.zip`,
      url: `/api/sketches/${encodeURIComponent(sketch.id)}/archive/${revision}`,
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
