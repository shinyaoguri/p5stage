/**
 * 保存した中身を配信側へ渡す (ADR 0011)。
 *
 * ここが**配信の主経路**。中身が手元にある瞬間に R2 へ書いてポインタを進めておけば、
 * 閲覧者は GitHub を 1 回も叩かずに読める。中身が手元に来るのは保存 (2-3) と
 * 取り込み (2-6) の 2 か所なので、どちらからも同じ道を通す。
 */

import { env } from "cloudflare:workers";
import { referencedDigests, type SketchFiles } from "@p5stage/shared";

import { notifyRevision } from "../live/notify";

import { contentVerdict } from "./fingerprint";
import { recordRevision } from "./revision-log";
import { putRevision } from "./revision-store";
import {
  clearDeliveryBlock,
  setCurrentRevision,
  type RevisionOrder,
} from "./store";

/**
 * リビジョンのコピーを R2 へ置き、版そのもの (4-1) と、それが使うアセットの参照 (3-5a) を
 * 台帳へ載せる。
 *
 * **R2 へ書く経路はここに集める。** コピーが増えるのは 4 つ — 保存・取り込み・
 * 閲覧時の埋め合わせ・再検証 (作者が GitHub 側で直接編集した分) で、4-2 からは
 * どれも `publishRevision` を通る。どれか一つでも素通りすると、
 * **配られているのに台帳に無い** blob ができ、回収 (3-5b) がそれを孤児と見なす。
 *
 * 記録は R2 へ書けた後。書けていないリビジョンは配られないので、参照を守る
 * 理由も、履歴に並べる理由も無い (履歴に載る版は**開ける**ことが前提 — ADR 0016)。
 * 版と参照の記録は 1 つのトランザクションで、どちらか片方だけが残ることは無い (ADR 0145)。
 */
export async function storeRevision(
  gistId: string,
  revision: string,
  files: SketchFiles,
  now: number
): Promise<void> {
  await storeRevisionIn(env.DB, env.CONTENT, gistId, revision, files, now);
}

/** `storeRevision` の置き場を引数で受ける形。Gist へ後から送る保存 (#1014) の単体テストが使う。 */
export async function storeRevisionIn(
  db: D1Database,
  bucket: R2Bucket,
  gistId: string,
  revision: string,
  files: SketchFiles,
  now: number
): Promise<void> {
  await putRevision(bucket, gistId, revision, files);
  await recordRevision(db, gistId, revision, referencedDigests(files), now);
}

/**
 * R2 へ書いて、配信するリビジョンを進め、開いている閲覧者へ知らせる。書けたら true。
 *
 * `seal` はその版で編集の回を区切るか (#679 / ADR 0108)。エディタの保存だけが false。
 *
 * **配信の進行点はここ 1 つ。** 4-1 の時点では保存・取り込みがここを通る一方、
 * 閲覧時の埋め合わせと再検証 (`delivery.ts` の `fill` / `revalidate`) は
 * `storeRevision` + `setCurrentRevision` を自分で並べていて、進行点が 3 か所あった。
 * 同期の知らせ (4-2) を足すにあたって寄せてある — **散ったままだと知らせも 3 か所に
 * 散り、どれか一つを書き忘れた経路だけ追従しなくなる**。
 *
 * `etag` は取れた経路だけが渡す。保存と取り込みの応答には無い形で来るので `null` で、
 * その場合は次の再検証で埋まる。
 *
 * **失敗しても呼び出し側は成功として返してよい**。正本 (Gist) には既に書けている
 * ので、ここで失敗を返すと利用者が同じ操作を繰り返すことになる。配信側は次の閲覧で
 * 自分で埋め直す (`resolveSketchContent` の fill 経路)。
 *
 * 断りのフラグ (#70) を消すのもここ 1 か所。**版が進んだ**という同じ事実で解けるので、
 * 作者が保存で直したか GitHub 側を直したかを区別する必要が無い。
 *
 * ポインタを進めるのは参照を記した後。順を逆にすると、記録に失敗した瞬間から
 * 「配っているのに守られていない」リビジョンが残る。この順なら、失敗しても
 * 配信が進まないだけで済む。知らせを最後に置くのも同じ理由で、**配れる状態に
 * なってから**呼ぶ (受け取った閲覧者はすぐ中身を取りに来る)。
 *
 * **完了順が入れ替わっても配信の版を戻さない** (#778)。R2 の書き込みは版ごとに遅れ方が
 * 違い、古い版の処理が新しい版の処理より後に終わりうる。`order` で、保存は世代 (Gist で
 * 版ができた時刻)、再検証・埋め合わせは読み始めた時点の版を条件に添える
 * (`setCurrentRevision` の `RevisionOrder`)。条件で空振りしたら、断りのフラグも消さず
 * 知らせも出さない (新しい版の知らせは、その版を載せた処理が出している)。
 * 空振りでも true を返す — コピーと台帳は書けていて、配信はもっと新しい版を出している。
 *
 * 区切り (`seal`) も版を進める同じ文で書く。別の文に分けていた頃は、間に割り込んだ保存の
 * 版 (編集の回の途中で、作者以外にはまだ見せない版) を顔にしえた。
 */
export async function publishRevision(
  sketchId: string,
  gistId: string,
  revision: string,
  files: SketchFiles,
  etag: string | null,
  seal: boolean,
  order: Omit<RevisionOrder, "seal">
): Promise<boolean> {
  try {
    const now = Date.now();
    await storeRevision(gistId, revision, files, now);
    await advanceRevision(sketchId, revision, files, etag, seal, order, now);
    return true;
  } catch {
    return false;
  }
}

/**
 * コピーと台帳を書き終えた版へ、配信の版を進めて閲覧者に知らせる (`publishRevision` の後半)。
 *
 * Gist へ後から送る保存 (#1014) は、コピーが書けなければ版がどこにも無いので、
 * `storeRevision` の失敗を握りつぶさずに保存を断る。その経路が前半を自分で呼び、後半だけを
 * ここで共有する。投げる (失敗の扱いは呼び出し側が決める)。
 */
export async function advanceRevision(
  sketchId: string,
  revision: string,
  files: SketchFiles,
  etag: string | null,
  seal: boolean,
  order: Omit<RevisionOrder, "seal">,
  now: number
): Promise<void> {
  // 編集の回の区切り (#679 / ADR 0108)。エディタの保存 (`seal: false`) は区切らず、
  // 作者以外には区切りが付くまで見せない。取り込み・派生・閲覧時の埋め合わせ・再検証は
  // エディタの回の外で版が進んだので、その場で区切る (並びは動かさない — 今までどおり)。
  const advanced = await setCurrentRevision(
    env.DB,
    sketchId,
    revision,
    etag,
    now,
    await contentVerdict(files),
    { ...order, seal }
  );
  if (!advanced) return;
  await clearDeliveryBlock(env.DB, sketchId);
  notifyRevision(sketchId, revision, seal);
}
