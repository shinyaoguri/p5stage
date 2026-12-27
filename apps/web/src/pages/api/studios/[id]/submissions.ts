/**
 * スタジオの提出状況の CSV (#1333 / ADR 1333)。**主催 (共同主催を含む) だけ**。
 *
 * - 未ログイン → 401
 * - 主催でない (メンバー・非所属者・無い ID・削除したスタジオ) → 404 (ADR 0035 の決定 3)
 *
 * スタジオの中だけの名前 (ADR 0082) を含むので、共有キャッシュには載せない。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { jsonError, requireSession } from "../../../../lib/http/api";
import { LOCALE_BASES } from "../../../../lib/i18n/locale";
import { isStudioId } from "../../../../lib/studios/id";
import { studioUnavailable } from "../../../../lib/studios/release";
import { loadStudioSubmissions } from "../../../../lib/studios/store";
import {
  submissionCsv,
  submissionTable,
} from "../../../../lib/studios/submissions";

export const prerender = false;

export const GET: APIRoute = async ({ request, url, params }) => {
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.participate");
  if (closed !== null) return closed;

  const id = params.id ?? "";
  // 形が違う値を D1 まで持って行かない。存在の確認ではなく足切り。
  const found = isStudioId(id)
    ? await loadStudioSubmissions(env.DB, id, auth.session.user.id)
    : null;
  if (found === null) {
    return jsonError(404, "not_found", "スタジオが見つかりません");
  }

  const locale = url.searchParams.get("locale") === "en" ? "en" : "ja";
  const csv = submissionCsv(
    submissionTable(found.collections, found.members, found.submissions),
    {
      locale,
      base: url.origin + LOCALE_BASES[locale],
      truncated: found.truncated,
    }
  );
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="submissions-${id}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
};
