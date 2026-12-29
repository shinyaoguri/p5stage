/**
 * 本番ではまだ出していない機能の URL を開いた人への、Beta の案内 (#1168)。
 *
 * パスだけで決め、対象があるかは確かめない。あるときだけ案内すると、見えないスタジオの有無が分かる。
 */

import { onlyInBeta } from "./access";
import type { Feature } from "./stages";

const SECTIONS: readonly (readonly [RegExp, Feature])[] = [
  [/^\/(?:explore\/)?studios(?:\/|$)/, "studioParticipation"],
  [/^\/stages(?:\/|$)/, "stageViewing"],
  [/^\/@[^/]+\/collections(?:\/|$)/, "personalCollections"],
  [/^\/following(?:\/|$)/, "followNotices"],
];

/** 言語の頭を外したパスが、Beta でだけ使える画面のものか。 */
export function betaOnlyPage(request: Request, pathname: string): boolean {
  return SECTIONS.some(
    ([pattern, feature]) =>
      pattern.test(pathname) && onlyInBeta(request, feature)
  );
}
