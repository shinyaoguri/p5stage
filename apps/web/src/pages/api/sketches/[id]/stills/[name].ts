/**
 * 編集の回の静止画 1 枚 (#1511 / ADR 0156)。`GET <台帳の時刻>-<版>.jpg`。
 *
 * **要求のたびに** D1 で見せてよいかを確かめる。区切りの前の分と引っ込めた回の分は作者本人にだけ
 * 返し、ほかの人には無い静止画と同じ 404 (あることを漏らさない)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { featureOffered } from "../../../../../lib/release/required-feature";
import { viewerIdOf } from "../../../../../lib/session/context";
import { isSketchId } from "../../../../../lib/sketches/id";
import { listableGistId } from "../../../../../lib/sketches/revision-view";
import { STILL_MIME, stillKey } from "../../../../../lib/sketches/stills";
import { getSketch } from "../../../../../lib/sketches/store";
import {
  parseStillName,
  stillVisible,
} from "../../../../../lib/sketches/timelapse";

export const prerender = false;

function notFound(): Response {
  return new Response(null, {
    status: 404,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export const GET: APIRoute = async ({ params, request }) => {
  const id = params.id ?? "";
  const still = parseStillName(params.name ?? "");
  if (!isSketchId(id) || still === null) return notFound();

  const sketch = await getSketch(env.DB, id);
  if (
    sketch === null ||
    !featureOffered(sketch.requiredFeature) ||
    // 凍結した作品は過程を見せない (ADR 0109 決定 5 — 履歴と同じ)。
    listableGistId(sketch) === null
  ) {
    return notFound();
  }
  const visible = await stillVisible(env.DB, sketch, still);
  if (visible === null) return notFound();
  if (!visible && (await viewerIdOf(request)) !== sketch.ownerId) {
    return notFound();
  }

  const image = await env.CONTENT.get(stillKey(sketch.id, still));
  if (image === null) return notFound();
  return new Response(image.body, {
    headers: {
      "Content-Type": STILL_MIME,
      "Content-Length": String(image.size),
      // 引っ込めたら次の要求から出なくなるよう、共有キャッシュには載せない。見終えた人の
      // ブラウザには、続けて見返せる間だけ残す。
      "Cache-Control": visible ? "private, max-age=600" : "private, no-store",
      "X-Content-Type-Options": "nosniff",
      // ほかのサイト・実行オリジンの作品が `<img>` で埋め込んで読めないようにする。
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
};
