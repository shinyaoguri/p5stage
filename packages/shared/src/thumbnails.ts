/**
 * サムネイル (実行結果の静止画) の共通定義。
 *
 * 撮るのは実行環境 (preview)、受け取って置くのは本体 (web)、URL を組み立てるのは
 * 作品ページ — 3 つの場所が同じ形式・同じ上限・同じ URL の作法を見る必要があるので、
 * ここに集める。
 */

/** 形式は PNG 1 つに絞る。読む側 (配信・検証) の分岐を増やさないため。 */
export const THUMBNAIL_MIME = "image/png";

/**
 * 受け取る上限 (バイト)。
 *
 * 撮る側が長辺 {@link MAX_THUMBNAIL_EDGE} まで縮めてから送るので、通常はこれに
 * 遠く及ばない。上限があるのは**送り手を信用しないため** — エンドポイントは認証済みでも、
 * 中身のバイト列は利用者のブラウザから来る。
 */
export const MAX_THUMBNAIL_BYTES = 512 * 1024;

/**
 * 縮小後の長辺 (px)。
 *
 * OGP のカード (1200x630 を推奨とする実装が多い) に足りる大きさで、かつ
 * PNG 1 枚が上限に収まる大きさ。**変換は撮る側で済ませて 1 枚だけ持つ**ので
 * (ADR 0019)、ここが実際に配られる唯一の寸法になる。
 */
export const MAX_THUMBNAIL_EDGE = 1200;

/** サムネイルを配る経路の前置き。本体のホストでは出さない (middleware.ts)。 */
export const THUMBNAIL_ROUTE_PREFIX = "/t/";

/**
 * サムネイルの識別子の、版と撮影の印の区切り (#891 / ADR 0134)。
 *
 * `~` は URL の非予約文字 (RFC 3986) で、R2 のキーにもそのまま書ける。版 (16 進) にも
 * 印 (base36) にも現れないので、区切りを取り違えない。
 */
export const THUMBNAIL_MARK_SEPARATOR = "~";

/** 版の書き方。web の `isRevisionSha` と同じ幅で受ける (短縮形・SHA-256 も通す)。 */
const REVISION = /^[0-9a-f]{7,64}$/;

/** 撮影の印の書き方。小文字の base36 だけ (`thumbnailMark` が作る形)。 */
const MARK = /^[0-9a-z]{1,16}$/;

/** サムネイルの識別子を読んだもの。 */
export interface ThumbnailId {
  /** 撮った版。照合 (`current_revision = ?`) はこの部分で行う。 */
  readonly revision: string;
  /** 撮影の印。印の無い旧形式 (`<revision>` だけ) なら null。 */
  readonly mark: string | null;
}

/**
 * サムネイルの識別子 (`<revision>~<撮影の印>`) を作る (#891 / ADR 0134)。
 *
 * 作者が同じ版で撮り直せるよう、版に撮影ごとの印を足す。**書いた画像は変わらない**
 * (同じキーに別の中身を書かない) という性質 (ADR 0019 決定 3) を保ったまま、同じ版に
 * 何枚でも置ける。
 */
export function formatThumbnailId(revision: string, mark: string): string {
  return `${revision}${THUMBNAIL_MARK_SEPARATOR}${mark}`;
}

/**
 * {@link formatThumbnailId} の逆。印の無い旧形式 (`<revision>`) も読む。形が違えば null。
 *
 * 値は URL のファイル名・R2 のキー・台帳の列から来るので、版と印の文字だけを通す
 * (`..` や `/` を R2 まで持って行かない)。
 */
export function parseThumbnailId(value: unknown): ThumbnailId | null {
  if (typeof value !== "string") return null;
  const at = value.indexOf(THUMBNAIL_MARK_SEPARATOR);
  const revision = at < 0 ? value : value.slice(0, at);
  const mark = at < 0 ? null : value.slice(at + 1);
  if (!REVISION.test(revision)) return null;
  if (mark !== null && !MARK.test(mark)) return null;
  return { revision, mark };
}

