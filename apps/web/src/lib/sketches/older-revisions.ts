/**
 * N より古い版を作者の Gist から取る (#701 / ADR 0109 決定 3)。
 *
 * 判断 (どの版を並べるか・どの SHA なら取りに行くか) は `older-revisions-plan.ts`。
 * ここは GitHub への問い合わせと Worker のキャッシュを受け持つ。
 *
 * - **一覧**: `GET /gists/{id}/commits` を先頭のページから辿る。ページは
 *   「Gist の先端 (世代)」を鍵に 1 日キャッシュする。Gist が進めば世代が変わり、
 *   境目がずれた古いページを混ぜない。世代は、Gist へ直接書く作品では作者の最新の版、
 *   後から push する作品 (#1014) では Gist に届いた先端 (`historyScope` — #1015)
 * - **中身**: `GET /gists/{id}/{sha}`。SHA で決まって変わらないので長くキャッシュする。
 *   **取りに行くのは一覧の中で錨 (作品の顔) より古い位置に見つかった SHA だけ**
 * - GitHub の消費は「初めて開かれた古い版の数」と「一覧のページを取り直す回数」に比例し、
 *   閲覧数には比例しない (ADR 0011 の原則)
 * - キャッシュを引くのは、呼び出し側が作品の公開範囲を判定し、ここが一覧で SHA を
 *   確かめた後だけ。キャッシュの鍵を知っているだけでは中身に届かない
 * - 取れないとき (障害・レート制限・設定不足) は `unavailable`。**最新の中身をその版として
 *   出さない** (ADR 0016 の約束)。GitHub が Gist の一覧に 404 を返したときは「台帳より
 *   古い版は無い」と読む (開こうとした版は 404、一覧はそこで終わり)
 *
 * R2 と台帳には書かない。閲覧の経路で p5stage が持つ版を増やすと、ADR 0109 が
 * 頭打ちにした量がまた版の数に比例する。
 */

import { matchesGist } from "./gist-binding";
import { parseSketchFiles, type SketchFiles } from "@p5stage/shared";
import { env } from "cloudflare:workers";

import { checkManifest } from "../assets/manifest-check";
import { gistBlobDigests, unclaimedDigests } from "../assets/store";
import { appAuth, GistError, type GistContent } from "../github/gist";
import {
  fetchGistAtRevision,
  listGistCommits,
  type GistCommit,
  type GistCommitPage,
} from "../github/gist-history";
import { edgeCache, edgeKey } from "../http/edge-cache";
import { cachedData } from "../http/read-cache";
import {
  AuthConfigError,
  githubOrigins,
  readOAuthConfig,
} from "../session/context";

import { showsLiveMark } from "../live/presence";

import { gateManifest } from "./delivery-gate";
import {
  isPendingRevision,
  listPendingBelow,
  readSyncTip,
} from "./gist-outbox";
import {
  locateCommit,
  pickFromWindow,
  pickOlderCommits,
  type HistoryEntry,
  type OlderCommits,
} from "./older-revisions-plan";
import { readHiddenSessions, type HiddenSessions } from "./hidden-sessions";
import { findReplacement } from "./revision-aliases";
import {
  listHeldRevisions,
  startsAtRevision,
  type RevisionEntry,
} from "./revision-log";
import type { Sketch } from "./sketch";

/** 1 回の要求で辿る一覧のページの上限 (100 件 × 100 = 1 万版)。 */
export const MAX_PAGES = 100;

/**
 * 1 回の要求で GitHub へ取りに行くページの上限。超えたら「混み合っている」で返す。
 * 取れたページはキャッシュに残るので、次の要求が続きから辿る。
 */
export const MAX_FETCH_PAGES = 20;

/**
 * この時刻より後に作られた作品は、Gist の最初の版から台帳に載っている (#914)。
 *
 * 外で作られた Gist を作品にする道 (ADR 0012) は ADR 0115 でやめ、片付けた版の印も #748 から
 * 必ず残る。それより前の作品は見分けが付かないので、今までどおり Gist の一覧で確かめる。
 */
export const LEDGER_COMPLETE_SINCE = Date.UTC(2026, 11, 28);

/** 一覧のページを持つ秒数。世代が鍵に入っているので、主に古い世代を捨てるための期限。 */
const LIST_TTL_SECONDS = 24 * 60 * 60;

