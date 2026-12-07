-- スタジオの見える範囲と参加の仕方 (#283 / ADR 0043 の決定 6・7)。
--
-- 0028 までのスタジオは「所属者だけが見られる・招待 URL でだけ参加できる」に固定されていた。
-- ワークショップやイベントで成果を外に見せ、オープンな勉強会では招待 URL を配らずに
-- 参加させられるよう、主催が 2 つを選べるようにする。
--
-- 既存の行は既定値 (`members` / `invite` / `exposed = 0`) になり、今と同じ挙動のまま
-- (決定 9)。列を足すだけなので表は作り直さない。
--
-- 誰に何を見せるかの判定は `lib/studios/access.ts` の純関数が持つ。ここの CHECK は
-- 「`open` は `unlisted` のときだけ」を保存の段でも守る最後の線。

-- 見える範囲。
-- - members (既定): 所属者だけに見せ、他の人には 404。0028 までと同じ
-- - unlisted: URL を知る人なら誰でも (ログインしていなくても) 見られる
-- ギャラリーや検索に載せる public は、スタジオを見つける仕組みと一緒に後で決める。
ALTER TABLE studios ADD COLUMN visibility TEXT NOT NULL DEFAULT 'members'
  CHECK (visibility IN ('members', 'unlisted'));

-- 参加の仕方。
-- - invite (既定): 招待 URL を知る人が参加できる。0028 までと同じ
-- - open: ページを見られるログイン済みの人なら、ページの「参加する」から参加できる
-- `members` のページは所属者にしか見えず、`open` にしても参加できる人がいないので、
-- `open` は `unlisted` のときだけ許す (SQLite の列の CHECK は他の列も参照できる)。
-- 招待 URL は `open` でも使える。
ALTER TABLE studios ADD COLUMN join_policy TEXT NOT NULL DEFAULT 'invite'
  CHECK (join_policy IN ('invite', 'open')
    AND (join_policy = 'invite' OR visibility = 'unlisted'));

-- 出した時点でスタジオが `members` 以外だったか。
--
-- 非所属者に見せるのは、公開作品の行と `exposed = 1` の行だけ。こうすると、後から
-- 見える範囲を広げても、`members` の間に出された限定公開の作品は作者の知らないうちに
-- 外へ出ない。出し直せば、そのときの範囲で記録し直す (`upsertEntry`)。
ALTER TABLE studio_entries ADD COLUMN exposed INTEGER NOT NULL DEFAULT 0
  CHECK (exposed IN (0, 1));
