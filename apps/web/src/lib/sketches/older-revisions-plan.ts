/**
 * 古い版をたどる判断 (#701 / ADR 0109 決定 3・6)。
 *
 * D1 にも R2 にも GitHub にも触らない純ロジック。取得とキャッシュは `older-revisions.ts`。
 *
 * 版の一覧は 2 つの置き場をつなぐ。
 *
 * - **台帳の窓**: p5stage がコピーを持っている新しい方の N 版 (`gist_revisions` の最新 N 行)
 * - **Gist の一覧**: 窓より古い版。作者の Gist のコミット順 (= 本当の履歴)
 *
 * 境目では SHA で重複を除く。Gist の一覧から並べるのは**作品の顔より古いコミットだけ**
 * (ADR 0108 決定 1 で伏せている編集中の版を、古い側から漏らさない)。
 */

import type { GistCommit } from "../github/gist-history";

import {
  hiddenCommits,
  isHiddenEntry,
  type HiddenSessions,
} from "./hidden-sessions";
import { shownAt, type RevisionEntry } from "./revision-log";

/** 一覧の 1 件。時刻は見せるためのもの。台帳の版は `shownAt`、Gist の版はコミット時刻。 */
export interface HistoryEntry {
  readonly revision: string;
  readonly createdAt: number;
}

/** 新しい順の一覧から、同じ SHA の 2 つ目以降を落とす (ページの境目のずれ対策)。 */
function dedupe(commits: readonly GistCommit[]): GistCommit[] {
  const seen = new Set<string>();
  const unique: GistCommit[] = [];
  for (const commit of commits) {
    if (seen.has(commit.revision)) continue;
    seen.add(commit.revision);
    unique.push(commit);
  }
  return unique;
}

function toEntry(commit: GistCommit): HistoryEntry {
  return { revision: commit.revision, createdAt: commit.committedAt };
}

/** Gist の一覧から古い版を取り出した結果。 */
export interface OlderCommits {
  readonly entries: readonly HistoryEntry[];
  /** さらに古い版がありうるか。 */
  readonly more: boolean;
}

/**
 * Gist の一覧 (ここまでに読めた分・新しい順) から、`before` より古い版を `limit` 件まで選ぶ。
 * 答えるのにまだページが要るなら null (呼び出し側が次のページを読んでもう一度呼ぶ)。
 *
 * - **錨 (作品の顔) より古いコミットだけ**を並べる。錨が一覧のどこにも無ければ何も並べない
 *   (伏せている版の境が分からないので、閉じる側へ倒す)
 * - `before` が null なら錨のすぐ下から。`before` が錨より新しい位置にあっても錨の下から
 * - `includeAnchor` なら錨そのものから並べる。作品の顔がまだ Gist に無く、届いた先端 (顔より
 *   古い版) を錨にしたとき (#1173)
 * - `before` が一覧に無ければ何も並べない (どこから続けるか分からない)
 * - 引っ込めた回の版は飛ばす (#1499)。引っ込めた回のものか決めるのに続きのページが要ることがある
 *
 * @param complete 一覧を最後まで読み終えたか (これ以上のページは無い)
 */
export function pickOlderCommits(
  commits: readonly GistCommit[],
  complete: boolean,
  anchor: string,
  before: string | null,
  limit: number,
  includeAnchor = false,
  hidden: HiddenSessions | null = null
): OlderCommits | null {
  const list = dedupe(commits);
  const none: OlderCommits = { entries: [], more: false };

  const anchorIndex = list.findIndex((commit) => commit.revision === anchor);
  if (anchorIndex < 0) return complete ? none : null;

  let start = includeAnchor ? anchorIndex : anchorIndex + 1;
  if (before !== null) {
    const beforeIndex = list.findIndex((commit) => commit.revision === before);
    if (beforeIndex < 0) return complete ? none : null;
    start = Math.max(start, beforeIndex + 1);
  }

  const verdicts = hiddenCommits(
    list.map((commit) => commit.revision),
    complete,
    hidden
  );
  // 決められないのは一覧の末尾の続きだけ (`complete` なら無い)。その手前までで足りなければ次を読む。
  const rest = list
    .slice(start)
    .filter((_, index) => verdicts[start + index] === false);
  if (rest.length >= limit) {
    return {
      entries: rest.slice(0, limit).map(toEntry),
      // ちょうど埋まったときは、残りを確かめるためだけにページを読まない。
      more: rest.length > limit || !complete,
    };
  }
  if (!complete) return null;
  return { entries: rest.map(toEntry), more: false };
}

