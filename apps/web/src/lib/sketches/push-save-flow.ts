/**
 * Gist へ後から送る保存 (#1014) を、Worker の置き場 (D1・R2・DO) に繋ぐ所。
 *
 * 判断の中身 (同期を始めてよいか・版を受け取ってよいか) は `push-save.ts` が持ち、ここは
 * 置き場を渡して、受け取った版を配信へ進め、作者の DO を起こすだけ。保存
 * (`api/sketches/[id]/files.ts`) と作品名の書き戻し (`api/sketches/[id]/gist-title.ts`) が使う。
 */

import { env } from "cloudflare:workers";
import type { SketchFiles } from "@p5stage/shared";

import { requireGist } from "./gist-binding";
import { fetchGist, GistError } from "../github/gist";

import {
  markUrgent,
  readSyncState,
  readSyncStatus,
  type SyncStop,
} from "./gist-outbox";
import {
  readSyncSignal,
  wakeGistSync,
  type SyncSignal,
} from "./gist-sync-queue";
import { advanceRevision } from "./publish";
import {
  isPushUser,
  pushRevisions,
  startPushSync,
  type PushedRun,
  type PushRevisionsResult,
  type PushSaveDeps,
} from "./push-save";
import type { Sketch } from "./sketch";

function deps(): PushSaveDeps {
  return { db: env.DB, bucket: env.CONTENT, clock: Date.now };
}

/** どちらの経路で受けるか。 */
export type SaveRoute =
  | { readonly kind: "patch" }
  | { readonly kind: "push" }
  /** 同期を始めようとしたら、編集元が今の Gist の先端ではなかった。 */
  | { readonly kind: "conflict"; readonly currentRevision: string };

/**
 * その版がまだ Gist に届いていなければ急ぎにして、作者の送り手を起こす (提出 — #1017)。
 * 届いている・同期していない Gist なら何もしない。**投げない** — 急ぎの印は送る順を早める
 * だけで、付けられなくても版は間隔どおりに届く。
 */
export async function hurryRevision(
  sketch: Pick<Sketch, "ownerId" | "gistId">,
  revision: string
): Promise<void> {
  if (sketch.gistId === null || revision === "") return;
  try {
    if (await markUrgent(env.DB, sketch.gistId, revision)) {
      await wakeGistSync(sketch.ownerId, true);
    }
  } catch (error) {
    console.error("版を急ぎにできませんでした", sketch.gistId, error);
  }
}

/**
 * エディタに見せる同期の様子 (#1041)。保存の応答・開く応答・確かめ直しの応答 (`sync`) の形。
 * 足すだけにする (ADR 0158) — エディタは知らない項目を読まず、無い項目は「分からない」と読む。
 */
export interface SyncView {
  /** 控えにある (Gist に届いていない) 版の数。 */
  readonly pending: number;
  /** 送るのを止めた理由。止めていなければ null。 */
  readonly stopped: SyncStop | null;
  /** トークンが無い・GitHub が認証を断ったので、ログインし直すまで送れずにいる。 */
  readonly signedOut: boolean;
}

/**
 * 同期を始めた Gist の様子。始めていなければ null。
 *
 * 送れずにいるか (`signedOut`) は送り手 (DO) だけが知っているので、未同期の版があって止めて
 * いないときだけ聞く。`signal` を渡せばそれを使う (保存は DO を起こした答えに載って来る)。
 * DO に聞けなければ断られていないと読む — 案内が出ないだけで、版は控えに残っている。
 */
export async function readSyncView(
  ownerId: number,
  gistId: string,
  signal: SyncSignal | null = null
): Promise<SyncView | null> {
  const status = await readSyncStatus(env.DB, gistId);
  if (status === null) return null;
  if (status.pending === 0 || status.stopped !== null) {
    return { ...status, signedOut: false };
  }
  if (signal !== null) return { ...status, signedOut: signal.signedOut };
  try {
    return { ...status, signedOut: (await readSyncSignal(ownerId)).signedOut };
  } catch (error) {
    console.error("Gist への同期の様子を読めませんでした", ownerId, error);
    return { ...status, signedOut: false };
  }
}

/** 同期を始めた Gist か (以後 Gist は最新の版より遅れうる)。 */
export async function isSyncing(gistId: string): Promise<boolean> {
  return (await readSyncState(env.DB, gistId)) !== null;
}

/**
 * 同期を始めた Gist なら、中身を読めずに残しているファイルの名前 (#1020)。始めていなければ null。
 *
 * 同期中の Gist は R2 のコピーから開く・写すが、コピーにはこのファイルが無い。REST から
 * 読んでいた頃の `truncated` と同じく名前を返して、黙って欠けたまま編集・派生させない。
 */
export async function syncingKeptNames(
  gistId: string
): Promise<readonly string[] | null> {
  const state = await readSyncState(env.DB, gistId);
  return state === null ? null : Object.keys(state.kept);
}

/**
 * この保存をどちらの経路で受けるかを決め、push で受けるなら同期を始めておく。
 *
 * 同期を始めた Gist は、利用者が一覧 (`GIST_PUSH_USER_IDS`) から外れても push のまま
 * (PATCH すると送り手が止まる)。一覧にある利用者は、ここで初めて Gist を 1 回読み、その先端から
 * 始める。`fetchGist` の失敗 (`GistError`) は呼び出し側の扱いに任せる。
 */
