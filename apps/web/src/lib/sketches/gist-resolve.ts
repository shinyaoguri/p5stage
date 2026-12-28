/**
 * 止まった Gist の同期を、作者が選んで解消し再開する (#1219 / ADR 0153 の追記)。
 *
 * 送り手 (`gist-sync.ts`) は、外部編集と自動で統合できない (`gist-rebase.ts`) と同期を止める。
 * ここは、作者が開いた画面のために何を選べるかを判定し (`inspectStoppedSync`)、選んだ結果で控えを
 * 組み直す (`resolveStoppedSync`)。
 *
 * 組み直した後の並びは次の形になる。`T` は Gist の今の先端、`R1…Rn` は未同期の版。
 *
 * ```
 * 編集元 ─ T ─ R1' ─ … ─ Rn' ─ M
 * ```
 *
 * - **途中の版は、作者が動かしたときの中身のまま**親だけを付け替える。自動の統合のように外部編集を
 *   混ぜると、作者が選んでいない中身の版ができ、作品として成り立たない版も組みうる
 * - 選んだ結果は最後の 1 版 (`M`) にする。`Rn'` と同じ中身なら足さない
 * - **選ばなかった側は必ず履歴に残る。** GitHub の側は `T`、p5stage の側は `Rn'` で取り出せる
 *
 * **ここから Gist へは書かない。** 送るのは次の回の push で、`T` がさらに動いていれば GitHub が断る。
 * 控え・対応・台帳・作品の行は 1 つの batch で書き、作者が画面を開いた後に控えが動いていれば
 * 全体を取り消す。
 *
 * 止まった詳しい理由 (`RebaseRefusal`) は D1 に無いので、開くたびに今の Gist と控えから判定し直す。
 */

import {
  LICENSE_FILE,
  MAX_FILE_COUNT,
  MAX_USER_FILE_COUNT,
  referencedDigests,
  type SketchFiles,
} from "@p5stage/shared";

import { userAuth } from "../github/gist";
import { fetchGistTree, type GistTree } from "../github/gist-history";

import { orderedFileNames } from "./content";
import {
  buildRevisionCommit,
  completeSync,
  lastRevision,
  listOutboxRevisions,
  readOutbox,
  readSyncState,
  resumeSync,
  type OutboxEntry,
  type OutboxExtras,
  type SyncState,
  type SyncStop,
} from "./gist-outbox";
import {
  findCommonRevision,
  moveEditSessions,
  readLedgerTimes,
  readLocal,
  split,
  unacceptableReason,
  type RebaseInput,
} from "./gist-rebase";
import { mergeSketchFiles } from "./merge-files";
import { recordRevisionStatements } from "./revision-log";
import { moveNotes } from "./revision-notes";
import { putRevision, RevisionReader } from "./revision-store";

/**
 * 1 回で付け直す版の数。1 版につき R2 の読み書きが 1 回ずつ要り、Workers Paid のサブリクエスト
 * (1 起動 10,000) と、作者が画面で待てる時間に収める。自動の統合 (`MAX_REBASE_REVISIONS`) より
 * 多いのは、止まっている間も保存が積まれ続けるため。
 */
export const MAX_RESOLVE_REVISIONS = 1000;

/** 控えをまとめて読む数。`extras` に `LICENSE` の全文が入るので、一度に全部は読まない。 */
const READ_PAGE = 100;

/** R2 のコピーを同時に読み書きする数。 */
const COPY_CONCURRENCY = 10;

export type ResolveInput = Omit<RebaseInput, "remoteTip">;

/** どちらの内容を使うか。 */
export type Side = "p5stage" | "github";

/** 両側で中身の違うファイル 1 つ。 */
export interface FileChoice {
  readonly name: string;
  /** p5stage の側の中身。無ければ null。 */
  readonly local: string | null;
  /** GitHub の側の中身。無い・読めないなら null。 */
  readonly remote: string | null;
  /** GitHub の側にあるが、中身を読めない (1MB 超・テキストでない)。 */
  readonly remoteUnreadable: boolean;
  /** 片側だけが変えたなら、その側。両側が変えたなら null (作者が選ぶ)。 */
  readonly preset: Side | null;
}

