/**
 * 凍結した作品を消す側の口 (#165 / ADR 0026)。
 *
 * 押す口は 2 つ — エディタの凍結の帯と、作品ページの作者向けの操作。どちらも
 * 同じ確認文を出し、同じ口を叩く。
 */

/**
 * 削除の確認文。
 *
 * **取り消せないこと**を最初の行に置き、何が消えるかを全部書く。消す前にできる
 * 一手 (新しいスケッチとして持ち出す) も言う。そちらは帯のもう一つのボタンで、
 * 消した後では選べない。
 */
export const DELETE_CONFIRM = [
  "この作品を削除します。取り消せません。",
  "",
  "・作品ページと過去の版はすべて見られなくなります",
  "・GitHub の Gist はもう存在しません (先に削除されています)",
  "・続きを書きたいときは、削除する前に「この中身で新しいスケッチを作る」を使ってください",
].join("\n");

/** 消せなかった理由。利用者に見せる文言にする。 */
export class DeleteSketchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeleteSketchError";
  }
}

/** 消して、次に開くページ (作者のページ) を返す。失敗したら理由を持って投げる。 */
export async function deleteSketch(sketchId: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`/api/sketches/${encodeURIComponent(sketchId)}`, {
      method: "DELETE",
    });
  } catch {
    throw new DeleteSketchError("削除できませんでした。接続を確認してください");
  }

  const body = (await response.json().catch(() => ({}))) as {
    next?: unknown;
    message?: unknown;
  };
  if (!response.ok) {
    throw new DeleteSketchError(
      typeof body.message === "string" && body.message !== ""
        ? body.message
        : `削除できませんでした (${response.status})`
    );
  }
  return typeof body.next === "string" ? body.next : "/";
}
