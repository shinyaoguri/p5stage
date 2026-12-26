/**
 * ログイン前の同意ダイアログ (要件 3.6)。
 *
 * エディタのアカウントメニューとサイト共通ヘッダー (#163) が同じものを開く。
 * gist 権限の意味を伝える文言は 1 か所に置く — 入口によって説明が違うと、
 * どちらかが古いまま残る。
 */

import { accountMessages } from "../../lib/i18n/account";
import {
  gistPolicyText,
  storageEnvironment,
  storageNotice,
} from "../sketch/storage-notice";
import { buildLoginHref } from "../../lib/session/return-to";
import "../../styles/consent-dialog.css";
import { pageLocale } from "../ui/page-locale";
import { frameDialog } from "../ui/dialog-frame";

const t = accountMessages(pageLocale());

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
  title.textContent = t.consentTitle(
    storageEnvironment(location.origin, pageLocale())
  );

  const scope = document.createElement("p");
  scope.textContent = t.consentScope;

  const policy = document.createElement("p");
  policy.textContent = gistPolicyText(location.origin, pageLocale());

  const storage = document.createElement("p");
  storage.className = "account-consent-note";
  storage.textContent = t.consentToken;

  const actions = document.createElement("div");
  actions.className = "account-consent-actions";

  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "button";
  cancel.textContent = t.cancel;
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
  proceed.textContent = t.toGitHub;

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
