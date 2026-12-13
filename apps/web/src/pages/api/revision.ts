import type { APIRoute } from "astro";

import {
  REVISION_CACHE_CONTROL,
  revisionBody,
} from "../../lib/site/revision-check";

export const prerender = false;

/**
 * 配信中の版 (#843 / ADR 0128)。この Worker のビルドに埋め込まれた `GITHUB_SHA`
 * (ADR 0125 のフッターと同じ値) を返す。開いている画面は自分のビルドの版と比べて、
 * 本番の更新を知る (`lib/site/revision-check.ts`)。D1 などには触れない定数の応答。
 */
export const GET: APIRoute = () =>
  Response.json(revisionBody(import.meta.env.P5STAGE_SHA), {
    headers: { "Cache-Control": REVISION_CACHE_CONTROL },
  });
