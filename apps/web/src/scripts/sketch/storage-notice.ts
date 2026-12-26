import { environmentOrigins } from "@p5stage/shared";

import { accountMessages } from "../../lib/i18n/account";
import type { Locale } from "../../lib/i18n/locale";
import { pageLocale } from "../ui/page-locale";

/** 表示専用。実際の宛先は Worker が決める (ADR 1148)。 */
export function storageEnvironment(
  origin: string,
  locale: Locale = "ja"
): string {
  const t = accountMessages(locale);
  for (const [name, label] of [
    ["dev", t.dev],
    // Beta は本番と同じ保存先を使う (ADR 1214)。
    ["beta", t.shared],
    ["production", t.production],
  ] as const) {
    const origins = environmentOrigins(name);
    if (
      origin === origins.PUBLIC_WEB_ORIGIN ||
      origin === origins.PUBLIC_CAST_ORIGIN
    )
      return label;
  }
  return t.local;
}

const isBeta = (origin: string) =>
  origin === environmentOrigins("beta").PUBLIC_WEB_ORIGIN;

/** 保存先の説明。Beta だけ別に保存されると読める文を使わない (ADR 1214)。 */
export function storageNoticeText(
  origin: string,
  locale: Locale = "ja"
): readonly string[] {
  const t = accountMessages(locale);
  return isBeta(origin)
    ? [t.sharedSketches, t.newGist, t.sharedAssets, t.sharedBackup]
    : [t.newGist, t.ownAssets, t.ownBackup];
}

/** p5stage が操作する Gist の範囲。GitHub の認可画面へ進む前に示す。 */
export function gistPolicyText(origin: string, locale: Locale = "ja"): string {
  const t = accountMessages(locale);
  return isBeta(origin) ? t.sharedPolicy : t.ownPolicy;
}

export function storageNotice(): HTMLParagraphElement[] {
  return storageNoticeText(location.origin, pageLocale()).map((text) => {
    const p = document.createElement("p");
    p.textContent = text;
    return p;
  });
}
