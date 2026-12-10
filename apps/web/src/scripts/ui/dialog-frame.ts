/**
 * ダイアログに枠と十字を描き、開くたびに「十字 → 線 → 中身」で現す (ADR 0064 追記、#416)。
 *
 * 組み立てた側が中身を入れ終えたところで `frameDialog(dialog)` を 1 度呼ぶ。開閉は
 * 持ち主がこれまでどおり `showModal()` / `close()` を直に呼んでよい — `open` 属性の
 * 変化を見て動く (MutationObserver の通知は描画の前に届くので、中身が一瞬見えることはない)。
 *
 * - 中身は `.frame-body` へ移す。十字は箱の外へ半分はみ出すので、ダイアログ本体は
 *   はみ出しを切らず (`overflow: visible`)、縦に溢れたときのスクロールは内側が受ける
 *   (styles/dialog.css)。持ち主が持っている要素の参照は移しても変わらない
 * - 開く動きは表の半分の長さ (`DIALOG_RATE`、#471。メニューも同じ長さ、#499)。答えを早く求める問いで待たせない
 * - **閉じるのは即時**。持ち主は `close()` を直に呼び、Escape でもブラウザが閉じる。
 *   閉じを遅らせると、閉じた後の処理 (フォーカスを戻す・次の画面へ進む) が先に走る
 */

import { DIALOG_RATE } from "../../lib/ui/appear-schedule";
import { Appearance, visibleElements } from "./appear";
import { drawFrame } from "./frame";

/**
 * 枠を描いて出現の動きを付ける。戻り値は後始末 (観察と動きを止めて枠を外す)。
 * ページにずっと置くダイアログは呼ばなくてよい。使い捨てのダイアログ (確認の問い) は
 * DOM から外すときに呼ぶ。
 */
export function frameDialog(dialog: HTMLDialogElement): () => void {
  const body = document.createElement("div");
  body.className = "frame-body";
  // `append` は Workers の型 (HTMLRewriter の Element) と名前がぶつかるので使わない。
  while (dialog.firstChild !== null) body.appendChild(dialog.firstChild);
  dialog.appendChild(body);

  const frame = drawFrame(dialog, { bordered: true });
  const appearance = new Appearance({
    frame: frame.parts,
    items: () => visibleElements(body.children),
    rate: DIALOG_RATE,
  });

  const observer = new MutationObserver(() => {
    if (dialog.open) appearance.open();
    else appearance.stop();
  });
  observer.observe(dialog, { attributes: true, attributeFilter: ["open"] });

  if (dialog.open) appearance.open();

  return () => {
    observer.disconnect();
    appearance.stop();
    frame.remove();
  };
}
