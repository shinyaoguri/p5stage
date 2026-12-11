/**
 * 作品を動かす実行オリジン (#628 / ADR 0103)。
 *
 * 作品ページ・一覧のカードは、作品ごとに固定のオリジン (`s-<鍵>.<ドメイン>`) で作品を
 * 動かす。作品が閲覧者の端末に置いたデータを、別の作品が読み書きできないようにするため。
 * テンプレート (`PUBLIC_SKETCH_ORIGIN_TEMPLATE`) が空なら、今までどおり共有の実行オリジン
 * (`PUBLIC_PREVIEW_ORIGIN`) で動かす。エディタとトップの見本は共有の実行オリジンのまま。
 */

import { env } from "cloudflare:workers";

import {
  resolveSketchOriginTemplate,
  sketchOrigin,
  type Origins,
  type SketchOriginTemplate,
} from "@p5stage/shared";

/** 設定値をそのまま返す。未設定なら空文字。検証は `resolveSketchOriginTemplate` が受け持つ。 */
export function configuredSketchOriginTemplate(): string {
  const values = env as unknown as Record<string, string | undefined>;
  return values.PUBLIC_SKETCH_ORIGIN_TEMPLATE ?? "";
}

/**
 * 検証済みのテンプレート。空なら null (作品ごとに分けない)。
 *
 * @throws {OriginConfigError} 値が不正なとき (他のオリジンの設定ミスと同じく画面で知らせる)
 */
export function sketchOriginTemplate(
  origins: Origins
): SketchOriginTemplate | null {
  return resolveSketchOriginTemplate(configuredSketchOriginTemplate(), origins);
}

/** その作品を動かすオリジン。テンプレートが無ければ共有の実行オリジン。 */
export async function runOriginFor(
  origins: Origins,
  template: SketchOriginTemplate | null,
  sketchId: string
): Promise<string> {
  return template === null
    ? origins.preview
    : await sketchOrigin(template, sketchId);
}
