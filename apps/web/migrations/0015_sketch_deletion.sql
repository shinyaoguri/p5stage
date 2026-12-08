-- 凍結した作品の削除 (#165 / ADR 0026)。
--
-- 作品の行は**tombstone (削除済みを示す行) として残す**。`forked_from_sketch_id` が
-- `REFERENCES sketches(id)` で (0008)、行ごと消すと派生した作品の側を先に書き換える
-- 必要がある。0008 は「消せるようになったときに決める」と予告していた。行を残せば、
-- 派生した作品は「派生元の作品は削除されました」と言える。行ごと消すと、系譜が黙って消える。
--
-- tombstone に残すのは id / owner_id / gist_id と時刻だけ。名前・説明・タグ・履歴の台帳・
-- R2 のコピーとサムネイルは消す。gist_id を残すのは UNIQUE のため (同じ Gist を別の
-- 作品として取り込み直させない。どのみち Gist は GitHub 側で消えている)。

-- 削除した時刻。値が入っている作品は、作品ページ・API・エディタのどこからも引けない。
ALTER TABLE sketches ADD COLUMN deleted_at INTEGER;

-- R2 のコピーとサムネイルを消し終えた時刻。
--
-- 削除の要求の中で消すが、途中で落ちても tombstone になっていれば誰にも配られない
-- (サムネイルの配信 `/t/...` だけは D1 を引かないので、消えるまで出る)。消し残しは
-- Cron がこの列を手掛かりに回収する。
ALTER TABLE sketches ADD COLUMN content_purged_at INTEGER;

-- 消し残しを回収する。対象は削除済みで未掃除の行だけ (全体のごく一部) なので部分インデックス。
CREATE INDEX sketches_unpurged ON sketches (deleted_at)
  WHERE deleted_at IS NOT NULL AND content_purged_at IS NULL;
