/**
 * E2E 用の偽 GitHub (Phase 2-7 / ADR 0013)。
 *
 * Phase 2 の完了条件は「ログイン → 作成 → 保存 → 別ブラウザの作品ページで閲覧」。
 * GitHub を叩くのは **Worker (サーバ)** なので (ADR 0010)、ブラウザ側の仕掛けでは
 * そのリクエストを差し替えられない。宛先ごと差し替えて、ここが GitHub の代わりに答える。
 *
 * 本物に似せるのは**実装が実際に見ている形だけ**。
 *
 * - 認可コードは 1 回の交換で使い切る (使い回しは `error` 付きの 200 で返す — 本物の罠)
 * - 書き込みの応答に `history[0].version` を載せる (これが作品のリビジョン)
 * - PATCH は**送られなかったファイルを残す**。`null` のファイルだけ消す
 * - `If-None-Match` が合えば 304 (配信の再検証がここを踏む)
 *
 * **知らないパスは 500 にして stderr に出す**。実装が新しい GitHub の API を叩き始めたら、
 * 黙って本物へ出ていくのではなくテストが落ちて気付ける形にする。
 *
 * **Analytics Engine の SQL API もここが答える** (#201 / ADR 0033)。GitHub ではないが、
 * Worker が外へ叩く先を差し替えるという役目が同じなので、同じポートに載せてある
 * (`handleAnalytics`。数える部分は `fake-cloudflare/analytics.ts`)。
 *
 * **開発サーバのデモモードもここに繋ぐ** (#326 / ADR 0053)。`npm run dev:github` が
 * 次の 2 つを付けて立てる。E2E は何も付けないので、振る舞いは変わらない。
 *
 * - `--samples`: サンプル作品 (`npm run seed:samples`) の Gist を置く。OAuth App 無しで
 *   ログインし、サンプルから派生できるようにする
 * - `--state <file>`: Gist と版の連番をファイルに残し、起動時に読み戻す。開発の D1 は
 *   残るので、立て直すたびに Gist が消えると、配信の再検証が 404 を見て作品を凍結する
 *
 * Node で直接動かす (型注釈は実行時に落とされる)。
 * `node e2e/fake-github/server.ts <port> [--samples] [--state <file>]`
 */

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

// Node が直接実行するファイルなので、相対 import には拡張子が要る
// (spec 側は他の e2e ファイルと同じく拡張子なしで読む)。
import {
  FAKE_ANALYTICS_TOKEN,
  FAKE_POINTS_PATH,
  FAKE_SQL_API_PATH,
  UNKNOWN_COLUMN_TYPE_BODY,
  countPoints,
  parsePointCountQuery,
  parseViewQuery,
  readFakePoints,
  runViewQuery,
  type FakePoint,
} from "../fake-cloudflare/analytics.ts";
import {
  BLOCKED_GIST_ID,
  FAKE_AUTHOR,
  FAKE_GIST_FILE_PATH,
  FAKE_GIT_CONTROL_PATH,
  FAKE_LOGIN_COOKIE,
  FAKE_OLDER_REVISIONS_PATH,
  FAKE_PUSH_VIEWER,
  FAKE_REVOKED_PUSH_VIEWER,
  FAKE_SECOND_VIEWER,
  FAKE_VIEWER,
  FOREIGN_ASSET_GIST_ID,
  FOREIGN_GIST_ID,
  FOREIGN_UNLISTED_GIST_ID,
  PARENT_LICENSE_MARKER,
  freshViewerByLogin,
  freshViewerByToken,
} from "./viewer.ts";
import { GistRepo, type FileContent } from "./git-repo.ts";
import {
  blobSha,
  restFile,
  restFileList,
  utf8OrNull,
  wantsBase64,
} from "./rest-file.ts";

const USAGE =
  "usage: node e2e/fake-github/server.ts <port> [--samples] [--state <file>]";

const [portArg, ...flags] = process.argv.slice(2);
const port = Number(portArg);
const withSamples = flags.includes("--samples");
const stateIndex = flags.indexOf("--state");
const statePath = stateIndex === -1 ? null : (flags[stateIndex + 1] ?? null);
const unknownFlags = flags.filter(
  (flag, index) =>
    flag !== "--samples" &&
    flag !== "--state" &&
    !(stateIndex !== -1 && index === stateIndex + 1)
);
if (
  !Number.isInteger(port) ||
  port <= 0 ||
  (stateIndex !== -1 && statePath === null) ||
  unknownFlags.length > 0
) {
  console.error(USAGE);
  process.exit(1);
}

/** GitHub の応答の形 (snake_case) に移した利用者。 */
const VIEWER = {
  id: FAKE_VIEWER.id,
  login: FAKE_VIEWER.login,
  avatar_url: FAKE_VIEWER.avatarUrl,
};

