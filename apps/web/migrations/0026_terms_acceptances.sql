-- 利用規約への同意の記録 (#290 / ADR 0045)。
--
-- 同意は**追記だけ**で持つ。同意のたびに (利用者, 版) の行を足し、既存の行は上書きしない
-- (同じ版への二度目の同意は `ON CONFLICT DO NOTHING` で捨て、最初の同意時刻を保つ)。
-- 規約の版を上げると、今の版の行が無い人にだけもう一度同意を求める。古い版の行は
-- 消さずに残るので、誰がどの版にいつ同意したかを後から辿れる。
--
-- - 主キーを (user_id, version) にするのは、「この人は今の版に同意したか」を引く
--   問い合わせがそのまま主キーに乗るから (書き込みを止める API が毎回これを引く)
-- - version は規約の版の文字列 (`lib/legal/versions.ts` の `TERMS_VERSION`。公開日の
--   文字列など)。形はコードの側で決めるので、ここでは縛らない
-- - accepted_at は Unix ミリ秒 (ほかの表の `created_at` と同じ)
-- - プライバシーポリシーは示すだけで同意を求めないので、ここには載せない
CREATE TABLE terms_acceptances (
  user_id INTEGER NOT NULL REFERENCES users(id),
  version TEXT NOT NULL,
  accepted_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, version)
) STRICT;
