/**
 * ステージで映す作品を作り始める (#1110 / ADR 1110) ために、エディタの URL で引き継ぐもの。
 *
 * 映すステージ・主催が見本に選んだマッピング・応募先の回を持つ。作品にもコレクションにも
 * 書かない。D1 にも DOM にも触らない。
 */

import { SIMULATE_PARAM, WORK_PARAM } from "../cast/collection";
import { isStudioId } from "./id";
import { STAGE_PARAM } from "./stage-calls";

export interface StageMake {
  readonly stageId: string;
  /** 映し方の見本。無ければ、自分が最後に保存したものか、はじめの形で映る。 */
  readonly mapping: string | null;
  /** 応募先の回。ステージのページから始めたなら null。 */
  readonly call: {
    readonly studioId: string;
    readonly collectionId: string;
  } | null;
}

const MAPPING_PARAM = "mapping";
const CALL_PARAM = "call";
const UUID = /^[a-f0-9-]{36}$/;

export function stageMakeQuery({ stageId, mapping, call }: StageMake): string {
  return new URLSearchParams([
    [STAGE_PARAM, stageId],
    ...(mapping === null ? [] : [[MAPPING_PARAM, mapping]]),
    ...(call === null
      ? []
      : [[CALL_PARAM, `${call.studioId}.${call.collectionId}`]]),
  ]).toString();
}

/** 新しい作品を書き始める URL。書きかけの別の作品は戻さない。 */
export const stageMakePath = (make: StageMake): string =>
  `/edit?new&${stageMakeQuery(make)}`;

export function stageMakeFromUrl(search: string): StageMake | null {
  const params = new URLSearchParams(search);
  const stageId = params.get(STAGE_PARAM) ?? "";
  if (!UUID.test(stageId)) return null;
  const mapping = params.get(MAPPING_PARAM);
  const [studioId = "", collectionId = "", ...rest] = (
    params.get(CALL_PARAM) ?? ""
  ).split(".");
  return {
    stageId,
    mapping: mapping !== null && UUID.test(mapping) ? mapping : null,
    call:
      rest.length === 0 && isStudioId(studioId) && isStudioId(collectionId)
        ? { studioId, collectionId }
        : null,
  };
}

/** 作品を会場の模型に映して見る、Cast の URL の検索部。 */
export function stageMakeCastQuery(
  { stageId, mapping }: StageMake,
  sketchId: string
): string {
  const query = stageMakeQuery({ stageId, mapping, call: null });
  return `?${query}&${WORK_PARAM}=${sketchId}&${SIMULATE_PARAM}=1`;
}
