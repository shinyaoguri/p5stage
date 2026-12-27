/**
 * Markdown のコード例にコピーのボタンを添える (#1406)。
 *
 * コードはサーバが描いてあり、JS が無ければボタンが無いだけで読める。ボタンはコードの上に
 * 重ねず、横に列を取る (styles/markdown.css の `.md-code`)。
 */

import { ICONS } from "../../lib/ui/icons";
import { pageLocale } from "./page-locale";

const MESSAGES = {
  en: {
    copy: "Copy code",
    copied: "Copied",
    failed: "Couldn't copy. Select the code and copy it.",
  },
  ja: {
    copy: "コードをコピー",
    copied: "コピーしました",
    failed: "コピーできませんでした。コードを選んでコピーしてください",
  },
} as const;

/** 結果を見せておく時間 (ms)。過ぎたら元の「コピー」に戻す。 */
const RESULT_MS = 2_000;

export function startCopyCode(
  root: Pick<ParentNode, "querySelectorAll">
): void {
  const t = MESSAGES[pageLocale()];
  for (const pre of root.querySelectorAll<HTMLPreElement>(".markdown pre")) {
    // 2 度呼ばれても 1 つだけ付ける。
    if (pre.parentElement?.classList.contains("md-code") === true) continue;

    const button = document.createElement("button");
    button.type = "button";
    button.className = "toolbar-btn";
    // 押した後の名前の変化を、読み上げにも伝える。
    button.setAttribute("aria-live", "polite");
    const show = (label: string, icon: string): void => {
      button.title = label;
      button.setAttribute("aria-label", label);
      button.innerHTML = icon;
    };
    show(t.copy, ICONS.copy);

    let timer: number | undefined;
    button.addEventListener("click", () => {
      void navigator.clipboard
        .writeText(pre.textContent ?? "")
        .then(
          () => show(t.copied, ICONS.check),
          () => show(t.failed, ICONS.alert)
        )
        .then(() => {
          window.clearTimeout(timer);
          timer = window.setTimeout(() => show(t.copy, ICONS.copy), RESULT_MS);
        });
    });

    const frame = document.createElement("div");
    frame.className = "md-code";
    pre.replaceWith(frame);
    frame.appendChild(pre);
    frame.appendChild(button);
  }
}
