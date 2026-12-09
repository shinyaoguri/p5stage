-- サムネイルの鍵を Gist から作品へ移したので、今の 1 枚の指し先を空に戻す (#445)。
--
-- R2 のキーが `thumbs/<gistId>/…` から `thumbs/<sketchId>/…` に変わり、これまでの
-- 指し先は新しい配信 (`/t/<sketchId>/…`) からは引けない。移行はしない — サムネイルは
-- 正本ではなく、次の保存で撮り直される (ADR 0019)。利用者がいない開発中の判断。
-- 空のあいだ、カードと OGP はサムネイル無しの表示に倒れる。
--
-- R2 に残る古い `thumbs/<gistId>/…` はどこからも引かれなくなる。コードでは片付けず、
-- 移行後にオーナーが手で消す (前置きが同じ `thumbs/` なので、作品の ID の形
-- (16 文字の base64url) でない 2 段目を持つキーが対象)。
--
-- CI はマイグレーションをコードより先に当てる。その間に古いコードが撮った 1 枚は
-- 古い鍵に置かれるので、デプロイ後に引けない指し先が残りうる。次の保存で直る。
UPDATE sketches
   SET thumbnail_revision = NULL,
       thumbnail_layout = NULL,
       motion_thumbnail = NULL
 WHERE thumbnail_revision IS NOT NULL
    OR thumbnail_layout IS NOT NULL
    OR motion_thumbnail IS NOT NULL;
