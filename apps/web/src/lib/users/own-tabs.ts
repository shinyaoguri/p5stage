/**
 * プロフィールの「本人にだけ出すタブ」の目印と判定 (#426)。DOM にも D1 にも触らない。
 *
 * 部品 (`ProfileFrame.astro`) とスクリプト (`profile-own-tabs.ts`) が同じ名前を使うので、
 * 属性名をここ 1 か所に置く。
 */

/** ページの持ち主の login を載せる属性 (骨格の `main` に付ける)。 */
export const PROFILE_LOGIN_ATTRIBUTE = "data-profile-login";

/** 本人にだけ出すタブに付ける属性。最初は `hidden` で描く。 */
export const OWN_TAB_SELECTOR_ATTRIBUTE = "data-own-tab";

/** フォローのボタンに付け、相手の login を載せる属性 (#1561)。最初は `hidden` で描く。 */
export const FOLLOW_BUTTON_ATTRIBUTE = "data-follow";

/**
 * 見ている人がページの持ち主か。
 *
 * login は GitHub と同じく大文字小文字を区別しない (`getUserByLogin` の突き合わせと同じ)。
 * 未ログイン (null) と、持ち主の login が読めないとき (null) は本人として扱わない。
 */
export function isProfileOwner(
  viewerLogin: string | null,
  profileLogin: string | null
): boolean {
  if (viewerLogin === null || profileLogin === null) return false;
  return viewerLogin.toLowerCase() === profileLogin.toLowerCase();
}