/** 交換後に配るトークン。実装が付け忘れたら分かるよう、素性の分かる値にする。 */
const ACCESS_TOKEN = "gho_e2e_access_token";

/**
 * 2 人目の利用者 (#201)。認可画面への要求に `FAKE_LOGIN_COOKIE` が付いていたときだけ
 * 出てくる。
 *
 * Gist の API もこのトークンを受け、作った Gist の持ち主はこの人になる
 * (スタジオのメンバーが自分の作品を保存して出す — #207 / #282)。
 */
const SECOND_VIEWER = {
  id: FAKE_SECOND_VIEWER.id,
  login: FAKE_SECOND_VIEWER.login,
  avatar_url: FAKE_SECOND_VIEWER.avatarUrl,
};
const SECOND_ACCESS_TOKEN = "gho_e2e_access_token_second";

/** Gist へ後から push する保存 (#1014) の利用者。この人の Gist だけ Git のリポジトリで持つ。 */
const PUSH_VIEWER = {
  id: FAKE_PUSH_VIEWER.id,
  login: FAKE_PUSH_VIEWER.login,
  avatar_url: FAKE_PUSH_VIEWER.avatarUrl,
};
const PUSH_ACCESS_TOKEN = "gho_e2e_access_token_pusher";
/** トークンを断られる場面の push の利用者 (#1041)。 */
const REVOKED_PUSH_VIEWER = {
  id: FAKE_REVOKED_PUSH_VIEWER.id,
  login: FAKE_REVOKED_PUSH_VIEWER.login,
  avatar_url: FAKE_REVOKED_PUSH_VIEWER.avatarUrl,
};
const REVOKED_PUSH_ACCESS_TOKEN = "gho_e2e_access_token_pusher_revoked";

/** GitHub の応答の形に移した、種の作品の作者 (Phase 4-3)。 */
const AUTHOR = { id: FAKE_AUTHOR.id, login: FAKE_AUTHOR.login };

interface FakeGist {
  readonly id: string;
  description: string;
  readonly isPublic: boolean;
  /** ファイル名 → 中身。 */
  readonly files: Map<string, FileContent>;
  /** 最新リビジョンの SHA。 */
  version: string;
  /**
   * 持ち主 (Phase 4-3)。
   *
   * ここまでは利用者 1 人しか出てこなかったので固定で足りていたが、フォークは
   * **他人の Gist** を読んで写す。持ち主を Gist 側に持たせないと、その状況を作れない。
   */
  readonly owner: { readonly id: number; readonly login: string };
}

const gists = new Map<string, FakeGist>();

/** 1 つの版 (Gist のコミット)。 */
interface FakeRevision {
  readonly version: string;
  readonly files: Readonly<Record<string, FileContent>>;
  readonly committedAt: string;
}

/**
 * このサーバの上で作った・保存した Gist の版の並び (新しい順 — #702)。`/gists/:id/commits` と
 * `/gists/:id/:sha` が答える。種や `--state` から置いた Gist には無く、そちらは最新の版だけを返す。
 * 状態のファイルには残さない (デモモードは古い版をたどらない)。
 */
const histories = new Map<string, FakeRevision[]>();

/** 版を 1 つ積む (作った・保存した)。 */
function recordRevision(gist: FakeGist): void {
  const history = histories.get(gist.id) ?? [];
  history.unshift({
    version: gist.version,
    files: Object.fromEntries(gist.files),
    committedAt: new Date().toISOString(),
  });
  histories.set(gist.id, history);
}

function toBytes(content: FileContent): Uint8Array {
  return typeof content === "string" ? Buffer.from(content) : content;
}

/** Gist にファイルを 1 つ足した版を作る (`FAKE_GIST_FILE_PATH`)。 */
function handleGistFile(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  body: Record<string, unknown>
): boolean {
  if (!path.startsWith(`${FAKE_GIST_FILE_PATH}/`)) return false;
  const gist = gists.get(
    decodeURIComponent(path.slice(FAKE_GIST_FILE_PATH.length + 1))
  );
  const { name, base64 } = body;
  if (
    req.method !== "POST" ||
    gist === undefined ||
    typeof name !== "string" ||
    typeof base64 !== "string"
  ) {
    json(res, 400, { message: "fake-github: ファイルを足せません" });
    return true;
  }
  const bytes = Buffer.from(base64, "base64");
  gist.files.set(name, utf8OrNull(bytes) ?? bytes);
  const repo = repos.get(gist.id);
  gist.version = repo === undefined ? nextVersion() : repo.commit(gist.files);
  recordRevision(gist);
  json(res, 201, { version: gist.version, sha: blobSha(bytes) });
  return true;
}

