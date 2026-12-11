/**
 * 本体サイト・実行 iframe・アセット配信のオリジン構成。
 *
 * p5stage は他者のコードを自動実行するため、実行 iframe は本体と必ず別オリジンに置く
 * (docs/requirements.md 5.1)。他者がアップロードしたアセットも本体とも実行環境とも
 * 別のオリジンから配る (ADR 0014)。オリジンはデプロイ環境ごとに変わる設定値なので、
 * 「互いに別オリジンである」という要件はここで実行時に検証し、構成ミスを起動時に落とす。
 */

/** 検証済みのオリジン構成。含まれるオリジンは互いに必ず異なる。 */
export interface Origins {
  /** 本体サイト (エディタ・ギャラリー・API) のオリジン */
  readonly web: string;
  /** 実行 iframe を配信するオリジン。postMessage の origin 検証にも使う */
  readonly preview: string;
  /**
   * アセット (R2 の不変 blob) を配るオリジン。
   *
   * 実行環境はこの値を知らなくてよい (解決済みの URL を本体から受け取る — ADR 0014)
   * ので、渡さなかったときは null になる。
   */
  readonly assets: string | null;
}

/** オリジン構成が要件を満たさないときに投げる。 */
export class OriginConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OriginConfigError";
  }
}

/**
 * 単一の URL 文字列をオリジンへ正規化する。
 * パス・クエリ・末尾スラッシュは落とし、http(s) 以外は拒否する。
 */
function normalizeOrigin(value: string, label: string): string {
  if (value.trim() === "") {
    throw new OriginConfigError(`${label} のオリジンが空です`);
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new OriginConfigError(
      `${label} のオリジンが URL として不正です: ${value}`
    );
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new OriginConfigError(
      `${label} のオリジンは http / https のみ許可します: ${value}`
    );
  }

  return url.origin;
}

/**
 * オリジン構成を検証して返す。
 *
 * `assets` は省略できる。実行環境 (preview Worker) はアセットの配信先を知らないまま
 * 動くので、そこでも同じ関数で web / preview の関係を確かめられるようにするため。
 *
 * @throws {OriginConfigError} 値が不正なとき、または同一オリジンが混ざるとき
 */
export function resolveOrigins(input: {
  web: string;
  preview: string;
  assets?: string | null;
}): Origins {
  const web = normalizeOrigin(input.web, "web");
  const preview = normalizeOrigin(input.preview, "preview");

  if (web === preview) {
    throw new OriginConfigError(
      `実行 iframe は本体と別オリジンである必要があります (どちらも ${web})`
    );
  }

  if (input.assets === undefined || input.assets === null) {
    return { web, preview, assets: null };
  }

  const assets = normalizeOrigin(input.assets, "assets");
  if (assets === web || assets === preview) {
    throw new OriginConfigError(
      `アセットは本体とも実行 iframe とも別オリジンである必要があります (${assets})`
    );
  }

  return { web, preview, assets };
}

/**
 * 作品ごとの実行オリジンのテンプレートで、鍵を入れる場所 (#628)。
 *
 * 例: `https://s-{key}.p5stage.org`。鍵はホスト名の先頭のラベルに 1 つだけ置ける。
 */
export const SKETCH_KEY_PLACEHOLDER = "{key}";

/** 鍵の長さ (文字)。SHA-256 の先頭 128 bit を base32 にした長さ。 */
export const SKETCH_KEY_LENGTH = 26;

/** 小文字の base32 (RFC 4648 の字母を小文字にしたもの)。ホスト名は大文字と小文字を区別しない。 */
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/** 検証済みの作品ごとの実行オリジンのテンプレート (#628)。 */
export interface SketchOriginTemplate {
  /** `{key}` を含むテンプレート (オリジンの形に正規化したもの)。 */
  readonly template: string;
  /**
   * 本体の CSP の `frame-src` に足す値。先頭のラベルをワイルドカードにしたもの
   * (例 `https://*.p5stage.org`)。CSP のワイルドカードは先頭のラベルにしか書けない。
   */
  readonly source: string;
}

/**
 * 作品 ID から実行オリジンの鍵を作る (#628)。SHA-256 の先頭 128 bit を小文字の base32 に
 * した 26 文字。
 *
 * - 作品 ID は大文字と小文字を区別するが、ホスト名は区別しない。ID をそのまま使うと、
 *   大文字と小文字だけが違う 2 つの作品が同じオリジンになる
 * - **ID に戻せない値にする**。ホスト名は DNS の問い合わせや TLS の SNI で暗号化されずに
 *   流れる。限定公開は ID を知らないと開けないことが防御 (要件 3.4) なので、ホスト名から
 *   ID を読み取れてはならない
 */
