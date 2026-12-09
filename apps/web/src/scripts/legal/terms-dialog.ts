/**
 * 利用規約への同意のダイアログ (#290 / ADR 0045)。
 *
 * 作品を生む書き込み (保存・派生・Gist の取り込み・スタジオに出す) が `terms_required` で断られた
 * ときに出す。同意できたら呼び出し側が同じ操作をやり直す (`retryAfterTerms`)。
 * ログイン直後に挟む同意の画面 (`/terms/accept`) を通っていない人 — 規約を出す前から
 * ログインしている人や、版が上がった後の人 — をここで受け止める。
 *
 * 見た目は `.app-dialog` (`fork-dialog.ts` / `adopt-panel.ts` と同じ)。ログイン前の
 * gist 権限の説明 (`#login-consent` — `auth/consent-dialog.ts`) とは別物なので、id と
 * クラス名を分けてある。
 *
 * - 規約とポリシーは新しいタブで開く。編集中の画面を離れさせない
 * - 失敗してもダイアログは閉じない (理由を読む前に消えるため)
 * - 同時に何度呼ばれてもダイアログは 1 つ。自動保存と明示の保存が重なっても、
 *   尋ねるのは 1 回で、答えは待っている全員に返る
 */

import "../../styles/dialog.css";
import { frameDialog } from "../ui/dialog-frame";

import { acceptTerms } from "./terms-required";

/** 尋ねている最中の答え。閉じたら null に戻す。 */
let pending: Promise<boolean> | null = null;

/**
 * 規約のその版への同意を尋ねる。同意を記録できたら true、やめたら false。
 *
 * 投げない。通信の失敗はダイアログの中で知らせ、もう一度押すかやめるかを選ばせる。
 */
export function confirmTerms(version: string): Promise<boolean> {
  pending ??= ask(version).finally(() => {
    pending = null;
  });
  return pending;
}

function ask(version: string): Promise<boolean> {
  return new Promise((resolve) => {
    let accepted = false;
    let busy = false;

    const dialog = document.createElement("dialog");
    dialog.className = "app-dialog terms-dialog";
    dialog.id = "terms-dialog";

    const heading = document.createElement("h2");
    heading.textContent = "利用規約への同意が必要です";

    const note = document.createElement("p");
    note.className = "app-note";
    note.textContent =
      "作品を保存・派生したり、スタジオに出したりするには、p5stage の利用規約に同意してください。保存した作品は、見られる人が p5stage 上で表示・実行し、派生を作れるようになります (p5stage の外での再利用は含みません)。";

    const links = document.createElement("p");
    links.className = "terms-dialog-links";
    // `append` は Workers の型 (wrangler types) と衝突するので、ほかのダイアログと同じく
    // `appendChild` で組む。
    // ポリシーへは直接リンクしない。クライアントはポリシーの版 (公開しているか) を
    // 知らないので、規約だけ公開した状態でリンクが 404 になる。ポリシーへは、版を見て
    // 出し分けている規約のページから辿ってもらう。
    for (const node of [
      newTabLink("/terms", "利用規約"),
      document.createTextNode(` (施行日 ${version})`),
    ]) {
      links.appendChild(node);
    }

    const error = document.createElement("p");
    error.className = "app-dialog-error";
    error.setAttribute("role", "alert");

    const actions = document.createElement("div");
    actions.className = "app-dialog-actions";

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "button terms-dialog-cancel";
    cancel.textContent = "やめる";
    cancel.addEventListener("click", () => dialog.close());

    const proceed = document.createElement("button");
    proceed.type = "button";
    proceed.className =
      "button button-primary app-dialog-proceed terms-dialog-accept";
    proceed.textContent = "同意する";
    proceed.addEventListener("click", () => {
      // 通信の間の二度押しで 2 本送らない (記録は冪等だが、閉じる処理が重なる)。
      if (busy) return;
      busy = true;
      proceed.disabled = true;
      proceed.textContent = "記録中…";
      error.textContent = "";
      void acceptTerms(version).then((result) => {
        busy = false;
        proceed.disabled = false;
        proceed.textContent = "同意する";
        if (!result.ok) {
          error.textContent = result.message;
          return;
        }
        accepted = true;
        dialog.close();
      });
    });

    // Esc での閉じも「やめる」と同じ。答えは閉じたときに 1 度だけ返す。
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(accepted);
    });

    for (const node of [cancel, proceed]) actions.appendChild(node);
    for (const node of [heading, note, links, error, actions]) {
      dialog.appendChild(node);
    }
    frameDialog(dialog);
    document.body.appendChild(dialog);
    dialog.showModal();
  });
}

function newTabLink(href: string, label: string): HTMLAnchorElement {
  const link = document.createElement("a");
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = label;
  return link;
}
