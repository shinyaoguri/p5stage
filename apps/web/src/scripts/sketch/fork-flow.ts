/**
 * 作品から派生を作る一続きの流れ (Phase 4-3 / #276)。
 *
 * 派生の確認 (`ForkDialog`) を出し、作る (`forkSketch`)。利用規約への
 * 同意が要ると断られたら同意を尋ねてから一度だけやり直し (#290)、できた作品をエディタで
 * 開く。作品ページの「派生させる」(`SketchActions`) と、スタジオのページの「この雛形から
 * 始める」(#276 / ADR 0060) が同じ流れを使う。
 */

import { editorPath } from "../../lib/sketches/content";
import { confirmTerms } from "../legal/terms-dialog";
import { retryAfterTerms } from "../legal/terms-required";
import { ForkDialog } from "./fork-dialog";
import { ForkError, forkSketch } from "./fork-sketch";

/** 派生させる元の作品。 */
export interface ForkSourceSketch {
  readonly sketchId: string;
  /** 見ている人自身の作品か (GitHub 上のフォークにはならず、複製になる)。 */
  readonly own: boolean;
  /** 元が公開作品か。引き継ぐ公開範囲を言うのに使う。 */
  readonly isPublic: boolean;
}

/**
 * 派生の確認を作る。開くのは呼び出し側 (`open()`)。最初に押されたときに作れば、
 * 閲覧するだけの人に DOM を積まない。
 */
export function createForkDialog(source: ForkSourceSketch): ForkDialog {
  return new ForkDialog(() => fork(source.sketchId), {
    own: source.own,
    isPublic: source.isPublic,
  });
}

/**
 * フォークして、できた作品をエディタで開く。失敗なら理由を返す。
 *
 * 利用規約への同意が要ると断られたら、同意を尋ねてから一度だけやり直す (#290)。
 * 同意のダイアログは派生の確認の上に重ねて出る。
 */
async function fork(sketchId: string): Promise<ForkError | null> {
  return retryAfterTerms(
    () => tryFork(sketchId),
    (error) => error?.termsVersion ?? null,
    confirmTerms
  );
}

/** フォークを 1 度試す。成功なら null (もう移り始めている)、失敗なら理由。 */
async function tryFork(sketchId: string): Promise<ForkError | null> {
  try {
    const id = await forkSketch(sketchId);
    /*
     * 行き先は作品ページではなくエディタ。
     *
     * フォークの次にやることは編集で、作品ページへ送ると `publishRevision` が
     * 落ちていたときに「まだ保存されていません」だけが見える (中身は Gist にある)。
     */
    window.location.href = editorPath(id);
    return null;
  } catch (error) {
    if (error instanceof ForkError) return error;
    throw error;
  }
}
