/**
 * スタジオのコレクションを Cast で順に映す (#1437 / ADR 1437)。
 *
 * 見える作品はコレクションのページと同じ (`loadStudioPage`)。映せるかは、作品を 1 つ選んだときと
 * 同じ条件 (ADR 1109)。映すのは、提出・ピックした時点の版 (ADR 0137 決定 2)。
 */

import { env } from "cloudflare:workers";

import { jsonError } from "../http/api";
import { canUseOperation } from "../release/access";
import type { ActiveSession } from "../session/store";
import { isCodeHidden } from "../studios/access";
import { DEFAULT_ROTATION_INTERVAL_SECONDS } from "../studios/collection-rotation";
import { isStudioId } from "../studios/id";
import { loadStudioPage, type StudioPageEntry } from "../studios/store";
import type { CastCollection } from "./collection";
import { canPerformWork } from "./work-access";

interface OpenedCollection {
  readonly title: string;
  readonly seconds: number;
  readonly entries: readonly StudioPageEntry[];
}

/** `<スタジオ>.<コレクション>` の指すコレクション。見えなければ null。 */
export async function openCastCollection(
  request: Request,
  session: ActiveSession,
  ref: string
): Promise<OpenedCollection | null> {
  const [studioId = "", collectionId = "", ...rest] = ref.split(".");
  if (rest.length > 0 || !isStudioId(studioId) || !isStudioId(collectionId)) {
    return null;
  }
  if (!canUseOperation(request, session, { kind: "studio.view" })) return null;
  const page = await loadStudioPage(env.DB, studioId, session.user.id);
  const found = page?.collections.find(
    ({ collection }) => collection.id === collectionId
  );
  if (found === undefined) return null;
  return {
    title: found.collection.title,
    seconds: found.collection.playSeconds ?? DEFAULT_ROTATION_INTERVAL_SECONDS,
    entries: found.entries,
  };
}

export function castCollection(
  opened: OpenedCollection,
  viewerId: number
): CastCollection {
  return {
    title: opened.title,
    works: opened.entries.map(({ entry, sketch, playSeconds }) => {
      const own = sketch.ownerId === viewerId;
      return {
        id: sketch.id,
        title: sketch.title,
        author: sketch.ownerLogin,
        visibility: sketch.visibility,
        own,
        seconds: playSeconds ?? opened.seconds,
        // コードを伏せたピックは限定公開の作品だけなので、作者のほかは映せない。作者には見える。
        performable:
          canPerformWork(sketch, viewerId) &&
          (own || !isCodeHidden(entry.hideCode, sketch.visibility)),
      };
    }),
  };
}

export const collectionMissing = () =>
  jsonError(404, "not_found", "コレクションが見つかりません");