/** 中身を持つ秒数。SHA で決まって変わらない。 */
const CONTENT_TTL_SECONDS = 30 * 24 * 60 * 60;

/** レート制限の待ち時間が分からないときの秒数 (GitHub は「1 分以上」と書いている)。 */
const DEFAULT_RATE_LIMIT_SECONDS = 60;

const REASON_BUSY = "混み合っています。少し時間をおいて開き直してください";
const REASON_GITHUB = "GitHub から中身を取得できませんでした";
const REASON_CONFIG = "配信の設定が未完了です";
const REASON_REFUSED = "所有していないアセットを参照しています";

/** GitHub とキャッシュへの入口。テストが偽物を渡す。 */
export interface OlderRevisionsDeps {
  readonly db: D1Database;
  /** Worker のキャッシュ。使えない環境では null (毎回 GitHub へ行く)。 */
  readonly cache: Cache | null;
  readonly listCommits: (
    gistId: string,
    page: number
  ) => Promise<GistCommitPage>;
  readonly fetchRevision: (
    gistId: string,
    revision: string
  ) => Promise<GistContent>;
  readonly now: () => number;
}

/** 本番の入口。資格は配信の再検証と同じ OAuth App の client credentials (ADR 0011)。 */
export function defaultOlderRevisionsDeps(): OlderRevisionsDeps {
  const auth = () => {
    const config = readOAuthConfig();
    return appAuth(config.clientId, config.clientSecret);
  };
  return {
    db: env.DB,
    cache: edgeCache(),
    listCommits: (gistId, page) =>
      listGistCommits(githubOrigins().api, auth(), gistId, page),
    fetchRevision: (gistId, revision) =>
      fetchGistAtRevision(githubOrigins().api, auth(), gistId, revision),
    now: Date.now,
  };
}

/** Gist から古い版を取る相手。取れない作品なら {@link historySubject} が null を返す。 */
export interface HistorySubject {
  readonly id: string;
  readonly gistId: string;
  readonly ownerId: number;
  /**
   * 一覧のキャッシュの世代 (作者の最新の版)。Gist へ後から送る作品では使わず、Gist に
   * 届いた先端を世代にする (`historyScope`)。
   */
  readonly generation: string;
  /**
   * 作品の顔 (ADR 0108 決定 1)。これより新しいコミットは並べない・開かない。まだ Gist に
   * 届いていないこともある (#1173 — `historyScope`)。
   */
  readonly anchor: string;
  /** 引っ込めた回 (#1499)。相手に見せてよい (作者本人) なら null。 */
  readonly hidden: HiddenSessions | null;
}

/**
 * Gist から古い版を取れる作品か。取れなければ null。`hidden` は相手に伏せる回
 * (`readHiddenSessions`)。作者本人に出すときだけ null を渡す。
 *
 * - Gist が付いていない (未保存) 作品は履歴を持たない
 * - **凍結した作品は GitHub へ行かない** (Gist がもう無い — ADR 0109 決定 5)
 * - 作品の顔がまだ無い (一度も区切りが付いていない) 作品は、伏せている版の境が無いので並べない。
 *   ライブ中も錨は顔のまま — ライブで見せる編集中の版は台帳の窓にある
 */
export function historySubject(
  sketch: Sketch,
  hidden: HiddenSessions | null
): HistorySubject | null {
  if (sketch.gistId === null) return null;
  if (sketch.gistDeletedAt !== null) return null;
  if (sketch.publishedRevision === null) return null;
  return {
    id: sketch.id,
    gistId: sketch.gistId,
    ownerId: sketch.ownerId,
    generation: sketch.currentRevision ?? sketch.publishedRevision,
    anchor: sketch.publishedRevision,
    hidden,
  };
}

/** 今は取れない。理由は閲覧者に見せる言葉。 */
export interface HistoryUnavailable {
  readonly kind: "unavailable";
  readonly reason: string;
}

/** 取れないことを、辿りの途中から外へ運ぶための例外。外へは出さない。 */
class Unavailable extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

/**
 * GitHub が「その Gist は無い」と答えた (404)。一覧の側では「Gist より古い版は無い」と読む —
 * 台帳に無い版は 1 つも開けず、並べる版も無い。凍結の判断は配信の再検証が受け持つ
 * (1 回の 404 では決めない — ADR 0026)。
 */
class GistGone extends Error {}

function cacheRequest(path: string): Request {
  return edgeKey("gist-history", path);
}

