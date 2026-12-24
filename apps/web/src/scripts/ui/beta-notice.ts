/**
 * Beta を初めて開いた人への案内 (#1236 / ADR 1214)。端末ごとに 1 度だけ出す。
 *
 * 本番と同じ作品を編集することを、書き始める前に伝える。`BaseLayout` が Beta の本体でだけ読む。
 */

import "../../styles/dialog.css";
import { frameDialog } from "./dialog-frame";
import { productionUrlFromBeta } from "./irreversible-confirm";

const SEEN_KEY = "p5stage:beta-notice";

const POINTS = [
  "本番と同じ作品を編集します。Beta で保存した変更は、本番の作品にもそのまま入ります。",
  "新しい版を先に試す場所です。不具合が起き、作品に影響することがあります。",
  "作品の削除など、元に戻せない操作は本番で行います。",
];

function seen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) !== null;
  } catch {
    return false;
  }
}

function remember(): void {
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    // 覚えられない端末では、次に開いたときにも出る。
  }
}

export function showBetaNotice(): void {
  const production = productionUrlFromBeta(location.href);
  // 閉じた Beta の画面では、使い始める案内を出さない。
  if (production === null || document.getElementById("beta-closed") || seen())
    return;

  const dialog = document.createElement("dialog");
  dialog.id = "beta-notice";
  dialog.className = "app-dialog confirm-dialog";
  dialog.setAttribute("aria-labelledby", "beta-notice-title");
  const heading = document.createElement("h2");
  heading.id = "beta-notice-title";
  heading.textContent = "p5stage Beta を使う前に";
  const list = document.createElement("ul");
  list.className = "confirm-dialog-points";
  for (const text of POINTS) {
    const item = document.createElement("li");
    item.textContent = text;
    list.appendChild(item);
  }
  const actions = document.createElement("div");
  actions.className = "app-dialog-actions";
  const leave = document.createElement("a");
  leave.className = "button";
  leave.href = production;
  leave.textContent = "本番で開く";
  const start = document.createElement("button");
  start.type = "button";
  start.className = "button button-primary";
  start.textContent = "Beta を使う";
  start.autofocus = true;
  start.addEventListener("click", () => dialog.close());
  actions.appendChild(leave);
  actions.appendChild(start);
  for (const node of [heading, list, actions]) dialog.appendChild(node);

  document.body.appendChild(dialog);
  const release = frameDialog(dialog);
  // Escape で閉じても、読んだものとして扱う。
  dialog.addEventListener("close", () => {
    remember();
    release();
    dialog.remove();
  });
  dialog.showModal();
}