export async function sketchOriginKey(sketchId: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sketchId))
  );
  let key = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of digest.subarray(0, 16)) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      key += BASE32[(buffer >> bits) & 31];
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) key += BASE32[(buffer << (5 - bits)) & 31];
  return key;
}

/** テンプレートに鍵を入れる。 */
function expand(template: string, key: string): string {
  return template.replace(SKETCH_KEY_PLACEHOLDER, key);
}

/**
 * 作品ごとの実行オリジンのテンプレートを検証して返す (#628)。空なら null
 * (作品ごとに分けず、すべて `preview` のオリジンで動かす)。
 *
 * 鍵を入れた値が本体・アセット・共有の実行オリジンのどれとも別のオリジンになることを、
 * {@link resolveOrigins} と同じく実行時に確かめる。
 *
 * @throws {OriginConfigError} 値が不正なとき
 */
export function resolveSketchOriginTemplate(
  template: string | null | undefined,
  origins: Origins
): SketchOriginTemplate | null {
  const value = template?.trim() ?? "";
  if (value === "") return null;

  const parts = value.split(SKETCH_KEY_PLACEHOLDER);
  if (parts.length !== 2) {
    throw new OriginConfigError(
      `作品の実行オリジンのテンプレートには ${SKETCH_KEY_PLACEHOLDER} を 1 つだけ置きます: ${value}`
    );
  }

  const sample = "a".repeat(SKETCH_KEY_LENGTH);
  const expanded = normalizeOrigin(expand(value, sample), "作品の実行");
  // パスやクエリが付いていた・ホスト名以外の場所に鍵があったなら、正規化で値が変わる。
  if (expanded !== expand(value, sample).replace(/\/$/, "")) {
    throw new OriginConfigError(
      `作品の実行オリジンのテンプレートはオリジンの形で書きます: ${value}`
    );
  }

  const url = new URL(expanded);
  const [first, ...rest] = url.hostname.split(".");
  if (first === undefined || !first.includes(sample) || rest.length === 0) {
    throw new OriginConfigError(
      `${SKETCH_KEY_PLACEHOLDER} はホスト名の先頭のラベルに置きます: ${value}`
    );
  }
  if (first.length > 63) {
    throw new OriginConfigError(
      `作品の実行オリジンのホスト名のラベルが長すぎます: ${value}`
    );
  }

  for (const other of [origins.web, origins.preview, origins.assets]) {
    if (other !== null && other === expanded) {
      throw new OriginConfigError(
        `作品の実行オリジンは本体・アセット・共有の実行オリジンと別である必要があります (${other})`
      );
    }
  }

  const port = url.port === "" ? "" : `:${url.port}`;
  return {
    // 鍵の場所は先頭のラベルの中なので、最初に現れる見本がそれに当たる。
    template: expanded.replace(sample, SKETCH_KEY_PLACEHOLDER),
    source: `${url.protocol}//*.${rest.join(".")}${port}`,
  };
}

/** 作品の実行オリジン (#628)。 */
export async function sketchOrigin(
  template: SketchOriginTemplate,
  sketchId: string
): Promise<string> {
  return expand(template.template, await sketchOriginKey(sketchId));
}

/**
 * オリジンが作品の実行オリジンの形か (#662)。テンプレートの `{key}` の場所に、
 * {@link sketchOriginKey} と同じ字母の 26 文字が入っているものだけを認める。
 */
export function isSketchOrigin(
  template: SketchOriginTemplate,
  origin: string
): boolean {
  const [head = "", tail = ""] = template.template.split(
    SKETCH_KEY_PLACEHOLDER
  );
  if (!origin.startsWith(head) || !origin.endsWith(tail)) return false;
  const key = origin.slice(head.length, origin.length - tail.length);
  return (
    key.length === SKETCH_KEY_LENGTH &&
    [...key].every((char) => BASE32.includes(char))
  );
}

/**
 * オリジンが作品の実行オリジンと同じ親ドメインの下 (CSP の `source` のワイルドカードが
 * 覆う範囲) にあるか (#662)。ワイルドカードの DNS とルートは、作品の実行オリジンの形で
 * ないホスト名 (打ち間違いなど) もここへ届ける。
 */
export function underSketchOriginParent(
  template: SketchOriginTemplate,
  origin: string
): boolean {
  const [scheme = "", parent = ""] = template.source.split("//*.");
  const prefix = `${scheme}//`;
  if (!origin.startsWith(prefix) || !origin.endsWith(`.${parent}`)) {
    return false;
  }
  return origin.length > prefix.length + parent.length + 1;
}