/** キャッシュを引く。キャッシュの不調は「無い」と同じに読む (GitHub から取り直せる)。 */
async function cacheGet(
  cache: Cache | null,
  path: string
): Promise<unknown | undefined> {
  if (cache === null) return undefined;
  try {
    const hit = await cache.match(cacheRequest(path));
    return hit === undefined ? undefined : await hit.json();
  } catch {
    return undefined;
  }
}

/** キャッシュに置く。置けなくても、この要求の答えは手元にあるので失敗にしない。 */
async function cachePut(
  cache: Cache | null,
  path: string,
  value: unknown,
  maxAgeSeconds: number
): Promise<void> {
  if (cache === null) return;
  try {
    await cache.put(
      cacheRequest(path),
      new Response(JSON.stringify(value), {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": `max-age=${maxAgeSeconds}`,
        },
      })
    );
  } catch {
    // 次の要求がもう一度取りに行くだけ。
  }
}

const RATE_LIMIT_PATH = "/rate-limit";

/**
 * GitHub へ送る。レート制限に当たったら、明けるまでこの経路から送らない (#705 と同じ作法 —
 * 制限中に送り続けると連携ごと締め出されうる)。待つ印はキャッシュに置く。
 */
async function callGitHub<T>(
  deps: OlderRevisionsDeps,
  request: () => Promise<T>
): Promise<T> {
  const mark = await cacheGet(deps.cache, RATE_LIMIT_PATH);
  const until = (mark as { until?: unknown } | undefined)?.until;
  if (typeof until === "number" && until > deps.now()) {
    throw new Unavailable(REASON_BUSY);
  }

  try {
    return await request();
  } catch (error) {
    if (error instanceof GistError) {
      if (error.kind === "rate_limit") {
        const seconds = error.retryAfterSeconds ?? DEFAULT_RATE_LIMIT_SECONDS;
        await cachePut(
          deps.cache,
          RATE_LIMIT_PATH,
          { until: deps.now() + seconds * 1000 },
          seconds
        );
        throw new Unavailable(REASON_BUSY);
      }
      if (error.kind === "not_found") throw new GistGone();
      throw new Unavailable(REASON_GITHUB);
    }
    if (error instanceof AuthConfigError) throw new Unavailable(REASON_CONFIG);
    throw error;
  }
}

/** キャッシュから読んだ一覧のページ。形が違えば null (取り直す)。 */
function readPage(value: unknown): GistCommitPage | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as { commits?: unknown; hasNext?: unknown };
  if (!Array.isArray(raw.commits) || typeof raw.hasNext !== "boolean") {
    return null;
  }
  const commits: GistCommit[] = [];
  for (const item of raw.commits) {
    const commit = item as { revision?: unknown; committedAt?: unknown };
    if (
      typeof commit.revision !== "string" ||
      typeof commit.committedAt !== "number"
    ) {
      return null;
    }
    commits.push({
      revision: commit.revision,
      committedAt: commit.committedAt,
    });
  }
  return { commits, hasNext: raw.hasNext };
}

/** Gist の一覧の読み方。 */
interface HistoryScope {
  /** 一覧のキャッシュの世代。 */
  readonly generation: string;
  /** これより新しいコミットは並べない・開かない。 */
  readonly anchor: string;
  /** 錨そのものも、作品の顔より古い版か。 */
  readonly includeAnchor: boolean;
}

/**
 * 一覧のキャッシュの世代と、錨にするコミットを決める。
 *
 * **世代** (#1015): Gist へ後から送る作品 (`gist_sync_state` に行がある — #1014) では、作者の最新の
 * 版はまだ Gist に無いことがある。最新の版を鍵にすると、届く前に取った一覧がその鍵で残り、版が
 * 届いても (作者が手を止めていれば最新の版は変わらない) 古い一覧を引き続ける。そこで同期中の
 * Gist は **Gist に届いた先端** を鍵にする。届くたびに変わり、保存のたびには変わらない。直接書く
 * 作品の鍵 (版の SHA だけ) と重ならないよう `sync:` を頭に付ける。同期を止めた Gist (p5stage の
 * 外で進んだ) は先端が動かないので、キャッシュの期限で取り直す。
 *
 * **錨**: ふだんは作品の顔。顔がまだ Gist に届いていなければ (#1173) 一覧に顔は無いので、届いた
 * 先端を錨にする。先端は控えの版の祖先で、顔より古い (先端そのものも並べてよい)。顔が競合の
 * 解消で付け直されていれば、付け直した後の版で探す。
 */
