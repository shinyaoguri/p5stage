/**
 * Gist API のクライアント (Phase 2-3)。
 *
 * **叩くのは Worker で、ブラウザではない** (ADR 0010)。トークンはサーバ側に封じてある
 * ので (ADR 0009) そもそもブラウザからは叩けないし、閲覧のトラフィックを GitHub へ
 * 直接流さない約束 (要件 5.2) とも同じ向きになる。
 *
 * 応答の検証は自前 (`assets.json` の検証も手書きにした — ADR 0003 の 3-2 補足)。
 */

import {
  LICENSE_FILE,
  isTitleFileContent,
  type SketchFiles,
} from "@p5stage/shared";

import { isGistId } from "../sketches/gist-ref";
import type { GistFilePayload } from "../sketches/gist-payload";

import { gitObject, type Bytes } from "./git-objects";

/**
 * 失敗の種類。呼び出し側は**種類で分岐する** (文言で分岐させない)。
 *
 * - `auth` トークンが無効。ログインをやり直してもらうしかない
 * - `not_found` Gist が無い。GitHub 側で消された場合を含む (要件 6 の tombstone)
 * - `rate_limit` レート制限。時間をおけば直る
 * - `rejected` GitHub が内容を受け付けなかった (422)。送る側の問題
 * - `api` それ以外の GitHub 起因
 * - `network` GitHub まで届かなかった
 */
export type GistErrorKind =
  "auth" | "not_found" | "rate_limit" | "rejected" | "api" | "network";

export class GistError extends Error {
  readonly kind: GistErrorKind;
  /**
   * 次に送ってよくなるまでの秒数 (`rate_limit` のときだけ。ほかは null)。
   *
   * 制限中に送り続けると連携 (OAuth App) ごと締め出されうるので、呼び出し側は
   * この間 GitHub へ送らない (#705)。
   */
  readonly retryAfterSeconds: number | null;

