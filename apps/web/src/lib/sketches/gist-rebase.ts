/**
 * Gist が p5stage の外で編集されたときに、競合しない変更だけを自動で統合する
 * (#1183 / ADR 0153 の 2026-12-23 の追記)。
 *
 * 送り手 (`gist-sync.ts`) の push が「先端が知らない版になっている」(`diverged`) と断られたときに
 * 呼ぶ。未同期の版を、Gist の新しい先端の上へ 1 版ずつ組み直し、控えを差し替える。送るのは次の回の
 * 通常の push で、**ここから Gist へは書かない**。先端の条件は GitHub が守るので、差し替えた後に
 * さらに編集されていれば、また `diverged` になってここへ戻る。
 *
 * **両方の変更を失わないと言い切れなければ、統合せずに止める。** 作者の正本を書き換える処理で、
 * 間違えて止めても失うものは無いが、間違えて統合すると作者の変更が消える。
 *
 * - 比べるのは共通の編集元から見た 3 点 (`mergeSketchFiles`)。単位はファイルで、行は混ぜない
 *   (文法も意味も壊れたコードを、作者に見せないまま送りうる)
 * - 途中の版も 1 つずつ統合する。1 版でも競合したら全体を止める (飛ばすと履歴が欠ける)
 * - 中身を正しく読めないファイルは、今残しているもの (`SyncState.kept`) と同じときだけ通す
 *
 * 版の ID (コミットの SHA) は親が変わると変わる。旧い ID は対応表 (`revision-aliases.ts`) に残し、
 * 旧い版のコピーと台帳の行にも触れない (共有された URL・スタジオに出した版が開ける)。控え・対応・
 * 台帳・作品の行は 1 つの batch で書き換え、読んだ後に控えが動いていれば全体を取り消す。
 */

import {
  isTitleFileContent,
  LICENSE_FILE,
  referencedDigests,
  validateSketchFiles,
  type SketchFiles,
} from "@p5stage/shared";

import { checkManifest, unclaimedMessage } from "../assets/manifest-check";
import { gistBlobDigests, unclaimedDigests } from "../assets/store";
import { userAuth, type GistAuth } from "../github/gist";
import {
  fetchGistTree,
  listGistCommits,
  type GistTree,
} from "../github/gist-history";

import { contentVerdict, type ContentVerdict } from "./fingerprint";
import {
  buildRevisionCommit,
  completeSync,
  lastRevision,
  readOutbox,
  readSyncState,
  type OutboxEntry,
  type OutboxExtras,
  type SyncState,
} from "./gist-outbox";
import { mergeSketchFiles } from "./merge-files";
import { recordRevisionAlias } from "./revision-aliases";
import { recordRevisionStatements } from "./revision-log";
import { moveNotes } from "./revision-notes";
import { putRevision, RevisionReader } from "./revision-store";

/**
 * 1 回で付け直す版の数。1 回の push で送る数 (`MAX_SYNC_REVISIONS`) と同じ。これより多く
 * 溜まっていたら統合せずに止める (1 つの batch で差し替えきれる大きさに保つ)。
 */
export const MAX_REBASE_REVISIONS = 100;

/** 共通の編集元を探して辿る一覧のページ数 (1 ページ 100 版)。 */
const MAX_COMMIT_PAGES = 10;

/** 計算の間に保存が足されたときに、足された分を付け直して差し替え直す回数。 */
const MAX_ATTEMPTS = 3;

/**
 * 統合せずに止めた詳しい理由。ログにだけ残す (作者に見せる理由は `diverged` のまま)。
 *
 * - `conflict` 同じファイルを両側が違うように変えた・片側が消して片側が変えた
 * - `no_base` 共通の編集元が見つからない (履歴の書き換え・古すぎる)
 * - `unreadable` 中身を正しく読めないファイルが、残しているものと違う
 * - `too_many` 未同期の版が多すぎる
 * - `invalid` 統合した一式が作品として成り立たない・作者が持たない素材を参照する
 */
export type RebaseRefusal =
  "conflict" | "no_base" | "unreadable" | "too_many" | "invalid";

export type RebaseResult =
  /** 控えを付け直した版に差し替えた。続けて送ってよい。 */
  | { readonly kind: "rebased"; readonly revisions: number }
  /** 控えの版は全部届いていた (応答を失っていた)。 */
  | { readonly kind: "delivered"; readonly revisions: number }
  /** 統合できない。止める。 */
  | { readonly kind: "refused"; readonly detail: RebaseRefusal }
  /** 控えの版を組み直せない。止める。 */
  | { readonly kind: "broken"; readonly reason: "missing_copy" | "mismatch" }
  /** 判定の間に Gist か控えが動き続けた。待って最初から判定し直す。 */
  | { readonly kind: "unsettled" }
  /** 同期の行が別の状態になっていた (作品の削除など)。何も書いていない。 */
  | { readonly kind: "moved" };