/** 一覧の中で版を探した結果。 */
export type LocatedCommit =
  | { readonly kind: "found"; readonly entry: HistoryEntry }
  /** 一覧に無い・錨より新しい (伏せている版)。GitHub へ中身を取りに行かない。 */
  | { readonly kind: "absent" };

/**
 * `?rev=` の SHA が、並べてよい位置 (錨と同じかそれより古い) にあるか。
 * 答えるのにまだページが要るなら null。
 *
 * **ここで見つかった SHA でしか、GitHub へ中身を取りに行かない** (ADR 0109 決定 3 —
 * URL のクエリ 1 つで GitHub の中身の API を叩かせない)。引っ込めた回の版は、無い版と同じに
 * 答える (#1499)。
 */
export function locateCommit(
  commits: readonly GistCommit[],
  complete: boolean,
  anchor: string,
  revision: string,
  hidden: HiddenSessions | null = null
): LocatedCommit | null {
  const list = dedupe(commits);

  const anchorIndex = list.findIndex((commit) => commit.revision === anchor);
  if (anchorIndex < 0) return complete ? { kind: "absent" } : null;

  const index = list.findIndex((commit) => commit.revision === revision);
  if (index >= 0) {
    const commit = list[index];
    const verdict = hiddenCommits(
      list.map((entry) => entry.revision),
      complete,
      hidden
    )[index];
    if (verdict === null) return null;
    if (verdict === true) return { kind: "absent" };
    return index >= anchorIndex && commit !== undefined
      ? { kind: "found", entry: toEntry(commit) }
      : { kind: "absent" };
  }
  return complete ? { kind: "absent" } : null;
}

/** 台帳の窓から古い版を選んだ結果。 */
export type WindowPick =
  /** `before` が窓に無い。Gist の一覧から続ける。 */
  | { readonly kind: "outside" }
  | {
      readonly kind: "window";
      readonly entries: readonly HistoryEntry[];
      /**
       * 窓を使い切ったので、Gist の一覧のどこから続けるか。`undefined` は続けない
       * (窓の中で `limit` が埋まった)。null は窓が空で、錨のすぐ下から続ける。
       */
      readonly continueBelow: string | null | undefined;
    };

/**
 * 台帳の窓 (最新 N 行・新しい順) から、`before` より古い版を `limit` 件まで選ぶ。
 *
 * 窓の中は作品ページの履歴と同じく `visibleThrough` で絞る (`undefined` は絞らない —
 * ライブ中。null は作者以外に見せる版が無い)。引っ込めた回の版も飛ばす (#1499)。**窓の境目は絞る前の行で決める** — 伏せた版で
 * 窓が埋まっていても、Gist の一覧は窓の最古の下から続ける (Gist の側は錨で絞る)。
 */
export function pickFromWindow(
  window: readonly RevisionEntry[],
  before: string | null,
  limit: number,
  visibleThrough: number | null | undefined,
  hidden: HiddenSessions | null = null
): WindowPick {
  let start = 0;
  if (before !== null) {
    const index = window.findIndex((entry) => entry.revision === before);
    if (index < 0) return { kind: "outside" };
    start = index + 1;
  }

  const visible = window
    .slice(start)
    .filter(
      (entry) =>
        (visibleThrough === undefined ||
          (visibleThrough !== null && entry.createdAt <= visibleThrough)) &&
        !isHiddenEntry(hidden, entry)
    )
    .map((entry) => ({ revision: entry.revision, createdAt: shownAt(entry) }));

  if (visible.length >= limit) {
    return {
      kind: "window",
      entries: visible.slice(0, limit),
      continueBelow: undefined,
    };
  }
  return {
    kind: "window",
    entries: visible,
    continueBelow: window.at(-1)?.revision ?? null,
  };
}
