/**
 * 保存を「版を控えに積み、後から Gist へまとめて push する」経路で受ける (#1014 / ADR 0153)。
 *
 * PATCH の経路 (`api/sketches/[id]/files.ts` の `updateAttached`) と違い、ここは GitHub を叩かない。
 * 版の ID は Worker が組んだコミットの SHA で (ADR 0152)、中身は R2 のコピー、並びは D1 の控えに
 * 残す。送るのは作者ごとの DO (`gist-sync-queue.ts`) で、Gist は最新の版より遅れうる。
 *
 * - **一度同期を始めた Gist は、以後 PATCH しない。** PATCH は Gist の先端を動かすので、送り手が
 *   「外で進んだ」(`diverged`) として止まる。どちらの経路で受けるかは、利用者の一覧ではなく
 *   同期の行 (`gist_sync_state`) があるかで決める
 * - **R2 のコピーと台帳が書けなければ保存を断る。** PATCH の経路は Gist に書けた後なので
 *   コピーの失敗を握りつぶせるが、ここではコピーが版の唯一の置き場になる
 * - ツリーは版ごとに一式を組む。作者が消したファイルと古いタイトルファイルは、入れないだけで消える
 *
 * - **まとめて受け取った版は、全部を受け取るか 1 つも受け取らないか** (#913 / ADR 0913)。R2 には 1 つの
 *   組として 1 回で書き、台帳と控えは 1 つのトランザクションで書く
 *
 * 呼ぶ順は `startPushSync` (同期の行が無いときだけ) → `pushRevisions`。配信の版を進めて DO を
 * 起こすのは呼び出し側 (`advanceRevision`・`wakeGistSync`)。
 */

import {
  LICENSE_FILE,
  referencedDigests,
  type SketchFiles,
} from "@p5stage/shared";

import type { GistContent } from "../github/gist";

import type { AiInvolvement } from "./ai-involvement";
import {
  appendToOutbox,
  buildRevisionCommit,
  lastRevision,
  readSyncState,
  startSync,
  type OutboxEntry,
  type OutboxExtras,
} from "./gist-outbox";
import { titleFileContent, titleFileName } from "./gist-payload";
import { storeRevisionIn } from "./publish";
import { recordRevisionStatements } from "./revision-log";
import { putRevision, putRevisionPack } from "./revision-store";

export interface PushSaveDeps {
  readonly db: D1Database;
  readonly bucket: R2Bucket;
  readonly clock: () => number;
}

/**
 * push の経路で受ける利用者か。`GIST_PUSH_USER_IDS` はカンマ区切りの GitHub の利用者 ID
 * (#1014)。空・未設定なら誰も載らない (本番の既定)。`*` だけなら全員 (#909)。
 */
export function isPushUser(list: string | undefined, userId: number): boolean {
  if (list === undefined) return false;
  if (list.trim() === "*") return true;
  return list
    .split(",")
    .map((value) => value.trim())
    .some((value) => value !== "" && Number(value) === userId);
}

/** 同期を始めた結果。 */
export type StartPushResult =
  /** 始めた (別の要求が先に始めていた場合も含む)。 */
  | { readonly kind: "started" }
  /** p5stage が組み直せない Gist。PATCH の経路に残す。 */
  | { readonly kind: "unsupported" }
  /** 編集元が今の Gist の先端ではない。 */
  | { readonly kind: "conflict"; readonly currentRevision: string };

/**
 * Gist の同期を始める。`content` は今読んだ Gist、`baseRevision` はエディタの編集元
 * (作品名の書き戻しのように編集元を持たない要求は null)。
 *
 * **中身を読めなかったファイル (1MB 超・テキストでない) は、blob の SHA だけでツリーに残す** (#1020)。SHA は
 * `raw_url` から読む (`GistContent.truncatedBlobs`)。1 つでも SHA が分からなければ組み直せないので
 * 始めず、今までどおり PATCH で保存する。残すファイルは同期の行 (`SyncState.kept`) に書き、
 * 以後の版がそれを写す。
 *
 * **ファイルが 300 を超えて一覧に載りきらない Gist も始めない** (#1192 / ADR 1192)。載らなかった
 * ファイルは名前も分からず、ツリーに残せない。
 *
 * 先端の版のコピーも書いておく。以後エディタは Gist ではなく R2 から開くので、外で直接
 * 編集された先端 (配信がまだ取り込んでいない版) も、ここで手元に揃える。
 */
