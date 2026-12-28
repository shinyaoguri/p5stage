/**
 * フォローのボタン (#1561 / ADR 1561)。プロフィールと「フォロー中」の一覧で使う。
 *
 * 相手の login は `data-follow` が持つ。押したら応答を待たずに見た目を変え、失敗したら戻す。
 */

import { noticeMessages } from "../../lib/i18n/notices";
import { ICONS } from "../../lib/ui/icons";
import { FOLLOW_BUTTON_ATTRIBUTE } from "../../lib/users/own-tabs";
import { buildConsentDialog } from "../auth/consent-dialog";
import { apiMessage, pageLocale } from "../ui/page-locale";
import { showToast } from "../ui/toast";
import { forgetNotices } from "./notice-bell";

const t = noticeMessages(pageLocale());

function render(button: HTMLButtonElement, following: boolean): void {
  button.classList.toggle("button-primary", !following);
  button.innerHTML = following ? ICONS.following : ICONS.follow;
  const label = document.createElement("span");
  label.textContent = following ? t.following : t.follow;
  button.appendChild(label);
  button.title = following ? t.unfollow : "";
}

/** フォローの API を呼ぶ。成功ならフォローしているか、失敗なら利用者に見せる文。 */
async function send(
  button: HTMLButtonElement,
  method: "GET" | "PUT" | "DELETE"
): Promise<boolean | string> {
  const login = button.getAttribute(FOLLOW_BUTTON_ATTRIBUTE) ?? "";
  try {
    const response = await fetch(`/api/follows/${encodeURIComponent(login)}`, {
      method,
      headers: { Accept: "application/json" },
    });
    const body: unknown = await response.json().catch(() => null);
    const following = (body as { following?: unknown } | null)?.following;
    if (response.ok && typeof following === "boolean") return following;
    return apiMessage(body) ?? t.followFailed;
  } catch {
    return t.followFailed;
  }
}

/** 押せるようにする。`following` は、いまフォローしているか。 */
export function bindFollowButton(
  button: HTMLButtonElement,
  following: boolean
): void {
  let pending = false;
  render(button, following);
  button.hidden = false;
  button.addEventListener("click", async () => {
    if (pending) return;
    pending = true;
    render(button, !following);
    const result = await send(button, following ? "DELETE" : "PUT");
    if (typeof result === "string") showToast(result, "error");
    else {
      following = result;
      // フォローした人がライブ中なら、次のページのベルですぐ分かるようにする。
      forgetNotices();
    }
    render(button, following);
    pending = false;
  });
}

/**
 * 他人のプロフィールのボタンを出す。未ログインなら、押したときにログインへ進む。状態を引けなければ
 * 出さない (閲覧は壊れない)。
 */
export async function startFollowButton(
  button: HTMLButtonElement,
  signedIn: boolean
): Promise<void> {
  if (signedIn) {
    const following = await send(button, "GET");
    if (typeof following === "boolean") bindFollowButton(button, following);
    return;
  }
  const consent = buildConsentDialog();
  // ヘッダーのログインも同じダイアログを持つので、id を重ねない。
  consent.removeAttribute("id");
  button.insertAdjacentElement("afterend", consent);
  render(button, false);
  button.hidden = false;
  button.addEventListener("click", () => consent.showModal());
}
