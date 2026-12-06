/**
 * E2E で効かせる利用規約・プライバシーポリシーの版 (#290 / ADR 0045)。
 *
 * コードの定数 (`apps/web/src/lib/legal/versions.ts`) は文面が確定するまで `null` で、
 * その間は規約もポリシーも出さず、同意も求めない。それでは同意の画面・ダイアログ・
 * 書き込みの止め方を実ブラウザで確かめられないので、E2E だけは env の上書き
 * (`--var TERMS_VERSION:… --var PRIVACY_VERSION:…` — `playwright.config.ts`) で
 * 版を入れた状態で回す。**本番の `wrangler.jsonc` には置かない。**
 *
 * つまり E2E のログインはどれも同意の画面を越える必要がある (`helpers.ts` の
 * `completeLogin`)。
 *
 * 版を変えると、手元に持ち越した D1 の同意は古い版のものになり、次の実行で全員が
 * もう一度同意する (それで困ることは無い)。`--var` の値なので空白と `:` は使わない。
 */

/** 利用規約の版。 */
export const E2E_TERMS_VERSION = "2026-12-06";

/** プライバシーポリシーの版。 */
export const E2E_PRIVACY_VERSION = "2026-12-06";

/** 規約への同意の画面 (`apps/web/src/lib/legal/after-login.ts` の `TERMS_ACCEPT_PATH`)。 */
export const TERMS_ACCEPT_PATH = "/terms/accept";
