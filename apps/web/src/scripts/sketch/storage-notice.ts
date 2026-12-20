import { environmentOrigins } from "@p5stage/shared";

/** 表示専用。実際の宛先は Worker が決める (ADR 1148)。 */
export function storageEnvironment(origin: string): string {
  for (const [name, label] of [
    ["dev", "Dev"],
    ["beta", "Beta"],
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

const STORAGE_NOTICE = [
  "初回保存で、あなたの GitHub に作品ごとに新しい secret Gist を作ります。作品を削除しても、GitHub で削除するまでコードは残ります。",
  "画像・音声などの素材はこの環境に保存します。どの作品からも使われなくなると、原則 7 日の猶予を置いて回収します。",
  "退避するには、各ファイルのコードを手元にコピーし、利用できる素材の原本も保管してください。別の環境では新規作品に貼り付け、素材を再登録します。履歴・提出・URL は引き継がれません。",
];

export function storageNotice(): HTMLParagraphElement[] {
  return STORAGE_NOTICE.map((text) => {
    const p = document.createElement("p");
    p.textContent = text;
    return p;
  });
}
