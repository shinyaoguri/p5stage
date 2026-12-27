/**
 * 止まった Gist の同期の解消 (#1219) を、Worker の置き場 (D1・R2・DO) に繋ぐ所。
 *
 * 判断の中身は `gist-resolve.ts` が持つ。画面 (`pages/edit/sync.astro`) が開くときと、選んだ結果を
 * 受けるとき (`POST /api/sketches/[id]/sync`) が使う。所有者かどうかは呼び出し側が確かめる。
 */

import type { Localized } from "@p5stage/shared";
import { env } from "cloudflare:workers";

import { githubOrigins } from "../session/context";

import {
  inspectStoppedSync,
  readGithubSide,
  resolveStoppedSync,
  type GithubSide,
  type Resolution,
  type ResolveBlock,
  type ResolveInput,
  type ResolveResult,
  type StoppedSync,
} from "./gist-resolve";
import { wakeGistSync } from "./gist-sync-queue";
import { advanceRevision } from "./publish";
import type { Sketch } from "./sketch";

type Owned = Pick<Sketch, "id" | "ownerId"> & { readonly gistId: string };

function inputOf(sketch: Owned, token: string): ResolveInput {
  return {
    db: env.DB,
    bucket: env.CONTENT,
    apiOrigin: githubOrigins().api,
    token,
    userId: sketch.ownerId,
    gistId: sketch.gistId,
    clock: Date.now,
  };
}

/** 選べるものを出せない理由の、作者への文言。次にすることまで言う。 */
export const RESOLVE_BLOCK_MESSAGES: Readonly<Record<ResolveBlock, Localized>> =
  {
    file_list: {
      en: "The Gist has more than 300 files, so it can't all be read. Remove some on GitHub, then open this page again",
      ja: "Gist のファイルが 300 を超えていて、全部を読み取れません。GitHub でファイルを減らしてから、この画面を開き直してください",
    },
    too_many: {
      en: "There are too many unsent revisions to resume here. You can download them below",
      ja: "Gist に送っていない版が多すぎて、ここでは再開できません。下の「届いていない版」から取り出せます",
    },
    broken_copy: {
      en: "Some saved revisions can't be read, so syncing can't resume here. You can download the readable ones below",
      ja: "保存した版の一部を読み取れず、ここでは再開できません。下の「届いていない版」から、読み取れる版を取り出せます",
    },
  };

/** 作者が画面を開いたときに見せるもの。GitHub の失敗は `GistError` で投げる。 */
export function openStoppedSync(
  sketch: Owned,
  token: string
): Promise<StoppedSync> {
  return inspectStoppedSync(inputOf(sketch, token));
}

/** 別の作品として保存する、GitHub の側の中身 (#1230)。GitHub の失敗は `GistError` で投げる。 */
export function openGithubSide(
  sketch: Owned,
  token: string,
  tip: string
): Promise<GithubSide> {
  return readGithubSide(inputOf(sketch, token), tip);
}

/**
 * 作者が選んだ結果で同期を再開し、足した版へ配信を進めて、作者の DO を急ぎで起こす。GitHub の失敗は
 * `GistError` で投げる。
 *
 * 控えを書いた後の失敗は成功のまま返す。版は控えにあり、配信は次の保存が、DO は日次の Cron が進める
 * (`commitPushedRevisions` と同じ)。
 */
export async function resumeStoppedSync(
  sketch: Owned,
  token: string,
  resolution: Resolution
): Promise<ResolveResult> {
  const result = await resolveStoppedSync(inputOf(sketch, token), resolution);
  if (result.kind !== "resolved" && result.kind !== "resumed") return result;

  // ファイル名と中身は書かない (`gist-sync` のログと同じ)。
  console.log(
    `gist-sync-resolved ${JSON.stringify({
      userId: sketch.ownerId,
      gistId: sketch.gistId,
      ...(result.kind === "resolved"
        ? { revisions: result.revisions, added: result.added !== null }
        : { resumed: result.reason }),
    })}`
  );
  if (result.kind === "resolved" && result.added !== null) {
    const { revision, files, committedAt } = result.added;
    try {
      // エディタの保存と同じく、区切らない (編集を終えるまで作者以外には見せない)。
      await advanceRevision(
        sketch.id,
        revision,
        files,
        null,
        false,
        { committedAt },
        Date.now()
      );
    } catch (error) {
      console.error("選んだ版を配信へ載せられませんでした", sketch.id, error);
    }
  }
  try {
    await wakeGistSync(sketch.ownerId, true);
  } catch (error) {
    console.error("Gist への同期を起こせませんでした", sketch.ownerId, error);
  }
  return result;
}
