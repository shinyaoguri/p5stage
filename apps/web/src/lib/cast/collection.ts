/** Cast で順に映すコレクション (#1437) の、本体の API と画面で共有する形。 */

import type { CastWork } from "./work-access";

/** Cast の URL と API で、コレクションを指す欄。値は `<スタジオ>.<コレクション>`。 */
export const COLLECTION_PARAM = "collection";

/** 順に映す作品。 */
export interface CastProgram extends CastWork {
  /** 自動で切り替えるときに映しておく長さ (秒)。 */
  readonly seconds: number;
  /** 開いた時点で映せるか。映す直前にもう一度確かめる。 */
  readonly performable: boolean;
}

export interface CastCollection {
  readonly title: string;
  readonly works: readonly CastProgram[];
}

export function castCollectionRef(
  studioId: string,
  collectionId: string
): string {
  return `${studioId}.${collectionId}`;
}