/** 作者が選べるものを出せない理由。 */
export type ResolveBlock =
  /** GitHub のファイルの一覧を全部は読めない (300 超)。 */
  | "file_list"
  /** 未同期の版が多すぎる。 */
  | "too_many"
  /** 保存した版のコピーを読めない・組み直せない。 */
  | "broken_copy";

/** 画面を開いたときに見せるもの。 */
export type StoppedSync =
  /** 止まっていない (同期を始めていない・もう再開した)。 */
  | { readonly kind: "running" }
  /** 選ぶものは無い。原因を直したら、控えのまま送り直せる。 */
  | { readonly kind: "retry"; readonly reason: SyncStop }
  | {
      readonly kind: "choose";
      /** 判定に使った Gist の先端と、控えの最後の版。解消の要求に添えて返してもらう。 */
      readonly tip: string;
      readonly revision: string;
      readonly pending: number;
      readonly files: readonly FileChoice[];
      /** p5stage が中身を持たず、GitHub の今のものを残すファイルの名前。 */
      readonly keptNames: readonly string[];
    }
  | { readonly kind: "blocked"; readonly reason: ResolveBlock };

/** 判定の途中の材料。解消のときに使う。 */
interface Material {
  readonly state: SyncState;
  readonly tip: string;
  readonly revision: string;
  /** 届いた先端に続く控えの版 (古い順)。 */
  readonly chain: readonly string[];
  /** 応答を失っていただけで、もう届いている版。 */
  readonly delivered: readonly string[];
  readonly local: SketchFiles;
  /** 控えの最後の版に添えた、p5stage が書くファイル。 */
  readonly written: OutboxExtras["files"];
  readonly remote: SketchFiles;
  /** GitHub の側の読めないファイル。名前 → blob の SHA。 */
  readonly unreadable: Readonly<Record<string, string>>;
  readonly files: readonly FileChoice[];
  readonly keptNames: readonly string[];
}

const get = <T>(record: Readonly<Record<string, T>>, name: string) =>
  Object.hasOwn(record, name) ? (record[name] as T) : undefined;

/** `taken` にある名前を除いた残り。 */
function omit(
  record: Readonly<Record<string, string>>,
  taken: Readonly<Record<string, string>>
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record).filter(([name]) => !Object.hasOwn(taken, name))
  );
}

/** 控えの版 1 つ。無ければ null。 */
async function readEntry(
  input: ResolveInput,
  parent: string
): Promise<OutboxEntry | null> {
  const [entry] = await readOutbox(input.db, input.gistId, parent, 1);
  return entry ?? null;
}

/**
 * 中身の違うファイルを並べ、片側だけが変えたものは側を決めておく。編集元 (`base`) が無ければ、
 * 両側にあるファイルは全部作者が選び、片側にだけあるファイルは残す側に倒す。
 *
 * 読めないファイルは SHA を中身の代わりにして同じ判定 (`mergeSketchFiles`) に載せる。p5stage は
 * もとから中身を持たないので、手元に無いことを「作者が消した」とは読まない。
 */
function compareFiles(
  base: SketchFiles | null,
  local: SketchFiles,
  remote: SketchFiles,
  unreadable: Readonly<Record<string, string>>
): Pick<Material, "files" | "keptNames"> {
  const tag = (files: Readonly<Record<string, string>>, mark: string) =>
    Object.fromEntries(
      Object.entries(files).map(([name, value]) => [name, mark + value])
    );
  const mine = tag(local, "t");
  const theirs = { ...tag(remote, "t"), ...tag(unreadable, "k") };
  const merged = mergeSketchFiles({
    base: base === null ? null : tag(base, "t"),
    local: mine,
    remote: theirs,
  });
  const conflicts = new Set(merged.conflicts);

  const files: FileChoice[] = [];
  const keptNames: string[] = [];
  for (const name of orderedFileNames({ ...mine, ...theirs })) {
    const [here, there] = [get(mine, name), get(theirs, name)];
    if (here === there) continue;
    const isUnreadable = Object.hasOwn(unreadable, name);
    if (isUnreadable && here === undefined && !conflicts.has(name)) {
      keptNames.push(name);
      continue;
    }
    files.push({
      name,
      local: get(local, name) ?? null,
      remote: get(remote, name) ?? null,
      remoteUnreadable: isUnreadable,
      preset: conflicts.has(name)
        ? null
        : get(merged.files, name) === there
          ? "github"
          : "p5stage",
    });
  }
  return { files, keptNames };
}

