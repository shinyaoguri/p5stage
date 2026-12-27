/**
 * 手元の同期 (#1422 / ADR 0119 決定 7)。作者本人の Cast の窓が、自分の作品の保存を受け取る接続。
 *
 * 閲覧者でも作者の在席でもない 3 つ目の種類。ライブの印・閲覧者数・リアクション・編集の回の
 * 区切りのどれにも数えない。保存した版は、ライブ中かどうかや公開範囲によらず届く。
 */

/** この接続に付けるタグ。hibernate をまたいで残る (`AUTHOR_TAG` と同じ作法)。 */
export const OWN_WINDOW_TAG = "own-window";

/** 1 作品あたりの上限。会場と手元の数台が同時に受け取れれば足りる。 */
export const MAX_OWN_WINDOWS = 8;

/**
 * Worker が Durable Object へ渡すときの宛先。所有者の確認は、ここへ書き換える側
 * (`api/cast/works/[id]/follow.ts`) が済ませている。
 */
export const OWN_WINDOW_CHANNEL_URL =
  "https://sketch-channel.internal/own-window";

export function isOwnWindowRequest(url: string): boolean {
  return url === OWN_WINDOW_CHANNEL_URL;
}

/**
 * 相手の Durable Object が、この接続を知っている版か。
 *
 * Beta の Worker は、本番の (同じか古い版の) Durable Object につなぐ (ADR 1214)。知らない版に
 * つなぐと閲覧者として数えられてしまうので、つなぐ前に尋ねる。知らない版は、無いメソッドとして
 * 断ってくる。ほかの失敗は投げ、窓がつなぎ直す。
 */
export async function knowsOwnWindows(channel: {
  acceptsOwnWindows(): Promise<boolean>;
}): Promise<boolean> {
  try {
    return await channel.acceptsOwnWindows();
  } catch (error) {
    if (String(error).includes("does not implement")) return false;
    throw error;
  }
}
