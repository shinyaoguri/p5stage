/** 英語と日本語の文の組 (ADR 0971)。本体の画面に出す文を、宣言のそばに置く所で使う。 */
export interface Localized {
  readonly en: string;
  readonly ja: string;
}

/** 文の言語。 */
export type LocalizedLanguage = keyof Localized;
