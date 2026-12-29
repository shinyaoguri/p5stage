/** 「いま上演中」(#1508) の知らせの間隔。Cast の画面とサーバの両方が使う。 */

/** Cast の画面が知らせ直す間隔。 */
export const NOTICE_INTERVAL_MS = 60_000;
/** 最後の知らせからこれだけたったら出さない。1 回届かなくても消えない長さ。 */
export const NOTICE_LEASE_MS = 150_000;
