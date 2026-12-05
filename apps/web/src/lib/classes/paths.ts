/**
 * クラス (#207) の画面の URL。
 *
 * サーバ (ページ・API) とブラウザ (フォームのスクリプト・ヘッダーのメニュー) の両方が
 * 組み立てるので 1 か所に置く。片方だけ変えると、作った直後の遷移先や招待 URL が
 * 静かに 404 になる。
 */

/** 自分のクラスの一覧と作成。中身はセッションの本人で引く (URL に人を持たない)。 */
export const CLASSES_PATH = "/classes";

/** クラスページ。所属者にだけ見せる (ADR 0035 の決定 3)。 */
export function classPath(classId: string): string {
  return `/c/${encodeURIComponent(classId)}`;
}

/** 招待ページ。鍵を知っている人が学生として参加する入口 (ADR 0035 の決定 5)。 */
export function classJoinPath(classId: string, inviteToken: string): string {
  return `${classPath(classId)}/join/${encodeURIComponent(inviteToken)}`;
}