/** 今の Gist と控えを読み、選べるものを判定する。GitHub の失敗は `GistError` で投げる。 */
async function examine(
  input: ResolveInput
): Promise<
  Exclude<StoppedSync, { kind: "choose" }> | { kind: "choose"; of: Material }
> {
  const { db, gistId, userId } = input;
  const state = await readSyncState(db, gistId);
  if (state === null || state.stopped === null || state.userId !== userId) {
    return { kind: "running" };
  }
  if (state.stopped !== "diverged") {
    return { kind: "retry", reason: state.stopped };
  }

  const auth = userAuth(input.token);
  const all = await listOutboxRevisions(db, gistId, state.syncedRevision);
  const known = [state.syncedRevision, ...all];
  const common = await findCommonRevision(input, auth, known);
  // 外の編集が無くなっている (GitHub で元へ戻した)・控えが全部届いている。送り手に任せる。
  if (
    all.length === 0 ||
    common === null ||
    common.tip === known[common.at] ||
    common.at === known.length - 1
  ) {
    return { kind: "retry", reason: state.stopped };
  }
  const at = Math.max(common.at, 0);
  const chain = known.slice(at + 1);
  if (chain.length > MAX_RESOLVE_REVISIONS) {
    return { kind: "blocked", reason: "too_many" };
  }

  const tree = (revision: string) =>
    fetchGistTree(input.apiOrigin, auth, gistId, userId, revision);
  const [base, remote]: (GistTree | null)[] = await Promise.all([
    common.at < 0 ? null : tree(known[at] as string),
    tree(common.tip),
  ]);
  if (!remote) return { kind: "blocked", reason: "file_list" };

  const revision = chain.at(-1) as string;
  const last = await readEntry(input, known.at(-2) as string);
  const local =
    last === null
      ? "missing_copy"
      : await readLocal(input.userId, new RevisionReader(input, gistId), last);
  if (typeof local === "string") {
    return { kind: "blocked", reason: "broken_copy" };
  }
  // `LICENSE` とタイトルファイルは p5stage が書くので、選ばせない。
  const author = (files: SketchFiles) => split(files, local).files;
  const unreadable = omit(remote.unreadable, { [LICENSE_FILE]: "" });
  const remoteFiles = author(remote.files);
  return {
    kind: "choose",
    of: {
      state,
      tip: common.tip,
      revision,
      chain,
      delivered: known.slice(1, at + 1),
      local: local.files,
      written: local.extras,
      remote: remoteFiles,
      unreadable,
      ...compareFiles(
        base ? author(base.files) : null,
        local.files,
        remoteFiles,
        unreadable
      ),
    },
  };
}

/** 止まった同期について、作者が今できることを判定する。何も書かない。 */
export async function inspectStoppedSync(
  input: ResolveInput
): Promise<StoppedSync> {
  const found = await examine(input);
  if (found.kind !== "choose") return found;
  const { tip, revision, chain, files, keptNames } = found.of;
  return {
    kind: "choose",
    tip,
    revision,
    pending: chain.length,
    files,
    keptNames,
  };
}

/** 止まった同期の、GitHub の側の中身。 */
export type GithubSide =
  | {
      readonly kind: "ready";
      readonly files: SketchFiles;
      readonly digests: readonly string[];
    }
  /** 画面を開いた後に Gist が動いた・もう止まっていない。 */
  | { readonly kind: "moved" }
  /** 中身を読めないファイルがある (1MB 超・テキストでない)。 */
  | { readonly kind: "unreadable"; readonly names: readonly string[] }
  /** このままでは作品として成り立たない。作者が持たない素材の参照も含む。 */
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "blocked"; readonly reason: ResolveBlock };