/**
 * 撮影の印を作る。時刻 (ミリ秒) の base36 に、同じミリ秒の 2 枚を分ける乱数の 2 文字を足す。
 *
 * 時刻を先に置くので、同じ版の印は撮った順に並ぶ (読み手の手掛かりで、正しさは並びに頼らない)。
 * `random` は 0 以上 1 未満 (`Math.random()` の値)。
 */
export function thumbnailMark(now: number, random: number): string {
  const time = Math.max(0, Math.floor(now)).toString(36);
  const salt = Math.floor(Math.min(Math.max(random, 0), 0.999999) * 36 * 36)
    .toString(36)
    .padStart(2, "0");
  return `${time}${salt}`;
}

/**
 * サムネイルの配信パス。
 *
 * 鍵は **(作品, 識別子)**。識別子は版と撮影の印 (`<revision>~<印>` — ADR 0134。古い
 * 画像は `<revision>` だけ) で、書いた画像は二度と変わらず (ADR 0011 と同じ考え方)、
 * 無効化の仕組みが要らない。
 *
 * 作品の ID であって Gist の ID ではない。Gist は作者の記録の置き場で、閲覧者に
 * その場所を渡さない (#445)。
 */
export function thumbnailPath(sketchId: string, thumbnailId: string): string {
  return `${THUMBNAIL_ROUTE_PREFIX}${sketchId}/${thumbnailId}.png`;
}

/** 縮小後の寸法。 */
export interface ThumbnailSize {
  readonly width: number;
  readonly height: number;
}

/**
 * 長辺が上限に収まる寸法を返す。描けない大きさ (0 以下・数でない) なら null。
 *
 * **縦横比は保つ**。作品は正方形も縦長もあり、決め打ちの枠に押し込めると
 * 作品ページで見えている画像と違うものが配られる。上限より小さい画像は拡大しない
 * (引き伸ばしても情報は増えず、バイト数だけ増える)。
 */
