/**
 * 利用規約とプライバシーポリシーに書く運営者の表示と窓口 (#708)。
 *
 * 両ページが同じ値を読むよう、ここに 1 か所だけ置く。決めたこと (#708 のコメント):
 *
 * - 運営主体は個人。本文には氏名を載せず「p5stage 運営者」と名乗る。氏名と住所は、
 *   窓口への求めに応じて遅滞なく答える (個人情報保護法 32 条の「本人の知り得る状態」)
 * - 窓口は 2 つを使い分ける。個人の情報を含むもの (権利侵害の申し立て・異議・削除の求め・
 *   開示などの求め) はメール、それ以外の一般の問い合わせは GitHub。本文に個人宛ての
 *   連絡先は載せない
 * - メールは p5stage.org の転送アドレス (Cloudflare Email Routing で運営者の受信箱へ
 *   転送する)。転送の設定は運営者が行う。版を入れて公開する前に、届くことを確かめる
 */

import type { Localized } from "@p5stage/shared";

/** 本文で名乗る運営者の表示名。 */
export const OPERATOR_NAME: Localized = {
  en: "the operator of p5stage",
  ja: "p5stage 運営者",
};

/** 個人の情報を含む求めを受けるメールの窓口。 */
export const CONTACT_EMAIL = "contact@p5stage.org";

/** 一般の問い合わせを受ける GitHub の窓口 (リポジトリの Issues)。 */
export const CONTACT_GITHUB_URL =
  "https://github.com/shinyaoguri/p5stage/issues";
