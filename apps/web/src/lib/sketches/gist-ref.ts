/**
 * Gist の ID の形の足切り。
 *
 * 外から来た値 (スタジオの複製元など) を GitHub や R2 のキーに使う前に、形で弾く。
 * GitHub まで持っていく前に止めておくと、無駄なリクエストもレート制限の消費も起きない。
 * 以前は人が貼った Gist の URL を読む取り込みの入口も持っていたが、取り込みはやめた
 * (ADR 0115)。
 */

/**
 * Gist の ID。16 進の並び (歴史的に 20 桁と 32 桁がある)。
 *
 * 長さを幅で見るのは、GitHub が桁数を明言していないため。上下の幅を持たせつつ、
 * 16 進以外は弾く — これで「URL の別の部分」や打ち間違いはここで止まる。
 */
const GIST_ID = /^[0-9a-f]{16,64}$/i;

/** Gist の ID の形か。 */
export function isGistId(value: string): boolean {
  return GIST_ID.test(value);
}

/** 台帳に書く環境。Beta は本番の台帳に載る (`gistScope`)。 */
export type GistScope =
  Exclude<import("@p5stage/shared").Environment, "beta"> | "local";

/** sketches s 用。移行 0070 より前の対応を受け入れるのは本番・手元だけ。 */
export const GIST_IN_SCOPE =
  "(s.gist_environment = ? OR (s.gist_environment IS NULL AND ? IN ('production', 'local')))";
