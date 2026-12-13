-- スタジオの中に限ったライブ (#858 / ADR 0131)。
--
-- 公開のライブの旗 (`live_since` — ADR 0037) とは別の列に持つ。公開の一覧・棚・検索は
-- `live_since` しか見ないので、限定公開の作品をスタジオの所属者にだけ見せるライブが、
-- 絞り忘れた問い合わせから外へ漏れることは無い (ADR 0037 決定 5 の「出さないものは
-- フラグも立てない」を、公開の旗についてはそのまま守る)。
--
-- 値はスタジオに見せ始めた時刻 (ミリ秒)。見せていなければ NULL。
--
-- - 立てるのは DO だけ (`lib/live/presence-store.ts` の `syncLiveSince`)。立てる文は
--   「限定公開・書き出し済み・凍結していない・削除していない」を条件に持つ。スタジオに
--   結び付いているか (ADR 0090 決定 2) は立てる前に読む
-- - 倒すのは DO (最後の作者の接続が切れた・失効した・ライブを終えた) と、作品の
--   公開範囲・凍結・削除を変える書き込み (`updateSketch`・`markGistDeleted`・`deleteSketch`)
-- - `updated_at` は動かさない (`live_since` と同じ理由)
ALTER TABLE sketches ADD COLUMN studio_live_since INTEGER;

-- スタジオに見せている作品を引く (スタジオの「いま書いています」・Cron の取り残しの掃除)。
-- 条件を索引に入れないのは `sketches_live` と同じ理由 (掃除が条件から外れた行を拾うため)。
CREATE INDEX sketches_studio_live ON sketches (studio_live_since DESC)
  WHERE studio_live_since IS NOT NULL;
