/**
 * 運営への支援の受け付け先 (ADR 0111 決定 1 / ADR 0143)。
 *
 * p5stage は決済を持たず、支援は GitHub Sponsors だけで受ける。宛先は `.github/FUNDING.yml`
 * (リポジトリの Sponsor ボタン) と同じアカウント。変えるときは両方を直す。
 *
 * 作品の作者への支援 (ADR 0038) とは別のもの。作者の行き先をここに足さない。
 *
 * サーバ側の値に依らない定数だけを置く (どの画面の JS に入っても困らないように)。
 */

/** 運営の GitHub Sponsors のページ。 */
export const OPERATOR_SPONSORS_URL = "https://github.com/sponsors/shinyaoguri";
