/**
 * Gist の履歴を読むクライアント (#701 / ADR 0109 決定 3)。
 *
 * p5stage が持つ版のコピーは作品ごとに最新 N 版と止めた版だけになる (ADR 0109 決定 2)。
 * それより古い版の一覧と中身は、作者の Gist (正本 — ADR 0065) からサーバが読む。
 *
 * 叩くのは配信の再検証と同じ OAuth App の client credentials (ADR 0011)。閲覧者は
 * ログインしていないので、利用者のトークンは使えない。応答の検証は `gist.ts` と同じく自前。
 */

import {
  contentHeaders,
  GistError,
  headers,
  parseGistContent,
  readGistFile,
  toGistError,
  verifyGistIdentity,
  type GistAuth,
  type GistContent,
} from "./gist";

/** 一覧の 1 ページの件数。GitHub が受ける上限。 */
export const GIST_COMMITS_PER_PAGE = 100;

/** Gist のコミット (= 版) 1 つ。 */
export interface GistCommit {
  readonly revision: string;
  /** GitHub のコミット時刻 (エポックミリ秒)。p5stage がコピーを持った時刻ではない。 */
  readonly committedAt: number;
}

/** 一覧の 1 ページ。並びは GitHub のまま (新しい順)。 */
export interface GistCommitPage {
  readonly commits: readonly GistCommit[];
  /** 次のページがありうるか。満杯のページの後ろにはまだあると読む。 */
  readonly hasNext: boolean;
}

/**
 * 一覧の応答を読む。形の違う要素は飛ばす (1 つの欠けで一覧ごと捨てない)。
 * 配列でなければ失敗にする — 読めないものを「履歴が空」と取り違えない。
 */
export function parseGistCommits(value: unknown): GistCommit[] {
  if (!Array.isArray(value)) {
    throw new GistError("api", "GitHub の応答が想定と違う形でした");
  }

  const commits: GistCommit[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const raw = item as { version?: unknown; committed_at?: unknown };
    if (typeof raw.version !== "string" || raw.version === "") continue;
    const committedAt =
      typeof raw.committed_at === "string" ? Date.parse(raw.committed_at) : NaN;
    if (!Number.isFinite(committedAt)) continue;
    commits.push({ revision: raw.version, committedAt });
  }
  return commits;
}

async function getJson(
  url: URL,
  requestHeaders: HeadersInit
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      redirect: "manual",
      method: "GET",
      headers: requestHeaders,
    });
  } catch {
    throw new GistError("network", "GitHub に接続できませんでした");
  }

  if (!response.ok) throw await toGistError(response);

  try {
    return await response.json();
  } catch {
    throw new GistError("api", "GitHub の応答を解釈できませんでした");
  }
}

/**
 * Gist のコミットの一覧を 1 ページ読む (`GET /gists/{id}/commits`)。
 *
 * ページ番号は新しい方から数える。作者が保存するとページの境目がずれるので、
 * 呼び出し側は「どの時点の一覧か」を鍵に含めてキャッシュする (`older-revisions.ts`)。
 */
export async function listGistCommits(
  apiOrigin: string,
  auth: GistAuth,
  gistId: string,
  page: number
): Promise<GistCommitPage> {
  const url = new URL(
    `/gists/${encodeURIComponent(gistId)}/commits`,
    apiOrigin
  );
  url.searchParams.set("per_page", String(GIST_COMMITS_PER_PAGE));
  url.searchParams.set("page", String(page));

  const commits = parseGistCommits(await getJson(url, headers(auth)));
  return { commits, hasNext: commits.length >= GIST_COMMITS_PER_PAGE };
}

/**
 * ある版の Gist を読む (`GET /gists/{id}/{sha}`)。
 *
 * `parseGistContent` を通すので、`LICENSE` とタイトルファイルは今の版と同じく外れる。
 * **呼び出し側は、一覧に載っている SHA でしか呼ばない** (ADR 0109 決定 3)。
 */
export async function fetchGistAtRevision(
  apiOrigin: string,
  auth: GistAuth,
  gistId: string,
  revision: string
): Promise<GistContent> {
  const url = new URL(
    `/gists/${encodeURIComponent(gistId)}/${encodeURIComponent(revision)}`,
    apiOrigin
  );
  return await parseGistContent(await getJson(url, contentHeaders(auth)));
}

/** ある版の Gist のツリーの全体。`LICENSE` とタイトルファイルも外さない。 */
export interface GistTree {
  /** 中身を正しく読めたファイル。名前 → 中身。 */
  readonly files: Readonly<Record<string, string>>;
  /** 中身を正しく読めなかったファイル。名前 → blob の SHA。 */
  readonly unreadable: Readonly<Record<string, string>>;
}

/**
 * ある版の Gist のツリーを、欠けなく読む (#1183)。欠けや取り違えが無いと言い切れなければ null。
 *
 * `fetchGistAtRevision` は作者に見せる中身を返すので、`LICENSE` などを外す。こちらは Gist を
 * 書き換える前の突き合わせに使うので、全ファイルを読めたもの・読めなかったものに分けて返す
 * (判定は同じ `readGistFile` — #1187)。
 */
export async function fetchGistTree(
  apiOrigin: string,
  auth: GistAuth,
  gistId: string,
  ownerId: number,
  revision: string
): Promise<GistTree | null> {
  const url = new URL(
    `/gists/${encodeURIComponent(gistId)}/${encodeURIComponent(revision)}`,
    apiOrigin
  );
  const body = await getJson(url, contentHeaders(auth));
  const content = await parseGistContent(body);
  verifyGistIdentity(content, gistId, ownerId);
  if (content.revision !== revision) {
    throw new GistError("api", "GitHub が別の版を返しました");
  }

  const raw = body as {
    readonly files: Readonly<Record<string, unknown>>;
    readonly truncated?: unknown;
  };
  // 一覧に載りきらないファイルがある。
  if (raw.truncated === true) return null;

  const files: Record<string, string> = {};
  const unreadable: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw.files)) {
    if (typeof value !== "object" || value === null) continue;
    // 名前を鍵にした入れ物に載らない (代入しても黙って消える) 名前。
    if (name === "__proto__") return null;
    const { content: text, sha } = await readGistFile(value);
    if (sha === null) return null;
    if (text === null) unreadable[name] = sha;
    else files[name] = text;
  }
  return { files, unreadable };
}