export async function chooseSaveRoute(
  sketch: Sketch,
  gistId: string,
  apiOrigin: string,
  token: string,
  baseRevision: string | null
): Promise<SaveRoute> {
  await requireGist(env.DB, sketch);
  if (sketch.gistId !== gistId)
    throw new GistError("api", "作品の保存先が一致しません");
  const state = await readSyncState(env.DB, gistId);
  if (state !== null) {
    if (state.userId !== sketch.ownerId)
      throw new GistError("api", "同期先の作者が一致しません");
    return { kind: "push" };
  }
  const values = env as unknown as Record<string, string | undefined>;
  if (!isPushUser(values.GIST_PUSH_USER_IDS, sketch.ownerId)) {
    return { kind: "patch" };
  }

  const content = await fetchGist(apiOrigin, token, gistId, sketch.ownerId);
  const started = await startPushSync(
    deps(),
    gistId,
    sketch.ownerId,
    content,
    baseRevision
  );
  if (started.kind === "unsupported") return { kind: "patch" };
  if (started.kind === "conflict") return started;

  // 配信がまだ取り込んでいない先端 (GitHub での直接の編集・PATCH の頃の作品名の書き戻し)。
  // 以後は閲覧時の再検証が Gist を読まないので、ここで取り込む。再検証と同じく、エディタの
  // 回の外で進んだ版として区切る。失敗しても保存は続ける (次の保存の版が配信を進める)。
  if (content.revision !== sketch.currentRevision) {
    await advanceRevision(
      sketch.id,
      content.revision,
      content.files,
      null,
      true,
      { committedAt: content.committedAt, expected: sketch.currentRevision },
      Date.now()
    ).catch((error: unknown) => {
      console.error("同期の開始時に先端を配信へ載せられませんでした", error);
    });
  }
  return { kind: "push" };
}

export interface CommitPushedInput {
  readonly sketch: Sketch;
  readonly gistId: string;
  readonly authorLogin: string;
  /** 受け取る版。実行した順に 1 つ以上。 */
  readonly runs: readonly PushedRun[];
  readonly baseRevision: string;
  /** 作者の明示の保存か。急ぎの版にして、送り手を間隔を待たずに起こす (#1017)。 */
  readonly urgent: boolean;
}

/** 版を受け取った結果。受け取れたら、DO を起こした答え (起こせなければ null) も添える。 */
export type CommitPushedResult =
  | Exclude<PushRevisionsResult, { readonly kind: "saved" }>
  | (Extract<PushRevisionsResult, { readonly kind: "saved" }> & {
      /** 最後の版。 */
      readonly revision: string;
      readonly signal: SyncSignal | null;
    });

/**
 * 版を受け取り、配信を最後の版まで進め (区切らない — エディタの保存と同じ)、作者の DO を起こす。
 *
 * コピーと台帳・控えへの書き込みの失敗は投げる (版がどこにも無いので、保存を断る)。配信を
 * 進められなかった・DO を起こせなかったときは、版は控えに残っているので保存は成功にする
 * (DO は日次の Cron が起こし直す)。
 */
export async function commitPushedRevisions(
  input: CommitPushedInput
): Promise<CommitPushedResult> {
  const { sketch, runs } = input;
  const result = await pushRevisions(deps(), {
    gistId: input.gistId,
    userId: sketch.ownerId,
    authorLogin: input.authorLogin,
    title: sketch.title,
    aiInvolvement: sketch.aiInvolvement,
    baseRevision: input.baseRevision,
    runs,
    urgent: input.urgent,
  });
  if (result.kind !== "saved") return result;
  const revision = result.revisions.at(-1) as string;
  return {
    ...result,
    revision,
    signal: await deliverPushedRevision(
      sketch,
      { revision, committedAt: result.committedAt },
      (runs.at(-1) as PushedRun).files,
      input.urgent
    ),
  };
}

/**
 * 受け取った版へ配信を進め、作者の DO を起こす。起こした答えを返す (起こせなければ null)。
 * **投げない** — 版はコピーと控えに残っていて、エディタは最後の版を控えから引く
 * (`lastRevision`)。配信が進まなかった分は次の保存が進める。
 *
 * 何度呼んでもよい (受け取り済みの保存の送り直し — #1228)。配信の版は世代で比べるので、
 * 先へ進んだ版を戻さない。
 */
export async function deliverPushedRevision(
  sketch: Sketch,
  saved: { readonly revision: string; readonly committedAt: number },
  files: SketchFiles,
  urgent: boolean
): Promise<SyncSignal | null> {
  try {
    await advanceRevision(
      sketch.id,
      saved.revision,
      files,
      null,
      false,
      // 保存同士は世代で比べる (#778)。
      { committedAt: saved.committedAt },
      Date.now()
    );
  } catch (error) {
    console.error("受け取った版を配信へ載せられませんでした", sketch.id, error);
  }
  try {
    return await wakeGistSync(sketch.ownerId, urgent);
  } catch (error) {
    console.error("Gist への同期を起こせませんでした", sketch.ownerId, error);
    return null;
  }
}
