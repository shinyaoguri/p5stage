/**
 * スタジオ (#207 / #282) の画面の URL。
 *
 * サーバ (ページ・API) とブラウザ (フォームのスクリプト・ヘッダーのメニュー) の両方が
 * 組み立てるので 1 か所に置く。片方だけ変えると、作った直後の遷移先や招待 URL が
 * 静かに 404 になる。
 */

/** 自分のスタジオの一覧と作成。中身はセッションの本人で引く (URL に人を持たない)。 */
export const STUDIOS_PATH = "/studios";

/** スタジオページ。所属者にだけ見せる (ADR 0035 の決定 3 を ADR 0043 が引き継ぐ)。 */
export function studioPath(studioId: string): string {
  return `${STUDIOS_PATH}/${encodeURIComponent(studioId)}`;
}

/**
 * スタジオの設定。主催だけ (#397)。招待 URL・見える範囲と参加の仕方・スタジオの情報・
 * 受付・複製を、作品を見るスタジオページから分けて置く。
 */
export function studioSettingsPath(studioId: string): string {
  return `${studioPath(studioId)}/settings`;
}

/** 提出状況。主催だけ (#1333 / ADR 1333)。 */
export function studioSubmissionsPath(studioId: string): string {
  return `${studioPath(studioId)}/submissions`;
}

/**
 * コレクションのページ (#762 / #917)。出された作品と作業中の様子を並べる。見える範囲は
 * スタジオページと同じ規則 (`loadStudioPage`)。進み具合・系譜・差分はこの下に置く。
 */
export function studioCollectionPath(
  studioId: string,
  collectionId: string
): string {
  return `${studioPath(studioId)}/collections/${encodeURIComponent(collectionId)}`;
}

/** コレクションの進み具合。主催だけ (#275 / ADR 0057)。 */
export function studioProgressPath(
  studioId: string,
  collectionId: string
): string {
  return `${studioCollectionPath(studioId, collectionId)}/progress`;
}

/** 進み具合の中の、1 人の欄。提出状況の表から開く (#1333)。 */
export function progressAnchor(login: string): string {
  return `member-${login}`;
}

/** コレクションの雛形からの派生の系譜。主催だけ (#276 / ADR 0060)。 */
export function studioLineagePath(
  studioId: string,
  collectionId: string
): string {
  return `${studioCollectionPath(studioId, collectionId)}/lineage`;
}

/** 出された作品の 2 つの版の差分。主催だけ (#275 / ADR 0057)。 */
export function studioDiffPath(
  studioId: string,
  collectionId: string,
  diff: {
    readonly sketchId: string;
    readonly from: string;
    readonly to: string;
  }
): string {
  const query = new URLSearchParams({
    sketch: diff.sketchId,
    from: diff.from,
    to: diff.to,
  });
  return `${studioCollectionPath(studioId, collectionId)}/diff?${query.toString()}`;
}

/** 招待ページ。鍵を知っている人がメンバーとして参加する入口 (ADR 0043 の決定 1)。 */
export function studioJoinPath(studioId: string, inviteToken: string): string {
  return `${studioPath(studioId)}/join/${encodeURIComponent(inviteToken)}`;
}

/**
 * クラスの頃の URL (`/classes`・`/c/<id>`・`/c/<id>/join/<token>`) を、いまの URL に
 * 読み替える。当たらない URL は null。
 *
 * すでに配られた招待 URL やブックマークを切らないため、旧ルートはミドルウェア
 * (`middleware.ts`) がここで求めた先へ 301 で転送する (ADR 0043 の決定 1)。
 * 引数はデコード済みのパス片ではなく、リクエストの
 * パスそのもの (`URL.pathname`) を受ける。パス片を一度デコードしてから組み立て直すので、
 * 転送先の書き方は `studioPath` / `studioJoinPath` と必ず揃う。
 */
export function legacyClassRedirect(pathname: string): string | null {
  if (pathname === "/classes" || pathname === "/classes/") return STUDIOS_PATH;
  const match = /^\/c\/([^/]+)(?:\/join\/([^/]+))?\/?$/.exec(pathname);
  if (match === null) return null;
  const studioId = decodeSegment(match[1] ?? "");
  if (studioId === null) return null;
  const token = match[2];
  if (token === undefined) return studioPath(studioId);
  const inviteToken = decodeSegment(token);
  if (inviteToken === null) return null;
  return studioJoinPath(studioId, inviteToken);
}

/** 壊れたパーセント符号は転送しない (404 のままにする)。 */
function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}
