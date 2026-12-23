import { environmentOrigins } from "@p5stage/shared";

/** 表示専用。実際の宛先は Worker が決める (ADR 1148)。 */
export function storageEnvironment(origin: string): string {
  for (const [name, label] of [
    ["dev", "Dev"],
    // Beta は本番と同じ保存先を使う (ADR 1214)。
    ["beta", "本番と共通"],
    ["production", "本番"],
  ] as const) {
    const origins = environmentOrigins(name);
    if (
      origin === origins.PUBLIC_WEB_ORIGIN ||
      origin === origins.PUBLIC_CAST_ORIGIN
    )
      return label;
  }
  return "ローカル";
}

const NEW_GIST =
  "初回保存で、あなたの GitHub に作品ごとに新しい secret Gist を作ります。作品を削除しても、GitHub で削除するまでコードは残ります。";
const ASSET_RETENTION =
  "どの作品からも使われなくなると、原則 7 日の猶予を置いて回収します。";

const SEPARATE_NOTICE = [
  NEW_GIST,
  "画像・音声などの素材はこの環境に保存します。" + ASSET_RETENTION,
  "退避するには、各ファイルのコードを手元にコピーし、利用できる素材の原本も保管してください。別の環境では新規作品に貼り付け、素材を再登録します。履歴・提出・URL は引き継がれません。",
];

/** Beta だけ別に保存されると読める文を使わない (ADR 1214)。 */
const SHARED_NOTICE = [
  "Beta では、本番と同じ作品を編集します。どちらで保存しても、同じ作品と履歴が変わります。",
  NEW_GIST,
  "画像・音声などの素材も本番と共通です。" + ASSET_RETENTION,
  "退避するには、各ファイルのコードを手元にコピーし、利用できる素材の原本も保管してください。",
];

const isBeta = (origin: string) =>
  origin === environmentOrigins("beta").PUBLIC_WEB_ORIGIN;

export function storageNoticeText(origin: string): readonly string[] {
  return isBeta(origin) ? SHARED_NOTICE : SEPARATE_NOTICE;
}

/** p5stage が操作する Gist の範囲。GitHub の認可画面へ進む前に示す。 */
export function gistPolicyText(origin: string): string {
  return isBeta(origin)
    ? "p5stage は、本番と Beta に共通の作品に登録された Gist だけを操作します。"
    : "p5stage はこの環境の作品に登録された Gist だけを操作します。以前に取り込んだ作品も元の環境で扱います。";
}

export function storageNotice(): HTMLParagraphElement[] {
  return storageNoticeText(location.origin).map((text) => {
    const p = document.createElement("p");
    p.textContent = text;
    return p;
  });
}