export function thumbnailSize(
  width: number,
  height: number,
  maxEdge: number = MAX_THUMBNAIL_EDGE
): ThumbnailSize | null {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (width <= 0 || height <= 0) return null;

  const scale = Math.min(maxEdge / width, maxEdge / height, 1);
  return {
    // 1px 未満に潰れると canvas が作れないので、必ず 1 は残す。
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * サムネイルを撮ったときの見え方 (UI 刷新 U-3 / ADR 0040)。単位は CSS ピクセルの整数。
 *
 * 一覧のカードは普段は静止画を出し、マウスを乗せた 1 枚だけを実際に動かす。そのとき
 * **静止画と同じ見え方**にするために、撮った時点の 2 つの値を画像と一緒に残す。
 *
 * - `viewport` … スケッチの文書の大きさ (= p5 の `windowWidth` / `windowHeight`)。
 *   画面幅に合わせて描くスケッチを、撮ったときと同じ大きさで描かせるため
 * - `canvas` … 撮った canvas の、文書の中での矩形。静止画はこの範囲を写したものなので、
 *   動かすときもこの範囲がカードの枠に収まるように縮める
 *
 * 画素の寸法 (`canvas.width`) ではなく CSS の寸法を持つのは、`pixelDensity` で
 * 画素が 2 倍・3 倍になっても、文書の中での見え方は変わらないため。
 */
export interface ThumbnailLayout {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly canvas: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
}

/**
 * 見え方として受ける値の上限 (CSS ピクセル、絶対値)。
 *
 * 寸法はそのまま実行 iframe の大きさになる。どの画面でもあり得ない桁を受けると、
 * 一覧でカードを 1 枚動かすだけで巨大な文書を描かせることになる。
 */
export const MAX_THUMBNAIL_LAYOUT_EDGE = 10_000;

/** 寸法として受けられるか (1 以上・上限以下の整数)。 */
function isLayoutEdge(value: number): boolean {
  return (
    Number.isInteger(value) && value >= 1 && value <= MAX_THUMBNAIL_LAYOUT_EDGE
  );
}

/** 位置として受けられるか (上限以内の整数。左や上へはみ出した負の値も受ける)。 */
function isLayoutOffset(value: number): boolean {
  return (
    Number.isInteger(value) && Math.abs(value) <= MAX_THUMBNAIL_LAYOUT_EDGE
  );
}

/**
 * 測った値 (小数を含む) を見え方に直す。読めない値なら null。
 *
 * 測る側 (ランナー) は `getBoundingClientRect` の小数をそのまま渡してよい。ここで
 * 整数に丸めてから上限を確かめる — **見え方は飾り**なので、1px の誤差より
 * 「保存のエンドポイントと台帳が同じ形を持つ」ことを取る。
 */
export function thumbnailLayout(values: {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}): ThumbnailLayout | null {
  const numbers = [
    values.viewportWidth,
    values.viewportHeight,
    values.x,
    values.y,
    values.width,
    values.height,
  ];
  if (!numbers.every((value) => Number.isFinite(value))) return null;
  const [vw, vh, x, y, w, h] = numbers.map((value) => Math.round(value)) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (!isLayoutEdge(vw) || !isLayoutEdge(vh)) return null;
  if (!isLayoutEdge(w) || !isLayoutEdge(h)) return null;
  if (!isLayoutOffset(x) || !isLayoutOffset(y)) return null;
  return {
    viewport: { width: vw, height: vh },
    canvas: { x, y, width: w, height: h },
  };
}

/**
 * 見え方を 1 行の文字列にする (`<文書の幅>,<高さ>,<canvas の x>,<y>,<幅>,<高さ>`)。
 *
 * 受け取りのエンドポイントの `?layout=` と、台帳の列 (`sketches.thumbnail_layout`)、
 * カードの `data-` 属性が同じ形を使う。読むのは {@link parseThumbnailLayout} 1 つ。
 */
export function formatThumbnailLayout(layout: ThumbnailLayout): string {
  return [
    layout.viewport.width,
    layout.viewport.height,
    layout.canvas.x,
    layout.canvas.y,
    layout.canvas.width,
    layout.canvas.height,
  ].join(",");
}

/** 整数の書き方。`1e3` や `0x10`・`+1`・空欄を数として通さない。 */
const INTEGER = /^-?\d{1,6}$/;

/**
 * {@link formatThumbnailLayout} の逆。形が違えば null。
 *
 * 値は利用者のブラウザから来る (受け取りのエンドポイント) ので、信頼境界の作法どおり、
 * 整数 6 つ以外の形はすべて弾く。
 */
export function parseThumbnailLayout(value: unknown): ThumbnailLayout | null {
  if (typeof value !== "string") return null;
  const parts = value.split(",");
  if (parts.length !== 6) return null;
  if (!parts.every((part) => INTEGER.test(part))) return null;
  const [vw, vh, x, y, w, h] = parts.map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return thumbnailLayout({
    viewportWidth: vw,
    viewportHeight: vh,
    x,
    y,
    width: w,
    height: h,
  });
}

/**
 * ランナーから届いた見え方 (オブジェクト) を読む。形が違えば null。
 *
 * 送り主のランナー文書は他者のコードが触れる文書の隣にいるので、`parseRunnerMessage`
 * の他の値と同じく中身を確かめる。整数であることまで求める (ランナーは
 * {@link thumbnailLayout} で丸めてから送る)。
 */
export function readThumbnailLayout(value: unknown): ThumbnailLayout | null {
  if (typeof value !== "object" || value === null) return null;
  const { viewport, canvas } = value as {
    viewport?: unknown;
    canvas?: unknown;
  };
  if (typeof viewport !== "object" || viewport === null) return null;
  if (typeof canvas !== "object" || canvas === null) return null;
  const v = viewport as Record<string, unknown>;
  const c = canvas as Record<string, unknown>;
  const numbers = [v.width, v.height, c.x, c.y, c.width, c.height];
  if (!numbers.every((n) => typeof n === "number" && Number.isInteger(n))) {
    return null;
  }
  return thumbnailLayout({
    viewportWidth: v.width as number,
    viewportHeight: v.height as number,
    x: c.x as number,
    y: c.y as number,
    width: c.width as number,
    height: c.height as number,
  });
}