/**
 * 画面が見せた先端 `tip` の、GitHub の側の中身を、別の作品として保存できるか確かめて返す (#1230)。
 * 何も書かない。GitHub の失敗は `GistError` で投げる。
 */
export async function readGithubSide(
  input: ResolveInput,
  tip: string
): Promise<GithubSide> {
  const found = await examine(input);
  if (found.kind === "blocked") return found;
  if (found.kind !== "choose" || found.of.tip !== tip) return { kind: "moved" };
  const { remote, unreadable } = found.of;
  // 欠けた作品を黙って作らない (派生と同じ — #1192)。
  const names = Object.keys(unreadable);
  if (names.length > 0) return { kind: "unreadable", names };
  const message = await unacceptableReason(input, remote, null);
  if (message !== null) return { kind: "invalid", message };
  const count = Object.keys(remote).length;
  if (count > MAX_USER_FILE_COUNT) {
    return {
      kind: "invalid",
      message: `ファイル数が上限 (${MAX_USER_FILE_COUNT}) を超えています: ${count}`,
    };
  }
  return { kind: "ready", files: remote, digests: referencedDigests(remote) };
}

/** 作者が選んだもの。`tip`・`revision` は画面を開いたときに見せた値。 */
export interface Resolution {
  /** 選ぶものが無かった (`retry`) なら null。 */
  readonly tip: string | null;
  readonly revision: string | null;
  readonly choices: Readonly<Record<string, Side>>;
}

export type ResolveResult =
  /** 控えを組み直して再開した。 */
  | {
      readonly kind: "resolved";
      /** 付け直した版の数 (足した版は含まない)。 */
      readonly revisions: number;
      /** 選んだ結果の版。`Rn'` と同じ中身で足さなかったら null。 */
      readonly added: {
        readonly revision: string;
        readonly files: SketchFiles;
        readonly committedAt: number;
      } | null;
    }
  /** 控えのまま再開した。 */
  | { readonly kind: "resumed"; readonly reason: SyncStop }
  /** 画面を開いた後に Gist か控えが動いた。何も書いていない。選び直してもらう。 */
  | { readonly kind: "moved" }
  /** 選んでいないファイルがある。 */
  | { readonly kind: "unchosen"; readonly names: readonly string[] }
  /** 選んだ組み合わせは作品として成り立たない。 */
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "blocked"; readonly reason: ResolveBlock };

/** 選んだ結果の一式。 */
function compose(
  material: Material,
  choices: Readonly<Record<string, Side>>
):
  | { readonly files: SketchFiles; readonly kept: Record<string, string> }
  | { readonly unchosen: readonly string[] } {
  // 両側で同じファイルは手元の並びのまま残り、違うファイルだけを選んだ側にする。
  const files: Record<string, string> = { ...material.local };
  const kept: Record<string, string> = {};
  for (const name of material.keptNames) {
    kept[name] = material.unreadable[name] as string;
  }
  const unchosen: string[] = [];
  for (const file of material.files) {
    const side = get(choices, file.name) ?? file.preset;
    if (side === null) unchosen.push(file.name);
    if (side !== "github") continue;
    delete files[file.name];
    if (file.remote !== null) files[file.name] = file.remote;
    else if (file.remoteUnreadable) {
      kept[file.name] = material.unreadable[file.name] as string;
    }
  }
  return unchosen.length > 0 ? { unchosen } : { files, kept };
}

/** p5stage が書くファイルと残すファイルを、作者のファイルと名前が重ならない形に揃える。 */
function fitExtras(
  files: SketchFiles,
  written: OutboxExtras["files"],
  kept: OutboxExtras["kept"]
): OutboxExtras {
  const free = omit(kept, files);
  return { files: omit(omit(written, files), free), kept: free };
}

/** 付け直した版 1 つ。JSON で束ねて 1 つの文に渡す。 */
interface Replanted {
  readonly from: string;
  readonly to: string;
  readonly parent: string;
  readonly kept: Readonly<Record<string, string>>;
}

