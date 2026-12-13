/**
 * 区切りで書く列。`sealed_through` は**区切った版が台帳に載った時刻**を写す — 時計で
 * 書くと、保存の Worker と区切りの Durable Object の時計のずれで、区切った後に載った版を
 * 見せたり、区切った版を伏せたりしうる。台帳の行が無いことは無い (版は台帳へ載ってから
 * 配信の版になる — `publishRevision`) が、無ければ前の値を残す。
 *
 * サムネイルは作者の最新の 1 枚を顔に写す。最新の版のサムネイルがまだ届いていなければ、
 * 前の版の 1 枚が顔に残り、届いたときに `setThumbnailRevision` が顔も進める。
 *
 * 顔だった 1 枚が外れるなら、置き換えの印 (`thumbnail_superseded_at` — #800 / ADR 0134) を
 * 確かめる。回収は顔の 1 枚を時刻に関係なく残し、待ちにも数えないので、外れた 1 枚はとうに
 * 猶予を過ぎていることがある。それがいつ置き換わったかは R2 にしか無い。
 *
 * - 印があれば残す。顔の 1 枚を置き換えた 1 枚が上がったときに付いた印 (かそれより早い印) で、
 *   外れた 1 枚が消せるようになる時刻より後にはならない。回収がその間に見に来て印を進めた
 *   (編集の回が 30 日を超えた) ときだけ遅れうるが、進めた先は猶予の内に残った版の時刻なので、
 *   遅れは猶予 (30 日) を超えない
 * - 印が無ければ 0 にする。0 はどの猶予より前なので、次の回収が見に行く
 * - 顔に何も無かった (NULL) なら、外れるものが無いので触らない
 *
 * 一覧に載せない理由も、作者の最新の判定を顔に写す (#704)。一覧はこちらを見るので、
 * 編集の回の途中の版の中身で、顔が一覧に載ったり消えたりしない。
 *
 * サンプル作品の種 (`scripts/samples/plan.ts`) も同じ式で区切る (#717)。列を足すときはここだけを
 * 直す。`seal.ts` と分けてあるのは、あちらが Workers の型 (D1) に頼り、Node でそのまま動く種の
 * スクリプトから読み込めないため。**このファイルには import を足さない。**
 *
 * 版を進める文で同時に区切る (`setCurrentRevision` の `seal` — #778) ときは、進める版と
 * その判定を式で渡す。SQLite の UPDATE の右辺は**書き換える前の**列を読むので、
 * `current_revision` のままだと進める前の版で区切ってしまう。
 */
export function sealAssignments(revision: string, listingHold: string): string {
  return `published_revision = ${revision},
              sealed_through = COALESCE(
                (SELECT r.created_at FROM gist_revisions r
                  WHERE r.gist_id = sketches.gist_id
                    AND r.revision = ${revision}),
                sealed_through),
              published_thumbnail_revision = thumbnail_revision,
              published_thumbnail_layout = thumbnail_layout,
              published_motion_thumbnail = motion_thumbnail,
              published_listing_hold = ${listingHold},
              thumbnail_superseded_at = CASE
                WHEN (published_thumbnail_revision IS NOT NULL
                      AND published_thumbnail_revision IS NOT thumbnail_revision)
                  OR (published_motion_thumbnail IS NOT NULL
                      AND published_motion_thumbnail IS NOT motion_thumbnail)
                THEN COALESCE(thumbnail_superseded_at, 0)
                ELSE thumbnail_superseded_at END`;
}

/** 今の作者の最新 (`current_revision`) で区切る。 */
export const SEAL_ASSIGNMENTS = sealAssignments(
  "current_revision",
  "listing_hold"
);