async function historyScope(
  db: D1Database,
  subject: HistorySubject
): Promise<HistoryScope> {
  const face =
    (await findReplacement(db, subject.gistId, subject.anchor)) ??
    subject.anchor;
  const tip = await readSyncTip(db, subject.gistId, face);
  if (tip === null) {
    return {
      generation: subject.generation,
      anchor: face,
      includeAnchor: false,
    };
  }
  return {
    generation: `sync:${tip.syncedRevision}`,
    anchor: tip.pending ? tip.syncedRevision : face,
    includeAnchor: tip.pending,
  };
}

/**
 * 一覧を先頭のページから辿り、`decide` が答えを出したところで止める。
 * `decide` は最後のページ (`complete`) では必ず答えを返す。
 */
async function walk<T>(
  deps: OlderRevisionsDeps,
  subject: HistorySubject,
  decide: (
    commits: readonly GistCommit[],
    complete: boolean,
    scope: HistoryScope
  ) => T | null
): Promise<T> {
  if (!(await matchesGist(deps.db, subject)))
    throw new Unavailable(REASON_GITHUB);
  const commits: GistCommit[] = [];
  let fetched = 0;
  const scope = await historyScope(deps.db, subject);

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const path = `/commits/${encodeURIComponent(subject.gistId)}/${encodeURIComponent(scope.generation)}/${page}`;
    let result = readPage(await cacheGet(deps.cache, path));
    if (result === null) {
      if (fetched >= MAX_FETCH_PAGES) throw new Unavailable(REASON_BUSY);
      fetched += 1;
      result = await callGitHub(deps, () =>
        deps.listCommits(subject.gistId, page)
      );
      await cachePut(deps.cache, path, result, LIST_TTL_SECONDS);
    }

    commits.push(...result.commits);
    const decided = decide(
      commits,
      !result.hasNext || page === MAX_PAGES,
      scope
    );
    if (decided !== null) return decided;
  }

  // `decide` は最後のページで必ず答える。ここへは来ない。
  throw new Unavailable(REASON_GITHUB);
}

async function guard<T>(
  run: () => Promise<T>
): Promise<T | HistoryUnavailable> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof Unavailable) {
      return { kind: "unavailable", reason: error.reason };
    }
    throw error;
  }
}

/**
 * `before` より古い版を Gist の一覧から `limit` 件まで (新しい順)。
 * `before` が null なら作品の顔のすぐ下から。
 */
export async function listOlderGistRevisions(
  deps: OlderRevisionsDeps,
  subject: HistorySubject,
  before: string | null,
  limit: number
): Promise<({ readonly kind: "ok" } & OlderCommits) | HistoryUnavailable> {
  return guard(async () => {
    try {
      const older = await walk(deps, subject, (commits, complete, scope) =>
        pickOlderCommits(
          commits,
          complete,
          scope.anchor,
          before,
          limit,
          scope.includeAnchor,
          subject.hidden
        )
      );
      return { kind: "ok" as const, ...older };
    } catch (error) {
      if (error instanceof GistGone) {
        return { kind: "ok" as const, entries: [], more: false };
      }
      throw error;
    }
  });
}

/** Gist から開いた古い版。 */
export type GistRevisionContent =
  | {
      readonly kind: "ready";
      readonly files: SketchFiles;
      readonly entry: HistoryEntry;
    }
  /** 一覧に無い・作品の顔より新しい。GitHub へ中身を取りに行っていない。 */
  | { readonly kind: "absent" }
  | HistoryUnavailable;

/**
 * Gist から取った版のアセットを確かめる。作者が所有しているか、この Gist が一度でも
 * 参照した (`gist_blobs`) ものだけを通す。
 */
async function passesAssetGate(
  db: D1Database,
  subject: HistorySubject,
  files: SketchFiles
): Promise<boolean> {
  const check = checkManifest(files);
  if (check.kind !== "ok") return gateManifest(check, []).kind === "pass";

  const unclaimed = await unclaimedDigests(db, subject.ownerId, check.digests);
  if (unclaimed.length === 0) return true;
  const known = await gistBlobDigests(db, subject.gistId, unclaimed);
  const remaining = unclaimed.filter((digest) => !known.has(digest));
  return gateManifest(check, remaining).kind === "pass";
}

