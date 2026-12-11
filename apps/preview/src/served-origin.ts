import {
  isSketchOrigin,
  resolveSketchOriginTemplate,
  underSketchOriginParent,
} from "@p5stage/shared";

/** 実行環境を配るオリジンの設定 (wrangler.jsonc の vars)。 */
export interface ServedOriginConfig {
  /** 本体のオリジン */
  readonly web: string;
  /** 共有の実行オリジン (`preview.p5stage.org`)。custom domain で受ける */
  readonly preview: string;
  /** 作品ごとの実行オリジンのテンプレート (#628)。空なら作品ごとに分けない */
  readonly sketchTemplate: string;
}

/**
 * このオリジンへのリクエストに実行環境を返すか (#662)。
 *
 * 作品ごとの実行オリジンは `*.p5stage.org` のワイルドカードの DNS とルートで受けるので、
 * 打ち間違えたホスト名 (`www`・`cast` など) もこの Worker に届く。親ドメインの下では
 * 共有の実行オリジンと作品の実行オリジンの形 (`s-<鍵>`) だけを受け、ほかは断る。
 * 親ドメインの外 (PR ごとの workers.dev・手元の localhost) はワイルドカードと関係ないので通す。
 *
 * 手元の `wrangler dev` は URL のホスト名を最初のルート (preview.p5stage.org) に書き換えてから
 * Worker に渡すので、e2e ではこの検査に届かない (test/served-origin.test.ts で押さえる)。
 *
 * @throws {OriginConfigError} テンプレートが不正なとき (本体と同じく実行時に止める)
 */
export function servesOrigin(
  origin: string,
  config: ServedOriginConfig
): boolean {
  const preview = new URL(config.preview).origin;
  const template = resolveSketchOriginTemplate(config.sketchTemplate, {
    web: config.web,
    preview,
    assets: null,
  });
  if (template === null || origin === preview) return true;
  if (isSketchOrigin(template, origin)) return true;
  return !underSketchOriginParent(template, origin);
}
