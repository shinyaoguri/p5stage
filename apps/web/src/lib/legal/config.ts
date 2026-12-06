/**
 * 効いている規約・ポリシーの版を読む (#290)。判断の中身は `versions.ts`。
 *
 * ページ (SSR)・フッター・API・OAuth のコールバックは、みなここを通す。
 * 「版が無ければ出さない・求めない」の判断がばらけないように。
 */

import { env } from "cloudflare:workers";
import {
  PRIVACY_VERSION,
  TERMS_VERSION,
  resolveLegalVersion,
} from "./versions";

function overrides(): Record<string, string | undefined> {
  return env as unknown as Record<string, string | undefined>;
}

/** 利用規約の版。`null` なら規約のページを出さず、同意も求めない。 */
export function readTermsVersion(): string | null {
  return resolveLegalVersion(TERMS_VERSION, overrides().TERMS_VERSION);
}

/** プライバシーポリシーの版。`null` ならポリシーのページを出さない。 */
export function readPrivacyVersion(): string | null {
  return resolveLegalVersion(PRIVACY_VERSION, overrides().PRIVACY_VERSION);
}
