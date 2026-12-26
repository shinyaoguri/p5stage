/** ログインの前の説明・保存先・利用規約への同意の文言 (#1312)。 */

import { defineMessages } from "./messages";

export const accountMessages = defineMessages(
  {
    // 保存先 (環境の名前)
    dev: "Dev",
    production: "Production",
    shared: "Shared with production",
    local: "Local",
    newGist:
      "The first save creates a new secret Gist for the sketch on your GitHub. Deleting a sketch leaves its code there until you delete the Gist.",
    ownAssets:
      "Images, sounds and other assets are stored in this environment. Ones no sketch uses are removed after about 7 days.",
    sharedAssets:
      "Images, sounds and other assets are shared with production. Ones no sketch uses are removed after about 7 days.",
    ownBackup:
      "To keep a copy, copy each file's code and keep your original assets. In another environment, paste them into a new sketch. History, submissions and URLs don't carry over.",
    sharedBackup:
      "To keep a copy, copy each file's code and keep your original assets.",
    sharedSketches:
      "Beta edits the same sketches as production. Saving in either changes both.",
    ownPolicy:
      "p5stage only touches the Gists of sketches in this environment. Imported sketches stay in the environment they came from.",
    sharedPolicy:
      "p5stage only touches the Gists of sketches shared by production and Beta.",
    // ログインの前
    consentTitle: (environment: string) =>
      `Storage (${environment}) and GitHub access`,
    consentScope:
      "GitHub's gist permission can read and write all of your Gists, including production sketches. A mistake or a leaked token in one environment can affect the others.",
    consentToken:
      "Your access token is encrypted on our server and never sent to the browser. Logging out revokes it at once.",
    cancel: "Cancel",
    toGitHub: "Continue to GitHub",
    // 同意
    termsTitle: "Agree to the Terms",
    termsPageTitle: "Agree to the Terms — p5stage",
    termsNote:
      "Saving, remixing and submitting sketches require agreeing to the Terms. People who can see your sketch can run and remix it on p5stage (not outside it).",
    terms: "Terms",
    termsVersion: (version: string) => ` (effective ${version})`,
    agree: "Agree",
    recording: "Saving…",
    welcome: (login: string) => `Welcome, ${login}`,
    termsEffective: (version: string) => `Terms, effective ${version}`,
    termsPoints: "The main points:",
    pointGist:
      "Sketches are saved to secret Gists on your own GitHub account. p5stage only touches Gists it created or imported.",
    pointRights:
      "Your sketches stay yours. You let people who can see them run and remix them on p5stage. This doesn't cover reuse outside p5stage.",
    pointHarm:
      "Don't post sketches that infringe others' rights or programs that harm viewers.",
    readTerms: "Read the Terms",
    readPrivacy: "Read the Privacy Policy",
    agreeAndContinue: "Agree and continue",
    agreeFailed:
      "Couldn't record your agreement. Check your connection and try again",
    sessionExpired: "You've been logged out. Log in again",
    termsUpdated: "The Terms were updated. Reload the page and read them",
  },
  {
    dev: "Dev",
    production: "本番",
    shared: "本番と共通",
    local: "ローカル",
    newGist:
      "初回保存で、あなたの GitHub に作品ごとに新しい secret Gist を作ります。作品を削除しても、GitHub で削除するまでコードは残ります。",
    ownAssets:
      "画像・音声などの素材はこの環境に保存します。どの作品からも使われなくなると、原則 7 日の猶予を置いて回収します。",
    sharedAssets:
      "画像・音声などの素材も本番と共通です。どの作品からも使われなくなると、原則 7 日の猶予を置いて回収します。",
    ownBackup:
      "退避するには、各ファイルのコードと素材の原本を手元に保管してください。別の環境では新しい作品に貼り付けます。履歴・提出・URL は引き継がれません。",
    sharedBackup:
      "退避するには、各ファイルのコードと素材の原本を手元に保管してください。",
    sharedSketches:
      "Beta では、本番と同じ作品を編集します。どちらで保存しても、同じ作品と履歴が変わります。",
    ownPolicy:
      "p5stage はこの環境の作品に登録された Gist だけを操作します。以前に取り込んだ作品も元の環境で扱います。",
    sharedPolicy:
      "p5stage は、本番と Beta に共通の作品に登録された Gist だけを操作します。",
    consentTitle: (environment) => `${environment} の保存先と GitHub の権限`,
    consentScope:
      "GitHub の gist 権限は、本番の作品を含むあなたの全 Gist を読み書きできます。誤操作やトークンの流出は、ほかの環境にも影響することがあります。",
    consentToken:
      "アクセストークンはサーバで暗号化して保管し、ブラウザには渡しません。ログアウトすればその場で失効します。",
    cancel: "やめる",
    toGitHub: "GitHub へ進む",
    termsTitle: "利用規約への同意が必要です",
    termsPageTitle: "利用規約への同意 — p5stage",
    termsNote:
      "作品の保存・派生・スタジオへの提出には、利用規約への同意が必要です。作品は、見られる人が p5stage 上で実行し、派生を作れるようになります (p5stage の外での再利用は含みません)。",
    terms: "利用規約",
    termsVersion: (version) => ` (施行日 ${version})`,
    agree: "同意する",
    recording: "記録中…",
    welcome: (login) => `${login} さん、ようこそ`,
    termsEffective: (version) => `利用規約 施行日 ${version}`,
    termsPoints: "おもな点:",
    pointGist:
      "作品はあなた自身の GitHub アカウントの secret Gist に保存されます。p5stage が操作するのは、p5stage で作成・取り込んだ Gist だけです。",
    pointRights:
      "作品の権利はあなたに残ります。作品を見られる人が p5stage 上で実行し、派生を作ることを許していただきます。p5stage の外での再利用は含みません。",
    pointHarm:
      "他人の権利を侵害する作品や、閲覧者を害するプログラムは置けません。",
    readTerms: "利用規約を読む",
    readPrivacy: "プライバシーポリシーを読む",
    agreeAndContinue: "利用規約に同意して進む",
    agreeFailed:
      "同意を記録できませんでした。接続を確認して、もう一度試してください",
    sessionExpired: "ログインが切れました。ログインし直してください",
    termsUpdated:
      "利用規約が改訂されました。ページを読み込み直して、新しい規約をご確認ください",
  }
);