export async function startPushSync(
  deps: PushSaveDeps,
  gistId: string,
  userId: number,
  content: GistContent,
  baseRevision: string | null
): Promise<StartPushResult> {
  if (content.fileListIncomplete) return { kind: "unsupported" };
  const kept = keptFiles(content);
  if (kept === null) return { kind: "unsupported" };
  if (baseRevision !== null && content.revision !== baseRevision) {
    return { kind: "conflict", currentRevision: content.revision };
  }
  const now = deps.clock();
  await storeRevisionIn(
    deps.db,
    deps.bucket,
    gistId,
    content.revision,
    content.files,
    now
  );
  if (await startSync(deps.db, gistId, userId, content.revision, now, kept)) {
    return { kind: "started" };
  }
  // 別のタブの要求が先に始めた (控えに版が積まれていれば先端は動かさない)。その作者の
  // 行なら続けてよい。
  const state = await readSyncState(deps.db, gistId);
  if (state?.userId !== userId) {
    throw new Error("同期の行が別の利用者のものになっている");
  }
  return { kind: "started" };
}

/**
 * 中身を読めなかったファイルを、SHA だけで残すファイルにする。SHA が分からないファイルが
 * あれば null (組み直せない)。
 */
function keptFiles(
  content: Pick<GistContent, "truncated" | "truncatedBlobs">
): Record<string, string> | null {
  const kept: Record<string, string> = {};
  for (const name of content.truncated) {
    if (!Object.hasOwn(content.truncatedBlobs, name)) return null;
    kept[name] = content.truncatedBlobs[name] as string;
  }
  return kept;
}

/** 受け取る版 1 つ。 */
export interface PushedRun {
  /** 作者のファイル (R2 のコピーに載せる形。`LICENSE` とタイトルファイルは含まない)。 */
  readonly files: SketchFiles;
  /** `LICENSE` に書く中身 (`licenseTextFor`)。 */
  readonly license: string;
  /** 保存の ID (#1228)。無ければ null (前の版の画面・エディタの外でできた版)。 */
  readonly saveId?: string | null;
  /** 作者の端末で実行した時刻 (#913)。分からなければ null。 */
  readonly ranAt?: number | null;
}

export interface PushRevisionsInput {
  readonly gistId: string;
  readonly userId: number;
  readonly authorLogin: string;
  readonly title: string;
  readonly aiInvolvement: AiInvolvement | null;
  /** 最初の版の親として期待する版 (エディタの編集元)。 */
  readonly baseRevision: string;
  /** 受け取る版。実行した順に 1 つ以上。 */
  readonly runs: readonly PushedRun[];
  /** 間隔を待たずに送る版か (作者の明示の保存 — #1017)。省略は false。 */
  readonly urgent?: boolean;
}

/** 版を受け取った結果。 */
export type PushRevisionsResult =
  | {
      readonly kind: "saved";
      /** できた版。`runs` と同じ順。 */
      readonly revisions: readonly string[];
      /** 最後の版ができた時刻 (ミリ秒)。配信の版の世代として比べる (#778)。 */
      readonly committedAt: number;
    }
  /** 編集元が最後の版ではない (別のタブが先に保存した)。`currentRevision` は今の最後の版。 */
  | { readonly kind: "conflict"; readonly currentRevision: string }
  /**
   * 作者のファイルが、中身を読めずに残しているファイル (`SyncState.kept`) と同じ名前 (#1020)。
   * エディタはその中身を持たないので、上書きするか残すかを黙って決めずに断る。`index` は `runs` の番号。
   */
  | {
      readonly kind: "kept_conflict";
      readonly names: readonly string[];
      readonly index: number;
    };

/**
 * まとめて受け取った版の時刻の間隔 (ミリ秒)。台帳の並びは時刻で決まるので、同じ時刻にしない。1 ずつに
 * しないのは、外部編集の先端を付け直した最初の版の 1 ミリ秒前に並べるため (`gist-rebase.ts`)。
 */
const RUN_SPACING_MS = 2;

/**
 * p5stage が作者のファイルの横に書くもの (`LICENSE`・タイトルファイル) と、中身を送らずに
 * 残すファイル (`kept`)。PATCH の経路の `buildGistFiles` と同じ中身にする。タイトルファイルは、
 * 作者のファイルか残すファイルに同じ名前があれば書かない (取り込んだ Gist の、目印の無い
 * `!<作品名>.md` を上書きしない)。
 */
