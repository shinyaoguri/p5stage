/**
 * コレクションのページで 1 本を大きく見る枠 (#918 / #762 の決定「案 B」) の純ロジック。
 *
 * タイルは静止画だけで、他人のコードを動かさない (ADR 0019)。タイルを押すと、選んだ 1 本だけを
 * 別オリジンの実行 iframe で動かし、コード付きで枠いっぱいに重ねる。作業中ならライブの書き換えに
 * 追従する (ADR 0017・0131)。枠を動かすのは `scripts/studios/collection-focus.ts`。
 *
 * ここには D1 にも DOM にも触らない純ロジックだけを置く (サーバの組み立てと、ページが描いた
 * 値をスクリプトが読み直すところの両方から使う)。
 */

import { isStudioLive } from "../live/presence";
import { viewerFaceOf } from "../sketches/edit-visibility";
import type { Sketch } from "../sketches/sketch";

/** 大きく見る 1 本に要る値。ページが格子の並びと同じ順に描き、スクリプトが読む。 */
export interface FocusItem {
  readonly sketchId: string;
  readonly title: string;
  /** 作者欄 (カードと同じ「名前 @login」か「@login」— `memberLabel`)。 */
  readonly author: string;
  /**
   * 作品ページへのリンク。コードを伏せたピック (ADR 0055) では null — カードと同じく
   * 作品ページへの導線を出さない。
   */
  readonly href: string | null;
  /**
   * 最初に動かす版。カードの画像と同じ版 (作業中でスタジオのライブなら編集中の最新、
   * それ以外は作品の顔)。顔がまだ無ければ null (作業中なら追従の追い付きを待つ)。
   */
  readonly revision: string | null;
  /** 動かす実行オリジン (作品ごとに固定 — #628 / ADR 0103)。本体とは必ず別オリジン。 */
  readonly runOrigin: string;
  /**
   * 左に解説を置いたまま書き換えるエディタの URL (#1425)。コードを伏せたピック・まだ出されて
   * いない作業中の作品・見せる版の無い作品では null。
   */
  readonly edit: string | null;
  /**
   * この作品を選んで Cast の模擬投影を開く URL (#1563)。ステージの指定が無いコレクションと、
   * 見る人が映せない作品では null。
   */
  readonly simulate: string | null;
  /** 作業中か。作業中ならライブの書き換えに追従する。 */
  readonly working: boolean;
  /** コードを伏せたピックか (`isCodeHidden`)。伏せていれば動きだけを見せ、コードは出さない。 */
  readonly codeHidden: boolean;
  /** 順に見せるときの、この作品だけの長さ (秒。#1435)。null は既定の間隔。 */
  readonly playSeconds: number | null;
}

/**
 * 最初に動かす版。タイルの画像と同じ版にそろえる (`toStudioLiveCards`・`toSketchCards`)。
 *
 * - 作業中で、スタジオの所属者にだけ見せるライブ中 (ADR 0131) → 作者の最新。所属者には
 *   版の API が返す (`viewerSeesLatest`)。作業中のタイルは所属者にしか出ない
 * - それ以外 → 作者以外の誰にでも見せる姿 (`viewerFaceOf`。公開のライブ中は最新、
 *   そうでなければ作品の顔)
 */
export function focusRevision(sketch: Sketch, working: boolean): string | null {
  if (working && isStudioLive(sketch)) return sketch.currentRevision;
  return viewerFaceOf(sketch).currentRevision;
}

/**
 * 並びの中で `delta` だけ隣へ進んだ位置。端まで行ったら反対の端へ回る (順に替える — #920 —
 * も同じ動きで進む)。並びが空なら null。
 */
export function stepPosition(
  length: number,
  position: number,
  delta: number
): number | null {
  if (length <= 0) return null;
  return (((position + delta) % length) + length) % length;
}

/** 位置の札 (「2 / 5」)。 */
export function positionLabel(position: number, length: number): string {
  return `${position + 1} / ${length}`;
}

function isFocusItem(value: unknown): value is FocusItem {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.sketchId === "string" &&
    item.sketchId !== "" &&
    typeof item.title === "string" &&
    typeof item.author === "string" &&
    (item.href === null || typeof item.href === "string") &&
    (item.revision === null || typeof item.revision === "string") &&
    (item.edit === null || typeof item.edit === "string") &&
    (item.simulate === null || typeof item.simulate === "string") &&
    typeof item.runOrigin === "string" &&
    item.runOrigin !== "" &&
    typeof item.working === "boolean" &&
    typeof item.codeHidden === "boolean" &&
    (item.playSeconds === null || typeof item.playSeconds === "number")
  );
}

/**
 * ページが描いた JSON を読む。形が 1 つでも違えば null (大きく見る枠を立てず、タイルは
 * 作品ページへのリンクのまま働く)。
 */
export function parseFocusItems(value: string | undefined): FocusItem[] | null {
  if (value === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || !parsed.every(isFocusItem)) return null;
  return parsed;
}
