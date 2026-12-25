/**
 * Gist へ後から送る保存の受け口 (#1014 / ADR 0153)。GitHub は叩かず、版を R2・台帳・控えに書いて
 * 作者の DO を起こす。1 版ずつの保存 (`api/sketches/[id]/files.ts`) と、まとめての保存
 * (`api/sketches/[id]/runs.ts` — #913) が同じ道を通る。
 *
 * 応答の形は PATCH の経路と同じで、同期の様子 (`sync` — #1041) と、受け取った版の対応
 * (`revisions` — #913) を足す。エディタは `sync` を見て、止まった・ログインし直しが要るときだけ
 * 保存のボタンの説明で案内し、届くまで確かめ直す。
 */

import { env } from "cloudflare:workers";
import type { SketchFiles } from "@p5stage/shared";

import { gistPageUrl } from "./gist-exposure";
import { lastRevision } from "./gist-outbox";
import type { PushedRun } from "./push-save";
import { commitPushedRevisions, deliverPushedRevision } from "./push-save-flow";
import {
  keptFileConflict,
  noStore,
  revisionConflict,
  revisionUnstored,
  syncViewOrNull,
  type RefusedRun,
} from "./save-http";
import { gistSaveLimitedResponse, reserveGistSave } from "./save-quota";
import { findReceivedSaves } from "./save-receipts";
import type { Sketch } from "./sketch";
import { getListingHold } from "./store";

/** 受け取った版 1 つの対応。 */
interface SavedRun {
  readonly id: string | null;
  readonly revision: string;
}

/** 応答の本文。`revisions` は受け取った版を、送られた順に並べる。最後が作者の最新。 */
async function savedBody(
  sketch: Sketch,
  gistId: string,
  authorLogin: string,
  revisions: readonly SavedRun[],
  committedAt: number | null
) {
  return {
    sketch: {
      ...sketch,
      listingHold: await getListingHold(env.DB, sketch.id),
    },
    gist: {
      id: gistId,
      url: gistPageUrl(authorLogin, gistId),
      revision: revisions.at(-1)?.revision,
      committedAt,
    },
    published: true,
    revisions,
  };
}

/** 編集元が食い違った保存の、版ごとの中身と ID。 */
type SentRun = Pick<PushedRun, "saveId"> & { readonly files: SketchFiles };

/**
 * 編集元の版が食い違った保存への答え。同じ ID の保存を受け取り済みなら、応答だけが失われた
 * 送り直しなので、前にできた版を返す (#1228)。版は足さず、保存の上限にも数えない。
 *
 * まとめての保存では、先頭から受け取り済みの分だけを `revisions` で返す。送り直しのときに後ろへ版が
 * 足されていることがあり、残りはエディタが続きから送る。
 *
 * Gist へ後から送る経路では、配信の版を進める所と送り手を起こす所もやり直す。前の要求が、版を
 * 受け取った後に途中で終わっていることがある。どちらも二度目は何も変えない。
 */
export async function conflictOrReceived(
  sketch: Sketch,
  gistId: string,
  authorLogin: string,
  runs: readonly SentRun[],
  currentRevision: string
): Promise<Response> {
  const received = await findReceivedSaves(
    env.DB,
    gistId,
    runs.map((run) => run.saveId ?? null)
  );
  const last = received.at(-1);
  const files = runs[received.length - 1]?.files;
  if (last === undefined || files === undefined) {
    return revisionConflict(currentRevision);
  }

  const sync = await syncViewOrNull(sketch.ownerId, gistId);
  if (sync !== null) {
    await deliverPushedRevision(
      sketch,
      { revision: last.revision, committedAt: last.createdAt },
      files,
      false
    );
  }
  return noStore({
    ...(await savedBody(
      sketch,
      gistId,
      authorLogin,
      received.map(({ revision }, index) => ({
        id: runs[index]?.saveId ?? null,
        revision,
      })),
      // 直接書く経路の台帳の時刻は、GitHub で版ができた時刻ではない。
      sync === null ? null : last.createdAt
    )),
    ...(sync === null ? {} : { sync }),
  });
}

export interface SaveByPushInput {
  readonly sketch: Sketch;
  readonly gistId: string;
  readonly authorLogin: string;
  readonly runs: readonly PushedRun[];
  readonly baseRevision: string;
  readonly urgent: boolean;
}

/**
 * 版を受け取る。中身のせいで断る版があれば、その番号を添えて返す。
 *
 * 保存の上限 (#960 / ADR 0148) は PATCH の経路と同じく、編集元を比べた後・書く直前に数える。
 * 数はこの経路だけで別に持つ (#1228)。
 */
export async function saveByPush(
  input: SaveByPushInput
): Promise<Response | RefusedRun> {
  const { sketch, gistId, authorLogin, runs, baseRevision } = input;
  const conflict = (currentRevision: string) =>
    conflictOrReceived(sketch, gistId, authorLogin, runs, currentRevision);
  const last = await lastRevision(env.DB, gistId);
  if (last !== null && last !== baseRevision) return conflict(last);

  const quota = await reserveGistSave(
    env.DB,
    sketch.ownerId,
    Date.now(),
    "push",
    undefined,
    runs.length
  );
  if (!quota.ok) {
    return gistSaveLimitedResponse(quota.retryAfterSeconds, "push");
  }

  let result;
  try {
    result = await commitPushedRevisions(input);
  } catch (error) {
    console.error("版を控えに積めませんでした", sketch.id, error);
    return revisionUnstored();
  }
  // 同じ保存が同時に 2 つ来たときは、控えに載った方の版を返す。
  if (result.kind === "conflict") return conflict(result.currentRevision);
  if (result.kind === "kept_conflict") {
    return { index: result.index, response: keptFileConflict(result.names) };
  }
  return noStore({
    ...(await savedBody(
      sketch,
      gistId,
      authorLogin,
      result.revisions.map((revision, index) => ({
        id: runs[index]?.saveId ?? null,
        revision,
      })),
      result.committedAt
    )),
    sync: await syncViewOrNull(sketch.ownerId, gistId, result.signal),
  });
}
