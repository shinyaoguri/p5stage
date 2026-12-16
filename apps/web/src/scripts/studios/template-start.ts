/**
 * スタジオのページの「この雛形から始める」(#276 / ADR 0060)。
 *
 * 作品ページの「派生させる」と同じ流れ (`fork-flow.ts`) で、雛形から派生を作って
 * エディタで開く。ボタンを出すか (所属者だけ・雛形が削除も凍結もしていない) は
 * サーバが決めている (`canStartFromTemplate`)。作れるかは `/api/sketches/:id/fork` が
 * 改めて確かめる。
 */

import { openForkDialog } from "../sketch/fork-flow";

/** 雛形のボタンに派生の流れを付ける。 */
export function startTemplateButtons(root: ParentNode): void {
  for (const button of root.querySelectorAll<HTMLButtonElement>(
    "button[data-start-template]"
  )) {
    button.addEventListener("click", () => openForkDialog(button.dataset));
  }
}