/** 途中の版を、中身を変えずに `T` の上へ順に付け直し、コピーを R2 へ書く。 */
async function replant(
  input: ResolveInput,
  material: Material,
  from: string
): Promise<
  | {
      readonly versions: Replanted[];
      readonly last: OutboxEntry;
      readonly tree: string;
    }
  | "broken"
> {
  const versions: Replanted[] = [];
  let parent = material.tip;
  const reader = new RevisionReader(input, input.gistId);
  let cursor = from;
  let last: OutboxEntry | null = null;
  let tree = "";
  while (versions.length < material.chain.length) {
    const page = await readOutbox(
      input.db,
      input.gistId,
      cursor,
      Math.min(READ_PAGE, material.chain.length - versions.length)
    );
    if (page.length === 0) return "broken";
    for (let i = 0; i < page.length; i += COPY_CONCURRENCY) {
      const entries = page.slice(i, i + COPY_CONCURRENCY);
      const copies = await Promise.all(
        entries.map((entry) => readLocal(input.userId, reader, entry))
      );
      const writes: Promise<void>[] = [];
      for (const [index, entry] of entries.entries()) {
        const copy = copies[index];
        if (copy === undefined || typeof copy === "string") return "broken";
        // 編集元の頃の読めないファイルは、履歴が書き換えられていると Gist に無い。今あるものを残す。
        const extras: OutboxExtras = {
          files: entry.extras.files,
          kept: omit(material.unreadable, { ...copy.files, ...copy.extras }),
        };
        const commit = await buildRevisionCommit(input.userId, copy.files, {
          ...entry,
          parent,
          extras,
        });
        writes.push(
          putRevision(input.bucket, input.gistId, commit.sha, copy.files)
        );
        versions.push({
          from: entry.revision,
          to: commit.sha,
          parent,
          kept: extras.kept,
        });
        parent = commit.sha;
        tree = commit.tree;
        last = { ...entry, revision: commit.sha, extras };
      }
      await Promise.all(writes);
    }
    cursor = page.at(-1)?.revision as string;
  }
  return last === null ? "broken" : { versions, last, tree };
}

/** 足す版 (`M`)。 */
interface Added {
  readonly entry: OutboxEntry;
  readonly files: SketchFiles;
}

/**
 * 控えを差し替えて再開する文。**1 つの batch で流す。** 先頭の文が、作者が見た控えのままかを
 * 確かめ、違えば `synced_revision` に NULL を書いて制約違反にし、全体を取り消す
 * (`gist-rebase.ts` の `replaceStatements` と同じ作法)。
 *
 * 版の数だけ文を並べず、対応の JSON 1 つを各文に渡す (1,000 版でも文の数は変わらない)。
 * 途中の版は中身が変わらないので、素材の参照は旧い版の行を共用し (ADR 0145)、一覧に載せない理由も
 * そのまま引き継ぐ。
 */
