/**
 * E2E の wrangler のローカル状態 (`--persist-to` の置き場) を消し、まっさらから立てる (#864)。
 *
 * 状態 (D1・R2・Durable Object) を持ち越すと、**別のブランチで当てたマイグレーションが
 * 残る**。マイグレーションは適用済みの名前で差分だけ当てるので、ブランチで別の番号で
 * 足した列が残っていると、main に入った名前違いのマイグレーションが同じ列を足そうとして
 * `duplicate column name` で落ち、web のサーバが起動しない。並行する PR が同じ番号を取り、
 * 後からマージする側が番号を振り直すたびに起きうる。
 *
 * 毎回消すのは、CI (使い捨ての runner で、毎回空から立つ) と同じ状態から回すため。
 * マイグレーションも種も毎回当てているので、消して失うものは無い。食い違ったときだけ
 * 消す道 (適用済みの一覧と `migrations/` を比べる) は採らなかった — 名前を変えずに中身を
 * 書き換えたマイグレーションや、前の実行が残した行・オブジェクトまでは拾えない。
 *
 * 呼ぶのは `playwright.config.ts` の webServer の command だけで、Playwright が
 * **そのサーバを自分で立てるときにだけ**走る (立っているサーバを使い回すときは command
 * ごと走らないので、使っている最中の状態は消さない)。
 *
 * 置き場の検査 (`resolvePersistDir`) は副作用を持たず、`e2e/test/reset-persist.test.ts` が見る。
 *
 * 使い方: `node ../../e2e/reset-persist.ts .wrangler/e2e` (cwd はアプリのディレクトリ)
 */

import { rmSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

/**
 * 消す置き場を絶対パスで返す。`cwd` の `.wrangler/` の**下**でなければ例外で止める。
 *
 * 置き場は設定の定数だが、`rm -rf` と同じ強さで消すので、書き間違い (空文字・`.`・
 * `.wrangler` そのもの・外を指す `..`) で別のものを消さないよう、ここで確かめる。
 * `.wrangler/` そのものも消さない — 開発サーバの状態 (`.wrangler/state`) が同居している。
 */
export function resolvePersistDir(cwd: string, dir: string): string {
  const base = resolve(cwd, ".wrangler");
  const target = resolve(cwd, dir);
  const rel = relative(base, target);
  if (
    rel === "" ||
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    isAbsolute(rel)
  ) {
    throw new Error(
      `[reset-persist] ${JSON.stringify(dir)} は ${base} の下ではないので消しません`
    );
  }
  return target;
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (dir === undefined) {
    console.error("usage: node e2e/reset-persist.ts <persist-dir>");
    process.exit(1);
  }
  rmSync(resolvePersistDir(process.cwd(), dir), {
    recursive: true,
    force: true,
  });
  console.log(`[reset-persist] E2E の状態を消して作り直します: ${dir}`);
}
