-- 「主催だけ」と「コードを隠す」(#273 / ADR 0055)。どちらも p5stage の表示の上で隠す
-- 水準で、コードは Gist (URL を知る人は読める) にも実行 iframe にも届く。
--
-- hosts_only: 1 の間は、コレクションに出された作品を主催だけが見る (メンバーは自分が
-- 出したものと主催のピックだけ)。主催が「メンバーに見せる」を押すと 0 になり一斉に
-- 見える。締切では自動で開かない。設定と状態を 1 つの列で持ち、見せた後に編集で隠し
-- 直すこともできる。
--
-- hide_code: 1 のピックは、スタジオのページで動きだけを出し、作品ページへの導線を
-- 出さない。付けられるのは主催のピック (出題) だけ — 表の CHECK でも守る。限定公開の
-- 作品に限ることは、作品の公開範囲が後から変わるので API と描画の側で見る。
--
-- 既存の行はどちらも 0 になり、今と同じ挙動のまま。
ALTER TABLE studio_collections ADD COLUMN hosts_only INTEGER NOT NULL DEFAULT 0
  CHECK (hosts_only IN (0, 1));

ALTER TABLE studio_entries ADD COLUMN hide_code INTEGER NOT NULL DEFAULT 0
  CHECK (hide_code IN (0, 1) AND (hide_code = 0 OR kind = 'pick'));