export function revisionExtras(
  files: SketchFiles,
  title: string,
  aiInvolvement: AiInvolvement | null,
  license: string,
  kept: Readonly<Record<string, string>> = {}
): OutboxExtras {
  const extras: Record<string, string> = { [LICENSE_FILE]: license };
  const titleFile = titleFileName(title);
  if (!Object.hasOwn(files, titleFile) && !Object.hasOwn(kept, titleFile)) {
    extras[titleFile] = titleFileContent(title, aiInvolvement);
  }
  return { files: extras, kept: { ...kept } };
}

/**
 * 版を順に受け取る: コミットを組み、R2 に書いてから、台帳と控えに載せる。同期を始めていない
 * Gist には呼ばない (投げる)。
 *
 * 編集元は先に比べる。控えに足す文も同じ条件を持つ (2 つのタブの同時保存は片方だけが通る) が、先に
 * 比べておけば、断る保存を R2 に書かずに済む。比べた後に割り込まれた分は R2 にだけ残る。どこからも
 * 指されず、作品を消すときに一緒に消える (`purge.ts`)。
 */
export async function pushRevisions(
  deps: PushSaveDeps,
  input: PushRevisionsInput
): Promise<PushRevisionsResult> {
  const { db, bucket } = deps;
  const { gistId } = input;
  const state = await readSyncState(db, gistId);
  const last = await lastRevision(db, gistId);
  if (state === null || last === null) {
    throw new Error("Gist の同期を始めていない");
  }
  if (last !== input.baseRevision) {
    return { kind: "conflict", currentRevision: last };
  }
  for (const [index, { files }] of input.runs.entries()) {
    const names = Object.keys(files).filter((name) =>
      Object.hasOwn(state.kept, name)
    );
    if (names.length > 0) return { kind: "kept_conflict", names, index };
  }

  const first = await firstTime(deps, gistId, input.runs.length);
  const entries: OutboxEntry[] = [];
  for (const [index, run] of input.runs.entries()) {
    const entry = {
      parent: entries.at(-1)?.revision ?? last,
      authorLogin: input.authorLogin,
      committedAt: first + index * RUN_SPACING_MS,
      extras: revisionExtras(
        run.files,
        input.title,
        input.aiInvolvement,
        run.license,
        state.kept
      ),
    };
    const { sha } = await buildRevisionCommit(input.userId, run.files, entry);
    entries.push({ ...entry, revision: sha });
  }
  const versions = entries.map(({ revision, committedAt }, index) => ({
    ...(input.runs[index] as PushedRun),
    revision,
    committedAt,
  }));
  const head = versions.at(-1);
  if (head === undefined) throw new Error("受け取る版が無い");

  let pack: string | null = null;
  if (versions.length === 1) {
    await putRevision(bucket, gistId, head.revision, head.files);
  } else {
    pack = await putRevisionPack(bucket, gistId, versions);
  }
  const appended = await appendToOutbox(
    db,
    gistId,
    input.userId,
    entries,
    input.urgent ?? false,
    versions.flatMap((version) =>
      recordRevisionStatements(
        db,
        gistId,
        version.revision,
        referencedDigests(version.files),
        version.committedAt,
        { saveId: version.saveId, ranAt: version.ranAt, pack }
      )
    )
  );
  if (appended === "conflict") {
    return {
      kind: "conflict",
      currentRevision: (await lastRevision(db, gistId)) ?? last,
    };
  }
  return {
    kind: "saved",
    revisions: versions.map(({ revision }) => revision),
    committedAt: head.committedAt,
  };
}

/**
 * 最初の版の時刻。最後の版が今になるよう前へずらすが、台帳にある版より前には戻さない。続けて届いた
 * 保存の版が、前の保存の版より古く並ばないため。
 */
async function firstTime(
  deps: PushSaveDeps,
  gistId: string,
  count: number
): Promise<number> {
  const first = deps.clock() - (count - 1) * RUN_SPACING_MS;
  const row = await deps.db
    .prepare(
      `SELECT created_at FROM gist_revisions
        WHERE gist_id = ? ORDER BY created_at DESC LIMIT 1`
    )
    .bind(gistId)
    .first<{ created_at: number }>();
  return row === null ? first : Math.max(first, row.created_at + 1);
}
