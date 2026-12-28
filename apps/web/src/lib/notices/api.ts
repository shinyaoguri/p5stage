/** フォローとお知らせの API の入口 (#1558)。どれも本人のログインと、この環境での提供が要る。 */

import { jsonError, rejectForeignOrigin, requireSession } from "../http/api";
import { canUseOperation } from "../release/access";
import type { ActiveSession } from "../session/store";

export async function noticeUser(
  request: Request,
  url: URL
): Promise<{ readonly session: ActiveSession } | { response: Response }> {
  if (request.method !== "GET") {
    const foreign = rejectForeignOrigin(request, url);
    if (foreign !== null) return { response: foreign };
  }
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth;
  return canUseOperation(request, auth.session, { kind: "notice.use" })
    ? auth
    : {
        response: jsonError(
          403,
          "notices_unavailable",
          "この環境ではフォローとお知らせを使えません"
        ),
      };
}

/** 人ごとに違う応答。共有キャッシュに載せない。 */
export function privateJson(body: unknown): Response {
  return Response.json(body, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
