/**
 * 本体のページの CSP を、実行時にしか決まらない部分で仕上げる (ADR 0075)。
 *
 * 土台は Astro の `security.csp` (`astro.config.mjs`) がページごとに出すヘッダー。
 * スクリプトのハッシュはそちらが数える。ここで足すのは、ビルド時の設定に書けないもの:
 *
 * - `frame-src`: 実行 iframe のオリジン (ADR 0007)。環境ごとに違い、E2E は別の値を渡す。
 *   動画の埋め込み 2 つ (ADR 0056) もここでまとめて足す
 * - `img-src` / `media-src`: アセット配信のオリジン (ADR 0014)。サムネイル・動くサムネイル・
 *   アセットの一覧はここから来る。本番は `https:` に含まれるが、http の開発環境と
 *   E2E では含まれないので、名指しで足す
 * - `connect-src`: cast の顔が呼ぶ本体の API (#673 / ADR 0081 決定 2)。本体のページは
 *   自分のオリジンしか呼ばないので足さない。例外は、研究用の統計の受け口を足す作品ページ
 *   (#825) と、運営用の Web Analytics の送信先を足す `/` と `/explore` (#828 / ADR 0126)
 * - `script-src` のオリジン: 運営用の Web Analytics のビーコンの配信元 (#828)。読み込む
 *   ページだけで足す。`/edit` では、本人のスクリプトを読む `blob:` を足す (#491)。`blob:` の URL を
 *   作れるのは既にスクリプトを動かせる者だけなので、HTML の差し込みからは使えない
 * - `frame-ancestors 'none'`: 本体を他所に埋め込ませない。`<meta>` では効かず、
 *   ヘッダーでだけ効くので、ヘッダーを仕上げるここに置く
 * - `script-src` の nonce: Cloudflare の JavaScript Detections が差し込むインライン
 *   スクリプトは、CSP ヘッダーの nonce を付けて差し込まれる。**自分たちのスクリプトには
 *   付けない** — HTML に現れないので、差し込まれた攻撃のスクリプトは使えない
 */

/** スタジオの説明の Markdown で埋め込める動画 (ADR 0056)。 */
export const EMBED_FRAME_SOURCES = [
  "https://www.youtube-nocookie.com",
  "https://player.vimeo.com",
] as const;

/** Astro がページの応答に付ける CSP のヘッダー名。 */
export const CSP_HEADER = "content-security-policy";

export interface CspRuntimeSources {
  /** 実行 iframe のオリジン。設定が壊れていれば null (iframe を許さない)。 */
  previewOrigin: string | null;
  /**
   * 作品ごとの実行オリジンをまとめた CSP の値 (例 `https://*.p5stage.org` — #628)。
   * 作品ごとに分けていない・設定が壊れていれば null。
   */
  sketchOriginSource?: string | null;
  /** アセット配信のオリジン。未設定なら null。 */
  assetsOrigin: string | null;
  /** `connect-src` に足すオリジン (cast の顔から呼ぶ本体 — #673)。 */
  connectSources?: readonly string[];
  /** `script-src` に足す読み込み元 (Web Analytics のビーコン — #828、`/edit` の `blob:` — #491)。 */
  scriptSources?: readonly string[];
  /** 応答ごとの nonce (base64)。 */
  nonce: string;
}

type Directives = Map<string, string[]>;

function parse(header: string): Directives {
  const directives: Directives = new Map();
  for (const part of header.split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name === undefined || name === "") continue;
    const key = name.toLowerCase();
    // 同じ名前が 2 度あればブラウザは最初だけを採るので、それに合わせる。
    if (directives.has(key)) continue;
    directives.set(key, values);
  }
  return directives;
}

function serialize(directives: Directives): string {
  return Array.from(directives, ([name, values]) =>
    [name, ...values].join(" ")
  ).join("; ");
}

function append(directives: Directives, name: string, sources: string[]) {
  // 土台に無い directive は default-src を継いでいる。足すときに新しく作ると継ぎが
  // 切れるので、default-src の値から始める。
  const values = directives.get(name) ?? directives.get("default-src") ?? [];
  // `'none'` は他の値と並べると無視されるので、足すときは外す。
  const merged = values.filter((value) => value !== "'none'");
  for (const source of sources) {
    if (!merged.includes(source)) merged.push(source);
  }
  directives.set(name, merged);
}

/** Astro が出した CSP に、実行時の部分を足したものを返す。 */
export function finalizeCsp(
  header: string,
  {
    previewOrigin,
    sketchOriginSource = null,
    assetsOrigin,
    connectSources = [],
    scriptSources = [],
    nonce,
  }: CspRuntimeSources
): string {
  const directives = parse(header);

  const frames: string[] = [...EMBED_FRAME_SOURCES];
  if (sketchOriginSource !== null) frames.unshift(sketchOriginSource);
  if (previewOrigin !== null) frames.unshift(previewOrigin);
  append(directives, "frame-src", frames);

  if (assetsOrigin !== null) {
    append(directives, "img-src", [assetsOrigin]);
    append(directives, "media-src", [assetsOrigin]);
  }

  if (connectSources.length > 0) {
    append(directives, "connect-src", [...connectSources]);
  }

  directives.set("frame-ancestors", ["'none'"]);

  // 要素のスクリプトは `script-src-elem` があればそちらだけで判定される (ブラウザは
  // `script-src` へ戻らない) ので、ある方すべてに足す。
  const scripts = [...scriptSources, `'nonce-${nonce}'`];
  append(directives, "script-src", scripts);
  if (directives.has("script-src-elem")) {
    append(directives, "script-src-elem", scripts);
  }

  return serialize(directives);
}

/** 応答ごとの nonce。128 bit を base64 で。 */
export function createCspNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
