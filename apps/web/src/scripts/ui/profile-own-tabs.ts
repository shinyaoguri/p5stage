/**
 * プロフィールの「限定公開」タブを、本人にだけ出す (#426)。
 *
 * **HTML では隠して描き、ここで後から出す。** 作品の一覧 (`/@<login>`) は共有キャッシュ
 * (`s-maxage=60`) に載るので、本人かどうかで HTML を変えると他人へ配られる
 * (`site-account.ts` と同じ理由)。タブの行き先 (`/@<login>/unlisted`) はサーバが
 * 本人かどうかを確かめて、他人には 404 を返す — ここはあくまで入口を出すだけ。
 *
 * 引けなければ何もしない (タブが出ないだけで、閲覧は壊れない)。
 */

import {
  FOLLOW_BUTTON_ATTRIBUTE,
  isProfileOwner,
  OWN_TAB_SELECTOR_ATTRIBUTE,
  PROFILE_LOGIN_ATTRIBUTE,
} from "../../lib/users/own-tabs";
import { startFollowButton } from "../notices/follow-button";

/** いまログインしている人の login。未ログイン・引けなければ null。 */
async function currentViewerLogin(): Promise<string | null> {
  try {
    const response = await fetch("/api/auth/session", {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      user: { readonly login: string } | null;
    };
    return body.user?.login ?? null;
  } catch {
    return null;
  }
}

/**
 * 見ている人を引いて、本人には本人だけのタブを、ほかの人にはフォローのボタン (#1561) を出す。
 *
 * 判定を終えたら、骨格 (`main`) に `data-own-tabs-ready` を立てる。「出なかった」ことは
 * 判定が済むまで分からないので、E2E はこれを待ってから確かめる (`site-account.ts` の
 * `data-ready` と同じ)。
 */
export async function startOwnTabs(root: ParentNode): Promise<void> {
  const frame = root.querySelector<HTMLElement>(`[${PROFILE_LOGIN_ATTRIBUTE}]`);
  if (frame === null) return;
  const tabs = Array.from(
    frame.querySelectorAll<HTMLElement>(`[${OWN_TAB_SELECTOR_ATTRIBUTE}]`)
  );
  const viewer = await currentViewerLogin();
  if (isProfileOwner(viewer, frame.getAttribute(PROFILE_LOGIN_ATTRIBUTE))) {
    for (const tab of tabs) tab.hidden = false;
  } else {
    const follow = frame.querySelector<HTMLButtonElement>(
      `[${FOLLOW_BUTTON_ATTRIBUTE}]`
    );
    if (follow !== null) await startFollowButton(follow, viewer !== null);
  }
  frame.dataset.ownTabsReady = "true";
}
