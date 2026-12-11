-- 作品のライセンスを CC BY 4.0 に一本化する (#630 / ADR 0098)。
--
-- 作者にライセンスを選ばせなくなったので、選ぶことを前提にした 2 つの列を落とす。
--
-- - `sketches.forked_from_license` は派生の縛り (ADR 0044 の決定 4) の根拠だった。
--   親も子も CC BY 4.0 なので縛りが無い
-- - `studios.default_license` は主催が参加者に勧めるライセンス (決定 6) だった。
--   勧める先が 1 つしか無い
--
-- `sketches.license` は残す。CC のライセンスは撤回できないので、方針を後で変えても、
-- それまでの作品がどのライセンスで出たかを行ごとに辿れるようにしておく。値は常に
-- 'CC-BY-4.0' を書く (アプリが書く。列の CHECK は 0027 のまま)。
--
-- 本番に既存の作品は無い (#630) ので、値の移し替えはしない。
ALTER TABLE sketches DROP COLUMN forked_from_license;
ALTER TABLE studios DROP COLUMN default_license;
