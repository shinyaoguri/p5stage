/**
 * 作品の 1 つの版を ZIP にして流す (#1170 / ADR 1170)。作者本人だけ。
 *
 * 版は事前確認 (`../archive.ts`) が返した URL で固定する。確かめた後に新しい版が保存されても、
 * 落ちるのは確かめた版。版はこの作品の Gist のコピーからしか読まないので、他の作品の版を
 * 名指ししても 404 になる。
 *
 * 素材は 1 人 250MB まで持てるので、中身は Worker のメモリに溜めずに流す
 * (`lib/archive/zip.ts`)。流している途中で素材が読めなくなったら、ダウンロードは失敗として
 * 終わる (既に送った分は取り消せない)。
 */

import type { APIRoute } from "astro";

import { zipStream } from "../../../../../lib/archive/zip";
import { archiveContentDisposition } from "../../../../../lib/sketches/archive";
import {
  archiveFailure,
  ownedForArchive,
  planArchive,
} from "../../../../../lib/sketches/archive-route";
import { isRevisionSha } from "../../../../../lib/sketches/revision-view";

export const prerender = false;

export const GET: APIRoute = async ({ request, params }) => {
  const owned = await ownedForArchive(request, params.id ?? "");
  if ("response" in owned) return owned.response;
  const { sketch, session } = owned;

  const revision = params.revision ?? "";
  if (!isRevisionSha(revision)) return archiveFailure("unknown_revision");

  const plan = await planArchive(request, sketch, session, revision);
  if (!plan.ok) return archiveFailure(plan.reason);

  return new Response(zipStream(plan.entries, plan.modifiedAt), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": archiveContentDisposition(plan.folder, sketch.id),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
};
