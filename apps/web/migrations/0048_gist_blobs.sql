-- その Gist が一度でも使ったアセットの台帳 (#699 / ADR 0109 決定 4)。
--
-- `blob_refs` (0005) は版ごとの参照で、版の数に比例して増える。ADR 0109 は p5stage が持つ
-- 版を最新の N 版に絞り、それより古い版は作者の Gist から取ると決めた。古い版の `blob_refs`
-- を片付けても、Gist から取った版が当時のアセットで再現できるよう (要件 3.2)、実体を守る
-- 参照をこちらにも持つ。孤児の回収 (`ORPHAN_CONDITION`) は両方の表を見る。
--
-- 行の数は「その Gist が使ったことのあるアセットの種類」で、版の数に比例しない。
-- 消すのは、作品の削除と、どの作品からも引けない Gist の回収 (ADR 0027) だけ。
--
-- 外部キーは張らない。理由は `blob_refs` と同じで、マニフェストは利用者が書けるので
-- 実体の無い sha256 も来る。
CREATE TABLE gist_blobs (
  gist_id TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  PRIMARY KEY (gist_id, sha256)
) STRICT, WITHOUT ROWID;

-- 回収の判定は blob の側から引く (主キーの先頭は gist_id)。
CREATE INDEX gist_blobs_by_blob ON gist_blobs (sha256);

-- 今ある版の参照を写す。片付けを始める前に済ませる (ADR 0015 の「回収を始める前に台帳を
-- 埋める」と同じ順)。
INSERT INTO gist_blobs (gist_id, sha256)
SELECT DISTINCT gist_id, sha256 FROM blob_refs;
