/**
 * 右から出るドロワーを 1 つずつ開く (#541)。
 *
 * エディタには設定・アセット・作品情報の編集 の 3 つのドロワーがあり、どれも画面の右端に
 * 同じ幅で出る。2 つ同時に開くと重なって、下になった方が見えないまま開いている。
 * 開くときに知らせを流し、ほかのドロワーはそれを聞いて閉じる。
 *
 * 部品どうしが互いを知らずに済むよう、知らせは document に流す。
 */

const DRAWER_OPEN_EVENT = "p5stage:drawer-open";

/**
 * ドロワーを 1 つ登録する。返す関数は、そのドロワーを開くときに呼ぶ (ほかを閉じさせる)。
 *
 * @param close ほかのドロワーが開いたときに、このドロワーを閉じる
 */
export function exclusiveDrawer(close: () => void): () => void {
  const self = Symbol("drawer");
  document.addEventListener(DRAWER_OPEN_EVENT, (event) => {
    if ((event as CustomEvent<symbol>).detail !== self) close();
  });
  return () => {
    document.dispatchEvent(
      new CustomEvent<symbol>(DRAWER_OPEN_EVENT, { detail: self })
    );
  };
}