function resolveStatements(
  input: ResolveInput,
  material: Material,
  base: string,
  versions: readonly Replanted[],
  added: Added | null,
  kept: Readonly<Record<string, string>>,
  /** 外部編集の先端を台帳に載せるなら、その素材と時刻。 */
  remote: { readonly digests: readonly string[]; readonly time: number } | null
): D1PreparedStatement[] {
  const { db, gistId } = input;
  const map = JSON.stringify(versions);
  const moved = (column: string) =>
    `COALESCE((SELECT json_extract(m.value, '$.to') FROM json_each(?2) AS m
                WHERE json_extract(m.value, '$.from') = sketches.${column}),
              ${column})`;
  return [
    db
      .prepare(
        `UPDATE gist_sync_state
            SET synced_revision = CASE
                  WHEN synced_revision = ?2 AND stopped = 'diverged'
                   AND user_id = ?3
                   AND (SELECT COUNT(*) FROM gist_outbox o
                         WHERE o.gist_id = ?1) = ?4
                   AND EXISTS (SELECT 1 FROM gist_outbox o
                                WHERE o.gist_id = ?1 AND o.revision = ?5)
                  THEN ?6 ELSE NULL END,
                stopped = NULL, stopped_tip = NULL, kept = ?7, updated_at = ?8
          WHERE gist_id = ?1`
      )
      .bind(
        gistId,
        base,
        input.userId,
        versions.length,
        material.revision,
        material.tip,
        JSON.stringify(kept),
        input.clock()
      ),
    // 作者・時刻・急ぎの印・p5stage が書くファイルは、旧い行の値を引き継ぐ。
    db
      .prepare(
        `INSERT INTO gist_outbox
           (gist_id, revision, parent, author_login, committed_at, urgent, extras)
         SELECT o.gist_id, json_extract(m.value, '$.to'),
                json_extract(m.value, '$.parent'), o.author_login,
                o.committed_at, o.urgent,
                json_set(o.extras, '$.kept',
                         json(json_extract(m.value, '$.kept')))
           FROM json_each(?2) AS m
           JOIN gist_outbox o
             ON o.gist_id = ?1 AND o.revision = json_extract(m.value, '$.from')`
      )
      .bind(gistId, map),
    // 外部編集の先端は、付け直した最初の版の直前に並べる。
    ...(remote === null
      ? []
      : recordRevisionStatements(
          db,
          gistId,
          material.tip,
          remote.digests,
          remote.time
        )),
    // 台帳には旧い版と同じ時刻で載せ、区切りの境と並びを変えない。
    db
      .prepare(
        `INSERT OR IGNORE INTO gist_revisions
           (gist_id, revision, created_at, ran_at, refs_revision)
         SELECT ?1, json_extract(m.value, '$.to'), v.created_at, v.ran_at,
                CASE WHEN EXISTS (
                       SELECT 1 FROM blob_refs r
                        WHERE r.gist_id = ?1
                          AND r.revision = COALESCE(v.refs_revision, v.revision))
                     THEN COALESCE(v.refs_revision, v.revision) END
           FROM json_each(?2) AS m
           JOIN gist_revisions v
             ON v.gist_id = ?1 AND v.revision = json_extract(m.value, '$.from')`
      )
      .bind(gistId, map),
    db
      .prepare(
        `DELETE FROM gist_outbox
          WHERE gist_id = ?1
            AND revision IN (SELECT json_extract(value, '$.from')
                               FROM json_each(?2))`
      )
      .bind(gistId, map),
    // GitHub で前の先端へ戻されると、前に付け直した旧い ID と同じ版ができうる。その ID の対応が
    // 残ると、たどる先が輪になる。
    db
      .prepare(
        `DELETE FROM gist_revision_aliases
          WHERE gist_id = ?1
            AND revision IN (SELECT json_extract(value, '$.to')
                               FROM json_each(?2))`
      )
      .bind(gistId, map),
    db
      .prepare(
        `INSERT INTO gist_revision_aliases (gist_id, revision, replaced_by)
         SELECT ?1, json_extract(value, '$.from'), json_extract(value, '$.to')
           FROM json_each(?2) WHERE TRUE
         ON CONFLICT (gist_id, revision) DO NOTHING`
      )
      .bind(gistId, map),
    db
      .prepare(
        `UPDATE sketches
            SET current_revision = ${moved("current_revision")},
                published_revision = ${moved("published_revision")}
          WHERE gist_id = ?1`
      )
      .bind(gistId, map),
    ...moveEditSessions(db, gistId, map),
    moveNotes(db, gistId, map),
    ...(added === null
      ? []
      : [
          db
            .prepare(
              `INSERT INTO gist_outbox
                 (gist_id, revision, parent, author_login, committed_at, urgent, extras)
               VALUES (?, ?, ?, ?, ?, 1, ?)`
            )
            .bind(
              gistId,
              added.entry.revision,
              added.entry.parent,
              added.entry.authorLogin,
              added.entry.committedAt,
              JSON.stringify(added.entry.extras)
            ),
          ...recordRevisionStatements(
            db,
            gistId,
            added.entry.revision,
            referencedDigests(added.files),
            added.entry.committedAt
          ),
        ]),
  ];
}

