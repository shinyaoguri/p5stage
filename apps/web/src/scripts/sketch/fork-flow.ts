/**
 * 作品から派生を作る一続きの流れ (Phase 4-3 / #276)。
 *
 * 派生の確認 (`showForkDialog`) を出し、作る (`forkSketch`)。利用規約への
 * 同意が要ると断られたら同意を尋ねてから一度だけやり直し (#290)、できた作品をエディタで
 * 開く。作品ページの「派生させる」(`SketchActions`) と、スタジオのページの「この雛形から
 * 始める」(#276 / ADR 0060) が同じ流れを使う。
 */

import { editorPath } from "../../lib/sketches/content";
import type { ForkInput } from "../../lib/sketches/fork";
import { confirmTerms } from "../legal/terms-dialog";
import { retryAfterTerms } from "../legal/terms-required";
import { pagePath } from "../ui/page-locale";
import { showForkDialog } from "./fork-dialog";
import { ForkError, forkSketch } from "./fork-sketch";

/** 作品ページとスタジオの雛形で同じ data 属性を使う。公開範囲は開くごとに読み直す。 */
export function openForkDialog(data: DOMStringMap): void {
  const sketchId = data.sketchId ?? "";
  showForkDialog(
    {
      sketchId,
      ownerLogin: data.ownerLogin ?? "",
      title: data.sketchTitle ?? "",
      visibility: data.visibility === "public" ? "public" : "unlisted",
    },
    (input) => fork(sketchId, input, data.editorQuery ?? "")
  );
}

/**
 * フォークして、できた作品をエディタで開く。失敗なら理由を返す。
 *
 * 利用規約への同意が要ると断られたら、同意を尋ねてから一度だけやり直す (#290)。
 * 同意のダイアログは派生の確認の上に重ねて出る。
 */
async function fork(
  sketchId: string,
  input: ForkInput,
  query: string
): Promise<ForkError | null> {
  return retryAfterTerms(
    () => tryFork(sketchId, input, query),
    (error) => error?.termsVersion ?? null,
    confirmTerms
  );
}

/** フォークを 1 度試す。成功なら null (もう移り始めている)、失敗なら理由。 */
async function tryFork(
  sketchId: string,
  input: ForkInput,
  /** できた作品のエディタに引き継ぐ、URL の欄 (#1110)。 */
  query: string
): Promise<ForkError | null> {
  try {
    const id = await forkSketch(sketchId, input);
    /*
     * 行き先は作品ページではなくエディタ。
     *
     * フォークの次にやることは編集で、作品ページへ送ると `publishRevision` が
     * 落ちていたときに「まだ保存されていません」だけが見える (中身は Gist にある)。
     */
    window.location.href = pagePath(
      editorPath(id) + (query === "" ? "" : `&${query}`)
    );
    return null;
  } catch (error) {
    if (error instanceof ForkError) return error;
    throw error;
  }
}