export interface RebaseInput {
  readonly db: D1Database;
  readonly bucket: R2Bucket;
  /** REST の宛先 (`githubOrigins().api`)。 */
  readonly apiOrigin: string;
  readonly token: string;
  readonly userId: number;
  readonly gistId: string;
  /** push が見た Gist の先端。 */
  readonly remoteTip: string;
  readonly clock: () => number;
}

/** 付け直した版 1 つ。中身は R2 へ書き終えているので持たない (100 版ぶんを抱えない)。 */
interface RebasedRevision {
  readonly from: string;
  readonly to: string;
  readonly parent: string;
  readonly extras: OutboxExtras;
  readonly digests: readonly string[];
  readonly verdict: ContentVerdict;
  /** 旧い版の時刻。台帳に行が無いときに使う。 */
  readonly committedAt: number;
}

/** 作者のファイルと、p5stage が書くファイルに分けた一式。 */
export interface SplitFiles {
  readonly files: SketchFiles;
  readonly extras: Readonly<Record<string, string>>;
}

/** Gist から来たファイルが p5stage の書くものか。`parseGistContent` と同じ見分け方。 */
function isExtra(name: string, content: string): boolean {
  return name === LICENSE_FILE || isTitleFileContent(content);
}

/** 一式を分ける。手元の版と同じ中身のファイルは、手元の版での分け方のままにする。 */
export function split(all: SketchFiles, local: SplitFiles | null): SplitFiles {
  const files: Record<string, string> = {};
  const extras: Record<string, string> = {};
  for (const [name, content] of Object.entries(all)) {
    const kept = (side: Readonly<Record<string, string>> | undefined) =>
      side !== undefined && Object.hasOwn(side, name) && side[name] === content;
    const extra = kept(local?.files)
      ? false
      : kept(local?.extras) || isExtra(name, content);
    (extra ? extras : files)[name] = content;
  }
  return { files, extras };
}

/** 名前と SHA の組が過不足なく同じか。 */
function sameBlobs(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>
): boolean {
  const names = Object.keys(a);
  return (
    names.length === Object.keys(b).length &&
    names.every((name) => Object.hasOwn(b, name) && a[name] === b[name])
  );
}

/**
 * 統合した一式を配れない理由。配ってよければ null。もとの版 (`before`) に無かった欠陥を持ち込むなら
 * 断る (もとから崩れていた作品は、そのまま送る今の動きを変えない。`before` が null なら大目に見ない)。
 *
 * 素材は、作者が持っているか、この Gist が一度でも参照したものだけを通す
 * (`older-revisions.ts` と同じ規則 — 他人の素材の sha256 を GitHub 側で書いても配らない)。
 */
export async function unacceptableReason(
  input: Pick<RebaseInput, "db" | "userId" | "gistId">,
  files: SketchFiles,
  before: SketchFiles | null
): Promise<string | null> {
  const errors = validateSketchFiles(files);
  if (
    errors.length > 0 &&
    (before === null || validateSketchFiles(before).length === 0)
  ) {
    return errors.join(" / ");
  }
  const check = checkManifest(files);
  if (check.kind === "absent") return null;
  if (check.kind === "invalid") {
    return before !== null && checkManifest(before).kind === "invalid"
      ? null
      : check.message;
  }
  const unclaimed = await unclaimedDigests(
    input.db,
    input.userId,
    check.digests
  );
  if (unclaimed.length === 0) return null;
  const known = await gistBlobDigests(input.db, input.gistId, unclaimed);
  const unknown = unclaimed.filter((digest) => !known.has(digest));
  return unknown.length === 0 ? null : unclaimedMessage(unknown.length);
}

/** Gist の先端と、p5stage が知っている最も新しい版の `chain` での位置 (無ければ -1)。 */
export interface CommonRevision {
  readonly tip: string;
  readonly at: number;
}

/**
 * Gist の一覧を先端から辿り、p5stage が知っている最も新しい版を探す。`expectedTip` を渡し、一覧の
 * 先頭がそれと違えば null (さらに編集された・REST がまだ追い付いていない)。
 */