function readFiles(value: unknown): SketchFiles | null {
  try {
    return parseSketchFiles(value);
  } catch {
    return null;
  }
}

/**
 * 台帳に無い版を Gist から開く。
 *
 * 1. 一覧を辿って、その SHA が錨より古い位置にあるか確かめる。無ければ GitHub の中身の
 *    API は呼ばずに `absent`
 * 2. 中身をキャッシュから、無ければ GitHub から取る。取ったものはアセットを確かめてから
 *    キャッシュに置く (確かめて通らなかった中身は置かない)
 */
export async function openGistRevision(
  deps: OlderRevisionsDeps,
  subject: HistorySubject,
  revision: string
): Promise<GistRevisionContent> {
  return guard(async (): Promise<GistRevisionContent> => {
    let located;
    try {
      located = await walk(deps, subject, (commits, complete, scope) =>
        locateCommit(commits, complete, scope.anchor, revision, subject.hidden)
      );
    } catch (error) {
      // Gist が無ければ、台帳に無い版はどれも無い版と同じ (404)。
      if (error instanceof GistGone) return { kind: "absent" };
      throw error;
    }
    if (located.kind === "absent") return located;

    // `files-exact` は、元のバイト列で読むようにした後の中身だけを引くための名前 (#1187)。
    // それより前のキャッシュには、GitHub が書き換えた中身が残っていることがある。
    const path = `/files-exact/${encodeURIComponent(subject.gistId)}/${encodeURIComponent(revision)}`;
    const cached = await cacheGet(deps.cache, path);
    // 壊れたコピー (読めない形) は取り直す。
    const cachedFiles = cached === undefined ? null : readFiles(cached);
    if (cachedFiles !== null) {
      return { kind: "ready", files: cachedFiles, entry: located.entry };
    }

    // 一覧に載っていた版が取れない (一覧の後に Gist が消えた) のは「今は開けない」。
    const content = await callGitHub(deps, () =>
      deps.fetchRevision(subject.gistId, revision)
    ).catch((error: unknown) => {
      if (error instanceof GistGone) throw new Unavailable(REASON_GITHUB);
      throw error;
    });
    if (
      content.id !== subject.gistId ||
      content.ownerId !== subject.ownerId ||
      content.revision !== revision
    )
      throw new Unavailable(REASON_GITHUB);
    if (!(await passesAssetGate(deps.db, subject, content.files))) {
      return { kind: "unavailable", reason: REASON_REFUSED };
    }
    await cachePut(deps.cache, path, content.files, CONTENT_TTL_SECONDS);
    return { kind: "ready", files: content.files, entry: located.entry };
  });
}

/**
 * 一覧の 1 行。`source` は中身の出どころ — `copy` は p5stage のコピー (時刻はコピーを持った時刻)、
 * `gist` は作者の Gist (時刻はコミット時刻)。作品ページの帯の言い方を分ける (#702)。
 */
export interface OlderRevisionEntry extends HistoryEntry {
  readonly source: "copy" | "gist";
}

/** 古い版の一覧。 */
export type OlderRevisionList =
  | {
      readonly kind: "ok";
      readonly entries: readonly OlderRevisionEntry[];
      /** さらに古い版がありうるか (シークバーがもう一度左を取りに来てよいか)。 */
      readonly more: boolean;
    }
  | HistoryUnavailable;

/**
 * 台帳の窓。どの位置から遡っても同じ値なので、同じ作品を遡る人どうしで 60 秒共有する (#1551)。
 *
 * 1 回読むと窓の全部 (最大 1,200 版) に触れるので、要求ごとに読むと人数に比例して D1 が混む。
 * 保存のたびに最新の版が変わり、キーも変わるので、増えた版は遅れずに入る。共有するのは絞る前の
 * 並びだけで、誰にどの版を見せるかは今までどおり要求ごとに決める。
 */
function heldWindow(
  deps: OlderRevisionsDeps,
  sketch: Sketch,
  gistId: string
): Promise<RevisionEntry[]> {
  const name = `window/${encodeURIComponent(gistId)}/${sketch.currentRevision ?? "none"}`;
  return cachedData(
    name,
    () => listHeldRevisions(deps.db, gistId, deps.now()),
    60,
    deps.cache
  );
}

