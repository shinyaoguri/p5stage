-- 正本の Gist が公開 (public) か (#165 / ADR 0010 の補足)。
--
-- 公開範囲 (`visibility`) を Gist から切り離した。これからの Gist は**常に secret** で作り、
-- 作品が公開か限定公開かは p5stage 側だけで決める (いつでも変えられる)。ただし既にある
-- 公開の Gist は GitHub の仕様で secret に戻せない。取り込んだ Gist と他人の公開 Gist の
-- フォークも公開のまま来る。その作品を限定公開にしても **GitHub 上では誰でも見られる**ので、
-- それを隠さず言うために事実を持つ。
--
-- 1 = 公開の Gist、0 = secret、NULL = まだ Gist が無い。
ALTER TABLE sketches ADD COLUMN gist_public INTEGER;

-- 既にある行は `visibility` で埋める。ADR 0010 の頃は公開範囲を Gist と揃えて固定して
-- いた (保存・取り込み・フォークのどれも Gist の public から決めていた) ので、これが事実と一致する。
UPDATE sketches
   SET gist_public = CASE WHEN visibility = 'public' THEN 1 ELSE 0 END
 WHERE gist_id IS NOT NULL;
