/**
 * 自分の操作の記録を、本人が取り出す・全部消す (#1341 / ADR 0815 決定 3・4)。
 *
 * - `GET` … 全件を 1 つの JSON (配列) でダウンロードする。途中で読めなくなったら、欠けたまま
 *   終わらせず、ダウンロードを失敗させる
 * - `DELETE` … 全部消す。記録するかの設定は変えない。応答は 204
 */

import type { OwnLogCursor, ResearchLogService } from "@p5stage/shared";
import type { APIRoute } from "astro";

import { rejectForeignOrigin } from "../../../lib/http/api";
import { requireResearchLog } from "../../../lib/stats/research-access";

export const prerender = false;

/** 1 頁ずつ引きながら流す (件数が多くてもメモリに溜めない)。 */
function download(
  log: ResearchLogService,
  userId: number
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let cursor: OwnLogCursor | null = null;
  let separator = "[\n";
  return new ReadableStream({
    async pull(controller) {
      const page = await log.read(userId, cursor);
      let text = "";
      for (const { detail, ...row } of page.rows) {
        const values: unknown = detail === null ? null : JSON.parse(detail);
        text += separator + JSON.stringify({ ...row, detail: values });
        separator = ",\n";
      }
      cursor = page.next;
      if (cursor === null) text += separator === "[\n" ? "[]\n" : "\n]\n";
      controller.enqueue(encoder.encode(text));
      if (cursor === null) controller.close();
    },
  });
}

export const GET: APIRoute = async ({ request }) => {
  const own = await requireResearchLog(request);
  if ("response" in own) return own.response;
  return new Response(download(own.log, own.userId), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": 'attachment; filename="p5stage-research-log.json"',
      "Cache-Control": "private, no-store",
    },
  });
};

export const DELETE: APIRoute = async ({ request, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;
  const own = await requireResearchLog(request);
  if ("response" in own) return own.response;
  await own.log.erase(own.userId);
  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "no-store" },
  });
};
