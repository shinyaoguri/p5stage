/**
 * ログイン後の戻り先 (`next`) の検査。
 *
 * 戻り先は外から渡される値なので、そのまま `Location` に載せると**オープンリダイレクト**になる
 * (ログインを餌に任意のサイトへ送り出せる)。だから「同一オリジンの `/` で始まるパス」だけを
 * 通し、それ以外は呼び出し側の既定の戻り先へ倒す。
 *
 * 例外は呼び出し側が名指しで渡したオリジン (`allowedOrigins`) の絶対 URL だけ — 今は cast の
 * 顔 (#673 / ADR 0081 決定 2: ログインは本体の画面へ送り、戻り先は cast のホストに限る)。
 *
 * 判定は文字列の見た目ではなく **URL として解釈した結果のオリジン**で行う。`//evil.example`
 * や `/\evil.example` はブラウザがプロトコル相対 URL として別オリジンに解釈するので、
 * 先頭が `/` かどうかだけでは防げない。
 *
 * ブラウザ (同意ダイアログ) とサーバ (login / callback) の両方から使う純関数。
 */

/** ログインを始めるエンドポイント。戻り先はクエリ `next` で受け取る。 */
export const LOGIN_PATH = "/api/auth/login";

/** 戻り先を載せるクエリの名前。 */
export const NEXT_PARAM = "next";

/**
 * 戻り先の長さの上限。cookie に載せるので 4KB の上限に余裕を残す。
 * 作品ページや招待ページのパスはこれで十分に収まる。
 */
export const MAX_RETURN_TO_LENGTH = 512;

/** 解釈の基準にするだけの仮のオリジン。結果のオリジンが変わったら外へ出ている。 */
const PROBE_ORIGIN = "https://return-to.invalid";

/**
 * 戻り先として通してよい値なら、正規化したパス (パス + クエリ + フラグメント) を返す。
 * 通せないなら `null` (呼び出し側が既定の戻り先へ倒す)。
 */
export function sanitizeReturnTo(
  raw: string | null | undefined,
  allowedOrigins: readonly string[] = []
): string | null {
  if (typeof raw !== "string") return null;
  if (raw.length === 0 || raw.length > MAX_RETURN_TO_LENGTH) return null;
  // `/` 始まりでなければパスではない (`javascript:`・`https://…`・相対パス)。
  if (!raw.startsWith("/")) return sanitizeAbsolute(raw, allowedOrigins);
  // `//host` と `/\host` はプロトコル相対として別オリジンに解釈される。
  if (raw.startsWith("//") || raw.startsWith("/\\")) return null;
  // 制御文字 (タブ・改行を含む) は URL の解釈で黙って落とされ、見た目と中身がずれる。
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;

  let parsed: URL;
  try {
    parsed = new URL(raw, PROBE_ORIGIN);
  } catch {
    return null;
  }
  if (parsed.origin !== PROBE_ORIGIN) return null;

  const path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  // ログインのエンドポイントそのものへ戻すと、もう一度認可へ送り出す輪になる。
  if (parsed.pathname.startsWith("/api/auth/")) return null;
  return path;
}

/**
 * 名指しで許したオリジンの絶対 URL なら、正規化した URL を返す。判定は URL として解釈した
 * 結果のオリジンで行う (`https://cast.example@evil.example` のような見た目に惑わされない)。
 * 利用者情報 (`user:pass@`) の付いた URL は通さない。
 */
function sanitizeAbsolute(
  raw: string,
  allowedOrigins: readonly string[]
): string | null {
  if (allowedOrigins.length === 0) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (!allowedOrigins.includes(parsed.origin)) return null;
  return parsed.href;
}

/** 今いるページへ戻ってくるログインの URL。戻り先を通せなければ既定のまま。 */
export function buildLoginHref(currentPath: string): string {
  const next = sanitizeReturnTo(currentPath);
  if (next === null) return LOGIN_PATH;
  return `${LOGIN_PATH}?${new URLSearchParams({ [NEXT_PARAM]: next })}`;
}