  constructor(
    kind: GistErrorKind,
    message: string,
    retryAfterSeconds: number | null = null
  ) {
    super(message);
    this.name = "GistError";
    this.kind = kind;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** 書き込みの結果。`revision` が作品のスナップショット (要件 3.2)。 */
export interface GistRevision {
  readonly id: string;
  /** 人が開ける URL。 */
  readonly url: string;
  /** リビジョンの SHA。履歴の 1 点を指す。 */
  readonly revision: string;
  /**
   * その版が Gist でできた時刻 (ミリ秒、`history[0].committed_at`)。読めなければ null。
   *
   * 配信の版の世代として比べる (#778)。同じ Gist への書き込みを GitHub が並べた順なので、
   * 配信処理の完了順が入れ替わっても、どちらが新しい版かはこれで決まる。
   */
  readonly committedAt: number | null;
}

/** 読み出した Gist の中身。 */
export interface GistContent extends GistRevision {
  readonly files: SketchFiles;
  /**
   * 中身を正しく読めなかったファイル名。1MB 超で切り詰められたもの (名前の由来) と、
   * UTF-8 のテキストでないもの (画像など — #1187)。見分け方は `readGistFile`。
   *
   * 名前だけは分かるので分けて返す。**削除の差分を作るときは名前が要る**一方、
   * 中身を見せる側は「取れていない」ことを知らないと欠けたまま表示してしまう。
   */
  readonly truncated: readonly string[];
  /**
   * `truncated` のうち、Gist にある blob の SHA が分かったもの。名前 → SHA (#1020)。
   *
   * Gist へ後から push する経路 (ADR 0153) は、中身を送らずにツリーへ残すのにこの SHA を使う。
   * REST は SHA を項目として返さないので、`raw_url` の途中の 40 桁から読む (`rawUrlBlobSha`)。
   * 読めなかったファイルはここに無い。
   */
  readonly truncatedBlobs: Readonly<Record<string, string>>;
  /**
   * Gist のファイルが 300 を超え、一覧に載りきらなかったか (#1192 / ADR 1192)。
   *
   * 真なら、`files` にも `truncated` にも**名前すら無いファイル**が Gist にある。ここに無い
   * 名前を「Gist に無い」と読んで一式を書き直したり、名前の差分を取ったりしない。
   */
  readonly fileListIncomplete: boolean;
  readonly description: string;
  /**
   * 持ち主 (GitHub の数値 ID)。読めなければ null。
   *
   * login ではなく数値で持つ。改名で変わらないので、セッションの利用者
   * (`users.id` = GitHub の数値 ID) とそのまま比べられる。
   */
  readonly ownerId: number | null;
  /**
   * 公開 Gist か。
   *
   * **作成後に変えられない値** (ADR 0010) なので、取り込むときは作品の公開範囲を
   * これに合わせるしかない。
   */
  readonly isPublic: boolean;
  /**
   * `LICENSE` ファイルの中身 (#289 / ADR 0044)。無ければ null。
   *
   * **`files` には入れない。** `LICENSE` は p5stage が D1 のライセンスから書くコピーで、
   * 作者が編集するファイルではない。ここで外しておけば、エディタの読み込み・保存前の
   * 差分 (`replaceableNames` に載らないので消されない)・配信用のコピー (R2)・取り込み・
   * 派生の親の読み込みのすべてに一か所で効く。中身を別に持つのは、取り込みが
   * 「元の Gist に作者自身の `LICENSE` があったか」を見分けるため。
   */
  readonly license: string | null;
  /**
   * p5stage が書いたタイトルファイル (中身の 1 行目に目印がある `!<作品名>.md`) の名前
   * (#303 / ADR 0046)。
   *
   * `LICENSE` と同じ理由で **`files` には入れない**。名前だけを返すのは、保存が
   * 「今の作品名ではないタイトルファイル」を消すため (改名の後始末)。前の作品名を
   * D1 に持たなくて済む。
   */
  readonly titleFiles: readonly string[];
}

/**
 * Gist 1 件の URL。
 *
 * 宛先を定数で持たず引数で受けるのは、E2E がテストダブルを指せるようにするため
 * (`origins.ts` / ADR 0013)。**省略できるようにはしない** — 渡し忘れが
 * 「テストのつもりで本物の GitHub を叩いていた」に化けるのを型で止める。
 */
function gistUrl(apiOrigin: string, gistId: string): URL {
  return new URL(`/gists/${encodeURIComponent(gistId)}`, apiOrigin);
}

/**
 * どの資格で GitHub を叩くか。
 *
 * - `user` 利用者自身のトークン。**書き込みは必ずこちら** (要件 5.2)。5,000 回/時/人
 * - `app` OAuth App の client credentials。**公開情報の読み出し専用**。
 *   5,000 回/時/app。閲覧経路の再検証に使う (ADR 0011)
 *
 * 匿名 (資格なし) は選択肢に入れない。60 回/時/IP で、Workers の出口 IP は
 * 多数の利用者と共有される。304 がレート制限を消費しなくなるのも認証付きの場合だけ。
 */
export type GistAuth =
  | { readonly kind: "user"; readonly token: string }
  | {
      readonly kind: "app";
      readonly clientId: string;
      readonly clientSecret: string;
    };

export function userAuth(token: string): GistAuth {
  return { kind: "user", token };
}

export function appAuth(clientId: string, clientSecret: string): GistAuth {
  return { kind: "app", clientId, clientSecret };
}

/** 資格を `Authorization` の値へ移す。 */
export function authorizationValue(auth: GistAuth): string {
  if (auth.kind === "user") return `Bearer ${auth.token}`;
  return `Basic ${btoa(`${auth.clientId}:${auth.clientSecret}`)}`;
}

/** User-Agent は GitHub API の要件 (無いと 403)。 */
export function headers(auth: GistAuth): HeadersInit {
  return {
    Authorization: authorizationValue(auth),
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "p5stage",
    "Content-Type": "application/json",
  };
}

/**
 * Gist の中身を読む要求のヘッダ (#1187)。ファイルの中身を、元のバイト列の base64 で受け取る。
 *
 * 既定の media type は中身を元のまま返さない。画像などは黙って base64 の文字列になり、正しい
 * UTF-8 でも制御文字は `^[` のような書き方に変わる (`\u001b` と文字で書いた所も変わる)。
 * それを作者のファイルとして読むと、次の保存で元のファイルを壊す。
 *
 * この media type は Gist の API の文書に載っていない (実際の応答で確かめた — #1187)。無視されて
 * 既定の形で返っても、`readGistFile` が SHA を照合するので、壊れた中身は読まない。
 */
export function contentHeaders(auth: GistAuth): HeadersInit {
  return {
    ...headers(auth),
    Accept: "application/vnd.github.base64+json",
  };
}

/** 待つ時間の手がかりが応答に無いときの秒数。GitHub は「1 分以上」と書いている。 */
const DEFAULT_RETRY_AFTER_SECONDS = 60;

/**
 * 二次レート制限の応答の文言。「You have exceeded a secondary rate limit」で始まる。
 *
 * 文言で見分けるのは最後の手がかり。ヘッダに何も出ないことがあり、ステータスは
 * 権限が無いときと同じ 403 なので、ほかに分ける材料が無い。
 */
const RATE_LIMIT_MESSAGE = /rate limit/i;

/**
 * 制限が明けるまでの秒数を、GitHub が示す順に読む (#705)。`retry-after` →
 * 残数 0 なら枠が戻る時刻 (`x-ratelimit-reset`) → どちらも無ければ 1 分。
 *
 * https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api
 */
export function retryAfterSeconds(headers: Headers, now: number): number {
  const retryAfter = Number(headers.get("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.ceil(retryAfter);
  }
  if (headers.get("x-ratelimit-remaining") === "0") {
    const seconds = Math.ceil(
      Number(headers.get("x-ratelimit-reset")) - now / 1000
    );
    if (Number.isFinite(seconds) && seconds > 0) return seconds;
  }
  return DEFAULT_RETRY_AFTER_SECONDS;
}

/**
 * レート制限の応答か。
 *
 * 制限は 403 でも来る。通常の上限なら残数が 0 だが、**二次レート制限では残数が
 * 残っていることが多い**ので、`retry-after` と本文の文言も見る (#705)。
 */
export function isRateLimited(
  response: Response,
  message: string | undefined
): boolean {
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  return (
    response.headers.get("x-ratelimit-remaining") === "0" ||
    response.headers.has("retry-after") ||
    (message !== undefined && RATE_LIMIT_MESSAGE.test(message))
  );
}

/** GitHub からの返事を種類に分ける。 */
export async function toGistError(response: Response): Promise<GistError> {
  const message = await response
    .json()
    .then((body) => {
      const value = (body as { message?: unknown } | null)?.message;
      return typeof value === "string" ? value : undefined;
    })
    .catch(() => undefined);

  if (isRateLimited(response, message)) {
    return new GistError(
      "rate_limit",
      "GitHub の利用制限に達しました。時間をおいてお試しください",
      retryAfterSeconds(response.headers, Date.now())
    );
  }
  if (response.status === 401) {
    return new GistError(
      "auth",
      "GitHub の認証が切れました。ログインし直してください"
    );
  }
  if (response.status === 404) {
    return new GistError("not_found", "Gist が見つかりません");
  }
  if (response.status === 422) {
    return new GistError(
      "rejected",
      message ?? "GitHub が内容を受け付けませんでした"
    );
  }
  return new GistError(
    "api",
    message ?? `GitHub API エラー (${response.status})`
  );
}

async function callGistApi(
  url: URL,
  token: string,
  init: RequestInit
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      redirect: "manual",
      headers: init.headers ?? headers(userAuth(token)),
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

interface RawGist {
  id?: unknown;
  html_url?: unknown;
  description?: unknown;
  history?: unknown;
  files?: unknown;
  /** 一覧に載りきらないファイルがあるか。1 ファイルの `truncated` とは別。 */
  truncated?: unknown;
  owner?: unknown;
  public?: unknown;
}

/**
 * 持ち主の数値 ID。読めなければ null。
 *
 * 匿名 Gist には `owner` が無い。読めないことを 0 や「自分」に倒すと、
 * 取り込みの所有者確認がすり抜ける。**分からないときは分からないまま返す**。
 */
function parseOwnerId(value: unknown): number | null {
  if (typeof value !== "object" || value === null) return null;
  const id = (value as { id?: unknown }).id;
  return typeof id === "number" ? id : null;
}

/**
 * 書き込みの応答から、作ったリビジョンを取り出す。
 *
 * `history[0]` が最新。ここが読めないと「保存できたが、どのリビジョンか分からない」に
 * なる。後から辿れない保存は履歴として意味を持たないので、欠けていれば失敗にする。
 */
export function parseGistRevision(value: unknown): GistRevision {
  const gist = (value ?? {}) as RawGist;
  const history = Array.isArray(gist.history) ? gist.history : [];
  const latest = history[0] as
    { version?: unknown; committed_at?: unknown } | undefined;
  const version = latest?.version;
  const committedAt =
    typeof latest?.committed_at === "string"
      ? Date.parse(latest.committed_at)
      : NaN;

  if (
    typeof gist.id !== "string" ||
    typeof gist.html_url !== "string" ||
    typeof version !== "string"
  ) {
    throw new GistError("api", "GitHub の応答が想定と違う形でした");
  }

  return {
    id: gist.id,
    url: gist.html_url,
    revision: version,
    committedAt: Number.isFinite(committedAt) ? committedAt : null,
  };
}

/**
 * Gist のファイルの `raw_url` から blob の SHA を読む。読めなければ null (#1020)。
 *
 * `raw_url` は `https://gist.githubusercontent.com/<owner>/<id>/raw/<blob の SHA>/<名前>` の形で、
 * 1MB 超で中身が truncated になったファイルでも、途中の 40 桁はツリーの blob の SHA と一致する
 * (実 Gist で照合 — ADR 0153 の追記)。GitHub が文書で約束した形ではないので、`raw` の次の区画が
 * SHA の形をしているときだけ読み、それ以外は「分からない」に倒す。誤った SHA を読んでも、
 * Gist に無い blob を指すツリーは受け手が断るので、Gist は壊れない。
 */
export function rawUrlBlobSha(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string") return null;
  let segments: string[];
  try {
    segments = new URL(rawUrl).pathname.split("/");
  } catch {
    return null;
  }
  const at = segments.indexOf("raw");
  const sha = at === -1 ? undefined : segments[at + 1];
  return sha !== undefined && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

/** Gist の 1 ファイルを読んだ結果。 */
export interface GistFileRead {
  /** 元のファイルと同じだと言い切れる中身。言い切れなければ null。 */
  readonly content: string | null;
  /** Gist にある blob の SHA。分からなければ null。 */
  readonly sha: string | null;
}

/** 応答の `content` を、`encoding` に従ってバイト列に戻す。戻せなければ null。 */
function contentBytes(content: string, encoding: unknown): Bytes | null {
  if (encoding !== "base64") return new TextEncoder().encode(content);
  let binary: string;
  try {
    binary = atob(content);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * 応答の 1 ファイルを読む (#1187)。**中身を書き戻しても元のファイルを壊さない**と言い切れる
 * ときだけ中身を返す。作者のファイルを読む所 (`parseGistContent`) と、書き換える前の突き合わせ
 * (`fetchGistTree`) が同じ判定を使う。
 *
 * - 切り詰められた (`truncated`)・base64 として読めない → 読めない
 * - 中身から計算した blob の SHA が `raw_url` の SHA と違う → 読めない (GitHub が書き換えて返した)
 * - UTF-8 として正しくない (画像など) → 読めない。BOM は中身として残す
 *
 * `raw_url` から SHA が分からないときは照合できないので、残りの条件だけで決める。
 */
export async function readGistFile(raw: object): Promise<GistFileRead> {
  const file = raw as {
    content?: unknown;
    encoding?: unknown;
    truncated?: unknown;
    raw_url?: unknown;
  };
  const sha = rawUrlBlobSha(file.raw_url);
  const unreadable = { content: null, sha };
  if (file.truncated === true || typeof file.content !== "string") {
    return unreadable;
  }
  const bytes = contentBytes(file.content, file.encoding);
  if (bytes === null) return unreadable;
  if (sha !== null && (await gitObject("blob", bytes)).sha !== sha) {
    return unreadable;
  }
  try {
    const content = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
    return { content, sha };
  } catch {
    return unreadable;
  }
}

/** 読み出しの応答を、スケッチのファイル構成へ移す。 */
export async function parseGistContent(value: unknown): Promise<GistContent> {
  const revision = parseGistRevision(value);
  const gist = (value ?? {}) as RawGist;

  if (typeof gist.files !== "object" || gist.files === null) {
    throw new GistError("api", "GitHub の応答が想定と違う形でした");
  }

  const files: Record<string, string> = {};
  const truncated: string[] = [];
  const truncatedBlobs: Record<string, string> = {};
  let license: string | null = null;
  const titleFiles: string[] = [];

  for (const [name, raw] of Object.entries(
    gist.files as Record<string, unknown>
  )) {
    // 削除されたファイルは null で並ぶことがある。
    if (typeof raw !== "object" || raw === null) continue;
    const { content, sha } = await readGistFile(raw);

    // 読めなかったかの判定より前に外す。外し損ねると、大きな `LICENSE` は「読めなかった
    // ファイル」として名前が残り、取り込みや派生が断られる。名前はちょうど `LICENSE`
    // だけ — `license` や `LICENSE.md` は作者のファイルとしてそのまま見せる。
    if (name === LICENSE_FILE) {
      license = content ?? "";
      continue;
    }

    // タイトルファイルは名前ではなく中身の目印で見分ける (ADR 0046)。目印の無い
    // `!notes.md` は作者のファイルとして残す。中身を読めなかったファイルは
    // 目印を確かめられないので、作者のファイルの側へ倒す。
    if (content !== null && isTitleFileContent(content)) {
      titleFiles.push(name);
      continue;
    }

    if (content === null) {
      truncated.push(name);
      if (sha !== null) truncatedBlobs[name] = sha;
      continue;
    }
    files[name] = content;
  }

  return {
    ...revision,
    files,
    truncated,
    truncatedBlobs,
    fileListIncomplete: gist.truncated === true,
    description: typeof gist.description === "string" ? gist.description : "",
    ownerId: parseOwnerId(gist.owner),
    // 読めなければ secret 扱い。**公開の側へは倒さない** (誤りが「意図しない公開」に
    // ならない向きを選ぶ)。
    isPublic: gist.public === true,
    license,
    titleFiles,
  };
}

export function verifyGistIdentity(
  content: Pick<GistContent, "id" | "ownerId">,
  gistId: string,
  ownerId: number
) {
  if (
    content.id !== gistId ||
    content.ownerId !== ownerId ||
    !Number.isSafeInteger(ownerId) ||
    ownerId <= 0
  )
    throw new GistError("api", "Gist と作者の対応を確認できませんでした");
}

export interface CreateGistOptions {
  readonly ownerId: number;
  /** GitHub API の宛先 (`origins.ts`)。 */
  readonly apiOrigin: string;
  readonly token: string;
  readonly files: GistFilePayload;
  readonly description: string;
  /**
   * 公開 Gist にするか。
   *
   * **作成時にしか決められない** (GitHub は後から secret に戻せない)。保存の
   * エンドポイントは常に false で作り、作品の公開範囲は p5stage 側だけで持つ
   * (#165 / ADR 0010 の補足)。
   */
  readonly isPublic: false;
}

export async function createGist(
  options: CreateGistOptions
): Promise<GistRevision> {
  const body = await callGistApi(
    new URL("/gists", options.apiOrigin),
    options.token,
    {
      method: "POST",
      body: JSON.stringify({
        description: options.description,
        public: options.isPublic,
        files: options.files,
      }),
    }
  );
  const revision = parseGistRevision(body);
  const raw = body as RawGist;
  if (!isGistId(revision.id) || raw.public !== false)
    throw new GistError("api", "secret Gist の作成を確認できませんでした");
  verifyGistIdentity(
    { id: revision.id, ownerId: parseOwnerId(raw.owner) },
    revision.id,
    options.ownerId
  );
  return revision;
}

export interface UpdateGistOptions {
  readonly ownerId: number;
  /** GitHub API の宛先 (`origins.ts`)。 */
  readonly apiOrigin: string;
  readonly token: string;
  readonly gistId: string;
  readonly files: GistFilePayload;
  readonly description: string;
}

export async function updateGist(
  options: UpdateGistOptions
): Promise<GistRevision> {
  const body = await callGistApi(
    gistUrl(options.apiOrigin, options.gistId),
    options.token,
    {
      method: "PATCH",
      body: JSON.stringify({
        description: options.description,
        files: options.files,
      }),
    }
  );
  const revision = parseGistRevision(body);
  verifyGistIdentity(
    { id: revision.id, ownerId: parseOwnerId((body as RawGist).owner) },
    options.gistId,
    options.ownerId
  );
  return revision;
}

/**
 * Gist を消す。
 *
 * 使うのは**作ったばかりの Gist の後始末**だけ (作品に紐付ける競争に負けたとき)。
 * 利用者の Gist を消す操作なので、それ以外の用途で呼ばない。
 */
export async function deleteGist(
  apiOrigin: string,
  token: string,
  gistId: string
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(gistUrl(apiOrigin, gistId), {
      redirect: "manual",
      method: "DELETE",
      headers: headers(userAuth(token)),
    });
  } catch {
    throw new GistError("network", "GitHub に接続できませんでした");
  }
  // 消えていれば目的は果たされている。
  if (!response.ok && response.status !== 404)
    throw await toGistError(response);
}

/**
 * 所有者として Gist を読む (編集の再開・保存前の差分作り)。
 *
 * トークンを付けて読む。secret gist は URL を知っていれば匿名でも読めるが、匿名の
 * レート制限は IP ごと 60 回/時で、Workers の出口 IP は多数の利用者で共有される。
 * 認証付きなら利用者ごと 5000 回/時になるので、**読みも本人のトークンで**行う。
 *
 * 閲覧者への配信はこの関数を使わない (トークンを持つ人がいない) → `fetchGistForDelivery`。
 */
export async function fetchGist(
  apiOrigin: string,
  token: string,
  gistId: string,
  ownerId?: number
): Promise<GistContent> {
  const body = await callGistApi(gistUrl(apiOrigin, gistId), token, {
    method: "GET",
    headers: contentHeaders(userAuth(token)),
  });
  const content = await parseGistContent(body);
  if (ownerId !== undefined) verifyGistIdentity(content, gistId, ownerId);
  return content;
}

/** 条件付き GET の結果。変わっていなければ中身は来ない。 */
export type ConditionalGist =
  | { readonly kind: "unchanged" }
  | {
      readonly kind: "changed";
      readonly content: GistContent;
      /** 次の問い合わせに付ける値。無ければ次は無条件の GET になる。 */
      readonly etag: string | null;
    };

/**
 * 配信のために Gist を読み直す (ADR 0011)。
 *
 * 閲覧者はログインしていないので、**利用者のトークンは使えない**。OAuth App の
 * client credentials で叩き、5,000 回/時/app の枠に載せる。
 *
 * `etag` を渡すと条件付き GET になる。**変わっていなければ 304 で、認証付きなら
 * レート制限を消費しない**。これが効くおかげで、GitHub の消費が閲覧数ではなく
 * 「実際に中身が変わった回数」に比例する形になる。
 */
export async function fetchGistForDelivery(
  apiOrigin: string,
  auth: GistAuth,
  gistId: string,
  etag: string | null
): Promise<ConditionalGist> {
  const requestHeaders = new Headers(contentHeaders(auth));
  if (etag !== null) requestHeaders.set("If-None-Match", etag);

  let response: Response;
  try {
    response = await fetch(gistUrl(apiOrigin, gistId), {
      redirect: "manual",
      method: "GET",
      headers: requestHeaders,
    });
  } catch {
    throw new GistError("network", "GitHub に接続できませんでした");
  }

  if (response.status === 304) return { kind: "unchanged" };
  if (!response.ok) throw await toGistError(response);

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new GistError("api", "GitHub の応答を解釈できませんでした");
  }

  return {
    kind: "changed",
    content: await parseGistContent(body),
    etag: response.headers.get("etag"),
  };
}