/**
 * 台帳に無い古い版を積む (`FAKE_OLDER_REVISIONS_PATH`)。`sketches` は古い順。
 * 時刻は今の最古より 1 時間ずつ前にする。
 */
function handleOlderRevisions(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  body: Record<string, unknown>
): boolean {
  if (!path.startsWith(`${FAKE_OLDER_REVISIONS_PATH}/`)) return false;
  const gist = gists.get(
    decodeURIComponent(path.slice(FAKE_OLDER_REVISIONS_PATH.length + 1))
  );
  const sketches = body.sketches;
  if (
    req.method !== "POST" ||
    gist === undefined ||
    !Array.isArray(sketches) ||
    !sketches.every((sketch) => typeof sketch === "string")
  ) {
    json(res, 400, { message: "fake-github: 古い版を積めません" });
    return true;
  }
  const history = histories.get(gist.id) ?? [];
  let oldest = Date.parse(history.at(-1)?.committedAt ?? "") || Date.now();
  for (const sketch of [...(sketches as string[])].reverse()) {
    oldest -= 60 * 60 * 1000;
    history.push({
      version: nextVersion(),
      files: { ...Object.fromEntries(gist.files), "sketch.js": sketch },
      committedAt: new Date(oldest).toISOString(),
    });
  }
  histories.set(gist.id, history);
  json(res, 201, { versions: history.map((revision) => revision.version) });
  return true;
}

