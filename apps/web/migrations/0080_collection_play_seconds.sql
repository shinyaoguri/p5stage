-- 作品を順に見せるときの間隔 (#1435 / ADR 1435)。NULL は決めていない。
--
-- コレクションの値が既定の間隔、作品の値がその作品だけの長さ。どちらも無ければ画面の既定 (20 秒)。
-- 範囲は lib/studios/input.ts の PLAY_SECONDS_MIN / PLAY_SECONDS_MAX と合わせる。
ALTER TABLE studio_collections
  ADD COLUMN play_seconds INTEGER CHECK (play_seconds BETWEEN 5 AND 3600);
ALTER TABLE studio_entries
  ADD COLUMN play_seconds INTEGER CHECK (play_seconds BETWEEN 5 AND 3600);
