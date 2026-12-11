/**
 * 作品を動かすオリジンを、本体と同じ式で求める (#628 / ADR 0102)。
 *
 * `origins.ts` は Playwright の設定からも読まれるので、ワークスペースのパッケージに
 * 依らないよう別のファイルに置く。
 */

import { sketchOriginKey } from "../packages/shared/src/origins";

import { SKETCH_ORIGIN_TEMPLATE } from "./origins";

/** その作品を動かすオリジン (作品ページ・一覧のカード)。 */
export async function sketchRunOrigin(sketchId: string): Promise<string> {
  return SKETCH_ORIGIN_TEMPLATE.replace(
    "{key}",
    await sketchOriginKey(sketchId)
  );
}
