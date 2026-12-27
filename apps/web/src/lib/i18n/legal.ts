/**
 * 規約・プライバシーポリシー・運営への支援のページの文言 (#1315)。
 *
 * 規約とポリシーの本文は長いので、言語ごとの部品 (`components/legal/`) に置く。
 */

import { defineMessages } from "./messages";

export const legalMessages = defineMessages(
  {
    terms: "Terms of Service",
    termsTitle: "Terms of Service — p5stage",
    termsDescription:
      "p5stage's Terms of Service: where sketches are stored, permission to display, run and remix them on p5stage, prohibited conduct, infringement claims and more.",
    privacy: "Privacy Policy",
    privacyTitle: "Privacy Policy — p5stage",
    privacyDescription:
      "What user information p5stage handles (GitHub account, access tokens, cookies, view counts and more), how it is used and where it is stored, plus records for research and how to stop them.",
    privacyDraft:
      "This policy is still being prepared. For now, only the section on records for research is shown.",
    effective: "Effective",
    // 正文がどちらの言語か
    originalBefore: "This is a translation for reference. The ",
    originalLink: "Japanese version",
    originalAfter: " is the authoritative text and prevails if they differ.",
    // 研究用の記録の設定
    stats: "Records for research",
    statsBrowser: "This browser",
    statsNoScript:
      "Changing this setting requires JavaScript. Nothing is sent from browsers with JavaScript turned off.",
    statsSending: "Set to send. This setting applies only to this browser.",
    statsWillSend: "Set to send. Recording hasn't started yet.",
    statsStopped:
      "Stopped. This browser won't send anything more. Counts already aggregated can't be removed.",
    statsSignal:
      "Not sending because of your browser's settings (Global Privacy Control / Do Not Track).",
    statsStorage: "Not sending because this browser can't save the setting.",
    statsStop: "Stop sending from this browser",
    statsResume: "Resume",
    logAccount: "Your account",
    logNoScript: "Changing this setting requires JavaScript.",
    logGuest:
      "Log in to stop, download or delete the record of actions made while logged in.",
    logOn: "Recording. This setting applies to all your devices.",
    logOff: "Stopped on all your devices. Existing records are kept.",
    logUnavailable:
      "The setting couldn't be checked. Reload the page to try again.",
    logStop: "Stop recording",
    logDownload: "Download records",
    logErase: "Delete all records",
    logEraseTitle: "Delete all your records?",
    logEraseBody:
      "Deleted records can't be restored. This doesn't change whether new actions are recorded.",
    logErased: "Your records have been deleted.",
    logFailed: "That didn't work. Try again.",
    statsSame:
      "Opting out doesn't change how sketches look or which features you can use. Nothing is shown only to people who take part.",
    // 運営への支援
    sponsor: "Support p5stage",
    sponsorTitle: "Support p5stage — p5stage",
    sponsorDescription:
      "How to support running p5stage through GitHub Sponsors, what it pays for, and how it differs from supporting a sketch's author.",
    sponsorLead:
      "p5stage is run by one person. You can support it through GitHub Sponsors.",
    sponsorLink: "Open GitHub Sponsors",
    sponsorSame: "Supporting doesn't change features, storage or display.",
    sponsorDonation:
      "Support is received as a donation, and no goods or services are provided in return.",
    sponsorUse: "What it pays for",
    sponsorUseText:
      "Cloud services (Cloudflare), the p5stage.org domain, and development.",
    sponsorFlow: "Where the money goes",
    sponsorFlowText:
      "To the operator's personal GitHub account. You pay, change and stop on GitHub. Neither the money nor your card number passes through p5stage.",
    sponsorAuthors: "Supporting a sketch's author",
    sponsorAuthorsText:
      "Support given here doesn't go to authors. To support an author, use their own GitHub Sponsors page or similar.",
  },
  {
    terms: "利用規約",
    termsTitle: "利用規約 — p5stage",
    termsDescription:
      "p5stage の利用規約。作品の保存先、p5stage 上での表示・実行・派生の許し、禁止事項、権利侵害の申し立てへの対応など。",
    privacy: "プライバシーポリシー",
    privacyTitle: "プライバシーポリシー — p5stage",
    privacyDescription:
      "p5stage が扱う利用者の情報 (GitHub アカウントの情報・アクセストークン・cookie・閲覧数の集計など) と、その使い道・保存先。研究用の記録の説明と、止める設定。",
    privacyDraft:
      "本文は準備中です。いまは研究用の記録の節だけを載せています。",
    effective: "施行日",
    originalBefore: "この日本語版が正文です。",
    originalLink: "英語版",
    originalAfter: "は参考の翻訳で、食い違うときは日本語版に従います。",
    stats: "研究用の記録",
    statsBrowser: "このブラウザ",
    statsNoScript:
      "この設定を変えるには JavaScript が要ります。JavaScript が無効なブラウザからは送りません。",
    statsSending: "送る設定です。このブラウザだけに効きます。",
    statsWillSend: "送る設定です。記録はまだ始めていません。",
    statsStopped:
      "止めました。このブラウザからは新たに送りません。すでに集計した件数からは取り除けません。",
    statsSignal:
      "ブラウザの設定 (Global Privacy Control / Do Not Track) により、送っていません。",
    statsStorage: "このブラウザは設定を保存できないため、送っていません。",
    statsStop: "このブラウザから送るのを止める",
    statsResume: "再開する",
    logAccount: "このアカウント",
    logNoScript: "この設定を変えるには JavaScript が要ります。",
    logGuest:
      "ログインすると、ログイン中の操作の記録を止める・ダウンロードする・消すことができます。",
    logOn: "記録する設定です。どの端末にも効きます。",
    logOff: "どの端末でも止めています。今までの記録は残っています。",
    logUnavailable:
      "設定を確かめられませんでした。ページを読み込み直してください。",
    logStop: "記録を止める",
    logDownload: "記録をダウンロード",
    logErase: "記録をすべて消す",
    logEraseTitle: "操作の記録をすべて消しますか?",
    logEraseBody:
      "消した記録は元に戻せません。これから記録するかどうかの設定は変わりません。",
    logErased: "記録をすべて消しました。",
    logFailed: "うまくいきませんでした。もう一度お試しください。",
    statsSame:
      "止めても、作品の見え方や使える機能は変わりません。協力した人だけに見せるものもありません。",
    sponsor: "運営を支援する",
    sponsorTitle: "運営を支援する — p5stage",
    sponsorDescription:
      "p5stage の運営への支援 (GitHub Sponsors) の案内。何に使うか、お金の流れ、作品の作者への支援との違い。",
    sponsorLead:
      "p5stage は個人が運営しています。GitHub Sponsors で支援を受け付けています。",
    sponsorLink: "GitHub Sponsors のページを開く",
    sponsorSame: "支援しても、機能・容量・表示は変わりません。",
    sponsorDonation:
      "寄付として受け取るもので、引き換えに特定の商品やサービスを提供することはありません。",
    sponsorUse: "何に使うか",
    sponsorUseText:
      "クラウドサービス (Cloudflare) の利用料、p5stage.org のドメインの維持費、開発。",
    sponsorFlow: "お金の流れ",
    sponsorFlowText:
      "宛先は運営者個人の GitHub アカウントです。支払い・変更・停止は GitHub で行います。お金は p5stage を通りません。カード番号も受け取りません。",
    sponsorAuthors: "作者を支援したいとき",
    sponsorAuthorsText:
      "ここでの支援は、作品の作者には渡りません。作者の GitHub Sponsors などから直接お願いします。",
  }
);
