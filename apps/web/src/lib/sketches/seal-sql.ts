/**
 * 区切りで書く列。`sealed_through` は**区切った版が台帳に載った時刻**を写す — 時計で
 * 書くと、保存の Worker と区切りの Durable Object の時計のずれで、区切った後に載った版を
 * 見せたり、区切った版を伏せたりしうる。台帳の行が無いことは無い (版は台帳へ載ってから
 * 配信の版になる — `publishRevision`) が、無ければ前の値を残す。
 *
 * サムネイルは作者の最新の 1 枚を顔に写す。最新の版のサムネイルがまだ届いていなければ、
 * 前の版の 1 枚が顔に残り、届いたときに `setThumbnailRevision` が顔も進める。
 *
 * 一覧に載せない理由も、作者の最新の判定を顔に写す (#704)。一覧はこちらを見るので、
 * 編集の回の途中の版の中身で、顔が一覧に載ったり消えたりしない。
 *
 * サンプル作品の種 (`scripts/samples/plan.ts`) も同じ式で区切る (#717)。列を足すときはここだけを
 * 直す。`seal.ts` と分けてあるのは、あちらが Workers の型 (D1) に頼り、Node でそのまま動く種の
 * スクリプトから読み込めないため。**このファイルには import を足さない。**
 */
export const SEAL_ASSIGNMENTS = `published_revision = current_revision,
              sealed_through = COALESCE(
                (SELECT r.created_at FROM gist_revisions r
                  WHERE r.gist_id = sketches.gist_id
                    AND r.revision = sketches.current_revision),
                sealed_through),
              published_thumbnail_revision = thumbnail_revision,
              published_thumbnail_layout = thumbnail_layout,
              published_motion_thumbnail = motion_thumbnail,
              published_listing_hold = listing_hold`;