export async function findCommonRevision(
  source: Pick<RebaseInput, "apiOrigin" | "gistId">,
  auth: GistAuth,
  chain: readonly string[],
  expectedTip?: string
): Promise<CommonRevision | null> {
  let tip: string | null = null;
  for (let page = 1; page <= MAX_COMMIT_PAGES; page += 1) {
    const { commits, hasNext } = await listGistCommits(
      source.apiOrigin,
      auth,
      source.gistId,
      page
    );
    tip ??= commits[0]?.revision ?? null;
    if (tip === null) return null;
    if (expectedTip !== undefined && tip !== expectedTip) return null;
    // 並びは時刻に頼るので、同じページの中では控えの並びで新しい方を採る。
    const at = Math.max(
      -1,
      ...commits.map((commit) => chain.indexOf(commit.revision))
    );
    if (at >= 0) return { tip, at };
    if (!hasNext) break;
  }
  return tip === null ? null : { tip, at: -1 };
}

/** 控えの版 1 つを読み、組み直した SHA が控えと合うことを確かめる。 */
export async function readLocal(
  userId: number,
  reader: RevisionReader,
  entry: OutboxEntry
): Promise<SplitFiles | "missing_copy" | "mismatch"> {
  const files = await reader.read(entry.revision);
  if (files === null) return "missing_copy";
  const commit = await buildRevisionCommit(userId, files, entry).catch(
    () => null
  );
  if (commit?.sha !== entry.revision) return "mismatch";
  return { files, extras: entry.extras.files };
}

/** 控えの版 1 つを `parent` の上へ組み直し、コピーを R2 へ書く。 */
async function rebaseOne(
  input: RebaseInput,
  reader: RevisionReader,
  state: SyncState,
  entry: OutboxEntry,
  parent: string,
  base: GistTree,
  remote: GistTree
): Promise<
  RebasedRevision | Extract<RebaseResult, { kind: "refused" | "broken" }>
> {
  const local = await readLocal(input.userId, reader, entry);
  if (typeof local === "string") return { kind: "broken", reason: local };
  const merged = mergeSketchFiles({
    base: base.files,
    local: { ...local.files, ...local.extras },
    remote: remote.files,
  });
  if (merged.conflicts.length > 0) {
    return { kind: "refused", detail: "conflict" };
  }
  const { files, extras } = split(merged.files, local);
  if ((await unacceptableReason(input, files, local.files)) !== null) {
    return { kind: "refused", detail: "invalid" };
  }

  const next = {
    parent,
    authorLogin: entry.authorLogin,
    committedAt: entry.committedAt,
    extras: { files: extras, kept: { ...state.kept } },
  };
  const commit = await buildRevisionCommit(input.userId, files, next);
  await putRevision(input.bucket, input.gistId, commit.sha, files);
  return {
    from: entry.revision,
    to: commit.sha,
    parent,
    extras: next.extras,
    digests: referencedDigests(files),
    verdict: await contentVerdict(files),
    committedAt: entry.committedAt,
  };
}

/** 旧い版が台帳に載った時刻。新しい版を同じ時刻で載せ、区切りの境と並びを変えない。 */
export async function readLedgerTimes(
  db: D1Database,
  gistId: string,
  revisions: readonly string[]
): Promise<Map<string, number>> {
  const { results } = await db
    .prepare(
      `SELECT revision, created_at FROM gist_revisions
        WHERE gist_id = ? AND revision IN (SELECT value FROM json_each(?))`
    )
    .bind(gistId, JSON.stringify(revisions))
    .all<{ revision: string; created_at: number }>();
  return new Map(results.map((row) => [row.revision, row.created_at]));
}

/** 対応表 (JSON) から、`column` の版の行の `field` を引く式。 */
function mapped(column: string, field: string): string {
  return `(SELECT json_extract(m.value, '$.${field}') FROM json_each(?2) AS m
            WHERE json_extract(m.value, '$.from') = sketches.${column})`;
}

/** `column` の版が付け直されていれば、一覧に載せない理由を新しい中身で判定し直す式。 */
function mappedHold(column: string, hold: string): string {
  return `CASE
            WHEN ${mapped(column, "to")} IS NULL THEN ${hold}
            WHEN ${mapped(column, "template")} THEN 'template'
            WHEN forked_from_digest = ${mapped(column, "fingerprint")}
              THEN 'unchanged_fork'
            ELSE NULL
          END`;
}

/**
 * 付け直した版を、編集の回の終わりの版にも写す文。作品の行を書き換えた後に流す。`map` は
 * `{ from, to }` の配列の JSON。
 *
 * 顔が変わるとトリガーが編集の回を 1 行足す (migration 0065)。付け直しは区切りではないので消し、
 * 今までの回の終わりの版だけを新しい ID にする。
 */