/** 版を指して読んだときの Gist (中身だけその版にする)。 */
function gistAt(gist: FakeGist, revision: FakeRevision): FakeGist {
  return {
    ...gist,
    files: new Map(Object.entries(revision.files)),
    version: revision.version,
  };
}
/** 要求の cookie から 1 つ読む。無ければ `null`。 */
function readCookie(req: IncomingMessage, name: string): string | null {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

/**
 * 認可画面への要求の cookie (`FAKE_LOGIN_COOKIE`) の値から、配るトークンを決める。
 * cookie が無ければ 1 人目。知らない値なら null (書き間違いを黙って 1 人目にしない)。
 */
function tokenForLogin(login: string | null): string | null {
  if (login === null || login === VIEWER.login) return ACCESS_TOKEN;
  if (login === SECOND_VIEWER.login) return SECOND_ACCESS_TOKEN;
  if (login === PUSH_VIEWER.login) return PUSH_ACCESS_TOKEN;
  if (login === REVOKED_PUSH_VIEWER.login) return REVOKED_PUSH_ACCESS_TOKEN;
  return freshViewerByLogin(login)?.token ?? null;
}

/** 発行済みの認可コード (使うと消える) → 交換で配るトークン。 */
const authorizationCodes = new Map<string, string>();
let sequence = 0;

/** 本物と同じ形 (40 桁 hex) にする。実装は文字列としてしか見ない。 */
function nextVersion(): string {
  sequence += 1;
  return sequence.toString(16).padStart(40, "0");
}

/**
 * Gist の ID。
 *
 * 本物と同じく **16 進 32 桁**にする。取り込み (2-6) が受け付ける形がそれで
 * (`gist-ref.ts`)、素性の分かる文字を混ぜると弾かれてしまう。先頭の `e2e` は
 * 16 進としても読める並びなので、目印として残せる。
 *
 * **連番にしない**。このサーバは実行のたびに立ち上がり直すが、D1 は
 * `--persist-to` で残る。連番だと 2 回目の実行が前回と同じ ID を作り、
 * `sketches.gist_id` の UNIQUE 制約にぶつかる。
 */
function nextGistId(): string {
  return `e2e${randomUUID().replaceAll("-", "").slice(3)}`;
}

function etagOf(gist: FakeGist): string {
  return `"${gist.version}"`;
}

function json(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

/** 本文をそのまま読む。SQL API は JSON ではなく SQL の文字列を受ける。 */
async function readText(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function parseJson(text: string): Record<string, unknown> {
  if (text === "") return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * 偽 Analytics Engine に置いてある点 (#201 / ADR 0033)。作品 ID → その作品の点。
 *
 * 数える部分は `fake-cloudflare/analytics.ts`。ここはエンドポイントを開くだけ — GitHub ではないが、
 * **Worker が外へ叩く先を差し替える**という役目が同じなので、プロセスもポートも
 * 増やさずに同じサーバに載せる。
 */
const analyticsPoints = new Map<string, FakePoint[]>();

/** Analytics Engine のエンドポイントを処理する。処理したら true。 */
function handleAnalytics(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  text: string
): boolean {
  // テストが点を置くエンドポイント。その作品の点を丸ごと置き換える。
  if (path.startsWith(`${FAKE_POINTS_PATH}/`) && req.method === "PUT") {
    const sketchId = decodeURIComponent(
      path.slice(FAKE_POINTS_PATH.length + 1)
    );
    const points = readFakePoints(sketchId, parseJson(text));
    if (sketchId === "" || points === null) {
      json(res, 400, { message: "points を読めません" });
      return true;
    }
    analyticsPoints.set(sketchId, points);
    json(res, 200, { points: points.length });
    return true;
  }

  if (path === FAKE_SQL_API_PATH && req.method === "POST") {
    // 本物と同じく、トークンの無い要求には答えない。
    if (req.headers.authorization !== `Bearer ${FAKE_ANALYTICS_TOKEN}`) {
      json(res, 403, {
        success: false,
        errors: [{ code: 10000, message: "Authentication error" }],
      });
      return true;
    }
    const points = [...analyticsPoints.values()].flat();
    const countRange = parsePointCountQuery(text);
    if (countRange !== null) {
      json(res, 200, {
        meta: [{ name: "points", type: "UInt64" }],
        data: [{ points: String(countPoints(points, countRange)) }],
        rows: 1,
      });
      return true;
    }
    const query = parseViewQuery(text);
    if (query === null) {
      // 実装が聞き方を変えた。黙って空を返すと「閲覧が無かった」に見える。
      console.error(`[fake-analytics] 読めない SQL:\n${text}`);
      json(res, 400, { errors: [{ message: "unsupported query" }] });
      return true;
    }
    if (countPoints(points, query) === 0) {
      res.writeHead(422, { "Content-Type": "text/plain" });
      res.end(UNKNOWN_COLUMN_TYPE_BODY);
      return true;
    }
    json(res, 200, runViewQuery(points, query));
    return true;
  }

  return false;
}

/**
 * 本物の応答の形。実装が読む項目だけ埋める。1 ファイルの返し方は、本物と同じく要求の
 * `Accept` で変わる (`restFile`)。
 */
function gistBody(gist: FakeGist, req: IncomingMessage): unknown {
  const base64 = wantsBase64(req.headers.accept);
  const files: Record<string, unknown> = {};
  const { listed, truncated } = restFileList([...gist.files]);
  for (const [name, content] of listed) {
    const bytes = toBytes(content);
    const rawUrl = `https://gist.githubusercontent.com/${gist.owner.login}/${gist.id}/raw/${blobSha(bytes)}/${encodeURIComponent(name)}`;
    files[name] = { filename: name, ...restFile(bytes, rawUrl, { base64 }) };
  }
  return {
    id: gist.id,
    html_url: `https://gist.github.com/${gist.owner.login}/${gist.id}`,
    description: gist.description,
    public: gist.isPublic,
    owner: gist.owner,
    files,
    truncated,
    history: [{ version: gist.version }],
  };
}

/**
 * 資格を確かめる。
 *
 * 利用者のトークン (`Bearer`) と OAuth App の client credentials (`Basic`) の
 * どちらかが要る。**匿名は通さない** — 実装が資格を付け忘れたら、本物では
 * レート制限に化けて気付きにくい形で壊れるため、ここで落として見えるようにする。
 */
function hasCredentials(req: IncomingMessage): boolean {
  const value = req.headers.authorization ?? "";
  if (requester(req) !== null) return true;
  return value.startsWith("Basic ");
}

/**
 * 利用者のトークンから、誰の要求かを決める。client credentials (`Basic`) や
 * 匿名は null — 利用者として Gist を作る立場にない。
 */
function requester(
  req: IncomingMessage
): { readonly id: number; readonly login: string } | null {
  const value = req.headers.authorization ?? "";
  if (value === `Bearer ${ACCESS_TOKEN}`) return VIEWER;
  if (value === `Bearer ${SECOND_ACCESS_TOKEN}`) return SECOND_VIEWER;
  if (value === `Bearer ${PUSH_ACCESS_TOKEN}`) return PUSH_VIEWER;
  if (value === `Bearer ${REVOKED_PUSH_ACCESS_TOKEN}`) {
    return REVOKED_PUSH_VIEWER;
  }
  // 使い捨ての利用者 (#290)。トークンの形から人を引き直す (このサーバは覚えておかない)。
  if (value.startsWith("Bearer ")) {
    const fresh = freshViewerByToken(value.slice("Bearer ".length));
    if (fresh !== null) return viewerBody(fresh);
  }
  return null;
}

/** GitHub の応答の形 (snake_case) に移す。 */
function viewerBody(viewer: {
  readonly id: number;
  readonly login: string;
  readonly avatarUrl: string;
}): { id: number; login: string; avatar_url: string } {
  return { id: viewer.id, login: viewer.login, avatar_url: viewer.avatarUrl };
}

/** ファイルの更新を今の Gist に当てる (PATCH の意味論)。 */
function applyFiles(gist: FakeGist, raw: unknown): void {
  if (typeof raw !== "object" || raw === null) return;

  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    // null は削除。送られなかったファイルは触らない。
    if (value === null) {
      gist.files.delete(name);
      continue;
    }
    const content = (value as { content?: unknown }).content;
    if (typeof content === "string") gist.files.set(name, content);
  }
}

function handleGists(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  body: Record<string, unknown>
): boolean {
  if (!hasCredentials(req)) {
    json(res, 401, { message: "Requires authentication" });
    return true;
  }

  // 作るのは利用者のトークンで来た人。client credentials で来ることは
  // 無いが、来たら今までどおり 1 人目の利用者として扱う。
  const owner = requester(req) ?? VIEWER;

  if (path === "/gists" && req.method === "POST") {
    const gist: FakeGist = {
      id: nextGistId(),
      description: typeof body.description === "string" ? body.description : "",
      isPublic: body.public === true,
      files: new Map(),
      version: nextVersion(),
      owner: { id: owner.id, login: owner.login },
    };
    applyFiles(gist, body.files);
    gists.set(gist.id, gist);
    if (
      gist.owner.id === PUSH_VIEWER.id ||
      gist.owner.id === REVOKED_PUSH_VIEWER.id
    ) {
      const repo = new GistRepo();
      repos.set(gist.id, repo);
      gist.version = repo.commit(gist.files);
    }
    recordRevision(gist);
    json(res, 201, gistBody(gist, req), { ETag: etagOf(gist) });
    return true;
  }

  // 版の履歴 (#701 / ADR 0109 決定 3)。このサーバの上で作った・保存した Gist は版ごとの
  // 中身を持ち (#702)、それ以外 (種・`--state`) は最新の版 1 つだけを返して、版を指す
  // 読み出しも最新の版にだけ答える。無い Gist・知らない版は 404。
  const history = /^\/gists\/([^/]+)\/([^/]+)$/.exec(path);
  if (history !== null && req.method === "GET") {
    const gist = gists.get(decodeURIComponent(history[1] ?? ""));
    const tail = decodeURIComponent(history[2] ?? "");
    if (gist === undefined) {
      json(res, 404, { message: "Not Found" });
      return true;
    }
    const revisions = histories.get(gist.id) ?? [
      {
        version: gist.version,
        files: Object.fromEntries(gist.files),
        committedAt: new Date().toISOString(),
      },
    ];
    if (tail === "commits") {
      json(
        res,
        200,
        revisions.map((revision) => ({
          version: revision.version,
          committed_at: revision.committedAt,
          change_status: {},
          url: "",
        }))
      );
      return true;
    }
    const revision = revisions.find((known) => known.version === tail);
    if (revision !== undefined) {
      json(res, 200, gistBody(gistAt(gist, revision), req));
      return true;
    }
    json(res, 404, { message: "Not Found" });
    return true;
  }

  const match = /^\/gists\/([^/]+)$/.exec(path);
  if (match === null) return false;

  const id = decodeURIComponent(match[1] ?? "");
  const gist = gists.get(id);
  if (gist === undefined) {
    json(res, 404, { message: "Not Found" });
    return true;
  }

  if (req.method === "GET") {
    // 条件付き GET。合えば中身を返さない (本物ではレート制限も消費しない)。
    if (req.headers["if-none-match"] === etagOf(gist)) {
      res.writeHead(304, { ETag: etagOf(gist) });
      res.end();
      return true;
    }
    json(res, 200, gistBody(gist, req), { ETag: etagOf(gist) });
    return true;
  }

  if (req.method === "PATCH") {
    applyFiles(gist, body.files);
    if (typeof body.description === "string")
      gist.description = body.description;
    // 保存のたびにリビジョンが進む = 履歴が増える (要件 3.2)。
    const repo = repos.get(gist.id);
    gist.version = repo === undefined ? nextVersion() : repo.commit(gist.files);
    recordRevision(gist);
    json(res, 200, gistBody(gist, req), { ETag: etagOf(gist) });
    return true;
  }

  if (req.method === "DELETE") {
    gists.delete(id);
    histories.delete(id);
    repos.delete(id);
    res.writeHead(204);
    res.end();
    return true;
  }

  return false;
}

/**
 * Git のリポジトリで持つ Gist (`PUSH_VIEWER` と `REVOKED_PUSH_VIEWER` のもの — #1014 / #1041)。
 * Gist の ID → リポジトリ。
 */
const repos = new Map<string, GistRepo>();

/** push を待たせている Gist → 待たせている間の約束と、それを解く関数。 */
const pausedPushes = new Map<
  string,
  { readonly released: Promise<void>; readonly release: () => void }
>();

/**
 * Git の口がトークンを断る Gist (#1041)。GitHub で連携を取り消された・トークンが失効したのと
 * 同じ 401 を返す。REST の口はそのまま通す (エディタの保存は Gist を読まずに進む)。
 */
const deniedPushes = new Set<string>();

async function readBytes(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** Basic 認証 (`x-access-token:<トークン>`) が、その Gist の持ち主のトークンか。 */
function isOwnerBasic(req: IncomingMessage, gist: FakeGist): boolean {
  const value = req.headers.authorization ?? "";
  if (!value.startsWith("Basic ")) return false;
  const decoded = Buffer.from(
    value.slice("Basic ".length),
    "base64"
  ).toString();
  const token = decoded.slice(decoded.indexOf(":") + 1);
  return (
    requester({
      headers: { authorization: `Bearer ${token}` },
    } as IncomingMessage)?.id === gist.owner.id
  );
}

/** push の後、REST で見える中身と版の並びを Git のリポジトリに合わせる。 */
function syncFromRepo(gist: FakeGist, repo: GistRepo): void {
  const history = repo.history();
  const head = history[0];
  if (head === undefined) return;
  gist.files.clear();
  for (const [name, content] of Object.entries(head.files)) {
    gist.files.set(name, content);
  }
  gist.version = head.sha;
  histories.set(
    gist.id,
    history.map((revision) => ({
      version: revision.sha,
      files: revision.files,
      committedAt: revision.committedAt,
    }))
  );
}

/**
 * `<id>.git/info/refs?service=git-receive-pack` と `<id>.git/git-receive-pack` (#1014)。
 * 受け手は実際の `git receive-pack --stateless-rpc`。Git のリポジトリで持たない Gist は 404。
 */
async function handleGit(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL
): Promise<boolean> {
  const match = /^\/([^/]+)\.git\/(info\/refs|git-receive-pack)$/.exec(
    url.pathname
  );
  if (match === null) return false;
  const id = decodeURIComponent(match[1] ?? "");
  const gist = gists.get(id);
  const repo = repos.get(id);
  if (gist === undefined || repo === undefined) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Repository not found.");
    return true;
  }
  if (!isOwnerBasic(req, gist) || deniedPushes.has(id)) {
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="GitHub"' });
    res.end();
    return true;
  }

  if (
    match[2] === "info/refs" &&
    req.method === "GET" &&
    url.searchParams.get("service") === "git-receive-pack"
  ) {
    await pausedPushes.get(id)?.released;
    res.writeHead(200, {
      "Content-Type": "application/x-git-receive-pack-advertisement",
    });
    res.end(repo.advertise());
    return true;
  }
  if (match[2] === "git-receive-pack" && req.method === "POST") {
    const body = await readBytes(req);
    await pausedPushes.get(id)?.released;
    const result = repo.receive(body);
    syncFromRepo(gist, repo);
    res.writeHead(200, {
      "Content-Type": "application/x-git-receive-pack-result",
    });
    res.end(result);
    return true;
  }
  return false;
}

/** テストだけが叩く Git の口 (`FAKE_GIT_CONTROL_PATH`)。 */
function handleGitControl(
  req: IncomingMessage,
  res: ServerResponse,
  path: string
): boolean {
  if (!path.startsWith(`${FAKE_GIT_CONTROL_PATH}/`)) return false;
  const [rawId = "", action = ""] = path
    .slice(FAKE_GIT_CONTROL_PATH.length + 1)
    .split("/");
  const id = decodeURIComponent(rawId);
  const repo = repos.get(id);
  if (repo === undefined) {
    json(res, 404, { message: "fake-github: Git で持つ Gist ではありません" });
    return true;
  }
  if (action === "" && req.method === "GET") {
    json(res, 200, {
      history: repo.history().map(({ sha, files }) => ({ sha, files })),
    });
    return true;
  }
  if (action === "pause" && req.method === "POST") {
    if (!pausedPushes.has(id)) {
      let release = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      pausedPushes.set(id, { released, release });
    }
    json(res, 200, {});
    return true;
  }
  if (action === "resume" && req.method === "POST") {
    pausedPushes.get(id)?.release();
    pausedPushes.delete(id);
    json(res, 200, {});
    return true;
  }
  if (action === "deny" && req.method === "POST") {
    deniedPushes.add(id);
    json(res, 200, {});
    return true;
  }
  if (action === "allow" && req.method === "POST") {
    deniedPushes.delete(id);
    json(res, 200, {});
    return true;
  }
  json(res, 400, { message: "fake-github: 知らない操作です" });
  return true;
}

/**
 * 他人の Gist を 1 つ置く (Phase 4-3)。
 *
 * D1 と R2 の種 (`e2e/seed.sql` / `seed-content.json`) が持つ作品と `gist_id` で
 * 対応する。フォークは親の Gist を GitHub から読んで写すので、GitHub 側にも実物が要る。
 * fork API は使わない (#445) ので、このサーバも `/forks` には答えない。
 *
 * **中身は R2 の種と同じファイルから読む。** 書き写すと、片方だけ直したときに
 * 「作品ページで見たものと、フォークで複製されるもの」が静かにずれる。
 *
 * 種のうち p5stage 側だけに置くもの (公開・限定公開・アセット・埋め直し・墓標) は
 * ここに登録しない。あれらが GitHub 側に
 * **無い**ことを前提にしたテストがあり、版もこちらの連番とは合わない。
 */
function seedForeignGists(): void {
  for (const [id, description, isPublic, content, owner] of [
    [
      FOREIGN_GIST_ID,
      "E2E 他人のスケッチ",
      true,
      "../seed-content.json",
      AUTHOR,
    ],
    // 限定公開の親。系譜の見せ方が変わる側。
    [
      FOREIGN_UNLISTED_GIST_ID,
      "E2E 他人の限定公開スケッチ",
      false,
      "../seed-content.json",
      AUTHOR,
    ],
    // アセットを使う方。フォークで他人の blob が計上されるかを見る側。
    [
      FOREIGN_ASSET_GIST_ID,
      "E2E 他人のアセット作品",
      true,
      "../seed-content-assets.json",
      AUTHOR,
    ],
    // 作者が GitHub 側で壊した自分の Gist (#70)。配信の再検証がこれを検出する。
    // **持ち主はログインする人**で、上の 3 つ (他人の Gist) とはそこが違う。
    [
      BLOCKED_GIST_ID,
      "E2E 壊れたマニフェストの作品",
      true,
      "../seed-content-assets.json",
      VIEWER,
    ],
  ] as const) {
    const files = JSON.parse(
      readFileSync(new URL(content, import.meta.url), "utf8")
    ) as Record<string, string>;
    // 公開の親の Gist には p5stage が書いた体の `LICENSE` を置く (#289)。
    // **子の Gist に親の `LICENSE` が残らない**こと (子のライセンスで書かれる) を
    // 確かめられる。R2 の種には置かない — 読み出しで
    // 外れるファイルなので、配信のコピーに `LICENSE` は無いのが正しい姿。
    if (id === FOREIGN_GIST_ID) files.LICENSE = PARENT_LICENSE_MARKER;

    gists.set(id, {
      id,
      description,
      isPublic,
      files: new Map(Object.entries(files)),
      version: nextVersion(),
      owner,
    });
  }
}

/** `--state` のファイルに残す形。Gist の中身と、版と認可コードの連番。 */
interface SavedState {
  readonly sequence: number;
  readonly gists: readonly {
    readonly id: string;
    readonly description: string;
    readonly isPublic: boolean;
    /** 画像などのバイト列は base64 で残す。 */
    readonly files: Readonly<
      Record<string, string | { readonly base64: string }>
    >;
    readonly version: string;
    readonly owner: { readonly id: number; readonly login: string };
  }[];
}

/** `--state` のファイルから読み戻す。ファイルが無ければ何もしない (初回)。 */
function loadState(path: string): void {
  if (!existsSync(path)) return;
  const saved = JSON.parse(readFileSync(path, "utf8")) as SavedState;
  // 連番は戻さないと、同じ Gist に前と同じ版の SHA が出る。本体は版を不変の鍵として
  // R2 に写すので (`gists/<id>/<rev>.json`)、別の中身が同じ鍵にぶつかる。
  sequence = Math.max(sequence, saved.sequence);
  for (const gist of saved.gists) {
    gists.set(gist.id, {
      ...gist,
      files: new Map(
        Object.entries(gist.files).map(([name, content]) => [
          name,
          typeof content === "string"
            ? content
            : Buffer.from(content.base64, "base64"),
        ])
      ),
    });
  }
}

/** `--state` のファイルへ書く。Gist が変わる要求 (作る・保存・削除) の後に呼ぶ。 */
function saveState(path: string): void {
  const state: SavedState = {
    sequence,
    gists: [...gists.values()].map((gist) => ({
      ...gist,
      files: Object.fromEntries(
        [...gist.files].map(([name, content]) => [
          name,
          typeof content === "string"
            ? content
            : { base64: Buffer.from(content).toString("base64") },
        ])
      ),
    })),
  };
  writeFileSync(path, `${JSON.stringify(state)}\n`);
}

/**
 * サンプル作品の Gist を置く (デモモード — #326 / ADR 0053)。
 *
 * 組み立ては `scripts/samples/plan.ts` の `sampleGists` (D1・R2 の種と同じ定義から作る)。
 * 起動のたびに置き直す。サンプルは架空の作者の持ち物で、ログインした人は書き換えられない
 * ので、残した状態より定義を正とする。
 */
async function seedSampleGists(): Promise<void> {
  const { sampleGists, sampleTemplate } =
    await import("../../scripts/samples/plan.ts");
  const root = new URL("../../", import.meta.url);
  const shared = JSON.parse(
    readFileSync(new URL("packages/shared/package.json", root), "utf8")
  ) as { devDependencies: { p5: string } };
  const samples = sampleGists(
    sampleTemplate(shared.devDependencies.p5),
    (file: string) =>
      readFileSync(new URL(`scripts/samples/sketches/${file}`, root), "utf8")
  );
  for (const sample of samples) {
    gists.set(sample.gistId, {
      id: sample.gistId,
      description: sample.description,
      isPublic: sample.isPublic,
      files: new Map(Object.entries(sample.files)),
      version: sample.revision,
      owner: sample.owner,
    });
  }
}

seedForeignGists();
if (statePath !== null) loadState(statePath);
if (withSamples) await seedSampleGists();

const server = createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? "/", `http://localhost:${port}`);
    const path = url.pathname;

    // Git の Smart HTTP (#1014)。本文はバイナリなので、文字列として読む前に振り分ける。
    if (await handleGit(req, res, url)) return;
    if (handleGitControl(req, res, path)) return;

    const text =
      req.method === "POST" || req.method === "PATCH" || req.method === "PUT"
        ? await readText(req)
        : "";

    // Analytics Engine のエンドポイント (#201)。本文が JSON とは限らないので、先に見る。
    if (handleAnalytics(req, res, path, text)) return;

    const body = parseJson(text);

    if (handleOlderRevisions(req, res, path, body)) return;
    if (handleGistFile(req, res, path, body)) return;

    // 認可画面の代わり。本物はここで人が「許可」を押す。
    if (path === "/login/oauth/authorize" && req.method === "GET") {
      const redirectUri = url.searchParams.get("redirect_uri");
      const state = url.searchParams.get("state") ?? "";
      if (redirectUri === null) {
        json(res, 400, { message: "redirect_uri is required" });
        return;
      }
      // cookie で 2 人目 (#201) と使い捨ての利用者 (#290) を選べる。
      // 知らない値は書き間違いなので通さない。
      const login = readCookie(req, FAKE_LOGIN_COOKIE);
      const token = tokenForLogin(login);
      if (token === null) {
        json(res, 400, { message: `fake-github does not know ${login}` });
        return;
      }
      sequence += 1;
      const code = `e2e-code-${sequence}`;
      authorizationCodes.set(code, token);

      const back = new URL(redirectUri);
      back.searchParams.set("code", code);
      back.searchParams.set("state", state);
      res.writeHead(302, { Location: back.href });
      res.end();
      return;
    }

    if (path === "/login/oauth/access_token" && req.method === "POST") {
      const code = typeof body.code === "string" ? body.code : "";
      // 使い回しは**エラー本文つきの 200**。本物と同じ返し方にしておく
      // (ステータスだけ見ている実装はここで気付ける)。
      const token = authorizationCodes.get(code);
      if (token === undefined) {
        json(res, 200, {
          error: "bad_verification_code",
          error_description: "The code passed is incorrect or expired.",
        });
        return;
      }
      authorizationCodes.delete(code);
      json(res, 200, {
        access_token: token,
        token_type: "bearer",
        scope: "gist",
      });
      return;
    }

    if (path === "/user" && req.method === "GET") {
      if (!hasCredentials(req)) {
        json(res, 401, { message: "Requires authentication" });
        return;
      }
      // client credentials (`Basic`) で来ることは無いが、来たら 1 人目として答える。
      json(res, 200, requester(req) ?? VIEWER);
      return;
    }

    if (path === "/gists" || path.startsWith("/gists/")) {
      if (handleGists(req, res, path, body)) {
        if (statePath !== null && req.method !== "GET") saveState(statePath);
        return;
      }
    }

    // 実装が新しい API を叩き始めた。黙って本物へ出ていく形にしない。
    console.error(`[fake-github] 未対応の要求: ${req.method} ${path}`);
    json(res, 500, { message: "fake-github does not implement this endpoint" });
  })();
});

server.listen(port, () => {
  const extras = [
    withSamples ? "samples" : null,
    statePath === null ? null : `state=${statePath}`,
  ].filter((extra) => extra !== null);
  console.log(
    `[fake-github] ready on http://localhost:${port}` +
      (extras.length > 0 ? ` (${extras.join(", ")})` : "")
  );
});
