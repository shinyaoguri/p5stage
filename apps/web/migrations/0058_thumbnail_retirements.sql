-- 差し替えで外れたサムネイル (静止画・動画) を、消してよくなる時刻とともに積む予定表
-- (#800 / #891 / ADR 0134)。
--
-- サムネイルは作者が選んで登録する形になり (最初の 1 枚だけは保存の着地で自動)、差し替えは
-- めったに起きない。差し替え (`setThumbnailRevision` / `setMotionThumbnail`) と同じ batch で、
-- 外れた 1 枚の R2 のキーを `due_at = 今 + 30 日` で積む。版が進んでいて台帳に書けなかった
-- 受け取りは、置いた 1 枚自身を積む。
--
-- 日次 Cron (`thumbnail-retirements.ts`) は期限の来た行を古い順に読み、消す直前に作品の今の
-- 1 枚・公開中の 1 枚と照合する。まだ使われていれば `due_at` を先へ送り、使われていなければ
-- R2 から消してから行を消す (消せなければ行が残り、次の起動がやり直す)。作品が消えていれば
-- 行だけ消す (R2 は `purge.ts` が前置きごと消す)。
--
-- 鍵は R2 のキーそのもの (`thumbs/<sketchId>/<識別子>.<拡張子>`)。同じ 1 枚を二度積まない。
CREATE TABLE thumbnail_retirements (
  key TEXT PRIMARY KEY,
  sketch_id TEXT NOT NULL,
  due_at INTEGER NOT NULL
);

-- 期限の来た行を古い順に読む。
CREATE INDEX thumbnail_retirements_due ON thumbnail_retirements (due_at);
