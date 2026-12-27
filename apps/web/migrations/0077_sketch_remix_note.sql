-- 派生した人が書く「何を変えたか」の一言 (#1386 / ADR 0146 の改訂)。系譜の線に添える。
--
-- 空文字は「書いていない」。長さはアプリが見る (`REMIX_NOTE_MAX_LENGTH`)。書き換えても
-- `updated_at` は進めない (AI の関与の申告と同じ — 0035)。
ALTER TABLE sketches ADD COLUMN remix_note TEXT NOT NULL DEFAULT '';
