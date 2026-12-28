/**
 * スタジオのコレクションを Cast で順に映す (#1437 / ADR 1437)。
 *
 * 見える作品はコレクションのページと同じ (`loadStudioPage`)。映せるかは、作品を 1 つ選んだときと
 * 同じ条件 (ADR 1109)。映すのは、提出・ピックした時点の版 (ADR 0137 決定 2)。
 */

import { CAST_FIT_MODES } from "@p5stage/shared";
import { env } from "cloudflare:workers";

import { jsonError } from "../http/api";
import { canUseOperation } from "../release/access";
import type { ActiveSession } from "../session/store";
import { isSketchId } from "../sketches/id";
import { isCodeHidden } from "../studios/access";
import { loadCollectionStage } from "../studios/collection-stage";
import { DEFAULT_ROTATION_INTERVAL_SECONDS } from "../studios/collection-rotation";
import { isStudioId } from "../studios/id";
import { loadStudioPage, type StudioPageEntry } from "../studios/store";
import type { StudioRole } from "../studios/studio";
import type { CastCollection, ShowingChange } from "./collection";
import { findMappings } from "./mappings";
import { loadRehearsals, type CurrentEntry } from "./rehearsals";
import { canPerformWork } from "./work-access";

interface OpenedCollection {
  readonly studioId: string;
  readonly collectionId: string;
  readonly title: string;
  readonly seconds: number;
  readonly stageId: string | null;
  readonly role: StudioRole | null;
  readonly entries: readonly StudioPageEntry[];
  readonly chosenFrom: number | null;
}

/** `<スタジオ>.<コレクション>` の指すコレクション。見えなければ null。 */
export async function openCastCollection(
  request: Request,
  session: ActiveSession | null,
  ref: string
): Promise<OpenedCollection | null> {
  const [studioId = "", collectionId = "", ...rest] = ref.split(".");
  if (rest.length > 0 || !isStudioId(studioId) || !isStudioId(collectionId)) {
    return null;
  }
  if (!canUseOperation(request, session, { kind: "studio.view" })) return null;
  const page = await loadStudioPage(env.DB, studioId, session?.user.id ?? null);
  const found = page?.collections.find(
    ({ collection }) => collection.id === collectionId
  );
  if (found === undefined) return null;
  return {
    studioId,
    collectionId,
    title: found.collection.title,
    stageId: found.collection.stageId,
    role: page?.role ?? null,
    seconds: found.collection.playSeconds ?? DEFAULT_ROTATION_INTERVAL_SECONDS,
    entries: programOrder(
      found.entries.filter(({ inProgram }) => inProgram),
      found.collection.resultsPublishedAt !== null
    ),
    chosenFrom: found.programChosen ? found.entries.length : null,
  };
}

/**
 * 映す順。主催のページは、並べ替えていない作品を受賞の印の順に並べる (ADR 0093)。発表する前に
 * その順で映すと結果が会場に漏れるので、印を見ない人と同じ順 (ピックが先、あとは出した順) に戻す。
 */
function programOrder(
  entries: readonly StudioPageEntry[],
  published: boolean
): readonly StudioPageEntry[] {
  if (published) return entries;
  const placed = entries.filter((row) => row.placed);
  const rest = entries.filter((row) => !row.placed);
  return [
    ...placed,
    ...rest.sort(
      ({ entry: a }, { entry: b }) =>
        Number(b.kind === "pick") - Number(a.kind === "pick") ||
        a.addedAt - b.addedAt ||
        (a.sketchId < b.sketchId ? -1 : 1)
    ),
  ];
}

/** 開いたコレクションから、映す作品の行を引く。映す対象でなければ、断る応答を返す。 */
export async function requireCollectionEntry(
  request: Request,
  session: ActiveSession | null,
  ref: string,
  sketchId: string
): Promise<{ entry: StudioPageEntry["entry"] } | { response: Response }> {
  const opened = await openCastCollection(request, session, ref);
  const found = opened?.entries.find(
    ({ entry }) => entry.sketchId === sketchId
  );
  // 開いた後に取り下げられた。無い作品と同じ符号にして、画面が次へ進めるようにする。
  return found === undefined
    ? {
        response: jsonError(
          404,
          "work_unavailable",
          "この作品は、もうコレクションにありません"
        ),
      }
    : { entry: found.entry };
}

/** 確かめた記録と比べる、今の行。 */
export const currentEntry = ({
  entry,
  mappingId,
  fit,
}: StudioPageEntry): CurrentEntry => ({
  sketchId: entry.sketchId,
  revision: entry.addedRevision,
  mappingId,
  fit,
});

/**
 * コレクションに出された作品を、見る人が Cast で映せるか。
 *
 * コードを伏せたピックは限定公開の作品だけなので、作者のほかは映せない。作者には見える。
 */
export const canPerformEntry = (
  { entry, sketch }: StudioPageEntry,
  viewerId: number | null
): boolean =>
  canPerformWork(sketch, viewerId) &&
  (sketch.ownerId === viewerId ||
    !isCodeHidden(entry.hideCode, sketch.visibility));

export async function castCollection(
  opened: OpenedCollection,
  viewerId: number | null
): Promise<CastCollection> {
  const stage = await loadCollectionStage(env.DB, opened.stageId, opened.role);
  const stageId = stage?.kind === "stage" ? stage.id : null;
  const chosen = opened.entries.flatMap(({ mappingId }) => mappingId ?? []);
  const mappings =
    stageId === null || chosen.length === 0
      ? null
      : await findMappings(env.DB, stageId, chosen);
  const rehearsals =
    stageId === null || opened.role !== "host"
      ? null
      : await loadRehearsals(
          env.DB,
          opened.collectionId,
          stageId,
          opened.entries.map(currentEntry)
        );
  return {
    title: opened.title,
    stageId,
    host: opened.role === "host",
    chosenFrom: opened.chosenFrom,
    works: opened.entries.map((row) => {
      const { sketch, playSeconds, mappingId, fit } = row;
      const own = sketch.ownerId === viewerId;
      const mapping = mappings?.get(mappingId ?? "");
      return {
        id: sketch.id,
        title: sketch.title,
        author: sketch.ownerLogin,
        visibility: sketch.visibility,
        own,
        seconds: playSeconds ?? opened.seconds,
        mapping: mapping
          ? { id: mapping.id, name: mapping.name, owner: mapping.owner }
          : null,
        mappingLost: stageId !== null && mappingId !== null && !mapping,
        fit,
        rehearsals: rehearsals?.get(sketch.id) ?? [],
        performable: canPerformEntry(row, viewerId),
      };
    }),
  };
}

/** 作品ごとの映し方を変える要求を読む。だめなら null。 */
export function parseShowings(body: unknown): ShowingChange["works"] | null {
  const works = (body as { works?: unknown } | null)?.works;
  if (typeof works !== "object" || works === null || Array.isArray(works))
    return null;
  const entries = Object.entries(works as Record<string, unknown>);
  const valid = entries.every(([id, value]) => {
    const { mapping, fit } = (value ?? {}) as Record<string, unknown>;
    return (
      isSketchId(id) &&
      (mapping === null || typeof mapping === "string") &&
      (fit === null || CAST_FIT_MODES.some((mode) => mode === fit))
    );
  });
  return valid && entries.length > 0 ? (works as ShowingChange["works"]) : null;
}

export const collectionMissing = () =>
  jsonError(404, "not_found", "コレクションが見つかりません");
