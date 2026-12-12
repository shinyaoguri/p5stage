import {
  OriginConfigError,
  isCastRunOrigin,
  isSketchOrigin,
  resolveCastOrigin,
  resolveCastRunOriginTemplate,
  resolveSketchOriginTemplate,
  underSketchOriginParent,
  type Origins,
} from "@p5stage/shared";

/** 実行環境を配るオリジンの設定 (wrangler.jsonc の vars)。 */
export interface ServedOriginConfig {
  /** 本体のオリジン */
  readonly web: string;
  /** 共有の実行オリジン (`preview.p5stage.org`)。custom domain で受ける */
  readonly preview: string;
  /** 作品ごとの実行オリジンのテンプレート (#628)。空なら作品ごとに分けない */
  readonly sketchTemplate: string;
  /** cast の画面のオリジン (#673)。cast の使い捨ての実行オリジンを埋め込む親 */
  readonly cast: string;
  /** cast の使い捨ての実行オリジンのテンプレート (#673)。空なら受けない */
  readonly castRunTemplate: string;
}

/**
 * このオリジンへのリクエストに実行環境を返すなら、その文書を埋め込める親のオリジンを返す。
 * 返さないなら null (#662・#673)。
 *
 * 作品ごとの実行オリジンは `*.p5stage.org` のワイルドカードの DNS とルートで受けるので、
 * 打ち間違えたホスト名 (`www` など) もこの Worker に届く。親ドメインの下では共有の実行
 * オリジン・作品の実行オリジンの形 (`s-<鍵>`)・cast の使い捨ての実行オリジンの形
 * (`c-<鍵>`) だけを受け、ほかは断る。親ドメインの外 (PR ごとの workers.dev・手元の
 * localhost) はワイルドカードと関係ないので通す。
 *
 * 親は、cast の使い捨ての実行オリジンでは **cast の画面だけ**、ほかは本体だけ。cast の
 * 主の窓も出力窓も cast のオリジンにあり (ADR 0081 決定 4)、本体のページが cast の実行
 * オリジンを埋め込む理由は無い。逆に cast の画面が作品の実行オリジンを埋め込む理由も無い。
 *
 * 手元の `wrangler dev` は URL のホスト名を最初のルート (preview.p5stage.org) に書き換えてから
 * Worker に渡すので、e2e ではこの検査に届かない (test/served-origin.test.ts で押さえる)。
 *
 * @throws {OriginConfigError} 設定が不正なとき (本体と同じく実行時に止める)
 */
export function embedderFor(
  origin: string,
  config: ServedOriginConfig
): string | null {
  const preview = new URL(config.preview).origin;
  const origins: Origins = { web: config.web, preview, assets: null };
  const sketch = resolveSketchOriginTemplate(config.sketchTemplate, origins);
  const castRun = resolveCastRun(config, origins, sketch);

  if (castRun !== null && isCastRunOrigin(castRun.template, origin)) {
    return castRun.cast;
  }
  if (origin === preview) return config.web;
  if (sketch !== null && isSketchOrigin(sketch, origin)) return config.web;

  const parents = [sketch, castRun?.template ?? null];
  return parents.some(
    (template) => template !== null && underSketchOriginParent(template, origin)
  )
    ? null
    : config.web;
}

/** cast の使い捨ての実行オリジンの設定。テンプレートが空なら null。 */
function resolveCastRun(
  config: ServedOriginConfig,
  origins: Origins,
  sketch: ReturnType<typeof resolveSketchOriginTemplate>
) {
  if (config.castRunTemplate.trim() === "") return null;
  if (config.cast.trim() === "") {
    throw new OriginConfigError(
      "cast の実行オリジンのテンプレートには cast のオリジンが要ります"
    );
  }
  const cast = resolveCastOrigin(config.cast, origins);
  const template = resolveCastRunOriginTemplate(
    config.castRunTemplate,
    { ...origins, cast },
    sketch
  );
  return template === null ? null : { cast, template };
}