export function moveEditSessions(
  db: D1Database,
  gistId: string,
  map: string
): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `DELETE FROM sketch_edit_sessions
          WHERE sketch_id IN (SELECT id FROM sketches WHERE gist_id = ?1)
            AND sealed_after IS sealed_through
            AND revision IN (SELECT json_extract(value, '$.to')
                               FROM json_each(?2))`
      )
      .bind(gistId, map),
    db
      .prepare(
        `UPDATE sketch_edit_sessions
            SET revision = (SELECT json_extract(m.value, '$.to')
                              FROM json_each(?2) AS m
                             WHERE json_extract(m.value, '$.from')
                                   = sketch_edit_sessions.revision)
          WHERE sketch_id IN (SELECT id FROM sketches WHERE gist_id = ?1)
            AND revision IN (SELECT json_extract(value, '$.from')
                               FROM json_each(?2))`
      )
      .bind(gistId, map),
  ];
}

/**
 * 控えを付け直した版に差し替える文。**1 つの batch で流す。**
 *
 * 先頭の文が、読んだときから控えが動いていないこと (届いた先端・止めていないこと・件数・末尾) を
 * 確かめ、違えば `synced_revision` に NULL を書いて制約違反にする。batch は 1 つの
 * トランザクションなので、全体が取り消される。同期の行ごと消えていれば、対応の行が外部キーに
 * 当たって同じく取り消される。控えの末尾にしか版は足されないので、件数と末尾で足りる。
 */
function replaceStatements(
  input: RebaseInput,
  base: string,
  rebased: readonly RebasedRevision[],
  times: ReadonlyMap<string, number>,
  remoteDigests: readonly string[]
): D1PreparedStatement[] {
  const { db, gistId, remoteTip } = input;
  const timeOf = (revision: RebasedRevision) =>
    times.get(revision.from) ?? revision.committedAt;
  const first = rebased[0] as RebasedRevision;
  const last = rebased.at(-1) as RebasedRevision;
  const map = JSON.stringify(
    rebased.map((revision) => ({
      from: revision.from,
      to: revision.to,
      fingerprint: revision.verdict.fingerprint,
      template: revision.verdict.template ? 1 : 0,
    }))
  );
  return [
    db
      .prepare(
        `UPDATE gist_sync_state
            SET synced_revision = CASE
                  WHEN synced_revision = ?2 AND stopped IS NULL AND user_id = ?7
                   AND (SELECT COUNT(*) FROM gist_outbox o
                         WHERE o.gist_id = ?1) = ?4
                   AND EXISTS (SELECT 1 FROM gist_outbox o
                                WHERE o.gist_id = ?1 AND o.revision = ?5)
                  THEN ?3 ELSE NULL END,
                updated_at = ?6
          WHERE gist_id = ?1`
      )
      .bind(
        gistId,
        base,
        remoteTip,
        rebased.length,
        last.from,
        input.clock(),
        input.userId
      ),
    // 作者・時刻・急ぎの印は、旧い行の今の値を引き継ぐ。
    ...rebased.map((revision) =>
      db
        .prepare(
          `INSERT INTO gist_outbox
             (gist_id, revision, parent, author_login, committed_at, urgent, extras)
           SELECT gist_id, ?3, ?4, author_login, committed_at, urgent, ?5
             FROM gist_outbox WHERE gist_id = ?1 AND revision = ?2`
        )
        .bind(
          gistId,
          revision.from,
          revision.to,
          revision.parent,
          JSON.stringify(revision.extras)
        )
    ),
    db
      .prepare(
        `DELETE FROM gist_outbox
          WHERE gist_id = ?1
            AND revision IN (SELECT json_extract(value, '$.from')
                               FROM json_each(?2))`
      )
      .bind(gistId, map),
    ...rebased.map((revision) =>
      recordRevisionAlias(db, gistId, revision.from, revision.to)
    ),
    // 外部編集の先端は、付け直した最初の版の直前に並べる。
    ...recordRevisionStatements(
      db,
      gistId,
      remoteTip,
      remoteDigests,
      timeOf(first) - 1
    ),
    ...rebased.flatMap((revision) =>
      recordRevisionStatements(
        db,
        gistId,
        revision.to,
        revision.digests,
        timeOf(revision)
      )
    ),
    // 実行した時刻も引き継ぐ (#913)。中身は版ごとに書き直したので、組は引き継がない。
    db
      .prepare(
        `UPDATE gist_revisions
            SET ran_at = v.ran_at
           FROM json_each(?2) AS m
           JOIN gist_revisions v
             ON v.gist_id = ?1 AND v.revision = json_extract(m.value, '$.from')
          WHERE gist_revisions.gist_id = ?1
            AND gist_revisions.revision = json_extract(m.value, '$.to')
            AND v.ran_at IS NOT NULL`
      )
      .bind(gistId, map),
    // 作者の最新と作品の顔が付け直した版なら、新しい ID へ移す。区切りの境は時刻が同じなので
    // 動かさない。UPDATE の右辺は書き換える前の列を読む。
    db
      .prepare(
        `UPDATE sketches
            SET current_revision = COALESCE(${mapped("current_revision", "to")}, current_revision),
                listing_hold = ${mappedHold("current_revision", "listing_hold")},
                published_revision = COALESCE(${mapped("published_revision", "to")}, published_revision),
                published_listing_hold = ${mappedHold("published_revision", "published_listing_hold")}
          WHERE gist_id = ?1`
      )
      .bind(gistId, map),
    ...moveEditSessions(db, gistId, map),
    moveNotes(db, gistId, map),
  ];
}

