/**
 * Gist に届いていない版を ZIP にして流す (#1226)。作者本人だけ。
 *
 * `?part=<1 から>`。版が多ければ分けて渡し、分け方は画面 (`/edit/sync`) が同じ `pendingParts` で
 * 組む。画面を開いてから版が届いて控えが減っていれば、残っている版だけが落ちるか、404 になる。
 *
 * 読むだけで、控えも同期も変えない。止まっているかも見ない (送っている途中でも取り出せる)。
 */

import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

import { zipStream } from "../../../../../lib/archive/zip";
import { jsonError } from "../../../../../lib/http/api";
import { archiveContentDisposition } from "../../../../../lib/sketches/archive";
import { ownedForArchive } from "../../../../../lib/sketches/archive-route";
import { listUnsyncedRevisions } from "../../../../../lib/sketches/gist-outbox";
import {
  pendingArchiveEntries,
  pendingFolderName,
  pendingParts,
} from "../../../../../lib/sketches/pending-archive";

export const prerender = false;

export const GET: APIRoute = async ({ request, params }) => {
  const owned = await ownedForArchive(request, params.id ?? "");
  if ("response" in owned) return owned.response;
  const { sketch } = owned;

  const { gistId } = sketch;
  const revisions =
    gistId === null ? [] : await listUnsyncedRevisions(env.DB, gistId);
  const query = new URL(request.url).searchParams;
  const wanted = query.get("part") ?? "1";
  const locale = query.get("lang") === "en" ? "en" : "ja";
  const part = pendingParts(revisions.length).find(
    (candidate) => String(candidate.part) === wanted
  );
  if (gistId === null || part === undefined) {
    return jsonError(404, "not_found", "Gist に届いていない版はありません");
  }

  const folder = pendingFolderName(sketch, part, revisions.length, locale);
  const entries = pendingArchiveEntries({
    source: { db: env.DB, bucket: env.CONTENT },
    gistId,
    revisions,
    part,
    folder,
    locale,
  });
  return new Response(zipStream(entries, Date.now()), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": archiveContentDisposition(folder, sketch.id),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
};
