/**
 * ログイン前の同意ダイアログ (要件 3.6)。
 *
 * エディタのアカウントメニューとサイト共通ヘッダー (#163) が同じものを開く。
 * gist 権限の意味を伝える文言は 1 か所に置く — 入口によって説明が違うと、
 * どちらかが古いまま残る。
 */

import { storageNotice, storageEnvironment } from "../sketch/storage-notice";
import { buildLoginHref } from "../../lib/session/return-to";
import "../../styles/consent-dialog.css";
import { frameDialog } from "../ui/dialog-frame";

/** 今いるページ。ログイン後にここへ戻す。 */
function currentPath(): string {
  return `${location.pathname}${location.search}${location.hash}`;
}

/**
 * 認可の前に見せる説明。
 *
 * 「何を渡すことになるか」と「こちらが何をするか」を、GitHub の認可画面より先に出す。
 * 認可画面に出るのは scope 名だけで、運用方針までは伝わらないため。
 */
export function buildConsentDialog(): HTMLDialogElement {
  const dialog = document.createElement("dialog");
  dialog.className = "account-consent";
  dialog.id = "login-consent";

  const title = document.createElement("h2");
  title.textContent =
    storageEnvironment(location.origin) + " の保存先と GitHub の権限";

  const scope = document.createElement("p");
  scope.textContent =
    "GitHub の gist 権限は、本番の作品を含む同一アカウントの全 Gist を読み書きできます。環境ごとにログインしても、誤操作やトークン流出の影響は他の環境に及ぶことがあります。";

  const policy = document.createElement("p");
  policy.textContent =
    "p5stage はこの環境の作品に登録された Gist だけを操作します。以前に取り込んだ作品も元の環境で扱います。";

  const storage = document.createElement("p");
  storage.className = "account-consent-note";
  storage.textContent =
    "アクセストークンはサーバ側で暗号化して保管し、ブラウザには渡しません。ログアウトすればその場で失効します。";

  const actions = document.createElement("div");
  actions.className = "account-consent-actions";

  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "button";
  cancel.textContent = "やめる";
  cancel.addEventListener("click", () => dialog.close());

  // ここだけはリンクにする。トップレベルの遷移で cookie を確実に載せるため。
  // 戻り先は今いるページ。エディタは保存で URL を書き換える (history) ので、
  // 組み立てた時点の値で固めず、押した瞬間の場所で付け直す。
  const proceed = document.createElement("a");
  proceed.className = "button button-primary account-consent-proceed";
  proceed.href = buildLoginHref(currentPath());
  proceed.addEventListener("click", () => {
    proceed.href = buildLoginHref(currentPath());
  });
  proceed.textContent = "GitHub へ進む";

  for (const node of [cancel, proceed]) actions.appendChild(node);
  for (const node of [
    title,
    scope,
    policy,
    ...storageNotice(),
    storage,
    actions,
  ]) {
    dialog.appendChild(node);
  }
  frameDialog(dialog);
  return dialog;
}