/** 外部編集と未同期の版を統合する。GitHub の失敗は `GistError` で投げる。 */
export async function rebaseOutbox(input: RebaseInput): Promise<RebaseResult> {
  const { db, gistId, remoteTip } = input;
  const auth = userAuth(input.token);
  const state = await readSyncState(db, gistId);
  if (state === null || state.stopped !== null) return { kind: "moved" };

  // 1 版多く読み、多すぎることに気付けるようにする。
  const read = (from: string) =>
    readOutbox(db, gistId, from, MAX_REBASE_REVISIONS + 1);
  const known = [
    state.syncedRevision,
    ...(await read(state.syncedRevision)).map((entry) => entry.revision),
  ];
  const common = await findCommonRevision(input, auth, known, remoteTip);
  if (common === null) return { kind: "unsettled" };
  const { at } = common;
  if (at < 0) return { kind: "refused", detail: "no_base" };
  const baseRevision = known[at] as string;
  // 控えの版が Gist にあれば、応答を失っていただけで届いている。ID は変えず、残りだけを付け直す。
  await completeSync(
    db,
    gistId,
    state.syncedRevision,
    known.slice(1, at + 1),
    input.clock()
  );

  let entries = await read(baseRevision);
  if (entries.length === 0) return { kind: "delivered", revisions: at };
  if (entries.length > MAX_REBASE_REVISIONS) {
    return { kind: "refused", detail: "too_many" };
  }
  const [base, remote] = await Promise.all(
    [baseRevision, remoteTip].map((revision) =>
      fetchGistTree(input.apiOrigin, auth, gistId, input.userId, revision)
    )
  );
  if (
    !base ||
    !remote ||
    !sameBlobs(base.unreadable, state.kept) ||
    !sameBlobs(remote.unreadable, state.kept)
  ) {
    return { kind: "refused", detail: "unreadable" };
  }
  // 外部編集の中身は、統合した一式に必ず残る (残らなければ競合で止まる) ので、配ってよいかは
  // 統合した一式だけを見ればよい。ここで書くコピーは、差し替えるまでどこからも指されない。
  const remoteFiles = split(remote.files, null).files;
  await putRevision(input.bucket, gistId, remoteTip, remoteFiles);

  const reader = new RevisionReader(input, gistId);
  const rebased: RebasedRevision[] = [];
  for (let attempt = 1; ; attempt += 1) {
    for (const entry of entries.slice(rebased.length)) {
      const parent = rebased.at(-1)?.to ?? remoteTip;
      const next = await rebaseOne(
        input,
        reader,
        state,
        entry,
        parent,
        base,
        remote
      );
      if ("kind" in next) return next;
      rebased.push(next);
    }
    const times = await readLedgerTimes(
      db,
      gistId,
      rebased.map((revision) => revision.from)
    );
    try {
      await db.batch(
        replaceStatements(
          input,
          baseRevision,
          rebased,
          times,
          referencedDigests(remoteFiles)
        )
      );
      return { kind: "rebased", revisions: rebased.length };
    } catch (error) {
      // 計算の間に控えが動いたのか、D1 の不調かを、読み直して分ける。
      const now = await readSyncState(db, gistId);
      if (now === null || now.stopped !== null) return { kind: "moved" };
      if (now.syncedRevision !== baseRevision) return { kind: "moved" };
      if ((await lastRevision(db, gistId)) === rebased.at(-1)?.from) {
        throw error;
      }
    }
    if (attempt >= MAX_ATTEMPTS) return { kind: "unsettled" };
    entries = await read(baseRevision);
    if (entries.length > MAX_REBASE_REVISIONS) {
      return { kind: "refused", detail: "too_many" };
    }
  }
}
