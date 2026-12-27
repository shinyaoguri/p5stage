/**
 * 教材を読みながら書き換える (#1425 / ADR 1425) ときの、その回の並び。
 *
 * `GET /api/studios/:id/collections/:cid/lesson`。エディタが左に出す解説の、前後の作品と
 * 出す口があるかを決めるのに引く。見える範囲はコレクションのページと同じ (`loadStudioPage`)。
 * コードを伏せたピックは、書き換えようとするとコードが見えるので返さない。中身そのものは
 * 版の API から取る。人ごとの値なので `private, no-store`。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { jsonError } from "../../../../../../lib/http/api";
import {
  isCodeHidden,
  memberLabel,
  memberNamesVisible,
} from "../../../../../../lib/studios/access";
import {
  LIVE_HIDDEN,
  withoutLive,
} from "../../../../../../lib/sketches/edit-visibility";
import { focusRevision } from "../../../../../../lib/studios/collection-focus";
import { isStudioId } from "../../../../../../lib/studios/id";
import type { Lesson, LessonItem } from "../../../../../../lib/studios/lesson";
import {
  studioAccess,
  studioUnavailable,
} from "../../../../../../lib/studios/release";
import {
  loadStudioPage,
  ownSketchesFromCollection,
} from "../../../../../../lib/studios/store";

export const prerender = false;

const notFound = () =>
  jsonError(404, "not_found", "コレクションが見つかりません");

export const GET: APIRoute = async ({ params, request }) => {
  const id = params.id ?? "";
  const cid = params.cid ?? "";
  if (!isStudioId(id) || !isStudioId(cid)) return notFound();
  const { session, browse } = await studioAccess(request);
  if (session !== null) {
    const closed = studioUnavailable(request, session, "studio.participate");
    if (closed !== null) return closed;
  }
  if (!browse) return notFound();
  const viewerId = session?.user.id ?? null;
  const page = await loadStudioPage(env.DB, id, viewerId);
  const found = page?.collections.find(
    ({ collection }) => collection.id === cid
  );
  if (page === null || found === undefined) return notFound();

  const names = new Map(
    memberNamesVisible(page.role)
      ? page.members.map((member) => [member.userId, member.displayName])
      : []
  );
  const saved =
    viewerId === null
      ? new Map<string, string>()
      : await ownSketchesFromCollection(env.DB, viewerId, cid);

  const items = found.entries.flatMap(({ entry, sketch }): LessonItem[] => {
    // 書き換える元は区切り済みの版にする。書いている途中の版は、後で消えうる。
    const revision = focusRevision(withoutLive(sketch, LIVE_HIDDEN), false);
    if (revision === null || isCodeHidden(entry.hideCode, sketch.visibility)) {
      return [];
    }
    return [
      {
        sketchId: sketch.id,
        title: sketch.title,
        author: memberLabel(
          sketch.ownerLogin,
          names.get(sketch.ownerId) ?? null
        ),
        ownerLogin: sketch.ownerLogin,
        kind: entry.kind,
        revision,
        visibility: sketch.visibility,
        saved:
          sketch.ownerId === viewerId
            ? sketch.id
            : (saved.get(sketch.id) ?? null),
      },
    ];
  });
  const lesson: Lesson = {
    title: found.collection.title,
    submits: page.role !== null && page.studio.archivedAt === null,
    items,
  };
  return Response.json(lesson, {
    headers: { "Cache-Control": "private, no-store" },
  });
};