/**
 * `before` より古い版を `limit` 件まで (新しい順 — ADR 0109 決定 6 のシークバーが左へ伸ばす分)。
 * `before` が null なら新しい方から。
 *
 * 台帳の窓 (`listHeldRevisions`) の中は台帳から、窓を使い切ったら窓の最古より古い版を Gist の一覧から
 * 続ける。境目では SHA で重複を除く。窓の中は作品ページの履歴と同じく区切りで絞り、
 * Gist の側は作品の顔より古いコミットだけ (`older-revisions-plan.ts`)。
 *
 * Gist から取れないときは、窓の分が 1 件でもあればそれを返し (`more` は立てたまま —
 * 次に取りに来たときにもう一度試す)、1 件も無ければ `unavailable`。
 *
 * **Gist の一覧へ続ける起点がまだ Gist に届いていない版なら、残りの未同期の版を台帳から並べ、
 * 尽きたら作品の顔の下 (顔も未同期なら届いた先端) から続ける** (#1015・#1173)。Gist へ後から
 * 送る作品では、窓の最古の版 (同期が遅れて窓が届いていない版で埋まったとき) や閲覧者が持つ
 * `before` が控えにあることがあり、Gist の一覧に無いので「そこから先は無い」と読んで一覧が
 * 途切れる。控えの版は届いた先端より新しいので、Gist の一覧の分と重ならない。
 */
export async function listOlderRevisions(
  deps: OlderRevisionsDeps,
  sketch: Sketch,
  gistId: string,
  before: string | null,
  limit: number
): Promise<OlderRevisionList> {
  if (gistId !== sketch.gistId)
    return { kind: "unavailable", reason: REASON_GITHUB };
  // 作者以外に並べるのは区切りまでに載った版だけ (#679)。ライブ中は絞らない。
  // 作品ページ (`@[login]/[id].astro`) と同じ判断。
  const visibleThrough = showsLiveMark(sketch)
    ? undefined
    : sketch.sealedThrough;
  // 引っ込めた回 (#1499) は作者にも並べない。並びは誰にも同じものを返す。
  const [window, hidden] = await Promise.all([
    heldWindow(deps, sketch, gistId),
    readHiddenSessions(deps.db, sketch),
  ]);
  // 付け直した版の旧い ID は窓にも Gist の一覧にも無い。新しい ID に直してから続ける
  // (#1173・#1183)。
  const start =
    before === null || window.some((entry) => entry.revision === before)
      ? before
      : ((await findReplacement(deps.db, gistId, before)) ?? before);
  const pick = pickFromWindow(window, start, limit, visibleThrough, hidden);

  let entries: readonly OlderRevisionEntry[] = [];
  let below = start;
  if (pick.kind === "window") {
    entries = pick.entries.map((entry) => ({ ...entry, source: "copy" }));
    if (pick.continueBelow === undefined) {
      return { kind: "ok", entries, more: true };
    }
    below = pick.continueBelow;
  }

  const subject = historySubject(sketch, hidden);
  if (subject === null) return { kind: "ok", entries, more: false };
  // 窓が最初の版まで届いていれば、その先は無い。無いことを確かめるためだけに、Gist の一覧を
  // 先頭から窓の端まで読まない (#914)。
  const oldest = pick.kind === "window" ? window.at(-1) : undefined;
  if (
    oldest !== undefined &&
    sketch.createdAt >= LEDGER_COMPLETE_SINCE &&
    (await startsAtRevision(deps.db, gistId, oldest.revision))
  ) {
    return { kind: "ok", entries, more: false };
  }
  if (below !== null && (await isPendingRevision(deps.db, gistId, below))) {
    const pending = await listPendingBelow(
      deps.db,
      gistId,
      below,
      limit - entries.length,
      visibleThrough,
      sketch.id
    );
    entries = [
      ...entries,
      ...pending.map((entry) => ({ ...entry, source: "copy" as const })),
    ];
    if (entries.length >= limit) return { kind: "ok", entries, more: true };
    below = null;
  }

  const older = await listOlderGistRevisions(
    deps,
    subject,
    below,
    limit - entries.length
  );
  if (older.kind === "unavailable") {
    return entries.length > 0 ? { kind: "ok", entries, more: true } : older;
  }

  const seen = new Set(entries.map((entry) => entry.revision));
  return {
    kind: "ok",
    entries: [
      ...entries,
      ...older.entries
        .filter((entry) => !seen.has(entry.revision))
        .map((entry) => ({ ...entry, source: "gist" as const })),
    ],
    more: older.more,
  };
}