/**
 * 作者が選んだ結果で同期を再開する。画面を開いた後に Gist か控えが動いていたら、何も書かずに
 * `moved` を返す。GitHub の失敗は `GistError` で投げる。
 */
export async function resolveStoppedSync(
  input: ResolveInput,
  resolution: Resolution
): Promise<ResolveResult> {
  const { db, gistId, userId } = input;
  const found = await examine(input);
  if (found.kind === "running") return { kind: "moved" };
  if (found.kind === "blocked") return found;
  if (found.kind === "retry") {
    // 選んでから送ってきたのに、選ぶものが無くなっていた。
    if (resolution.tip !== null) return { kind: "moved" };
    return (await resumeSync(db, gistId, userId, found.reason, input.clock()))
      ? { kind: "resumed", reason: found.reason }
      : { kind: "moved" };
  }

  const material = found.of;
  if (
    resolution.tip !== material.tip ||
    resolution.revision !== material.revision
  ) {
    return { kind: "moved" };
  }
  const chosen = compose(material, resolution.choices);
  if ("unchosen" in chosen) {
    return { kind: "unchosen", names: chosen.unchosen };
  }
  const reason = await unacceptableReason(input, chosen.files, material.local);
  if (reason !== null) return { kind: "invalid", message: reason };

  const extras = fitExtras(chosen.files, material.written, chosen.kept);
  const count = [chosen.files, extras.files, extras.kept].reduce(
    (sum, record) => sum + Object.keys(record).length,
    0
  );
  if (count > MAX_FILE_COUNT) {
    return {
      kind: "invalid",
      message: `LICENSE などを合わせたファイル数が上限 (${MAX_FILE_COUNT}) を超えています: ${count}`,
    };
  }

  // 応答を失っていただけの版は、ID を変えずに届いた扱いにする。
  const base = material.delivered.at(-1) ?? material.state.syncedRevision;
  await completeSync(
    db,
    gistId,
    material.state.syncedRevision,
    material.delivered,
    input.clock()
  );

  const planted = await replant(input, material, base);
  if (planted === "broken") return { kind: "blocked", reason: "broken_copy" };
  const { versions, last, tree } = planted;

  const next = {
    parent: last.revision,
    authorLogin: last.authorLogin,
    // 時計がずれていても、最後の版より前に並べない。
    committedAt: Math.max(input.clock(), last.committedAt + 1),
    extras,
  };
  const commit = await buildRevisionCommit(userId, chosen.files, next);
  const added: Added | null =
    commit.tree === tree
      ? null
      : { entry: { ...next, revision: commit.sha }, files: chosen.files };
  if (added !== null) {
    await putRevision(input.bucket, gistId, commit.sha, added.files);
  }

  // GitHub の側の版は、p5stage で配ってよい中身のときだけ版の一覧に載せる。載せなくても Gist にはある。
  let remote: Parameters<typeof resolveStatements>[6] = null;
  if ((await unacceptableReason(input, material.remote, null)) === null) {
    await putRevision(input.bucket, gistId, material.tip, material.remote);
    const [first] = material.chain as [string];
    const time = (await readLedgerTimes(db, gistId, [first])).get(first);
    remote = {
      digests: referencedDigests(material.remote),
      time: (time ?? input.clock()) - 1,
    };
  }

  try {
    await db.batch(
      resolveStatements(
        input,
        material,
        base,
        versions,
        added,
        extras.kept,
        remote
      )
    );
  } catch (error) {
    // 選んでいる間に控えが動いたのか、D1 の不調かを、読み直して分ける。
    const now = await readSyncState(db, gistId);
    if (
      now?.stopped === "diverged" &&
      now.syncedRevision === base &&
      (await lastRevision(db, gistId)) === material.revision
    ) {
      throw error;
    }
    return { kind: "moved" };
  }
  return {
    kind: "resolved",
    revisions: versions.length,
    added:
      added === null
        ? null
        : {
            revision: added.entry.revision,
            files: added.files,
            committedAt: added.entry.committedAt,
          },
  };
}
